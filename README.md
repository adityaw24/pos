# POS — Point of Sale for cafés and small restaurants

A cashier-focused point of sale system built as a portfolio project.

**Live demo:** https://pos.wisnuaditya.id — click **Coba akun demo** on the login page to sign in as a demo cashier.

The demo account is shared by all visitors and is locked down: cashier role only, and it cannot change its password, email or sessions.

## Features

**Phase 1 — cashier POS (done)**

- Email/password login, roles `owner`, `admin`, `cashier`, `kitchen`; public sign-up disabled
- Settings: the owner sets outlet name, tax and service charge (applied to new orders only) and manages staff accounts (create, change role, deactivate, set a temporary password)
- Every account can change its own password; "forgot password" sends a one-hour, single-use reset link by email (SMTP)
- One-click public demo cashier account
- Product catalog with SKU/barcode, stock tracking, soft deactivation; category management
- Product images (JPEG/PNG/WebP, max 5 MB) stored in object storage
- Cashier screen: product grid with category filter, low-stock badges, cart, tax, cash payment with change, receipt dialog
- ERP connection: the owner connects an outlet to Rangkap ERP with a key; every night the day's sales go to stock and the books there
- Cashier shifts: open with starting cash, close with counted cash; the server reports expected cash and the over/short difference
- Transaction history by day with revenue summary and order detail (items, payment, change)
- Realtime sync between screens: stock, prices and catalog changes update without refresh
- Light, dark and system theme without a flash on load

**Phase 2 — ordering from the table (done)**

- Table management with printable QR codes; regenerating a QR invalidates the old one, deactivating a table disables its menu
- Public mobile menu per table (no login): cart, customer name and note, sold-out badges
- Orders go to the kitchen immediately; payment runs in parallel and can happen at any time
- Payment methods:
  - cash at the cashier
  - QRIS and virtual account via Xendit (test mode), with a downloadable QR image
  - e-wallet / card via Xendit hosted checkout, opened in a new tab
  - manual bank transfer: the customer uploads proof, the cashier confirms or rejects it
- Cashier queue for unpaid table orders: take cash payment, confirm transfer proofs, cancel with reason (stock is returned)
- Kitchen display: preparing → ready → served, with paid/unpaid badges
- Live order status on the customer's phone (kitchen progress, paid, cancelled, rejected proof) and a digital receipt saved as PNG
- "My orders" list on the customer's phone, restored after a refresh
- Several phones can scan the same table QR: each device places and pays its own bill (split bill by default)
- Cashier (POS) orders also go to the kitchen display, already marked paid
- Per-category kitchen routing: orders with only "no kitchen" items (e.g. bottled drinks) skip cooking; cashier orders are served at once, table orders go straight to "ready to serve"

**Reports (done)**

- Sales report for owner/admin over any range up to 92 days: revenue, average order, tax and service
- Revenue per day and busy hours (WIB), payment method and order source breakdown, top 10 products
- "Needs refund" list for money received on cancelled orders or paid twice, and a warning for paid orders without a payment record

## Architecture

```
pos.wisnuaditya.id        ──▶ Vercel   : Next.js, passes /api on to Railway
<service>.up.railway.app  ──▶ Railway  : Hono on Bun; browsers connect here only for WebSockets
                              ├─▶ Neon Postgres (Singapore)
                              ├─▶ Neon Object Storage (bucket "uploads")
                              └─▶ Xendit (QRIS, VA, hosted checkout) ──webhook──▶ API
```

| Layer | Tech |
|---|---|
| Runtime / monorepo | Bun workspaces |
| Frontend | Next.js 16, React 19, Tailwind CSS 4, lucide-react |
| API | Hono, Bun native WebSocket (pub/sub per outlet and per customer order) |
| Payments | Xendit (`xendit-node`): Payment Request API and Invoice API |
| QR codes | qrcode.react (generated in the browser) |
| Auth | Better Auth (cookie sessions) |
| Database | Neon Postgres, Drizzle ORM + drizzle-kit migrations |
| Storage | Neon Object Storage via Files SDK |
| Validation | zod |

```
apps/
  web/        Next.js app (login, /kasir, /kelola, /riwayat, /laporan, /meja, /dapur, /pengaturan, /lupa-password, /reset-password, public menu /m/[token])
  api/        Hono API, auth, WebSocket, seed scripts
packages/
  db/         Drizzle schema, client, migrations
```

All business logic lives in the API. The frontend never talks to the database.

## Technical decisions

