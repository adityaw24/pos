import { db, eq, pool, users } from "@pos/db";
import { auth } from "../auth";

// Creates a public demo cashier in the same outlet as the seeded owner.
const ownerEmail = process.env.SEED_OWNER_EMAIL?.trim().toLowerCase();
const demoEmail = process.env.DEMO_EMAIL?.trim().toLowerCase();
const demoPassword = process.env.DEMO_PASSWORD;
const demoName = process.env.DEMO_NAME ?? "Kasir Demo";

if (!ownerEmail || !demoEmail || !demoPassword) {
  throw new Error("SEED_OWNER_EMAIL, DEMO_EMAIL and DEMO_PASSWORD must be set");
}
if (demoPassword.length < 8) {
  throw new Error("DEMO_PASSWORD must be at least 8 characters");
}

const [owner] = await db
  .select({ outletId: users.outletId })
  .from(users)
  .where(eq(users.email, ownerEmail));
if (!owner) {
  throw new Error(`owner ${ownerEmail} not found, run make db-seed first`);
}

const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, demoEmail));
if (existing) {
  console.log(`demo cashier ${demoEmail} already exists, skipping`);
} else {
  const ctx = await auth.$context;
  const user = await ctx.internalAdapter.createUser(
    { email: demoEmail, name: demoName, role: "cashier", outletId: owner.outletId },
    { method: "admin" },
  );

  await ctx.internalAdapter.linkAccount({
    userId: user.id,
    providerId: "credential",
    accountId: user.id,
    password: await ctx.password.hash(demoPassword),
  });

  console.log(`created demo cashier ${demoEmail}`);
}

await pool.end();
