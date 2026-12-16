import { and, asc, categories, db, diningTables, eq, outlets, products } from "@pos/db";
import { Files } from "files-sdk";
import { neon } from "files-sdk/neon";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../auth";
import { clientIp, rateLimit } from "../rate-limit";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_URL_TTL_SECONDS = 12 * 60 * 60;

export const files = new Files({ adapter: neon({ bucket: "uploads" }) });

// The outlet account customers transfer to manually. All three fields are set together, or all cleared.
const bankInput = z
  .object({
    bankName: z.string().trim().min(2).max(40).nullable(),
    bankAccountNumber: z
      .string()
      .trim()
      .regex(/^[0-9]{5,20}$/)
      .nullable(),
    bankAccountHolder: z.string().trim().min(2).max(80).nullable(),
  })
  .refine(
    (v) =>
      [v.bankName, v.bankAccountNumber, v.bankAccountHolder].every((field) => field === null) ||
      [v.bankName, v.bankAccountNumber, v.bankAccountHolder].every((field) => field !== null),
    { message: "Fill in all bank fields, or clear all of them", path: ["bankName"] },
  );

const categoryInput = z.object({
  name: z.string().trim().min(1).max(80),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  needsKitchen: z.boolean().optional(),
});

const productInput = z.object({
  name: z.string().trim().min(1).max(120),
  categoryId: z.uuid().nullable().optional(),
  sku: z.string().trim().min(1).max(64).nullable().optional(),
  barcode: z.string().trim().min(1).max(64).nullable().optional(),
  price: z.number().int().min(0).max(1_000_000_000),
  trackStock: z.boolean().optional(),
  stock: z.number().int().min(0).max(1_000_000).optional(),
  active: z.boolean().optional(),
});

const idParam = z.uuid();

async function withImageUrl<T extends { imageKey: string | null }>(row: T) {
  const { imageKey, ...rest } = row;
  return {
    ...rest,
    imageUrl: imageKey ? await files.url(imageKey, { expiresIn: IMAGE_URL_TTL_SECONDS }) : null,
  };
}

// Trust file bytes, not the client-supplied MIME type. SVG is deliberately not allowed (can carry scripts).
export function detectImageType(bytes: Uint8Array): { ext: string; mime: string } | null {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= 8 && png.every((byte, i) => bytes[i] === byte)) {
    return { ext: "png", mime: "image/png" };
  }
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") {
    return { ext: "webp", mime: "image/webp" };
  }
  return null;
}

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

type Publish = (outletId: string, event: { type: string; [key: string]: unknown }) => void;

let publish: Publish = () => {};

export function setCatalogPublisher(fn: Publish) {
  publish = fn;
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
  publish(outletId, { type: "category.updated", categoryId: row.id });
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
  publish(outletId, { type: "category.updated", categoryId: row.id });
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
  return c.json(await Promise.all(rows.map(withImageUrl)));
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
    publish(outletId, { type: "product.updated", productId: row.id });
    return c.json(await withImageUrl(row), 201);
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
    publish(outletId, { type: "product.updated", productId: row.id });
    return c.json(await withImageUrl(row));
  } catch (err) {
    if (isUniqueViolation(err)) return c.json({ error: "SKU or barcode already used" }, 409);
    throw err;
  }
});

async function findProductImageKey(productId: string, outletId: string) {
  const [row] = await db
    .select({ id: products.id, imageKey: products.imageKey })
    .from(products)
    .where(and(eq(products.id, productId), eq(products.outletId, outletId)))
    .limit(1);
  return row ?? null;
}

catalog.post(
  "/products/:id/image",
  managers,
  // multipart overhead on top of the 5 MB file
  bodyLimit({
    maxSize: MAX_IMAGE_BYTES + 64 * 1024,
    onError: (c) => c.json({ error: "Image too large (max 5 MB)" }, 413),
  }),
  async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Not found" }, 404);

    const { outletId } = c.get("user");
    const product = await findProductImageKey(id.data, outletId);
    if (!product) return c.json({ error: "Not found" }, 404);

    const body = await c.req.parseBody().catch(() => null);
    const file = body?.["file"];
    if (!(file instanceof File) || file.size === 0) {
      return c.json({ error: "Field 'file' with an image is required" }, 400);
    }
    if (file.size > MAX_IMAGE_BYTES) return c.json({ error: "Image too large (max 5 MB)" }, 413);

    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = detectImageType(bytes);
    if (!type) return c.json({ error: "Only JPEG, PNG or WebP images are allowed" }, 415);

    const key = `products/${outletId}/${product.id}/${crypto.randomUUID()}.${type.ext}`;
    await files.upload(key, bytes, { contentType: type.mime });

    const [row] = await db
      .update(products)
      .set({ imageKey: key })
      .where(and(eq(products.id, product.id), eq(products.outletId, outletId)))
      .returning();

    if (product.imageKey) {
      await files.delete(product.imageKey).catch((err: unknown) => {
        console.error("failed to delete old product image", err);
      });
    }

    publish(outletId, { type: "product.updated", productId: row.id });
    return c.json(await withImageUrl(row));
  },
);

