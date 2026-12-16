import { createHash, timingSafeEqual } from "node:crypto";
import { and, db, desc, diningTables, eq, gte, orders, outlets, payments } from "@pos/db";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { Xendit, XenditSdkError } from "xendit-node";
import type { PaymentMethodParameters } from "xendit-node/payment_request/models";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../auth";
import { clientIp, rateLimit } from "../rate-limit";
import { detectImageType, files, MAX_IMAGE_BYTES } from "./catalog";

const QR_TTL_MS = 15 * 60 * 1000;
const VA_TTL_MS = 60 * 60 * 1000;
const VA_BANKS = ["BCA", "BNI", "BRI", "MANDIRI", "PERMATA"] as const;
const CHECKOUT_TTL_MS = 60 * 60 * 1000;

// Where Xendit's checkout page sends the customer back to. Only https origins are passed on.
const appOrigin = process.env.APP_ORIGIN;

const secretKey = process.env.XENDIT_SECRET_KEY;
// Online payments are optional: without a key these endpoints answer 503 and cash still works.
const xendit = secretKey ? new Xendit({ secretKey }) : null;

const payInput = z.discriminatedUnion("method", [
  z.object({ method: z.literal("qris") }),
  z.object({ method: z.literal("bank_transfer"), bank: z.enum(VA_BANKS) }),
  z.object({ method: z.literal("xendit_checkout") }),
]);

const idParam = z.uuid();

