import { and, asc, db, eq, erpLinks, gte, lt, orderItems, orders, outlets, payments, products } from "@pos/db";

/** Fixed by the server, so nobody can point the API at another address. Without it the feature is off. */
export const ERP_URL = process.env.ERP_URL?.trim().replace(/\/+$/, "");

const DAY_MS = 24 * 60 * 60 * 1000;
const SEND_TIMEOUT_MS = 30_000;
// The ERP takes 60 requests a minute.
const PAUSE_MS = 1_100;

const wibDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" });
export const today = () => wibDate.format(new Date());
export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** A problem the owner can read, in their language. */
export class ErpError extends Error {}

type Reply = { status: number; code?: string; message?: string; posted?: boolean };

async function call(key: string, body: unknown): Promise<Reply> {
  let res: Response;
  let data: { error?: { code?: string; message?: string }; posted?: boolean } | null;
  try {
    res = await fetch(`${ERP_URL}/api/v1/pos/days`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      // Following a redirect could hand the key to another address.
      redirect: "error",
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    data = (await res.json().catch(() => null)) as typeof data;
  } catch {
    throw new ErpError("ERP tidak bisa dihubungi. Dicoba lagi nanti.");
  }
  // Whatever answered, it was not the ERP.
  if (!data) throw new ErpError("ERP sedang tidak bisa menerima data. Dicoba lagi nanti.");
  return { status: res.status, code: data.error?.code, message: data.error?.message, posted: data.posted };
}

/** Refuses a key that does not work. The ERP checks the key before the content, so an empty day is enough to ask. */
export async function checkKey(key: string) {
  const reply = await call(key, {});
  if (reply.status !== 400 && reply.status !== 422) {
    throw new ErpError(reply.message ?? "ERP menolak kunci ini.");
  }
}

/** What the outlet sold on one WIB day, counted like the sales report: by the time orders were paid. */
export async function salesOf(outletId: string, day: string) {
  const start = new Date(`${day}T00:00:00+07:00`);
  const paid = and(
    eq(orders.outletId, outletId),
    eq(orders.paymentStatus, "paid"),
    gte(orders.paidAt, start),
    lt(orders.paidAt, new Date(start.getTime() + DAY_MS)),
  );
  const [[outlet], sold, items, settled] = await Promise.all([
    db.select({ id: outlets.id, name: outlets.name }).from(outlets).where(eq(outlets.id, outletId)),
    db.select().from(orders).where(paid),
    db
      .select({
        productId: orderItems.productId,
        name: orderItems.productName,
        qty: orderItems.qty,
        lineTotal: orderItems.lineTotal,
        sku: products.sku,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .leftJoin(products, eq(orderItems.productId, products.id))
      .where(paid)
      .orderBy(asc(orders.paidAt), asc(orderItems.id)),
    db
      .select({ orderId: payments.orderId, method: payments.method })
      .from(payments)
      .innerJoin(orders, eq(payments.orderId, orders.id))
      .where(and(paid, eq(payments.status, "settled")))
      .orderBy(asc(payments.createdAt)),
  ]);

  // The first settled payment pays the order; a later one is money to give back.
  const methods = new Map<string, string>();
  for (const payment of settled) {
    if (!methods.has(payment.orderId)) methods.set(payment.orderId, payment.method);
  }
  const totals = { discount: 0, service_charge: 0, tax: 0, cash: 0, bank: 0, online: 0 };
  for (const order of sold) {
    totals.discount += order.discount;
    totals.service_charge += order.serviceCharge;
    totals.tax += order.tax;
    const method = methods.get(order.id);
    if (method === "cash") totals.cash += order.total;
    else if (method === "manual_transfer" || method === "card_manual") totals.bank += order.total;
    else totals.online += order.total;
  }

  const lines = new Map<string, { ref: string; sku: string; name: string; qty: number; amount: number }>();
  for (const item of items) {
    // Deleted products leave only the name on the receipt.
    const ref = item.productId ?? `nama:${item.name}`;
    const line = lines.get(ref) ?? { ref, sku: item.sku ?? "", name: item.name, qty: 0, amount: 0 };
    line.qty += item.qty;
    line.amount += item.lineTotal;
    line.name = item.name;
    lines.set(ref, line);
  }
  return {
    outlet,
    date: day,
    orders: sold.length,
    ...totals,
    // Always in the same order, so sending a day twice is recognised as the same day.
    lines: [...lines.values()].sort((a, b) => (a.ref < b.ref ? -1 : 1)),
  };
}

async function sendDays(outletId: string): Promise<boolean> {
  for (let first = true; ; first = false) {
    const [link] = await db.select().from(erpLinks).where(eq(erpLinks.outletId, outletId));
    if (!link) return true;
    const day = addDays(link.sentThrough, 1);
    if (day >= today()) {
      if (link.lastError) await db.update(erpLinks).set({ lastError: null }).where(eq(erpLinks.outletId, outletId));
      return true;
    }
    // Only for the key that was read: the outlet may have been connected anew meanwhile.
    const mine = and(eq(erpLinks.outletId, outletId), eq(erpLinks.key, link.key));
    try {
      const sales = await salesOf(outletId, day);
      let waiting = link.waiting;
      if (sales.orders > 0) {
        if (!first) await Bun.sleep(PAUSE_MS);
        const reply = await call(link.key, sales);
        // day_posted: it arrived before, and the ERP has it in its books.
        if (reply.status !== 200 && reply.code !== "day_posted") {
          throw new ErpError(reply.message ?? "ERP menolak penjualan ini.");
        }
        waiting = reply.posted === false;
      }
      await db
        .update(erpLinks)
        .set({ sentThrough: day, waiting, lastError: null, ...(sales.orders > 0 && { lastSentAt: new Date() }) })
        .where(and(mine, lt(erpLinks.sentThrough, day)));
    } catch (err) {
      if (!(err instanceof ErpError)) console.error("sending sales to the ERP failed", err);
      const lastError = err instanceof ErpError ? err.message : "Penjualan gagal disiapkan. Dicoba lagi nanti.";
      await db.update(erpLinks).set({ lastError }).where(mine);
      return false;
    }
  }
}

const running = new Map<string, Promise<boolean>>();

export const isSending = (outletId: string) => running.has(outletId);

/** Sends every finished day the ERP does not have, the oldest first. Returns false if it has to be tried again. */
export function sendOutlet(outletId: string): Promise<boolean> {
  let run = running.get(outletId);
  if (!run) {
    run = sendDays(outletId)
      .catch((err: unknown) => {
        console.error("sending sales to the ERP failed", err);
        return false;
      })
      .finally(() => running.delete(outletId));
    running.set(outletId, run);
  }
  return run;
}

async function sendAll(): Promise<boolean> {
  const links = await db.select({ outletId: erpLinks.outletId }).from(erpLinks);
  let ok = true;
  // One outlet at a time, for the limit of the ERP.
  for (const link of links) ok = (await sendOutlet(link.outletId)) && ok;
  return ok;
}

const RETRY_MINUTES = [5, 30, 120, 360];

/** Time until 01:05 WIB, when yesterday's payments have all come in. */
function untilNextRun(now = Date.now()) {
  const at = Date.parse(`${wibDate.format(now)}T01:05:00+07:00`);
  return (at > now ? at : at + DAY_MS) - now;
}

/** Runs at start and once a night, not every few minutes, so the database can sleep. */
export function startErpJob() {
  if (!ERP_URL) return;
  const run = async (attempt: number) => {
    const ok = await sendAll().catch((err: unknown) => {
      console.error("sending sales to the ERP failed", err);
      return false;
    });
    const retry = ok ? undefined : RETRY_MINUTES[attempt];
    const nightly = untilNextRun();
    if (retry !== undefined && retry * 60_000 < nightly) setTimeout(run, retry * 60_000, attempt + 1);
    else setTimeout(run, nightly, 0);
  };
  void run(0);
}
