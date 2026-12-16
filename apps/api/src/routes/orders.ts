import {
  and,
  db,
  desc,
  diningTables,
  eq,
  gte,
  lt,
  orderItems,
  orders,
  outlets,
  payments,
  products,
  shifts,
  users,
} from "@pos/db";
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../auth";
import { clientIp, rateLimit } from "../rate-limit";

type Publish = (outletId: string, event: { type: string; [key: string]: unknown }) => void;

// orders/payments money columns are Postgres integer (max ~2.1B).
const MAX_TOTAL = 2_000_000_000;

const checkoutInput = z.object({
  items: z
    .array(
      z.object({
        productId: z.uuid(),
        qty: z.number().int().min(1).max(999),
      }),
    )
    .min(1)
    .max(100),
  cashReceived: z.number().int().min(0).max(MAX_TOTAL),
  note: z.string().trim().max(200).optional(),
});

const listQuery = z.object({
  shiftId: z.uuid().optional(),
  // calendar day in WIB (Asia/Jakarta, UTC+7)
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  // cursor: createdAt of the last order on the previous page
  before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const idParam = z.uuid();

const DAY_MS = 24 * 60 * 60 * 1000;

// Caps spam from a leaked QR: a table can't pile up more unpaid, uncancelled orders than this
// within the window. Table orders go to the kitchen right away and are paid separately, any time.
const MAX_UNPAID_PER_TABLE = 10;
const UNPAID_WINDOW_MS = 12 * 60 * 60 * 1000;

const tableOrderInput = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{24}$/),
  items: z
    .array(
      z.object({
        productId: z.uuid(),
        qty: z.number().int().min(1).max(50),
      }),
    )
    .min(1)
    .max(30),
  customerName: z.string().trim().min(1).max(40),
  note: z.string().trim().max(200).optional(),
});