- **Prices are computed on the server.** Checkout only accepts `productId` and `qty`; subtotal, tax and total are recalculated from the database.
- **No overselling.** Checkout runs in one transaction, locks product rows (`SELECT ... FOR UPDATE`, in sorted order to avoid deadlocks), and the database enforces `CHECK (stock >= 0)`.
- **Money is stored as integer rupiah.** Tax and service charge are stored in basis points.
- **Shift cash is reconciled on the server.** Checkout takes a share lock on the cashier's open shift and stores `shift_id` on the order; closing takes an exclusive lock, so no sale can slip in while the drawer total is being computed.
- **Account changes end sessions.** Deactivating an employee, changing their role, an owner-set password, a password reset and a password change all revoke the affected sessions, so the change applies immediately on every device.
- **Password reset doesn't leak accounts.** The forgot-password form answers the same way for any email, the email is sent without awaiting it (no timing difference), requests are rate limited per IP, the demo and inactive accounts never get a reset email, and the reset page removes the token from the address bar.
- **Public demo without a public admin.** The demo account is a cashier (cannot edit the catalog or upload images), and an API middleware only lets it sign in, sign out and read its session.
- **Order history is immutable.** Order items keep a snapshot of product name and price, so editing a product never changes past receipts.
- **Tenant isolation.** `outletId` always comes from the session, never from the request body. Every update is scoped by `id AND outlet_id`.
- **WebSocket security.** Vercel does not pass WebSockets on, so they go straight to Railway, where the session cookie is not sent. The page first gets a ticket from `/api/ws-ticket`, valid once and for 30 seconds. The upgrade checks the `Origin` header (prevents cross-site WebSocket hijacking) and the ticket; each client only joins its own outlet channel.
- **Safe image uploads.** File type is detected from magic bytes, not the file name (SVG is rejected), size is limited to 5 MB, and the bucket is private with short-lived presigned URLs.
- **One address for the browser.** Web and API are both on `pos.wisnuaditya.id`, so the session cookie is first-party: `HttpOnly`, `Secure`, `SameSite=Lax`.
- **The API's own address is closed.** With `PROXY_REQUIRED=true` it only serves `/health` and WebSockets unless Vercel's secret is present. Otherwise anyone could skip Vercel and make up the visitor address the rate limits rely on.
- **Payments are only settled by verified webhooks.** The browser never marks an order paid. Webhooks must carry the Xendit callback token, the amount and currency must match the stored payment, and only `pending` payments can change, so retried webhooks are harmless. A late payment for a cancelled or already-paid order is recorded instead of changing the order, and shows up in the sales report's refund list.
- **Local times, WIB days.** Clock times are shown in the viewer's timezone, but "today", date filters and report buckets follow the outlet's day (WIB), the same as the API, so a report never changes with the device that opens it.
- **Kitchen and payment are independent.** `orders.status` tracks the kitchen (`preparing → ready → served`) and `orders.payment_status` tracks money, so food is never blocked by a slow payment. Stock is taken when the order is placed and returned if it is cancelled.
- **Public endpoints are narrow.** Table menus are reached by a random 24-character token, never a table id. Public responses leave out stock, SKU and barcode, and are rate limited per IP. A customer's order id is the key to its status, payments and live socket.
- **Customer WebSocket without login.** `/ws/public?order=<id>` checks the origin, only accepts table QR orders and caps connections per IP. It forwards only the event type and kitchen status; the phone then refetches from the public API.
- **Manual transfer proofs are private.** Proof images go to the private bucket and are shown to the cashier through 15-minute signed URLs. The UI reminds the cashier to check the bank statement before confirming, because a screenshot can be faked.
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

Optional demo cashier (needs `DEMO_EMAIL` and `DEMO_PASSWORD` in `apps/api/.env`):

```bash
cd apps/api && bun --env-file=../../.env.local --env-file=.env src/scripts/seed-demo.ts
```

Other targets: `make help`, `make typecheck`, `make db-generate`, `make db-studio`, `make storage-smoke`, `make ports`, `make stop`.

## Deployment

1. **Database:** run `make db-migrate` against the production branch before deploying.
2. **API on Railway:** root directory `/`, start command `bun run --filter api start`, healthcheck `/health`, region Singapore. Set `DATABASE_URL` (pooled), `APP_ORIGIN`, `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `COOKIE_DOMAIN`, `PROXY_SECRET` (`openssl rand -hex 32`), `PROXY_REQUIRED=true`, the `AWS_*` storage variables and, if the demo is enabled, `DEMO_EMAIL`. For online payments set `XENDIT_SECRET_KEY` and `XENDIT_WEBHOOK_TOKEN` together; without the secret key, online payment requests return `503` and customers are asked to pay at the cashier. For forgot-password emails set `MAIL_RELAY_URL=https://pos.wisnuaditya.id/internal/mail`: Railway blocks SMTP below its Pro plan, so the web app sends them. To let owners connect outlets to the ERP, set `ERP_URL=https://console-erp.wisnuaditya.id`; empty hides the feature. The API sends finished days at start and at 01:05 WIB, retries after a failure, and marks a day as sent only when the ERP has accepted it.
3. **Xendit webhooks:** in the Xendit dashboard, point Payment Request events to `https://pos.wisnuaditya.id/api/webhooks/xendit` and Invoice events to `https://pos.wisnuaditya.id/api/webhooks/xendit/invoice`. A request without the callback token must return `401`.
4. **Web on Vercel:** root directory `apps/web`. Set `API_ORIGIN` (the API's `https://….up.railway.app` address), `PROXY_SECRET` (the same value as on Railway), `NEXT_PUBLIC_API_URL=https://pos.wisnuaditya.id`, `NEXT_PUBLIC_WS_URL=wss://….up.railway.app/ws`, the `SMTP_*` variables of the sending mailbox and, optionally, `NEXT_PUBLIC_DEMO_EMAIL` / `NEXT_PUBLIC_DEMO_PASSWORD`. Set `DEMO_EMAIL` on the API first, so the demo account is locked before its password is published.
5. **DNS:** CNAME `pos` to Vercel.

**Switching** from a separate API domain without downtime: add the `railway.app` domain and `PROXY_SECRET` on Railway, set the Vercel variables and deploy, change the Xendit webhooks, and check that a webhook arrives. Only then set `PROXY_REQUIRED=true` and `BETTER_AUTH_URL=https://pos.wisnuaditya.id`, and remove the old API domain.

Secrets live only in the API environment. `NEXT_PUBLIC_*` variables are bundled into browser JavaScript and must never contain secrets.
