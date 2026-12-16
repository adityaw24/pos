import { and, db, eq, orders, payments, shifts, users } from "@pos/db";
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../auth";

// shifts money columns are Postgres integer (max ~2.1B).
const MAX_CASH = 2_000_000_000;

const openInput = z.object({
  openingCash: z.number().int().min(0).max(MAX_CASH),
});

const closeInput = z.object({
  closingCash: z.number().int().min(0).max(MAX_CASH),
});

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Cash that should be in the drawer from this shift's sales: settled cash payments only.
// payments.amount is the order total, i.e. cash received minus change.
async function shiftSales(tx: Tx | typeof db, shiftId: string) {
  const rows = await tx
    .select({ orderId: payments.orderId, amount: payments.amount })
    .from(payments)
    .innerJoin(orders, eq(payments.orderId, orders.id))
    .where(
      and(eq(orders.shiftId, shiftId), eq(payments.method, "cash"), eq(payments.status, "settled")),
    );
  return {
    orderCount: new Set(rows.map((row) => row.orderId)).size,
    cashSales: rows.reduce((sum, row) => sum + row.amount, 0),
  };
}

function invalid(error: z.ZodError) {
  return { error: "Invalid input", fields: z.flattenError(error).fieldErrors };
}

const cashierRoles = requireAuth("owner", "admin", "cashier");

export const shiftRoutes = new Hono<AppEnv>();

shiftRoutes.get("/shifts/current", cashierRoles, async (c) => {
  const user = c.get("user");
  const [shift] = await db
    .select()
    .from(shifts)
    .where(
      and(eq(shifts.cashierId, user.id), eq(shifts.outletId, user.outletId), eq(shifts.status, "open")),
    );
  if (!shift) return c.json({ shift: null });

  const sales = await shiftSales(db, shift.id);
  return c.json({
    shift,
    summary: { ...sales, expectedCash: shift.openingCash + sales.cashSales },
  });
});

shiftRoutes.post("/shifts/open", cashierRoles, async (c) => {
  const parsed = openInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);

  const user = c.get("user");
  const shift = await db.transaction(async (tx) => {
    // Lock the cashier row so two parallel "open" requests can't both create a shift.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for("update");

    const [existing] = await tx
      .select({ id: shifts.id })
      .from(shifts)
      .where(and(eq(shifts.cashierId, user.id), eq(shifts.status, "open")));
    if (existing) return null;

    const [created] = await tx
      .insert(shifts)
      .values({
        outletId: user.outletId,
        cashierId: user.id,
        openingCash: parsed.data.openingCash,
      })
      .returning();
    return created;
  });

  if (!shift) return c.json({ error: "Shift already open" }, 409);
  return c.json({ shift, summary: { orderCount: 0, cashSales: 0, expectedCash: shift.openingCash } }, 201);
});

shiftRoutes.post("/shifts/close", cashierRoles, async (c) => {
  const parsed = closeInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);

  const user = c.get("user");
  const result = await db.transaction(async (tx) => {
    // Exclusive lock waits for in-flight checkouts holding a share lock on this shift.
    const [shift] = await tx
      .select()
      .from(shifts)
      .where(
        and(
          eq(shifts.cashierId, user.id),
          eq(shifts.outletId, user.outletId),
          eq(shifts.status, "open"),
        ),
      )
      .for("update");
    if (!shift) return null;

    const sales = await shiftSales(tx, shift.id);
    const expectedCash = shift.openingCash + sales.cashSales;
    const [closed] = await tx
      .update(shifts)
      .set({
        status: "closed",
        expectedCash,
        closingCash: parsed.data.closingCash,
        closedAt: new Date(),
      })
      .where(eq(shifts.id, shift.id))
      .returning();

    return {
      shift: closed,
      summary: {
        ...sales,
        expectedCash,
        difference: parsed.data.closingCash - expectedCash,
      },
    };
  });

  if (!result) return c.json({ error: "No open shift" }, 409);
  return c.json(result);
});