class CheckoutError extends Error {
  readonly status: 400 | 404 | 409;

  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

type Line = {
  product: { id: string; name: string; price: number; trackStock: boolean; stock: number };
  qty: number;
  lineTotal: number;
};

function invoiceNumber(prefix: string): string {
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(new Date())
    .replaceAll("-", "");
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase();
  return `${prefix}-${date}-${suffix}`;
}

export function createOrderRoutes(publish: Publish) {
  const routes = new Hono<AppEnv>();

  routes.post("/orders/checkout", requireAuth("owner", "admin", "cashier"), async (c) => {
    const parsed = checkoutInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid input", fields: z.flattenError(parsed.error).fieldErrors }, 400);
    }

    const user = c.get("user");
    const { cashReceived, note } = parsed.data;

    const quantities = new Map<string, number>();
    for (const item of parsed.data.items) {
      quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.qty);
    }
    // Lock rows in a stable order so concurrent checkouts can't deadlock each other.
    const productIds = [...quantities.keys()].sort();

    try {
      const result = await db.transaction(async (tx) => {
        const [outlet] = await tx
          .select({
            invoicePrefix: outlets.invoicePrefix,
            taxRateBps: outlets.taxRateBps,
            serviceChargeBps: outlets.serviceChargeBps,
          })
          .from(outlets)
          .where(eq(outlets.id, user.outletId));
        if (!outlet) throw new CheckoutError(404, "Outlet not found");

        // Share lock: closing the shift (FOR UPDATE) waits for this checkout, and a checkout
        // that waited on a closing shift re-checks status and finds no open shift.
        const [shift] = await tx
          .select({ id: shifts.id })
          .from(shifts)
          .where(
            and(
              eq(shifts.cashierId, user.id),
              eq(shifts.outletId, user.outletId),
              eq(shifts.status, "open"),
            ),
          )
          .for("share");
        if (!shift) throw new CheckoutError(409, "Open a shift first");

        const lines: Line[] = [];
        for (const productId of productIds) {
          const [product] = await tx
            .select({
              id: products.id,
              name: products.name,
              price: products.price,
              trackStock: products.trackStock,
              stock: products.stock,
            })
            .from(products)
            .where(
              and(
                eq(products.id, productId),
                eq(products.outletId, user.outletId),
                eq(products.active, true),
              ),
            )
            .for("update");
          if (!product) throw new CheckoutError(400, "Product not available");

          const qty = quantities.get(productId) ?? 0;
          if (product.trackStock && product.stock < qty) {
            throw new CheckoutError(409, `Insufficient stock for ${product.name} (available ${product.stock})`);
          }
          lines.push({ product, qty, lineTotal: product.price * qty });
        }

        const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
        const serviceCharge = Math.round((subtotal * outlet.serviceChargeBps) / 10_000);
        const tax = Math.round(((subtotal + serviceCharge) * outlet.taxRateBps) / 10_000);
        const total = subtotal + serviceCharge + tax;
        if (total > MAX_TOTAL) throw new CheckoutError(400, "Order total too large");
        if (cashReceived < total) throw new CheckoutError(400, "Cash received is less than total");

        for (const line of lines) {
          if (line.product.trackStock) {
            await tx
              .update(products)
              .set({ stock: line.product.stock - line.qty })
              .where(eq(products.id, line.product.id));
          }
        }

        const paidAt = new Date();
        const [order] = await tx
          .insert(orders)
          .values({
            outletId: user.outletId,
            invoiceNo: invoiceNumber(outlet.invoicePrefix),
            source: "pos",
            shiftId: shift.id,
            cashierId: user.id,
            status: "paid",
            paymentStatus: "paid",
            subtotal,
            serviceCharge,
            tax,
            total,
            note,
            paidAt,
          })
          .returning({ id: orders.id, invoiceNo: orders.invoiceNo });

        await tx.insert(orderItems).values(
          lines.map((line) => ({
            orderId: order.id,
            productId: line.product.id,
            productName: line.product.name,
            unitPrice: line.product.price,
            qty: line.qty,
            lineTotal: line.lineTotal,
          })),
        );

        const changeAmount = cashReceived - total;
        if (total > 0) {
          await tx.insert(payments).values({
            orderId: order.id,
            method: "cash",
            status: "settled",
            amount: total,
            cashReceived,
            changeAmount,
            receivedBy: user.id,
            paidAt,
          });
        }

        return {
          order: { ...order, subtotal, serviceCharge, tax, total, paidAt },
          items: lines.map((line) => ({
            productId: line.product.id,
            name: line.product.name,
            unitPrice: line.product.price,
            qty: line.qty,
            lineTotal: line.lineTotal,
          })),
          payment: { method: "cash" as const, cashReceived, changeAmount },
        };
      });

      publish(user.outletId, {
        type: "order.paid",
        orderId: result.order.id,
        invoiceNo: result.order.invoiceNo,
        total: result.order.total,
      });

      return c.json(result, 201);
    } catch (err) {
      if (err instanceof CheckoutError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  });

  routes.get("/orders", requireAuth("owner", "admin", "cashier"), async (c) => {
    const parsed = listQuery.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "Invalid input", fields: z.flattenError(parsed.error).fieldErrors }, 400);
    }
    const { shiftId, date, before, limit } = parsed.data;
    const user = c.get("user");

    const conditions = [eq(orders.outletId, user.outletId)];
    // Cashiers only see their own sales; owner/admin see the whole outlet.
    if (user.role === "cashier") conditions.push(eq(orders.cashierId, user.id));
    if (shiftId) conditions.push(eq(orders.shiftId, shiftId));
    if (date) {
      const start = new Date(`${date}T00:00:00+07:00`);
      if (Number.isNaN(start.getTime())) {
        return c.json({ error: "Invalid input", fields: { date: ["Invalid date"] } }, 400);
      }
      conditions.push(gte(orders.createdAt, start), lt(orders.createdAt, new Date(start.getTime() + DAY_MS)));
    }
    if (before) conditions.push(lt(orders.createdAt, new Date(before)));

