import { db } from "@pos/db";
import * as schema from "@pos/db/schema";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";

const appOrigin = process.env.APP_ORIGIN;
if (!appOrigin) {
  throw new Error("APP_ORIGIN is not set");
}
if (!process.env.BETTER_AUTH_SECRET) {
  throw new Error("BETTER_AUTH_SECRET is not set");
}

const cookieDomain = process.env.COOKIE_DOMAIN;

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  basePath: "/api/auth",
  database: drizzleAdapter(db, {
    provider: "pg",
    schema,
    usePlural: true,
    transaction: true,
  }),
  trustedOrigins: [appOrigin],
  emailAndPassword: {
    enabled: true,
    // POS accounts are created by an owner/admin, never by public sign-up.
    disableSignUp: true,
    minPasswordLength: 8,
  },
  user: {
    additionalFields: {
      role: {
        type: ["owner", "admin", "cashier", "kitchen"],
        required: false,
        defaultValue: "cashier",
        input: false,
      },
      outletId: {
        type: "string",
        required: true,
        input: false,
      },
      active: {
        type: "boolean",
        required: false,
        defaultValue: true,
        input: false,
      },
    },
  },
  session: {
    expiresIn: 60 * 60 * 12,
  },
  advanced: {
    database: { generateId: "uuid" },
    crossSubDomainCookies: {
      enabled: Boolean(cookieDomain),
      domain: cookieDomain,
    },
  },
});

export type AuthSession = typeof auth.$Infer.Session;
