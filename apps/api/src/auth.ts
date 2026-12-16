import { db } from "@pos/db";
import * as schema from "@pos/db/schema";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { MiddlewareHandler } from "hono";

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

export type Role = "owner" | "admin" | "cashier" | "kitchen";

export type AppEnv = {
  Variables: {
    user: AuthSession["user"];
    session: AuthSession["session"];
  };
};

export function requireAuth(...roles: Role[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const result = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!result) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (!result.user.active) {
      return c.json({ error: "Account disabled" }, 403);
    }
    if (roles.length > 0 && !roles.includes(result.user.role as Role)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    c.set("user", result.user);
    c.set("session", result.session);
    await next();
  };
}