// Only what the customer needs to pay; the raw gateway response is never stored or returned.
type GatewayPayload =
  | { qrString: string }
  | { bank: string; accountNumber: string }
  | { checkoutUrl: string };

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
      outletId: orders.outletId,
      invoiceNo: orders.invoiceNo,
      total: orders.total,
      customerName: orders.customerName,
      status: orders.status,
      paymentStatus: orders.paymentStatus,
      qrToken: diningTables.qrToken,
    })
    .from(orders)
    .leftJoin(diningTables, eq(diningTables.id, orders.tableId))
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

    // Hosted checkout: the customer opens Xendit's page in a new tab and picks e-wallet, card, etc. there.
    if (input.method === "xendit_checkout") {
      const checkoutExpiresAt = new Date(now.getTime() + CHECKOUT_TTL_MS);
      const backUrl =
        appOrigin?.startsWith("https://") && order.qrToken ? `${appOrigin}/m/${order.qrToken}` : undefined;
      let invoice;
      try {
        invoice = await xendit.Invoice.createInvoice({
          data: {
            // our payment id, so the webhook can find the row even before providerRef is stored
            externalId: paymentId,
            amount: order.total,
            currency: "IDR",
            description: `Order ${order.invoiceNo}`,
            invoiceDuration: CHECKOUT_TTL_MS / 1000,
            successRedirectUrl: backUrl,
            failureRedirectUrl: backUrl,
          },
        });
      } catch (err) {
        console.error(
          "xendit create invoice failed",
          err instanceof XenditSdkError
            ? {
                status: err.status,
                errorCode: err.errorCode,
                errorMessage: err.errorMessage,
                errors: (err.rawResponse as { errors?: unknown } | undefined)?.errors,
              }
            : err,
        );
        return c.json({ error: "Payment provider error" }, 502);
      }
      if (!invoice.id || !invoice.invoiceUrl) {
        console.error("xendit invoice has no id or url", { status: invoice.status });
        return c.json({ error: "Payment provider error" }, 502);
      }

      const [checkoutRow] = await db
        .insert(payments)
        .values({
          id: paymentId,
          orderId: order.id,
          method: "xendit_checkout",
          status: "pending",
          amount: order.total,
          provider: "xendit",
          providerRef: invoice.id,
          providerPayload: { checkoutUrl: invoice.invoiceUrl } satisfies GatewayPayload,
          expiresAt: checkoutExpiresAt,
        })
        .returning(paymentColumns);
      return c.json({ payment: publicPayment(checkoutRow) }, 201);
    }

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
          // Xendit rejects expires_at for QRIS; our own expiresAt only stops showing/reusing the code.
          qrCode: { channelCode: "QRIS" },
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
      // Validation details name the rejected fields; they carry no keys or customer secrets.
      console.error(
        "xendit create payment request failed",
        err instanceof XenditSdkError
          ? {
              method: input.method,
              bank,
              status: err.status,
              errorCode: err.errorCode,
              errorMessage: err.errorMessage,
              errors: (err.rawResponse as { errors?: unknown } | undefined)?.errors,
            }
          : err,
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

class ManualTransferError extends Error {
  readonly status: 404 | 409;

  constructor(status: 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

// Customer sends a screenshot of their transfer to the outlet's account; a cashier checks the bank
// mutation and confirms. Uploading again replaces the proof of the still-pending payment.
paymentRoutes.post(
  "/public/orders/:id/transfer-proof",
  rateLimit({ windowMs: 60_000, max: 10, key: clientIp }),
  // multipart overhead on top of the 5 MB file
  bodyLimit({
    maxSize: MAX_IMAGE_BYTES + 64 * 1024,
    onError: (c) => c.json({ error: "Image too large (max 5 MB)" }, 413),
  }),
  async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Not found" }, 404);

    const order = await findTableOrder(id.data);
    if (!order) return c.json({ error: "Not found" }, 404);
    if (order.paymentStatus === "paid") return c.json({ error: "Order already paid" }, 409);
    if (order.status === "cancelled") return c.json({ error: "Order cancelled" }, 409);
    if (order.total <= 0) return c.json({ error: "Nothing to pay" }, 400);

    const [outlet] = await db
      .select({
        bankName: outlets.bankName,
        bankAccountNumber: outlets.bankAccountNumber,
        bankAccountHolder: outlets.bankAccountHolder,
      })
      .from(outlets)
      .where(eq(outlets.id, order.outletId));
    if (!outlet?.bankName || !outlet.bankAccountNumber || !outlet.bankAccountHolder) {
      return c.json({ error: "Manual transfer is not available" }, 409);
    }

    const body = await c.req.parseBody().catch(() => null);
    const file = body?.["file"];
    if (!(file instanceof File) || file.size === 0) {
      return c.json({ error: "Field 'file' with an image is required" }, 400);
    }
    if (file.size > MAX_IMAGE_BYTES) return c.json({ error: "Image too large (max 5 MB)" }, 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = detectImageType(bytes);
    if (!type) return c.json({ error: "Only JPEG, PNG or WebP images are allowed" }, 415);

    const key = `transfer-proofs/${order.outletId}/${order.id}/${crypto.randomUUID()}.${type.ext}`;
    await files.upload(key, bytes, { contentType: type.mime });

    let result;
    try {
      result = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select({ status: orders.status, paymentStatus: orders.paymentStatus, total: orders.total })
          .from(orders)
          .where(eq(orders.id, order.id))
          .for("update");
        if (!locked) throw new ManualTransferError(404, "Not found");
        if (locked.paymentStatus === "paid") throw new ManualTransferError(409, "Order already paid");
        if (locked.status === "cancelled") throw new ManualTransferError(409, "Order cancelled");

        const [existing] = await tx
          .select({ id: payments.id, proofKey: payments.proofKey })
          .from(payments)
          .where(
            and(
              eq(payments.orderId, order.id),
              eq(payments.method, "manual_transfer"),
              eq(payments.status, "pending"),
            ),
          )
          .for("update");

        if (existing) {
          const [row] = await tx
            .update(payments)
            .set({ proofKey: key, amount: locked.total })
            .where(eq(payments.id, existing.id))
            .returning(paymentColumns);
          return { row, oldKey: existing.proofKey };
        }
        const [row] = await tx
          .insert(payments)
          .values({
            orderId: order.id,
            method: "manual_transfer",
            status: "pending",
            amount: locked.total,
            proofKey: key,
          })
          .returning(paymentColumns);
        return { row, oldKey: null };
      });
    } catch (err) {
      await files.delete(key).catch(() => null);
      if (err instanceof ManualTransferError) return c.json({ error: err.message }, err.status);
      throw err;
    }

    if (result.oldKey) {
      await files.delete(result.oldKey).catch((err: unknown) => {
        console.error("failed to delete replaced transfer proof", err);
      });
    }
    publish(order.outletId, { type: "payment.proof", orderId: order.id, invoiceNo: order.invoiceNo });
    return c.json({ payment: publicPayment(result.row) }, 201);
  },
);

// Cashier checked the bank mutation: the money is there (confirm) or it isn't (reject).
paymentRoutes.post(
  "/payments/:id/confirm",
  requireAuth("owner", "admin", "cashier"),
  async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Not found" }, 404);
    const user = c.get("user");

    try {
      const result = await db.transaction(async (tx) => {
        const [payment] = await tx
          .select({ id: payments.id, orderId: payments.orderId, status: payments.status })
          .from(payments)
          .where(and(eq(payments.id, id.data), eq(payments.method, "manual_transfer")))
          .for("update");
        if (!payment) throw new ManualTransferError(404, "Not found");

        const [order] = await tx
          .select({
            id: orders.id,
            invoiceNo: orders.invoiceNo,
            total: orders.total,
            status: orders.status,
            paymentStatus: orders.paymentStatus,
          })
          .from(orders)
          .where(and(eq(orders.id, payment.orderId), eq(orders.outletId, user.outletId)))
          .for("update");
        if (!order) throw new ManualTransferError(404, "Not found");
        if (payment.status !== "pending") throw new ManualTransferError(409, "Payment already handled");
        if (order.status === "cancelled") throw new ManualTransferError(409, "Order cancelled");
        if (order.paymentStatus === "paid") throw new ManualTransferError(409, "Order already paid");

        const paidAt = new Date();
        await tx
          .update(payments)
          .set({ status: "settled", paidAt, receivedBy: user.id, amount: order.total })
          .where(eq(payments.id, payment.id));
        await tx
          .update(orders)
          .set({ paymentStatus: "paid", paidAt, cashierId: user.id })
          .where(eq(orders.id, order.id));
        return order;
      });

      publish(user.outletId, {
        type: "order.paid",
        orderId: result.id,
        invoiceNo: result.invoiceNo,
        total: result.total,
        method: "manual_transfer",
        source: "table_qr",
      });
      return c.json({ order: { id: result.id, invoiceNo: result.invoiceNo, paymentStatus: "paid" } });
    } catch (err) {
      if (err instanceof ManualTransferError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  },
);

paymentRoutes.post(
  "/payments/:id/reject",
  requireAuth("owner", "admin", "cashier"),
  async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Not found" }, 404);
    const user = c.get("user");

    try {
      const result = await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ id: payments.id, status: payments.status, orderId: orders.id, invoiceNo: orders.invoiceNo })
          .from(payments)
          .innerJoin(orders, eq(orders.id, payments.orderId))
          .where(
            and(
              eq(payments.id, id.data),
              eq(payments.method, "manual_transfer"),
              eq(orders.outletId, user.outletId),
            ),
          )
          .for("update");
        if (!row) throw new ManualTransferError(404, "Not found");
        if (row.status !== "pending") throw new ManualTransferError(409, "Payment already handled");

        // The proof stays in storage as a record of what was rejected.
        await tx.update(payments).set({ status: "failed" }).where(eq(payments.id, row.id));
        return row;
      });

      publish(user.outletId, { type: "payment.rejected", orderId: result.orderId, invoiceNo: result.invoiceNo });
      return c.json({ payment: { id: result.id, status: "failed" } });
    } catch (err) {
      if (err instanceof ManualTransferError) return c.json({ error: err.message }, err.status);
      throw err;
    }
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

  await applyGatewayResult({
    providerRef: data.payment_request_id ?? null,
    paymentId: data.reference_id ?? null,
    outcome,
    amount: data.amount,
    currency: data.currency,
  });
  return c.json({ received: true });
});