    const rows = await db
      .select({
        id: orders.id,
        invoiceNo: orders.invoiceNo,
        source: orders.source,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        subtotal: orders.subtotal,
        serviceCharge: orders.serviceCharge,
        tax: orders.tax,
        total: orders.total,
        shiftId: orders.shiftId,
        cashierName: users.name,
        paidAt: orders.paidAt,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .leftJoin(users, eq(orders.cashierId, users.id))
      .where(and(...conditions))
      .orderBy(desc(orders.createdAt))
      .limit(limit);

    const last = rows.at(-1);
    return c.json({
      orders: rows,
      nextCursor: rows.length === limit && last ? last.createdAt.toISOString() : null,
    });
  });

  routes.get("/orders/:id", requireAuth("owner", "admin", "cashier"), async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Not found" }, 404);
    const user = c.get("user");

    const conditions = [eq(orders.id, id.data), eq(orders.outletId, user.outletId)];
    if (user.role === "cashier") conditions.push(eq(orders.cashierId, user.id));

    const [order] = await db
      .select({
        id: orders.id,
        invoiceNo: orders.invoiceNo,
        source: orders.source,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        subtotal: orders.subtotal,
        discount: orders.discount,
        serviceCharge: orders.serviceCharge,
        tax: orders.tax,
        total: orders.total,
        note: orders.note,
        shiftId: orders.shiftId,
        cashierName: users.name,
        paidAt: orders.paidAt,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .leftJoin(users, eq(orders.cashierId, users.id))
      .where(and(...conditions));
    if (!order) return c.json({ error: "Not found" }, 404);

    const [items, orderPayments] = await Promise.all([
      db
        .select({
          productId: orderItems.productId,
          name: orderItems.productName,
          unitPrice: orderItems.unitPrice,
          qty: orderItems.qty,
          lineTotal: orderItems.lineTotal,
        })
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id)),
      db
        .select({
          method: payments.method,
          status: payments.status,
          amount: payments.amount,
          cashReceived: payments.cashReceived,
          changeAmount: payments.changeAmount,
          paidAt: payments.paidAt,
        })
        .from(payments)
        .where(eq(payments.orderId, order.id)),
    ]);

    return c.json({ order, items, payments: orderPayments });
  });

  // Public, no login: a customer orders from the table QR. The order goes to the kitchen immediately
  // ("preparing") and is paid at the cashier independently ("unpaid" until then), so stock is taken now.
  // Prices come from the DB, never the client.
  routes.post("/public/orders", rateLimit({ windowMs: 60_000, max: 20, key: clientIp }), async (c) => {
    const parsed = tableOrderInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid input", fields: z.flattenError(parsed.error).fieldErrors }, 400);
    }
    const { token, customerName, note } = parsed.data;

    const quantities = new Map<string, number>();
    for (const item of parsed.data.items) {
      quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.qty);
    }

    try {
      const result = await db.transaction(async (tx) => {
        const [table] = await tx
          .select({
            id: diningTables.id,
            name: diningTables.name,
            outletId: diningTables.outletId,
            invoicePrefix: outlets.invoicePrefix,
            taxRateBps: outlets.taxRateBps,
            serviceChargeBps: outlets.serviceChargeBps,
          })
          .from(diningTables)
          .innerJoin(outlets, eq(outlets.id, diningTables.outletId))
          .where(and(eq(diningTables.qrToken, token), eq(diningTables.active, true)));
        if (!table) throw new CheckoutError(404, "Table not found");

        const unpaid = await tx
          .select({ status: orders.status })
          .from(orders)
          .where(
            and(
              eq(orders.tableId, table.id),
              eq(orders.paymentStatus, "unpaid"),
              gte(orders.createdAt, new Date(Date.now() - UNPAID_WINDOW_MS)),
            ),
          );
        if (unpaid.filter((o) => o.status !== "cancelled").length >= MAX_UNPAID_PER_TABLE) {
          throw new CheckoutError(409, "Too many unpaid orders for this table");
        }

        // Lock rows in a stable order so concurrent orders and checkouts can't deadlock each other.
        const lines: Line[] = [];
        for (const productId of [...quantities.keys()].sort()) {
          const qty = quantities.get(productId) ?? 0;
          const [product] = await tx
            .select({
              id: products.id,
              name: products.name,
              price: products.price,
              trackStock: products.trackStock,
              stock: products.stock,
            })
            .from(products)
            .where(
              and(
                eq(products.id, productId),
                eq(products.outletId, table.outletId),
                eq(products.active, true),
              ),
            )
            .for("update");
          if (!product) throw new CheckoutError(400, "Product not available");
          if (product.trackStock && product.stock < qty) {
            throw new CheckoutError(409, `Insufficient stock for ${product.name}`);
          }
          lines.push({ product, qty, lineTotal: product.price * qty });
        }

        const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
        const serviceCharge = Math.round((subtotal * table.serviceChargeBps) / 10_000);
        const tax = Math.round(((subtotal + serviceCharge) * table.taxRateBps) / 10_000);
        const total = subtotal + serviceCharge + tax;
        if (total > MAX_TOTAL) throw new CheckoutError(400, "Order total too large");

        for (const line of lines) {
          if (line.product.trackStock) {
            await tx
              .update(products)
              .set({ stock: line.product.stock - line.qty })
              .where(eq(products.id, line.product.id));
          }
        }

        const [order] = await tx
          .insert(orders)
          .values({
            outletId: table.outletId,
            invoiceNo: invoiceNumber(table.invoicePrefix),
            source: "table_qr",
            tableId: table.id,
            customerName,
            status: "preparing",
            paymentStatus: "unpaid",
            subtotal,
            serviceCharge,
            tax,
            total,
            note,
          })
          .returning({
            id: orders.id,
            invoiceNo: orders.invoiceNo,
            status: orders.status,
            paymentStatus: orders.paymentStatus,
          });

        await tx.insert(orderItems).values(
          lines.map((line) => ({
            orderId: order.id,
            productId: line.product.id,
            productName: line.product.name,
            unitPrice: line.product.price,
            qty: line.qty,
            lineTotal: line.lineTotal,
          })),
        );

        return {
          outletId: table.outletId,
          tableName: table.name,
          order: { ...order, subtotal, serviceCharge, tax, total },
          items: lines.map((line) => ({
            name: line.product.name,
            unitPrice: line.product.price,
            qty: line.qty,
            lineTotal: line.lineTotal,
          })),
        };
      });

      publish(result.outletId, {
        type: "order.created",
        orderId: result.order.id,
        invoiceNo: result.order.invoiceNo,
        source: "table_qr",
        tableName: result.tableName,
        total: result.order.total,
      });

      return c.json(
        { order: result.order, table: { name: result.tableName }, items: result.items },
        201,
      );
    } catch (err) {
      if (err instanceof CheckoutError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  });

  // Public order status. The random order uuid is the only key; POS orders are never exposed here.
  routes.get(
    "/public/orders/:id",
    rateLimit({ windowMs: 60_000, max: 120, key: clientIp }),
    async (c) => {
      const id = idParam.safeParse(c.req.param("id"));
      if (!id.success) return c.json({ error: "Not found" }, 404);

      const [order] = await db
        .select({
          id: orders.id,
          invoiceNo: orders.invoiceNo,
          status: orders.status,
          paymentStatus: orders.paymentStatus,
          customerName: orders.customerName,
          subtotal: orders.subtotal,
          serviceCharge: orders.serviceCharge,
          tax: orders.tax,
          total: orders.total,
          note: orders.note,
          paidAt: orders.paidAt,
          createdAt: orders.createdAt,
          tableName: diningTables.name,
        })
        .from(orders)
        .leftJoin(diningTables, eq(diningTables.id, orders.tableId))
        .where(and(eq(orders.id, id.data), eq(orders.source, "table_qr")));
      if (!order) return c.json({ error: "Not found" }, 404);

      const items = await db
        .select({
          name: orderItems.productName,
          unitPrice: orderItems.unitPrice,
          qty: orderItems.qty,
          lineTotal: orderItems.lineTotal,
        })
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id));

      return c.json({ order, items });
    },
  );

  return routes;
}
