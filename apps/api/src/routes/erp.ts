import { db, eq, erpLinks } from "@pos/db";
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../auth";
import { addDays, checkKey, ERP_URL, ErpError, isSending, sendOutlet, today } from "../erp";
import { rateLimit } from "../rate-limit";

export { startErpJob } from "../erp";

// Long enough for a normal evening, short enough for the proxy in front; a longer run goes on in the background.
const WAIT_MS = 15_000;
const MAX_DAYS_BACK = 92;

const linkInput = z.object({
  key: z.string().trim().regex(/^rgk_[A-Za-z0-9_-]{20,100}$/),
  // First day to send. Left out when only the key changes.
  since: z.iso.date().optional(),
});

export const erpRoutes = new Hono<AppEnv>();

async function status(outletId: string) {
  if (!ERP_URL) return { available: false as const };
  const [link] = await db.select().from(erpLinks).where(eq(erpLinks.outletId, outletId));
  return {
    available: true as const,
    today: today(),
    link: link
      ? {
          keyHint: link.key.slice(-4),
          nextDay: addDays(link.sentThrough, 1),
          waiting: link.waiting,
          lastSentAt: link.lastSentAt,
          lastError: link.lastError,
          sending: isSending(outletId),
        }
      : null,
  };
}

erpRoutes.get("/erp", requireAuth("owner"), async (c) => c.json(await status(c.get("user").outletId)));

erpRoutes.use("/erp/*", rateLimit({ windowMs: 60_000, max: 10 }));

erpRoutes.post("/erp/link", requireAuth("owner"), async (c) => {
  if (!ERP_URL) return c.json({ error: "Not found" }, 404);
  const parsed = linkInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid input", fields: z.flattenError(parsed.error).fieldErrors }, 400);
  const { key, since } = parsed.data;
  if (since && (since > today() || since < addDays(today(), -MAX_DAYS_BACK))) {
    return c.json({ error: "Invalid input", fields: { since: ["Out of range"] } }, 400);
  }
  const { outletId } = c.get("user");
  try {
    await checkKey(key);
  } catch (err) {
    if (err instanceof ErpError) return c.json({ error: err.message }, 422);
    throw err;
  }
  const start = { sentThrough: addDays(since ?? today(), -1), waiting: false, lastSentAt: null };
  await db
    .insert(erpLinks)
    .values({ outletId, key, ...start })
    .onConflictDoUpdate({ target: erpLinks.outletId, set: { key, lastError: null, ...(since && start) } });
  void sendOutlet(outletId);
  return c.json(await status(outletId));
});

erpRoutes.post("/erp/send", requireAuth("owner"), async (c) => {
  const { outletId } = c.get("user");
  if (!ERP_URL) return c.json({ error: "Not found" }, 404);
  await Promise.race([sendOutlet(outletId), Bun.sleep(WAIT_MS)]);
  return c.json(await status(outletId));
});

erpRoutes.delete("/erp/link", requireAuth("owner"), async (c) => {
  const { outletId } = c.get("user");
  await db.delete(erpLinks).where(eq(erpLinks.outletId, outletId));
  return c.json(await status(outletId));
});
