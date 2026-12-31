import { createHash, timingSafeEqual } from "node:crypto";
import { createTransport } from "nodemailer";

const digest = (value: string) => createHash("sha256").update(value).digest();
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/**
 * Sends one email for the API, which runs on Railway where SMTP is blocked. Only the API knows
 * PROXY_SECRET. Outside /api on purpose: vercel.json passes everything under /api on to Railway.
 */
export async function POST(request: Request) {
  const { PROXY_SECRET, SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM, SMTP_PORT } = process.env;
  const given = request.headers.get("x-proxy-secret");
  if (!PROXY_SECRET || PROXY_SECRET.length < 32 || !given || !timingSafeEqual(digest(given), digest(PROXY_SECRET))) {
    return new Response("Forbidden", { status: 403 });
  }
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return new Response("The mailbox is not set", { status: 503 });

  const { to, subject, text, html } = (await request.json()) as Record<string, unknown>;
  if (!isText(to) || !isText(subject) || !isText(text) || !isText(html)) return new Response("Bad message", { status: 400 });

  const port = Number(SMTP_PORT || 465);
  try {
    await createTransport({
      host: SMTP_HOST,
      port,
      secure: port === 465,
      requireTLS: true,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
      connectionTimeout: 8_000,
      socketTimeout: 12_000,
      // An address object, so that a comma in the address cannot add recipients.
    }).sendMail({ from: SMTP_FROM || SMTP_USER, to: { name: "", address: to }, subject, text, html });
  } catch (err) {
    const { code, responseCode } = err as { code?: string; responseCode?: number };
    console.error("email not sent", code, responseCode);
    return new Response(`Not sent: ${code ?? "unknown"} ${responseCode ?? ""}`, { status: 502 });
  }
  return new Response(null, { status: 204 });
}
