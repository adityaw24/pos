import { db } from "@pos/db";
import * as schema from "@pos/db/schema";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { MiddlewareHandler } from "hono";
import { createTransport } from "nodemailer";

const appOrigin = process.env.APP_ORIGIN;
if (!appOrigin) {
  throw new Error("APP_ORIGIN is not set");
}
if (!process.env.BETTER_AUTH_SECRET) {
  throw new Error("BETTER_AUTH_SECRET is not set");
}

const cookieDomain = process.env.COOKIE_DOMAIN;
const demoEmail = process.env.DEMO_EMAIL?.trim().toLowerCase();

const RESET_TOKEN_TTL_SECONDS = 60 * 60;

// SMTP is optional: without it, reset requests are accepted but no email goes out (logged as a warning).
const smtpPort = Number(process.env.SMTP_PORT ?? 465);
const mailer =
  process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS
    ? createTransport({
        host: process.env.SMTP_HOST,
        port: smtpPort,
        // 465 is implicit TLS; 587 upgrades with STARTTLS.
        secure: smtpPort === 465,
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      })
    : null;
const mailFrom = process.env.SMTP_FROM ?? process.env.SMTP_USER;

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

async function sendResetEmail(to: string, name: string, link: string) {
  if (!mailer) {
    console.warn("password reset requested but SMTP is not configured");
    return;
  }
  await mailer.sendMail({
    from: mailFrom,
    to,
    subject: "Atur ulang password POS Kasir",
    text: [
      `Halo ${name},`,
      "",
      "Ada permintaan untuk mengatur ulang password akun POS Kasir kamu. Buka link ini dalam 1 jam:",
      link,
      "",
      "Kalau kamu tidak memintanya, abaikan email ini. Password kamu tidak berubah.",
    ].join("\n"),
    html: `<p>Halo ${escapeHtml(name)},</p>
<p>Ada permintaan untuk mengatur ulang password akun POS Kasir kamu. Link ini berlaku 1 jam.</p>
<p><a href="${escapeHtml(link)}">Atur ulang password</a></p>
<p>Kalau kamu tidak memintanya, abaikan email ini. Password kamu tidak berubah.</p>`,
  });
}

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
    resetPasswordTokenExpiresIn: RESET_TOKEN_TTL_SECONDS,
    revokeSessionsOnPasswordReset: true,
    // Better Auth replies the same way whether or not the email exists. Sending isn't awaited,
    // so response time doesn't reveal it either.
    sendResetPassword: async ({ user, token }) => {
      const email = user.email.toLowerCase();
      // The demo password is public and inactive accounts can't sign in anyway.
      if (email === demoEmail || (user as { active?: boolean }).active === false) return;
      // Our own page instead of Better Auth's redirect URL, so the token never passes through a redirect.
      const link = `${appOrigin}/reset-password?token=${encodeURIComponent(token)}`;
      void sendResetEmail(user.email, user.name, link).catch((err: unknown) => {
        console.error("password reset email failed", err instanceof Error ? err.message : err);
      });
    },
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
