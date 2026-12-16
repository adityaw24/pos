import { createHash, timingSafeEqual } from "node:crypto";
import { and, db, desc, eq, gte, orders, payments } from "@pos/db";
import { Hono } from "hono";
import { Xendit, XenditSdkError } from "xendit-node";
import type { PaymentMethodParameters } from "xendit-node/payment_request/models";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { clientIp, rateLimit } from "../rate-limit";

const QR_TTL_MS = 15 * 60 * 1000;
const VA_TTL_MS = 60 * 60 * 1000;
const VA_BANKS = ["BCA", "BNI", "BRI", "MANDIRI", "PERMATA"] as const;

const secretKey = process.env.XENDIT_SECRET_KEY;
// Online payments are optional: without a key these endpoints answer 503 and cash still works.
const xendit = secretKey ? new Xendit({ secretKey }) : null;

const payInput = z.discriminatedUnion("method", [
  z.object({ method: z.literal("qris") }),
  z.object({ method: z.literal("bank_transfer"), bank: z.enum(VA_BANKS) }),
]);

const idParam = z.uuid();

// Only what the customer needs to pay; the raw gateway response is never stored or returned.
type GatewayPayload = { qrString: string } | { bank: string; accountNumber: string };

type PaymentRow = {
  id: string;
  method: string;
  status: string;
  amount: number;
  expiresAt: Date | null;
  providerPayload: unknown;
};

const paymentColumns = {
  id: payments.id,
  method: payments.method,
  status: payments.status,
  amount: payments.amount,
  expiresAt: payments.expiresAt,
  providerPayload: payments.providerPayload,
};

function publicPayment(row: PaymentRow) {
  const lapsed = row.status === "pending" && row.expiresAt !== null && row.expiresAt.getTime() <= Date.now();
  return {
    id: row.id,
    method: row.method,
    status: lapsed ? "expired" : row.status,
    amount: row.amount,
    expiresAt: row.expiresAt,
    ...((row.providerPayload as GatewayPayload | null) ?? {}),
  };
}

async function findTableOrder(orderId: string) {
  const [order] = await db
    .select({
      id: orders.id,
      invoiceNo: orders.invoiceNo,
      total: orders.total,
      customerName: orders.customerName,
      status: orders.status,
      paymentStatus: orders.paymentStatus,
    })
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.source, "table_qr")));
  return order ?? null;
}

type Publish = (outletId: string, event: { type: string; [key: string]: unknown }) => void;

let publish: Publish = () => {};

export function setPaymentPublisher(fn: Publish) {
  publish = fn;
}

const webhookToken = process.env.XENDIT_WEBHOOK_TOKEN;

// Hash both sides first so the comparison is constant-time and doesn't leak the token length.
function sameSecret(a: string, b: string) {
  return timingSafeEqual(
    createHash("sha256").update(a).digest(),
    createHash("sha256").update(b).digest(),
  );
}

// Xendit sends snake_case JSON; only the fields needed to settle a payment are read.
const webhookInput = z.object({
  data: z.object({
    payment_request_id: z.string().nullish(),
    reference_id: z.string().nullish(),
    status: z.string(),
    amount: z.number(),
    currency: z.string(),
  }),
});

export const paymentRoutes = new Hono<AppEnv>();

// Public, no login: the random order uuid from the table checkout is the only key.
paymentRoutes.post(
  "/public/orders/:id/payments",
  rateLimit({ windowMs: 60_000, max: 30, key: clientIp }),
  async (c) => {
    if (!xendit) return c.json({ error: "Online payment is not configured" }, 503);

    const id = idParam.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Not found" }, 404);
    const parsed = payInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid input", fields: z.flattenError(parsed.error).fieldErrors }, 400);
    }

    const order = await findTableOrder(id.data);
    if (!order) return c.json({ error: "Not found" }, 404);
    if (order.paymentStatus === "paid") return c.json({ error: "Order already paid" }, 409);
    if (order.status === "cancelled") return c.json({ error: "Order cancelled" }, 409);
    if (order.total <= 0) return c.json({ error: "Nothing to pay" }, 400);

    const input = parsed.data;
    const bank = input.method === "bank_transfer" ? input.bank : null;
    const now = new Date();

    // Reuse a still-valid QR/VA for the same choice so refreshes and double taps don't open new charges.
    const open = await db
      .select(paymentColumns)
      .from(payments)
      .where(
        and(
          eq(payments.orderId, order.id),
          eq(payments.method, input.method),
          eq(payments.status, "pending"),
          gte(payments.expiresAt, now),
        ),
      )
      .orderBy(desc(payments.createdAt));
    const reusable = open.find(
      (p) =>
        p.amount === order.total &&
        (bank === null || (p.providerPayload as { bank?: string } | null)?.bank === bank),
    );
    if (reusable) return c.json({ payment: publicPayment(reusable) });

    const paymentId = crypto.randomUUID();
    const expiresAt = new Date(now.getTime() + (bank ? VA_TTL_MS : QR_TTL_MS));
    const paymentMethod: PaymentMethodParameters = bank
      ? {
          type: "VIRTUAL_ACCOUNT",
          reusability: "ONE_TIME_USE",
          virtualAccount: {
            channelCode: bank,
            amount: order.total,
            channelProperties: { customerName: order.customerName ?? "Customer", expiresAt },
          },
        }
      : {
          type: "QR_CODE",
          reusability: "ONE_TIME_USE",
          qrCode: { channelCode: "QRIS", channelProperties: { expiresAt } },
        };

    let request;
    try {
      request = await xendit.PaymentRequest.createPaymentRequest({
        // our payment id doubles as the idempotency key, so a retried call can't open a second charge
        idempotencyKey: paymentId,
        data: {
          referenceId: paymentId,
          amount: order.total,
          currency: "IDR",
          description: `Order ${order.invoiceNo}`,
          paymentMethod,
        },
      });
    } catch (err) {
      console.error(
        "xendit create payment request failed",
        err instanceof XenditSdkError ? { status: err.status, errorCode: err.errorCode } : err,
      );
      return c.json({ error: "Payment provider error" }, 502);
    }

    const qrString = request.paymentMethod.qrCode?.channelProperties?.qrString;
    const accountNumber = request.paymentMethod.virtualAccount?.channelProperties.virtualAccountNumber;
    const payload: GatewayPayload | null = bank
      ? accountNumber
        ? { bank, accountNumber }
        : null
      : qrString
        ? { qrString }
        : null;
    if (!payload) {
      console.error("xendit response has no qr string or account number", {
        id: request.id,
        status: request.status,
      });
      return c.json({ error: "Payment provider error" }, 502);
    }

    const [row] = await db
      .insert(payments)
      .values({
        id: paymentId,
        orderId: order.id,
        method: input.method,
        status: "pending",
        amount: order.total,
        provider: "xendit",
        providerRef: request.id,
        providerPayload: payload,
        expiresAt,
      })
      .returning(paymentColumns);

    return c.json({ payment: publicPayment(row) }, 201);
  },
);

