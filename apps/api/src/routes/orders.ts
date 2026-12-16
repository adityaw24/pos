import { and, db, eq, orderItems, orders, outlets, payments, products } from "@pos/db";
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../auth";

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

  return routes;
}
