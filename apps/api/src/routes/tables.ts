import { and, asc, db, diningTables, eq } from "@pos/db";
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../auth";

const tableInput = z.object({
  name: z.string().trim().min(1).max(40),
  active: z.boolean().optional(),
});

const idParam = z.uuid();

const managers = requireAuth("owner", "admin");

// 18 random bytes = 144 bits, encoded as 24 URL-safe characters for the QR link.
function newQrToken() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64url");
}

function isUniqueViolation(err: unknown) {
  const code = (err as { code?: string; cause?: { code?: string } })?.code ??
    (err as { cause?: { code?: string } })?.cause?.code;
  return code === "23505";
}

function invalid(error: z.ZodError) {
  return { error: "Invalid input", fields: z.flattenError(error).fieldErrors };
}

export const tableRoutes = new Hono<AppEnv>();

tableRoutes.get("/tables", managers, async (c) => {
  const { outletId } = c.get("user");
  const rows = await db
    .select()
    .from(diningTables)
    .where(eq(diningTables.outletId, outletId))
    .orderBy(asc(diningTables.name));
  return c.json(rows);
});

tableRoutes.post("/tables", managers, async (c) => {
  const parsed = tableInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);

  const { outletId } = c.get("user");
  try {
    const [row] = await db
      .insert(diningTables)
      .values({ ...parsed.data, outletId, qrToken: newQrToken() })
      .returning();
    return c.json(row, 201);
  } catch (err) {
    if (isUniqueViolation(err)) return c.json({ error: "Table name already exists" }, 409);
    throw err;
  }
});

tableRoutes.patch("/tables/:id", managers, async (c) => {
  const id = idParam.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Not found" }, 404);

  const parsed = tableInput.partial().safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);
  if (Object.keys(parsed.data).length === 0) return c.json({ error: "Nothing to update" }, 400);

  const { outletId } = c.get("user");
  try {
    const [row] = await db
      .update(diningTables)
      .set(parsed.data)
      .where(and(eq(diningTables.id, id.data), eq(diningTables.outletId, outletId)))
      .returning();
    if (!row) return c.json({ error: "Not found" }, 404);
    return c.json(row);
  } catch (err) {
    if (isUniqueViolation(err)) return c.json({ error: "Table name already exists" }, 409);
    throw err;
  }
});

// Invalidates the printed QR code, e.g. when a photo of it was shared outside the restaurant.
tableRoutes.post("/tables/:id/regenerate-qr", managers, async (c) => {
  const id = idParam.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Not found" }, 404);

  const { outletId } = c.get("user");
  const [row] = await db
    .update(diningTables)
    .set({ qrToken: newQrToken() })
    .where(and(eq(diningTables.id, id.data), eq(diningTables.outletId, outletId)))
    .returning();
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(row);
});
