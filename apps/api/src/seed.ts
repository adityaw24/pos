import { db, outlets, pool } from "@pos/db";
import { auth } from "./auth";

const email = process.env.SEED_OWNER_EMAIL?.trim().toLowerCase();
const password = process.env.SEED_OWNER_PASSWORD;
const name = process.env.SEED_OWNER_NAME ?? "Owner";

if (!email || !password) {
  throw new Error("SEED_OWNER_EMAIL and SEED_OWNER_PASSWORD must be set");
}
if (password.length < 8) {
  throw new Error("SEED_OWNER_PASSWORD must be at least 8 characters");
}

const ctx = await auth.$context;

const existing = await ctx.internalAdapter.findUserByEmail(email);
if (existing) {
  console.log(`owner ${email} already exists, skipping`);
} else {
  const [outlet] = await db
    .insert(outlets)
    .values({ name: "Outlet Demo", invoicePrefix: "DEMO", taxRateBps: 1100 })
    .returning({ id: outlets.id });

  const user = await ctx.internalAdapter.createUser(
    { email, name, role: "owner", outletId: outlet.id },
    { method: "admin" },
  );

  await ctx.internalAdapter.linkAccount({
    userId: user.id,
    providerId: "credential",
    accountId: user.id,
    password: await ctx.password.hash(password),
  });

  console.log(`created outlet ${outlet.id} and owner ${email}`);
}

await pool.end();