// Lets the customer's page restore an open QR/VA after a refresh.
paymentRoutes.get(
  "/public/orders/:id/payments",
  rateLimit({ windowMs: 60_000, max: 120, key: clientIp }),
  async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Not found" }, 404);

    const order = await findTableOrder(id.data);
    if (!order) return c.json({ error: "Not found" }, 404);

    const rows = await db
      .select(paymentColumns)
      .from(payments)
      .where(eq(payments.orderId, order.id))
      .orderBy(desc(payments.createdAt))
      .limit(5);

    return c.json({ paymentStatus: order.paymentStatus, payments: rows.map(publicPayment) });
  },
);

// Server-to-server from Xendit. Only a request carrying our verification token can settle a payment;
// the browser redirect or the customer's page is never trusted for that.
paymentRoutes.post("/webhooks/xendit", async (c) => {
  if (!webhookToken) return c.json({ error: "Webhook not configured" }, 503);
  const token = c.req.header("x-callback-token");
  if (!token || !sameSecret(token, webhookToken)) return c.json({ error: "Unauthorized" }, 401);

  // Anything we don't handle is still acknowledged with 2xx so Xendit stops retrying it.
  const parsed = webhookInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ received: true });
  const { data } = parsed.data;

  const outcome = data.status === "SUCCEEDED" ? "settled" : data.status === "FAILED" ? "failed" : null;
  if (!outcome) return c.json({ received: true });

  const ourId = idParam.safeParse(data.reference_id);
  const match = data.payment_request_id
    ? eq(payments.providerRef, data.payment_request_id)
    : ourId.success
      ? eq(payments.id, ourId.data)
      : null;
  if (!match) return c.json({ received: true });

  const paid = await db.transaction(async (tx) => {
    const [payment] = await tx
      .select({ id: payments.id, orderId: payments.orderId, status: payments.status, amount: payments.amount, method: payments.method })
      .from(payments)
      .where(and(match, eq(payments.provider, "xendit")))
      .for("update");
    // Unknown, or already handled by an earlier delivery of the same webhook.
    if (!payment || payment.status !== "pending") return null;

    if (outcome === "failed") {
      await tx.update(payments).set({ status: "failed" }).where(eq(payments.id, payment.id));
      return null;
    }
    if (data.amount !== payment.amount || data.currency !== "IDR") {
      console.error("xendit webhook amount mismatch", { paymentId: payment.id });
      return null;
    }

    const paidAt = new Date();
    await tx.update(payments).set({ status: "settled", paidAt }).where(eq(payments.id, payment.id));

    const [order] = await tx
      .select({ id: orders.id, outletId: orders.outletId, invoiceNo: orders.invoiceNo, total: orders.total, status: orders.status, paymentStatus: orders.paymentStatus })
      .from(orders)
      .where(eq(orders.id, payment.orderId))
      .for("update");
    if (!order) return null;
    if (order.status === "cancelled") {
      // Cancelled (and restocked) before the money arrived. Keep the payment settled as a record; refund it manually.
      console.warn("payment for cancelled order needs refund", { orderId: order.id, paymentId: payment.id });
      return null;
    }
    if (order.paymentStatus === "paid") {
      // Customer paid twice (e.g. QR and VA). Money is recorded; the extra payment needs a manual refund.
      console.warn("order already paid, extra payment needs refund", { orderId: order.id, paymentId: payment.id });
      return null;
    }
    await tx.update(orders).set({ paymentStatus: "paid", paidAt }).where(eq(orders.id, order.id));
    return { ...order, method: payment.method };
  });

  if (paid) {
    publish(paid.outletId, {
      type: "order.paid",
      orderId: paid.id,
      invoiceNo: paid.invoiceNo,
      total: paid.total,
      method: paid.method,
      source: "table_qr",
    });
  }
  return c.json({ received: true });
});
