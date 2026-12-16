import { and, asc, categories, db, eq, products } from "@pos/db";
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../auth";

const categoryInput = z.object({
  name: z.string().trim().min(1).max(80),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
});

const productInput = z.object({
  name: z.string().trim().min(1).max(120),
  categoryId: z.uuid().nullable().optional(),
  sku: z.string().trim().min(1).max(64).nullable().optional(),
  barcode: z.string().trim().min(1).max(64).nullable().optional(),
  price: z.number().int().min(0).max(1_000_000_000),
  trackStock: z.boolean().optional(),
  stock: z.number().int().min(0).max(1_000_000).optional(),
  // https only: this URL ends up in <img src>, so block javascript:/data: schemes.
  imageUrl: z.url({ protocol: /^https$/ }).max(2048).nullable().optional(),
  active: z.boolean().optional(),
});

const idParam = z.uuid();

function invalid(error: z.ZodError) {
  return { error: "Invalid input", fields: z.flattenError(error).fieldErrors };
}

function isUniqueViolation(err: unknown): boolean {
  const code = (e: unknown) =>
    typeof e === "object" && e !== null && "code" in e ? (e as { code: unknown }).code : undefined;
  return code(err) === "23505" || code((err as { cause?: unknown } | null)?.cause) === "23505";
}

async function categoryBelongsToOutlet(categoryId: string, outletId: string): Promise<boolean> {
  const rows = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.outletId, outletId)))
    .limit(1);
  return rows.length > 0;
}

export const catalog = new Hono<AppEnv>();

const staff = requireAuth();
const managers = requireAuth("owner", "admin");

catalog.get("/categories", staff, async (c) => {
  const { outletId } = c.get("user");
  const rows = await db
    .select()
    .from(categories)
    .where(eq(categories.outletId, outletId))
    .orderBy(asc(categories.sortOrder), asc(categories.name));
  return c.json(rows);
});

catalog.post("/categories", managers, async (c) => {
  const parsed = categoryInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);

  const { outletId } = c.get("user");
  const [row] = await db
    .insert(categories)
    .values({ ...parsed.data, outletId })
    .returning();
  return c.json(row, 201);
});

catalog.patch("/categories/:id", managers, async (c) => {
  const id = idParam.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Not found" }, 404);

  const parsed = categoryInput.partial().safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);
  if (Object.keys(parsed.data).length === 0) return c.json({ error: "Nothing to update" }, 400);

  const { outletId } = c.get("user");
  const [row] = await db
    .update(categories)
    .set(parsed.data)
    .where(and(eq(categories.id, id.data), eq(categories.outletId, outletId)))
    .returning();
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(row);
});

catalog.get("/products", staff, async (c) => {
  const user = c.get("user");
  const canSeeInactive = user.role === "owner" || user.role === "admin";
  const includeInactive = canSeeInactive && c.req.query("includeInactive") === "1";

  const categoryId = c.req.query("categoryId");
  const categoryFilter = categoryId ? idParam.safeParse(categoryId) : null;
  if (categoryFilter && !categoryFilter.success) return c.json({ error: "Invalid categoryId" }, 400);

  const rows = await db
    .select()
    .from(products)
    .where(
      and(
        eq(products.outletId, user.outletId),
        includeInactive ? undefined : eq(products.active, true),
        categoryFilter?.success ? eq(products.categoryId, categoryFilter.data) : undefined,
      ),
    )
    .orderBy(asc(products.name));
  return c.json(rows);
});

catalog.post("/products", managers, async (c) => {
  const parsed = productInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);

  const { outletId } = c.get("user");
  const { categoryId } = parsed.data;
  if (categoryId && !(await categoryBelongsToOutlet(categoryId, outletId))) {
    return c.json({ error: "Category not found" }, 400);
  }

  try {
    const [row] = await db
      .insert(products)
      .values({ ...parsed.data, outletId })
      .returning();
    return c.json(row, 201);
  } catch (err) {
    if (isUniqueViolation(err)) return c.json({ error: "SKU or barcode already used" }, 409);
    throw err;
  }
});

catalog.patch("/products/:id", managers, async (c) => {
  const id = idParam.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Not found" }, 404);

  const parsed = productInput.partial().safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);
  if (Object.keys(parsed.data).length === 0) return c.json({ error: "Nothing to update" }, 400);

  const { outletId } = c.get("user");
  const { categoryId } = parsed.data;
  if (categoryId && !(await categoryBelongsToOutlet(categoryId, outletId))) {
    return c.json({ error: "Category not found" }, 400);
  }

  try {
    const [row] = await db
      .update(products)
      .set(parsed.data)
      .where(and(eq(products.id, id.data), eq(products.outletId, outletId)))
      .returning();
    if (!row) return c.json({ error: "Not found" }, 404);
    return c.json(row);
  } catch (err) {
    if (isUniqueViolation(err)) return c.json({ error: "SKU or barcode already used" }, 409);
    throw err;
  }
});
