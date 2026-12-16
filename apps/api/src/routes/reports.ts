import { and, db, eq, gte, lt, orderItems, orders, payments } from "@pos/db";
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../auth";

const TIME_ZONE = "Asia/Jakarta";
const DAY_MS = 24 * 60 * 60 * 1000;
// Everything is aggregated in memory, so the range is capped.
const MAX_RANGE_DAYS = 92;
const TOP_PRODUCTS = 10;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const rangeInput = z
  .object({ from: day, to: day })
  .refine((range) => range.from <= range.to, { message: "from must not be after to", path: ["to"] });

const wibDate = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE });
const wibHour = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", hourCycle: "h23" });

function invalid(fields: Record<string, string[] | undefined>) {
  return { error: "Invalid input", fields };
}

export const reportRoutes = new Hono<AppEnv>();

// Sales by paid time (WIB calendar days, both ends inclusive). Revenue only counts orders that are paid;
// settled payments on cancelled or already-paid orders are listed separately as refunds to handle.
reportRoutes.get("/reports/sales", requireAuth("owner", "admin"), async (c) => {
  const user = c.get("user");
  const parsed = rangeInput.safeParse(c.req.query());
  if (!parsed.success) return c.json(invalid(z.flattenError(parsed.error).fieldErrors), 400);
  const { from, to } = parsed.data;

  const start = new Date(`${from}T00:00:00+07:00`);
  const lastDay = new Date(`${to}T00:00:00+07:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(lastDay.getTime())) {
    return c.json(invalid({ from: ["Invalid date"] }), 400);
  }
  const days = Math.round((lastDay.getTime() - start.getTime()) / DAY_MS) + 1;
  if (days > MAX_RANGE_DAYS) {
    return c.json(invalid({ to: [`Range is limited to ${MAX_RANGE_DAYS} days`] }), 400);
  }
  const end = new Date(lastDay.getTime() + DAY_MS);

  const paidInRange = and(
    eq(orders.outletId, user.outletId),
    eq(orders.paymentStatus, "paid"),
    gte(orders.paidAt, start),
    lt(orders.paidAt, end),
  );

  const paymentColumns = {
    id: payments.id,
    orderId: payments.orderId,
    method: payments.method,
    amount: payments.amount,
    paidAt: payments.paidAt,
    createdAt: payments.createdAt,
    invoiceNo: orders.invoiceNo,
  };

  const [paidOrders, items, paidOrderPayments, cancelledOrderPayments] = await Promise.all([
    db
      .select({
        id: orders.id,
        source: orders.source,
        subtotal: orders.subtotal,
        serviceCharge: orders.serviceCharge,
        tax: orders.tax,
        total: orders.total,
        paidAt: orders.paidAt,
      })
      .from(orders)
      .where(paidInRange),
    db
      .select({ name: orderItems.productName, qty: orderItems.qty, lineTotal: orderItems.lineTotal })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(paidInRange),
    // Payments of the paid orders above, so the method breakdown always adds up to the same orders as revenue.
    db
      .select(paymentColumns)
      .from(payments)
      .innerJoin(orders, eq(payments.orderId, orders.id))
      .where(and(paidInRange, eq(payments.status, "settled"))),
    // Money received for orders that were cancelled; dated by when the payment was created.
    db
      .select(paymentColumns)
      .from(payments)
      .innerJoin(orders, eq(payments.orderId, orders.id))
      .where(
        and(
          eq(orders.outletId, user.outletId),
          eq(orders.status, "cancelled"),
          eq(payments.status, "settled"),
          gte(payments.createdAt, start),
          lt(payments.createdAt, end),
        ),
      ),
  ]);

  const summary = { orders: 0, revenue: 0, subtotal: 0, serviceCharge: 0, tax: 0, averageOrder: 0 };
  const bySource = { pos: { orders: 0, revenue: 0 }, table_qr: { orders: 0, revenue: 0 } };
  const byDay = new Map<string, { date: string; orders: number; revenue: number }>();
  for (let i = 0; i < days; i += 1) {
    const date = wibDate.format(new Date(start.getTime() + i * DAY_MS));
    byDay.set(date, { date, orders: 0, revenue: 0 });
  }
  const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, revenue: 0 }));

  for (const order of paidOrders) {
    summary.orders += 1;
    summary.revenue += order.total;
    summary.subtotal += order.subtotal;
    summary.serviceCharge += order.serviceCharge;
    summary.tax += order.tax;
    bySource[order.source].orders += 1;
    bySource[order.source].revenue += order.total;
    if (!order.paidAt) continue;
    const dayBucket = byDay.get(wibDate.format(order.paidAt));
    if (dayBucket) {
      dayBucket.orders += 1;
      dayBucket.revenue += order.total;
    }
    const hourBucket = byHour[Number(wibHour.format(order.paidAt))];
    if (hourBucket) {
      hourBucket.orders += 1;
      hourBucket.revenue += order.total;
    }
  }
  summary.averageOrder = summary.orders > 0 ? Math.round(summary.revenue / summary.orders) : 0;

  // Grouped by the name snapshot on the receipt, so renamed products show up under each name.
  const productTotals = new Map<string, { name: string; qty: number; revenue: number }>();
  for (const item of items) {
    const entry = productTotals.get(item.name) ?? { name: item.name, qty: 0, revenue: 0 };
    entry.qty += item.qty;
    entry.revenue += item.lineTotal;
    productTotals.set(item.name, entry);
  }
  const topProducts = [...productTotals.values()].sort((a, b) => b.revenue - a.revenue).slice(0, TOP_PRODUCTS);

  // The first settled payment pays the order; anything after it, or on a cancelled order, is money to give back.
  type Refund = {
    paymentId: string;
    invoiceNo: string;
    method: string;
    amount: number;
    paidAt: Date;
    reason: "cancelled_order" | "duplicate_payment";
  };
  const toRefund = (payment: (typeof paidOrderPayments)[number], reason: Refund["reason"]): Refund => ({
    paymentId: payment.id,
    invoiceNo: payment.invoiceNo,
    method: payment.method,
    amount: payment.amount,
    paidAt: payment.paidAt ?? payment.createdAt,
    reason,
  });
  const byMethod = new Map<string, { method: string; payments: number; amount: number }>();
  const refunds = cancelledOrderPayments.map((payment) => toRefund(payment, "cancelled_order"));
  const counted = new Set<string>();
  const ordered = [...paidOrderPayments].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  for (const payment of ordered) {
    if (counted.has(payment.orderId)) {
      refunds.push(toRefund(payment, "duplicate_payment"));
      continue;
    }
    counted.add(payment.orderId);
    const entry = byMethod.get(payment.method) ?? { method: payment.method, payments: 0, amount: 0 };
    entry.payments += 1;
    entry.amount += payment.amount;
    byMethod.set(payment.method, entry);
  }

  // Paid orders with no settled payment row: the method breakdown can't explain this part of revenue.
  const missingPayments = { orders: 0, amount: 0 };
  for (const order of paidOrders) {
    if (order.total > 0 && !counted.has(order.id)) {
      missingPayments.orders += 1;
      missingPayments.amount += order.total;
    }
  }

  return c.json({
    range: { from, to },
    summary,
    bySource,
    byDay: [...byDay.values()],
    byHour,
    byMethod: [...byMethod.values()].sort((a, b) => b.amount - a.amount),
    missingPayments,
    topProducts,
    refunds,
  });
});
