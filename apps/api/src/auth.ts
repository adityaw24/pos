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
  const safeName = escapeHtml(name);
  const safeLink = escapeHtml(link);
  const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const html = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>Atur ulang password</title>
</head>
<body style="margin:0;padding:0;background:#f4f6f8;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#f4f6f8;">Link atur ulang password POS Kasir kamu, berlaku 1 jam.&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f6f8;">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
  <tr><td style="padding:0 4px 16px;font-family:${font};">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      <td style="width:36px;height:36px;background:#059669;border-radius:10px;text-align:center;vertical-align:middle;font-family:${font};font-size:18px;font-weight:700;color:#ffffff;">P</td>
      <td style="padding-left:10px;font-family:${font};font-size:16px;font-weight:700;color:#0f172a;">POS Kasir</td>
    </tr></table>
  </td></tr>
  <tr><td style="background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr><td style="height:6px;background:#059669;background-image:linear-gradient(90deg,#059669,#10b981,#34d399);font-size:0;line-height:0;">&nbsp;</td></tr>
      <tr><td style="padding:32px 32px 8px;font-family:${font};">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
          <td style="width:52px;height:52px;background:#d1fae5;border-radius:26px;text-align:center;vertical-align:middle;font-size:24px;line-height:52px;">&#128273;</td>
        </tr></table>
        <h1 style="margin:20px 0 8px;font-family:${font};font-size:22px;line-height:1.3;font-weight:700;color:#0f172a;">Atur ulang password</h1>
        <p style="margin:0 0 16px;font-family:${font};font-size:15px;line-height:1.6;color:#334155;">Halo <strong style="color:#0f172a;">${safeName}</strong>,</p>
        <p style="margin:0 0 24px;font-family:${font};font-size:15px;line-height:1.6;color:#334155;">Kami menerima permintaan untuk mengatur ulang password akun POS Kasir kamu. Klik tombol di bawah untuk membuat password baru.</p>
      </td></tr>
      <tr><td align="center" style="padding:0 32px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
          <td align="center" bgcolor="#059669" style="border-radius:12px;background:#059669;">
            <a href="${safeLink}" target="_blank" style="display:inline-block;padding:14px 32px;font-family:${font};font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px;">Buat password baru &rarr;</a>
          </td>
        </tr></table>
        <p style="margin:14px 0 0;font-family:${font};font-size:13px;color:#64748b;">&#9201;&#65039; Link berlaku <strong style="color:#0f172a;">1 jam</strong> dan hanya bisa dipakai sekali.</p>
      </td></tr>
      <tr><td style="padding:28px 32px 0;font-family:${font};">
        <p style="margin:0 0 8px;font-family:${font};font-size:13px;color:#64748b;">Tombol tidak bisa diklik? Salin link ini ke browser:</p>
        <div style="padding:12px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.5;color:#047857;word-break:break-all;"><a href="${safeLink}" target="_blank" style="color:#047857;text-decoration:none;">${safeLink}</a></div>
      </td></tr>
      <tr><td style="padding:24px 32px 32px;font-family:${font};">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
          <td style="padding:14px 16px;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;font-family:${font};font-size:13px;line-height:1.6;color:#92400e;">
            <strong>Bukan kamu yang meminta?</strong> Abaikan email ini. Password kamu tidak berubah, dan jangan teruskan link ini ke siapa pun.
          </td>
        </tr></table>
      </td></tr>
    </table>
  </td></tr>
  <tr><td align="center" style="padding:20px 16px 0;font-family:${font};font-size:12px;line-height:1.6;color:#94a3b8;">
    Email otomatis dari POS Kasir. Mohon tidak membalas email ini.
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  await mailer.sendMail({
    from: mailFrom,
    to,
    subject: "🔑 Atur ulang password POS Kasir",
    text: [
      `Halo ${name},`,
      "",
      "Kami menerima permintaan untuk mengatur ulang password akun POS Kasir kamu.",
      "Buka link berikut untuk membuat password baru:",
      "",
      link,
      "",
      "Link berlaku 1 jam dan hanya bisa dipakai sekali.",
      "",
      "Bukan kamu yang meminta? Abaikan email ini. Password kamu tidak berubah, dan jangan teruskan link ini ke siapa pun.",
      "",
      "— POS Kasir (email otomatis, mohon tidak membalas)",
    ].join("\n"),
    html,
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
