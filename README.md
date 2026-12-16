# POS — Point of Sale for cafés and small restaurants

A cashier-focused point of sale system built as a portfolio project.

**Live demo:** https://pos.wisnuaditya.id (demo account available on request)

## Features

**Phase 1 — cashier POS (done)**

- Email/password login, roles `owner`, `admin`, `cashier`, `kitchen`; public sign-up disabled
- Product and category catalog with SKU/barcode, stock tracking, soft deactivation
- Product images (JPEG/PNG/WebP, max 5 MB) stored in object storage
- Cashier screen: product grid with category filter, cart, tax, cash payment with change, receipt dialog
- Realtime sync between cashier screens: stock, prices and catalog changes update without refresh

**Phase 2 — planned**

- Customer ordering from the table via QR code
- Cash (pay at cashier) or QRIS (payment gateway sandbox)
- Cashier order queue, kitchen display, live order status for customers
- Cashier shifts with cash drawer reconciliation, sales reports

## Architecture

```
pos.wisnuaditya.id      ──▶ Vercel   : Next.js (frontend only)
api.pos.wisnuaditya.id  ──▶ Railway  : Hono on Bun + WebSocket
                              ├─▶ Neon Postgres (Singapore)
                              └─▶ Neon Object Storage (bucket "uploads")
```

| Layer | Tech |
|---|---|
| Runtime / monorepo | Bun workspaces |
| Frontend | Next.js 16, React 19, Tailwind CSS 4, lucide-react |
| API | Hono, Bun native WebSocket (pub/sub per outlet) |
| Auth | Better Auth (cookie sessions) |
| Database | Neon Postgres, Drizzle ORM + drizzle-kit migrations |
| Storage | Neon Object Storage via Files SDK |
| Validation | zod |

```
apps/
  web/        Next.js app (login, /kasir, /kelola)
  api/        Hono API, auth, WebSocket, seed script
packages/
  db/         Drizzle schema, client, migrations
```

All business logic lives in the API. The frontend never talks to the database.

## Technical decisions

- **Prices are computed on the server.** Checkout only accepts `productId` and `qty`; subtotal, tax and total are recalculated from the database.
- **No overselling.** Checkout runs in one transaction, locks product rows (`SELECT ... FOR UPDATE`, in sorted order to avoid deadlocks), and the database enforces `CHECK (stock >= 0)`.
- **Money is stored as integer rupiah.** Tax and service charge are stored in basis points.
- **Order history is immutable.** Order items keep a snapshot of product name and price, so editing a product never changes past receipts.
- **Tenant isolation.** `outletId` always comes from the session, never from the request body. Every update is scoped by `id AND outlet_id`.
- **WebSocket security.** The upgrade checks the `Origin` header (prevents cross-site WebSocket hijacking) and the session; each client only joins its own outlet channel.
- **Safe image uploads.** File type is detected from magic bytes, not the file name (SVG is rejected), size is limited to 5 MB, and the bucket is private with short-lived presigned URLs.
- **Cookies across subdomains.** Web and API share the parent domain `pos.wisnuaditya.id`, so the session cookie is `HttpOnly`, `Secure`, `SameSite=Lax`.
- **Why Railway for the API.** Serverless functions cannot hold long-lived WebSocket connections, so the API runs as a long-lived Bun process.

## Running locally

Requirements: Bun 1.4+, a Neon project (or any Postgres 15+), `make`.

```bash
bun install
```

Create env files from the template in [`.env.example`](.env.example):

- `.env.local` (root): database URLs and object storage credentials
- `apps/api/.env`: auth secret, app origin, seed owner
- `apps/web/.env.local`: public API and WebSocket URLs

Then:

```bash
make db-migrate   # apply migrations (uses the direct, unpooled URL)
make db-seed      # create the demo outlet and owner account
make dev          # API on :3001, web on :3000
```

Other targets: `make help`, `make typecheck`, `make db-generate`, `make db-studio`, `make storage-smoke`, `make ports`, `make stop`.

## Deployment

1. **Database:** run `make db-migrate` against the production branch before deploying.
2. **API on Railway:** root directory `/`, start command `bun run --filter api start`, healthcheck `/health`, region Singapore. Set `DATABASE_URL` (pooled), `APP_ORIGIN`, `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `COOKIE_DOMAIN` and the `AWS_*` storage variables.
3. **Web on Vercel:** root directory `apps/web`. Set `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WS_URL` only.
4. **DNS:** CNAME `pos` to Vercel and `api.pos` to Railway.

Secrets live only in the API environment. `NEXT_PUBLIC_*` variables are bundled into browser JavaScript and must never contain secrets.
