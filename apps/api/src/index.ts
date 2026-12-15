import { pool } from "@pos/db";
import { Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { auth, type AuthSession } from "./auth";

const appOrigin = process.env.APP_ORIGIN;
if (!appOrigin) {
  throw new Error("APP_ORIGIN is not set");
}

type Role = "owner" | "admin" | "cashier" | "kitchen";

type AppEnv = {
  Variables: {
    user: AuthSession["user"];
    session: AuthSession["session"];
  };
};

type SocketData = {
  userId: string;
  outletId: string;
  role: Role;
};

function requireAuth(...roles: Role[]): MiddlewareHandler<AppEnv> {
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

app.get("/api/me", requireAuth(), (c) => {
  const user = c.get("user");
  return c.json({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    outletId: user.outletId,
  });
});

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
