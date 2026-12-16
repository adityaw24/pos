import { db, eq, outlets, pool } from "@pos/db";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { auth, requireAuth, type AppEnv, type Role } from "./auth";
import { catalog, setCatalogPublisher } from "./routes/catalog";
import { createOrderRoutes } from "./routes/orders";
import { paymentRoutes, setPaymentPublisher } from "./routes/payments";
import { shiftRoutes } from "./routes/shifts";
import { tableRoutes } from "./routes/tables";
import { rateLimit } from "./rate-limit";

const appOrigin = process.env.APP_ORIGIN;
if (!appOrigin) {
  throw new Error("APP_ORIGIN is not set");
}

type SocketData = {
  userId: string;
  outletId: string;
  role: Role;
};

const app = new Hono<AppEnv>();

app.use(logger());
app.use(secureHeaders());
app.use(
  "/api/*",
  cors({
    origin: appOrigin,
    credentials: true,
    allowHeaders: ["Content-Type"],
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  }),
);

// The demo account's password is public: it may only sign in and out, never change credentials or other sessions.
const demoEmail = process.env.DEMO_EMAIL?.trim().toLowerCase();
const DEMO_ALLOWED_AUTH_PATHS = new Set([
  "/api/auth/sign-in/email",
  "/api/auth/sign-out",
  "/api/auth/get-session",
]);

app.use("/api/auth/*", async (c, next) => {
  if (!demoEmail || DEMO_ALLOWED_AUTH_PATHS.has(c.req.path)) return next();
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (session?.user.email.toLowerCase() === demoEmail) {
    return c.json({ error: "Demo account cannot use this action" }, 403);
  }
  return next();
});

app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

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

app.get("/api/me", requireAuth(), async (c) => {
  const user = c.get("user");
  const [outlet] = await db
    .select({
      name: outlets.name,
      taxRateBps: outlets.taxRateBps,
      serviceChargeBps: outlets.serviceChargeBps,
    })
    .from(outlets)
    .where(eq(outlets.id, user.outletId));
  return c.json({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    outletId: user.outletId,
    outlet: outlet ?? null,
  });
});

// Write endpoints a (shared) demo cashier can reach; keeps one session from flooding the DB.
app.post("/api/orders/checkout", rateLimit({ windowMs: 60_000, max: 20 }));
app.post("/api/shifts/*", rateLimit({ windowMs: 60_000, max: 10 }));

setCatalogPublisher(publishToOutlet);
setPaymentPublisher(publishToOutlet);
app.route("/api", catalog);
app.route("/api", createOrderRoutes(publishToOutlet));
app.route("/api", shiftRoutes);
app.route("/api", tableRoutes);
app.route("/api", paymentRoutes);

app.notFound((c) => c.json({ error: "Not found" }, 404));

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Internal server error" }, 500);
});

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3001),
  async fetch(req, server) {
    if (new URL(req.url).pathname === "/ws") {
      // Browsers send cookies on WebSocket upgrade; reject foreign origins to block cross-site WebSocket hijacking.
      if (req.headers.get("origin") !== appOrigin) {
        return new Response("Forbidden", { status: 403 });
      }
      const result = await auth.api.getSession({ headers: req.headers });
      if (!result || !result.user.active) {
        return new Response("Unauthorized", { status: 401 });
      }
      const upgraded = server.upgrade(req, {
        data: {
          userId: result.user.id,
          outletId: result.user.outletId,
          role: result.user.role as Role,
        },
      });
      return upgraded ? undefined : new Response("Upgrade failed", { status: 400 });
    }
    return app.fetch(req);
  },
  websocket: {
    data: {} as SocketData,
    open(ws) {
      ws.subscribe(`outlet:${ws.data.outletId}`);
      ws.send(JSON.stringify({ type: "connected" }));
    },
    message() {},
  },
});

export function publishToOutlet(outletId: string, event: { type: string; [key: string]: unknown }) {
  server.publish(`outlet:${outletId}`, JSON.stringify(event));
}

console.log(`api listening on ${server.url}`);

process.on("SIGTERM", async () => {
  server.stop();
  await pool.end();
  process.exit(0);
});
