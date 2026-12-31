import { createTransport } from "nodemailer";

export type Mail = { to: string; subject: string; text: string; html: string };

const { SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM, MAIL_RELAY_URL, PROXY_SECRET } = process.env;
const SEND_TIMEOUT_MS = 20_000;

if (MAIL_RELAY_URL && !PROXY_SECRET) throw new Error("MAIL_RELAY_URL needs PROXY_SECRET");

const smtpPort = Number(process.env.SMTP_PORT ?? 465);
const mailer =
  !MAIL_RELAY_URL && SMTP_HOST && SMTP_USER && SMTP_PASS
    ? createTransport({
        host: SMTP_HOST,
        port: smtpPort,
        // 465 is implicit TLS; 587 upgrades with STARTTLS.
        secure: smtpPort === 465,
        auth: { user: SMTP_USER, pass: SMTP_PASS },
      })
    : null;

/** Email is optional: without it, reset requests are accepted but nothing goes out. */
export const mailEnabled = Boolean(MAIL_RELAY_URL || mailer);

/**
 * Sends through the web app on Vercel when MAIL_RELAY_URL is set, because Railway blocks SMTP
 * below its Pro plan. Otherwise straight over SMTP, as on localhost.
 */
export async function sendMail(mail: Mail) {
  if (!MAIL_RELAY_URL) {
    await mailer?.sendMail({ from: SMTP_FROM || SMTP_USER, ...mail });
    return;
  }
  const res = await fetch(MAIL_RELAY_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-proxy-secret": PROXY_SECRET! },
    body: JSON.stringify(mail),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (res.status !== 204) throw new Error(`mail relay: status ${res.status} ${(await res.text()).slice(0, 200)}`);
}
