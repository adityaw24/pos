import { and, db, eq, orders, outlets, pool } from "@pos/db";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { auth, requireAuth, type AppEnv, type Role } from "./auth";
import { catalog, setCatalogPublisher } from "./routes/catalog";
import { createOrderRoutes } from "./routes/orders";
import { paymentRoutes, setPaymentPublisher } from "./routes/payments";
import { reportRoutes } from "./routes/reports";
import { erpRoutes, startErpJob } from "./routes/erp";
import { userRoutes } from "./routes/users";
import { shiftRoutes } from "./routes/shifts";
import { tableRoutes } from "./routes/tables";
import { CLIENT_IP_HEADER, identify, isClosed } from "./proxy";
import { clientIp, rateLimit } from "./rate-limit";
import { issueTicket, redeemTicket, type StaffSocket } from "./ws-tickets";

const appOrigin = process.env.APP_ORIGIN;
if (!appOrigin) {
  throw new Error("APP_ORIGIN is not set");
}

type SocketData =
  | ({ kind: "staff" } & StaffSocket)
  | { kind: "public"; orderId: string; ip: string };

// Customers on one cafe wifi share an IP, so the per-IP cap is generous; it only stops one client hoarding sockets.
const PUBLIC_WS_MAX_PER_IP = 50;
const PUBLIC_WS_ATTEMPTS_PER_MINUTE = 60;
const publicSocketsByIp = new Map<string, number>();
const publicAttempts = new Map<string, { count: number; resetAt: number }>();

// Events a customer may see for their own order. Only the type and kitchen status are forwarded, never totals or staff data.
const PUBLIC_ORDER_EVENTS = new Set(["order.paid", "order.status", "order.cancelled", "payment.rejected"]);

function tooManyPublicAttempts(ip: string): boolean {
  const now = Date.now();
  if (publicAttempts.size > 10_000) {
    for (const [key, entry] of publicAttempts) {
      if (entry.resetAt <= now) publicAttempts.delete(key);
    }
  }
  let entry = publicAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + 60_000 };
    publicAttempts.set(ip, entry);
  }
  entry.count += 1;
  return entry.count > PUBLIC_WS_ATTEMPTS_PER_MINUTE;
}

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

// Each request can send an email: cap per IP so the form can't be used to flood inboxes or the SMTP account.
app.post("/api/auth/request-password-reset", rateLimit({ windowMs: 15 * 60_000, max: 5, key: clientIp }));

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

app.post("/api/ws-ticket", rateLimit({ windowMs: 60_000, max: 30 }), requireAuth(), (c) => {
  const user = c.get("user");
  return c.json({ ticket: issueTicket({ userId: user.id, outletId: user.outletId, role: user.role as Role }) });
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
app.route("/api", reportRoutes);
app.route("/api", userRoutes);
app.route("/api", erpRoutes);

app.notFound((c) => c.json({ error: "Not found" }, 404));

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Internal server error" }, 500);
});

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3001),
  async fetch(req, server) {
    const url = new URL(req.url);
    const viaProxy = identify(req.headers, server.requestIP(req)?.address);
    if (isClosed(url.pathname, viaProxy)) {
      return new Response("Forbidden", { status: 403 });
    }
    if (url.pathname === "/ws/public") {
      // No cookies here, but only our menu page should open these sockets.
      if (req.headers.get("origin") !== appOrigin) {
        return new Response("Forbidden", { status: 403 });
      }
      const ip = req.headers.get(CLIENT_IP_HEADER) ?? "unknown";
      if (tooManyPublicAttempts(ip) || (publicSocketsByIp.get(ip) ?? 0) >= PUBLIC_WS_MAX_PER_IP) {
        return new Response("Too many requests", { status: 429 });
      }
      const orderId = z.uuid().safeParse(url.searchParams.get("order"));
      if (!orderId.success) {
        return new Response("Not found", { status: 404 });
      }
      // The order id is the customer's key, same as GET /api/public/orders/:id; staff POS orders are never exposed.
      const [order] = await db
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.id, orderId.data), eq(orders.source, "table_qr")));
      if (!order) {
        return new Response("Not found", { status: 404 });
      }
      const upgraded = server.upgrade(req, { data: { kind: "public", orderId: order.id, ip } });
      return upgraded ? undefined : new Response("Upgrade failed", { status: 400 });
    }
    if (url.pathname === "/ws") {
      // Reject foreign origins to block cross-site WebSocket hijacking, for clients that authenticate with the cookie.
      if (req.headers.get("origin") !== appOrigin) {
        return new Response("Forbidden", { status: 403 });
      }
      const ticket = url.searchParams.get("ticket");
      if (ticket !== null) {
        const staff = redeemTicket(ticket);
        if (!staff) return new Response("Unauthorized", { status: 401 });
        const upgraded = server.upgrade(req, { data: { kind: "staff", ...staff } });
        return upgraded ? undefined : new Response("Upgrade failed", { status: 400 });
      }
      // Pages opened before tickets existed still connect with their cookie.
      const result = await auth.api.getSession({ headers: req.headers });
      if (!result || !result.user.active) {
        return new Response("Unauthorized", { status: 401 });
      }
      const upgraded = server.upgrade(req, {
        data: {
          kind: "staff",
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
      if (ws.data.kind === "public") {
        publicSocketsByIp.set(ws.data.ip, (publicSocketsByIp.get(ws.data.ip) ?? 0) + 1);
        ws.subscribe(`order:${ws.data.orderId}`);
      } else {
        ws.subscribe(`outlet:${ws.data.outletId}`);
      }
      ws.send(JSON.stringify({ type: "connected" }));
    },
    message() {},
    close(ws) {
      if (ws.data.kind !== "public") return;
      const left = (publicSocketsByIp.get(ws.data.ip) ?? 1) - 1;
      if (left > 0) publicSocketsByIp.set(ws.data.ip, left);
      else publicSocketsByIp.delete(ws.data.ip);
    },
  },
});

export function publishToOutlet(outletId: string, event: { type: string; [key: string]: unknown }) {
  server.publish(`outlet:${outletId}`, JSON.stringify(event));
  if (PUBLIC_ORDER_EVENTS.has(event.type) && typeof event.orderId === "string") {
    const publicEvent: Record<string, unknown> = { type: event.type, orderId: event.orderId };
    if (event.type === "order.status") publicEvent.status = event.status;
    server.publish(`order:${event.orderId}`, JSON.stringify(publicEvent));
  }
}

console.log(`api listening on ${server.url}`);
startErpJob();

process.on("SIGTERM", async () => {
  server.stop();
  await pool.end();
  process.exit(0);
});
