import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";

type Bucket = { count: number; resetAt: number };

// Better Auth prefixes the cookie with __Secure- when served over HTTPS.
const SESSION_COOKIES = ["__Secure-better-auth.session_token", "better-auth.session_token"];

/**
 * Fixed-window limit per session cookie, kept in memory.
 * Fine for a single API instance; multiple instances would each keep their own counts.
 * Requests without a session share one bucket and are rejected by requireAuth anyway.
 */
export function rateLimit({ windowMs, max }: { windowMs: number; max: number }): MiddlewareHandler {
  const buckets = new Map<string, Bucket>();

  return async (c, next) => {
    const now = Date.now();
    const token = SESSION_COOKIES.map((name) => getCookie(c, name)).find(Boolean) ?? "anonymous";

    if (buckets.size > 10_000) {
      for (const [key, bucket] of buckets) {
        if (bucket.resetAt <= now) buckets.delete(key);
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