catalog.delete("/products/:id/image", managers, async (c) => {
  const id = idParam.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Not found" }, 404);

  const { outletId } = c.get("user");
  const product = await findProductImageKey(id.data, outletId);
  if (!product) return c.json({ error: "Not found" }, 404);

  const [row] = await db
    .update(products)
    .set({ imageKey: null })
    .where(and(eq(products.id, product.id), eq(products.outletId, outletId)))
    .returning();

  if (product.imageKey) {
    await files.delete(product.imageKey).catch((err: unknown) => {
      console.error("failed to delete product image", err);
    });
  }

  publish(outletId, { type: "product.updated", productId: row.id });
  return c.json(await withImageUrl(row));
});

const bankColumns = {
  bankName: outlets.bankName,
  bankAccountNumber: outlets.bankAccountNumber,
  bankAccountHolder: outlets.bankAccountHolder,
};

catalog.get("/outlet/bank", managers, async (c) => {
  const { outletId } = c.get("user");
  const [row] = await db.select(bankColumns).from(outlets).where(eq(outlets.id, outletId)).limit(1);
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(row);
});

catalog.patch("/outlet/bank", managers, async (c) => {
  const parsed = bankInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);

  const { outletId } = c.get("user");
  const [row] = await db
    .update(outlets)
    .set(parsed.data)
    .where(eq(outlets.id, outletId))
    .returning(bankColumns);
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(row);
});

// Rates in basis points (1100 = 11%). Only new orders use the new rates; past orders keep their totals.
const outletSettingsInput = z.object({
  name: z.string().trim().min(1).max(80),
  taxRateBps: z.number().int().min(0).max(5000),
  serviceChargeBps: z.number().int().min(0).max(5000),
});

const settingsColumns = {
  name: outlets.name,
  taxRateBps: outlets.taxRateBps,
  serviceChargeBps: outlets.serviceChargeBps,
};

catalog.get("/outlet/settings", managers, async (c) => {
  const { outletId } = c.get("user");
  const [row] = await db.select(settingsColumns).from(outlets).where(eq(outlets.id, outletId)).limit(1);
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(row);
});

catalog.patch("/outlet/settings", requireAuth("owner"), async (c) => {
  const parsed = outletSettingsInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);

  const { outletId } = c.get("user");
  const [row] = await db
    .update(outlets)
    .set(parsed.data)
    .where(eq(outlets.id, outletId))
    .returning(settingsColumns);
  if (!row) return c.json({ error: "Not found" }, 404);
  publish(outletId, { type: "outlet.updated" });
  return c.json(row);
});

const qrTokenParam = z.string().regex(/^[A-Za-z0-9_-]{24}$/);

// Public, no login: the menu a customer sees after scanning a table QR.
// Unknown and inactive tables get the same 404; stock counts, SKUs and outlet IDs are never exposed.
catalog.get(
  "/public/menu/:token",
  // customers in one venue often share a Wi-Fi IP, so the limit is generous
  rateLimit({ windowMs: 60_000, max: 120, key: clientIp }),
  async (c) => {
    const token = qrTokenParam.safeParse(c.req.param("token"));
    if (!token.success) return c.json({ error: "Table not found" }, 404);

    const [table] = await db
      .select({
        name: diningTables.name,
        outletId: diningTables.outletId,
        outletName: outlets.name,
        taxRateBps: outlets.taxRateBps,
        serviceChargeBps: outlets.serviceChargeBps,
        payFirst: outlets.payFirst,
        ...bankColumns,
      })
      .from(diningTables)
      .innerJoin(outlets, eq(outlets.id, diningTables.outletId))
      .where(and(eq(diningTables.qrToken, token.data), eq(diningTables.active, true)))
      .limit(1);
    if (!table) return c.json({ error: "Table not found" }, 404);

    const [categoryRows, productRows] = await Promise.all([
      db
        .select({ id: categories.id, name: categories.name })
        .from(categories)
        .where(eq(categories.outletId, table.outletId))
        .orderBy(asc(categories.sortOrder), asc(categories.name)),
      db
        .select({
          id: products.id,
          name: products.name,
          categoryId: products.categoryId,
          price: products.price,
          trackStock: products.trackStock,
          stock: products.stock,
          imageKey: products.imageKey,
        })
        .from(products)
        .where(and(eq(products.outletId, table.outletId), eq(products.active, true)))
        .orderBy(asc(products.name)),
    ]);

    const menu = await Promise.all(
      productRows.map(async ({ trackStock, stock, ...row }) => ({
        ...(await withImageUrl(row)),
        soldOut: trackStock && stock <= 0,
      })),
    );

    return c.json({
      outlet: {
        name: table.outletName,
        taxRateBps: table.taxRateBps,
        serviceChargeBps: table.serviceChargeBps,
        payFirst: table.payFirst,
      },
      // Shown to customers on purpose: it's where they send a manual transfer. null hides that option.
      bankTransfer:
        table.bankName && table.bankAccountNumber && table.bankAccountHolder
          ? {
              bankName: table.bankName,
              accountNumber: table.bankAccountNumber,
              accountHolder: table.bankAccountHolder,
            }
          : null,
      table: { name: table.name },
      categories: categoryRows.filter((category) => menu.some((p) => p.categoryId === category.id)),
      products: menu,
    });
  },
);
