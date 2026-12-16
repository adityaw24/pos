import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";

type Bucket = { count: number; resetAt: number };

// Better Auth prefixes the cookie with __Secure- when served over HTTPS.
const SESSION_COOKIES = ["__Secure-better-auth.session_token", "better-auth.session_token"];

function sessionKey(c: Context): string {
  return SESSION_COOKIES.map((name) => getCookie(c, name)).find(Boolean) ?? "anonymous";
}

// Railway's proxy adds the real client address as the last X-Forwarded-For hop;
// earlier hops come from the client and can be spoofed. Local dev has no proxy, so all share "unknown".
export function clientIp(c: Context): string {
  return c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";
}

/**
 * Fixed-window limit, kept in memory. Keyed by session cookie unless `key` is given.
 * Fine for a single API instance; multiple instances would each keep their own counts.
 * Requests without a session share one bucket and are rejected by requireAuth anyway.
 */
export function rateLimit({
  windowMs,
  max,
  key = sessionKey,
}: {
  windowMs: number;
  max: number;
  key?: (c: Context) => string;
}): MiddlewareHandler {
  const buckets = new Map<string, Bucket>();

  return async (c, next) => {
    const now = Date.now();
    const token = key(c);

    if (buckets.size > 10_000) {
      for (const [bucketKey, bucket] of buckets) {
        if (bucket.resetAt <= now) buckets.delete(bucketKey);
      }
    }

    let bucket = buckets.get(token);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(token, bucket);
    }
    bucket.count += 1;

    if (bucket.count > max) {
      c.header("Retry-After", String(Math.ceil((bucket.resetAt - now) / 1000)));
      return c.json({ error: "Too many requests" }, 429);
    }
    return next();
  };
}