// Invoice (hosted checkout) callbacks are top-level snake_case JSON, not wrapped in "data".
const invoiceWebhookInput = z.object({
  id: z.string(),
  external_id: z.string(),
  status: z.string(),
  amount: z.number(),
  currency: z.string().default("IDR"),
});

// Configured separately in the Xendit dashboard (Invoices → paid/expired webhook), same callback token.
paymentRoutes.post("/webhooks/xendit/invoice", async (c) => {
  if (!webhookToken) return c.json({ error: "Webhook not configured" }, 503);
  const token = c.req.header("x-callback-token");
  if (!token || !sameSecret(token, webhookToken)) return c.json({ error: "Unauthorized" }, 401);

  const parsed = invoiceWebhookInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ received: true });
  const data = parsed.data;

  const outcome =
    data.status === "PAID" || data.status === "SETTLED" ? "settled" : data.status === "EXPIRED" ? "expired" : null;
  if (!outcome) return c.json({ received: true });

  await applyGatewayResult({
    providerRef: data.id,
    paymentId: data.external_id,
    outcome,
    amount: data.amount,
    currency: data.currency,
  });
  return c.json({ received: true });
});

// Shared by the payment-request and invoice webhooks: settle or close one pending Xendit payment,
// mark its order paid, and notify the outlet. Safe to call again for a repeated delivery.
async function applyGatewayResult(result: {
  providerRef: string | null;
  paymentId: string | null;
  outcome: "settled" | "failed" | "expired";
  amount: number;
  currency: string;
}) {
  // Our own payment id (reference_id / external_id) first; Xendit's id only as a fallback.
  const ourId = idParam.safeParse(result.paymentId);
  const match = ourId.success
    ? eq(payments.id, ourId.data)
    : result.providerRef
      ? eq(payments.providerRef, result.providerRef)
      : null;
  if (!match) return;

  const paid = await db.transaction(async (tx) => {
    const [payment] = await tx
      .select({ id: payments.id, orderId: payments.orderId, status: payments.status, amount: payments.amount, method: payments.method })
      .from(payments)
      .where(and(match, eq(payments.provider, "xendit")))
      .for("update");
    // Unknown, or already handled by an earlier delivery of the same webhook.
    if (!payment || payment.status !== "pending") return null;

    if (result.outcome !== "settled") {
      await tx.update(payments).set({ status: result.outcome }).where(eq(payments.id, payment.id));
      return null;
    }
    if (result.amount !== payment.amount || result.currency !== "IDR") {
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
}
