import { and, asc, db, eq, users } from "@pos/db";
import { Hono } from "hono";
import { z } from "zod";
import { auth, requireAuth, type AppEnv } from "../auth";

// Owners are created by the seed script only; staff accounts get one of these roles.
const staffRole = z.enum(["admin", "cashier", "kitchen"]);
// Same bounds as Better Auth's own sign-in/change-password (minPasswordLength 8, default max 128).
const password = z.string().min(8).max(128);

const createInput = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().toLowerCase().pipe(z.email()),
  role: staffRole,
  password,
});

const updateInput = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    role: staffRole.optional(),
    active: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });

const resetInput = z.object({ password });

const idParam = z.uuid();

function invalid(error: z.ZodError) {
  return { error: "Invalid input", fields: z.flattenError(error).fieldErrors };
}

const userColumns = {
  id: users.id,
  name: users.name,
  email: users.email,
  role: users.role,
  active: users.active,
  createdAt: users.createdAt,
};

// A staff account in the caller's outlet, never the caller and never an owner.
async function findStaff(outletId: string, callerId: string, id: string) {
  const [row] = await db
    .select(userColumns)
    .from(users)
    .where(and(eq(users.id, id), eq(users.outletId, outletId)));
  if (!row) return { error: "Not found", status: 404 as const };
  if (row.id === callerId) return { error: "Use your own settings to change your account", status: 409 as const };
  if (row.role === "owner") return { error: "Owner accounts cannot be changed here", status: 409 as const };
  return { row };
}

export const userRoutes = new Hono<AppEnv>();

userRoutes.get("/users", requireAuth("owner", "admin"), async (c) => {
  const { outletId } = c.get("user");
  const rows = await db.select(userColumns).from(users).where(eq(users.outletId, outletId)).orderBy(asc(users.name));
  return c.json(rows);
});

userRoutes.post("/users", requireAuth("owner"), async (c) => {
  const parsed = createInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);
  const { name, email, role, password: initialPassword } = parsed.data;
  const { outletId } = c.get("user");

  // Emails are unique across all outlets (login is by email).
  const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (taken) return c.json({ error: "Email already used" }, 409);

  const ctx = await auth.$context;
  const created = await ctx.internalAdapter.createUser({ email, name, role, outletId }, { method: "admin" });
  await ctx.internalAdapter.linkAccount({
    userId: created.id,
    providerId: "credential",
    accountId: created.id,
    password: await ctx.password.hash(initialPassword),
  });

  const [row] = await db.select(userColumns).from(users).where(eq(users.id, created.id));
  return c.json(row, 201);
});

userRoutes.patch("/users/:id", requireAuth("owner"), async (c) => {
  const id = idParam.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Not found" }, 404);
  const parsed = updateInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);

  const caller = c.get("user");
  const found = await findStaff(caller.outletId, caller.id, id.data);
  if ("error" in found) return c.json({ error: found.error }, found.status);

  const [row] = await db
    .update(users)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(and(eq(users.id, id.data), eq(users.outletId, caller.outletId)))
    .returning(userColumns);

  // Deactivated or moved to another role: sign them out everywhere so the change applies now.
  if (parsed.data.active === false || (parsed.data.role && parsed.data.role !== found.row.role)) {
    const ctx = await auth.$context;
    await ctx.internalAdapter.deleteUserSessions(id.data);
  }
  return c.json(row);
});

// The owner sets a temporary password, e.g. when an employee forgot theirs; all their sessions end.
userRoutes.post("/users/:id/reset-password", requireAuth("owner"), async (c) => {
  const id = idParam.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Not found" }, 404);
  const parsed = resetInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid(parsed.error), 400);

  const caller = c.get("user");
  const found = await findStaff(caller.outletId, caller.id, id.data);
  if ("error" in found) return c.json({ error: found.error }, found.status);

  const ctx = await auth.$context;
  const hash = await ctx.password.hash(parsed.data.password);
  const credential = await ctx.internalAdapter.findCredentialAccount(id.data);
  if (credential) {
    await ctx.internalAdapter.updatePassword(id.data, hash);
  } else {
    await ctx.internalAdapter.linkAccount({
      userId: id.data,
      providerId: "credential",
      accountId: id.data,
      password: hash,
    });
  }
  await ctx.internalAdapter.deleteUserSessions(id.data);
  return c.json({ ok: true });
});
