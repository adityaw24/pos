import { createHash, timingSafeEqual } from "node:crypto";

// Vercel passes /api on from the web app's address and adds this secret, so its headers can be believed.
const secret = process.env.PROXY_SECRET ?? "";
const required = process.env.PROXY_REQUIRED === "true";
if (secret && secret.length < 32) throw new Error("PROXY_SECRET must have at least 32 characters");
if (required && !secret) throw new Error("PROXY_REQUIRED needs PROXY_SECRET");

/** Set by identify() on every request; whatever the client sent under this name is replaced. */
export const CLIENT_IP_HEADER = "x-client-ip";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Records the visitor's address on the request and reports whether it came through Vercel. */
export function identify(headers: Headers, socketAddress: string | undefined): boolean {
  const given = headers.get("x-proxy-secret");
  headers.delete("x-proxy-secret");
  const viaProxy = secret !== "" && given !== null && timingSafeEqual(digest(given), digest(secret));
  // Vercel overwrites its header. Railway appends the real address as the last X-Forwarded-For hop;
  // earlier hops come from the client and can be made up.
  const ip = viaProxy
    ? headers.get("x-vercel-forwarded-for")?.split(",")[0]
    : headers.get("x-forwarded-for")?.split(",").at(-1);
  headers.set(CLIENT_IP_HEADER, ip?.trim() || socketAddress || "unknown");
  return viaProxy;
}

// Vercel does not pass WebSockets on, so sockets connect here directly. Railway calls /health directly.
const DIRECT_PATHS = new Set(["/health", "/ws", "/ws/public"]);

/** With PROXY_REQUIRED, the API's own address only serves sockets and the health check. */
export function isClosed(pathname: string, viaProxy: boolean): boolean {
  return required && !viaProxy && !DIRECT_PATHS.has(pathname);
}
