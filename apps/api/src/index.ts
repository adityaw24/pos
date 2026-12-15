import { pool } from "@pos/db";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";

const appOrigin = process.env.APP_ORIGIN;
if (!appOrigin) {
  throw new Error("APP_ORIGIN is not set");
}

const app = new Hono();

app.use(logger());
app.use(secureHeaders());
app.use("/api/*", cors({ origin: appOrigin, credentials: true }));

// Liveness only, no DB: used by Railway healthcheck and uptime monitors so they don't keep Neon awake.
app.get("/health", (c) => c.json({ status: "ok" }));

app.get("/health/db", async (c) => {
  try {
    const result = await pool.query("select count(*)::int as outlets from outlets");
    return c.json({ status: "ok", db: "ok", outlets: result.rows[0].outlets });
  } catch (err) {
    console.error("db health check failed", err);
    return c.json({ status: "error", db: "unreachable" }, 503);
  }
});

app.notFound((c) => c.json({ error: "Not found" }, 404));

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Internal server error" }, 500);
});

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3001),
  fetch: app.fetch,
});

console.log(`api listening on ${server.url}`);

process.on("SIGTERM", async () => {
  server.stop();
  await pool.end();
  process.exit(0);
});
