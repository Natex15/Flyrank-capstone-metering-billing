# Usage Metering & Billing Engine

## Overview

Usage Metering & Billing Engine is a multi-tenant backend service for AI-powered SaaS applications. It tracks billable API calls and token consumption per tenant, prevents duplicate charges on retried requests through database-backed idempotency, enforces monthly `Free` and `Pro` quotas under concurrent load, computes exact usage costs in integer microdollars, and synchronizes subscription upgrades, payment restrictions, and cancellations through Stripe test mode.

## Features

- **Multi-tenant authentication & RBAC:** Verifies Supabase Auth JWTs (`supabase.auth.getClaims()`), resolves tenant ownership strictly from PostgreSQL `tenant_memberships`, rejects client-supplied `tenantId` parameters, and enforces `owner` vs. `member` permissions.
- **Exactly-once usage metering:** Enforces `(tenant_id, idempotency_key)` uniqueness in PostgreSQL, stores original successful responses in `response_body`, replays identical retries safely (even after quota exhaustion), and returns `409 Conflict` when a key is reused with different validated inputs.
- **Atomic quota enforcement:** Serializes concurrent requests per tenant with `SELECT ... FOR UPDATE`, enforces monthly API call and token quotas over UTC calendar months, returns `429 Too Many Requests` (with `Retry-After` when retryable after reset), and returns `402 Payment Required` when a subscription is `past_due` or `unpaid`.
- **Exact integer microdollar pricing:** Calculates monthly costs on demand from `usage_events` using pinned rates and `BigInt` intermediate arithmetic so cached input tokens receive their discounted rate and reasoning tokens are never double-billed.
- **Stripe Checkout & durable webhooks:** Creates tenant-locked, retry-safe Stripe test-mode Checkout sessions (`POST /checkout`), verifies raw-body Stripe webhook signatures (`POST /webhooks/stripe`), deduplicates events by `stripe_event_id`, and reconciles local subscriptions asynchronously via a background worker with retries, timeout recovery, optimistic concurrency (`sync_version`), and exhaustion alerts.
- **Operational hardening:** Exposes liveness (`GET /health`) and PostgreSQL readiness (`GET /ready`) probes, sanitizes database/Stripe/server logs against credential leaks, isolates automated tests onto a dedicated `TEST_DATABASE_URL` with blocked Stripe network calls, and shuts down gracefully on `SIGINT`/`SIGTERM`.

## Technology Stack

- **Runtime & Language:** Node.js `24.14.1`, TypeScript (ESM / `NodeNext`)
- **HTTP & Validation:** Express.js 5, Zod 4
- **Database & Auth:** PostgreSQL via `pg` (hosted on Supabase), Supabase Auth (`@supabase/supabase-js`)
- **Billing:** Stripe Node SDK (test mode Checkout Sessions & signed Webhooks), Stripe CLI
- **Testing:** Vitest, Supertest

## Architecture

```mermaid
flowchart TD
    A[API Client] --> B[Express API]
    B --> C[Supabase Authentication]
    C --> D[Tenant Authorization]

    D --> E[Metering Service]
    D --> F[Usage Service]
    D --> G[Checkout Service]

    E --> H[(PostgreSQL)]
    F --> H
    F --> I[Pricing Service]

    G --> J[Stripe Test Mode]
    G --> H

    J --> K[Webhook Endpoint]
    K --> L[Signature Verification]
    L --> H

    H --> M[Background Worker]
    M --> J
    M --> H
```

### Request Lifecycle

1. **Authenticated API requests (`POST /generate`, `GET /usage`, `POST /checkout`):** Express extracts the `Authorization: Bearer <token>` header, verifies the JWT with Supabase Auth, resolves the user's tenant and role (`owner` or `member`) from PostgreSQL `tenant_memberships`, and validates headers, query parameters, and JSON bodies with Zod.
2. **Metering & usage reads:** `POST /generate` locks the tenant row in PostgreSQL, checks idempotency before subscription status and UTC monthly quotas, and atomically records one `usage_events` row with its serialized response. `GET /usage` aggregates current UTC calendar-month totals in a single query and computes exact integer microdollar costs in `Pricing Service`.
3. **Checkout & asynchronous webhook sync:** `POST /checkout` (owner-only) reserves an active checkout attempt in PostgreSQL and creates a Stripe test-mode Checkout session without mutating `subscriptions`. When Stripe delivers signed events to `POST /webhooks/stripe`, Express verifies the raw-body HMAC signature, stores a sanitized `pending` row in `webhook_events`, and responds `200 OK`. The in-process background worker claims pending rows with `FOR UPDATE SKIP LOCKED`, fetches authoritative subscription state from Stripe, and reconciles `subscriptions` and `checkout_sessions` inside one optimistic-concurrency-protected PostgreSQL transaction.

## Subscription Plans

| Plan | API Calls / Month | Tokens / Month | Monthly Price |
| ---- | ----------------: | -------------: | ------------: |
| Free | 1,000 | 100,000 | $0 |
| Pro | 10,000 | 1,000,000 | $10 |

Quotas reset at the start of each UTC calendar month (`[YYYY-MM-01T00:00:00.000Z, next-month-01T00:00:00.000Z)`). Historical usage is preserved across upgrades and downgrades, with `remaining` clamped at `0`.

## Pricing Rules

Usage costs returned by `GET /usage` are calculated on demand in integer microdollars (`$1 USD = 1,000,000 microdollars`, pricing version `1.0.0`, defined in [pricing.ts](./src/config/pricing.ts)) to avoid binary floating-point rounding drift:

| Category | Simulated USD Rate | Integer Microdollars per Unit |
| -------- | -----------------: | ----------------------------: |
| API call | `$0.001` per call | `1,000` |
| Fresh input tokens | `$2` per 1,000,000 tokens | `2` |
| Cached input tokens | `$1` per 1,000,000 tokens | `1` |
| Output tokens (including reasoning) | `$8` per 1,000,000 tokens | `8` |

- `freshInputTokens = inputTokens - cachedInputTokens` (fresh input is billed at `2` microdollars/token; cached input is discounted to `1` microdollar/token).
- `reasoningTokens` are already a subset of `outputTokens` and are billed once at the output token rate (`8` microdollars/token), never double-counted.
- Example: `100` API calls, `2,500` input tokens (`700` cached / `1,800` fresh), and `1,200` output tokens (`400` reasoning) cost `100 * 1,000 + 1,800 * 2 + 700 * 1 + 1,200 * 8 = 113,900` microdollars (`$0.1139`).

## Prerequisites

Verified on:

- **Node.js:** `24.14.1`
- **npm:** `11.21.3`

You will also need:

- A **Supabase** project (PostgreSQL database + Supabase Auth) for the application environment.
- A **Stripe** account in **Test Mode** and the **Stripe CLI** (`stripe`) for local webhook forwarding.
- An **isolated PostgreSQL database** for automated tests — either Docker (recommended for local testing) or a separate Supabase test project.

## Installation

```bash
git clone https://github.com/Natex15/Flyrank-capstone-metering-billing.git

cd Flyrank-capstone-metering-billing

npm ci

cp .env.example .env
```

## Environment Configuration

Edit `.env` and populate every required variable before running database scripts or starting the server. Never commit `.env` or share real credentials.

| Variable | Purpose | Where to Obtain |
| --- | --- | --- |
| `PORT` | HTTP server port (default `3000`) | Choose local port (e.g. `3000`) |
| `NODE_ENV` | Application environment (`development`, `test`, `production`) | Set to `development` locally |
| `DATABASE_URL` | Application PostgreSQL connection string | Supabase Dashboard → Project Settings → Database → Connection string (URI) |
| `TEST_DATABASE_URL` | Dedicated isolated PostgreSQL connection string for automated tests (required by `npm test`, must not match `DATABASE_URL`) | Local Docker PostgreSQL container (e.g. port `5433`) or a separate Supabase test project |
| `DATABASE_SSL_CA_PATH` | Optional filesystem path overriding the bundled Supabase CA certificate (`database/certs/prod-ca-2021.crt`) | Leave empty unless supplying a custom CA certificate |
| `SUPABASE_URL` | Supabase project HTTPS URL (`https://<project-ref>.supabase.co`) | Supabase Dashboard → Project Settings → API |
| `SUPABASE_PUBLISHABLE_KEY` | Supabase client publishable/anon API key | Supabase Dashboard → Project Settings → API |
| `STRIPE_SECRET_KEY` | Stripe **test-mode** secret key (`sk_test_...`) | Stripe Dashboard (Test Mode) → Developers → API keys |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook endpoint signing secret (`whsec_...`) | Output of `stripe listen --forward-to localhost:3000/webhooks/stripe` |
| `STRIPE_PRO_PRICE_ID` | Stripe test-mode monthly recurring `$10.00` USD price ID (`price_...`) | Stripe Dashboard (Test Mode) → Product catalog → Pro monthly price |
| `CHECKOUT_SUCCESS_URL` | Redirect URL after successful Stripe Checkout | Default `http://localhost:3000/checkout/success` |
| `CHECKOUT_CANCEL_URL` | Redirect URL after canceled Stripe Checkout | Default `http://localhost:3000/checkout/cancel` |

`src/config/env.ts` validates all required variables at startup and rejects live-mode Stripe keys (`sk_live_...`) or malformed URLs without printing raw secret values.

## Supabase Setup

1. Create a new Supabase project in the Supabase Dashboard.
2. Copy the **Project URL** (`SUPABASE_URL`) and **Publishable / anon key** (`SUPABASE_PUBLISHABLE_KEY`) from **Project Settings → API**.
3. Copy the PostgreSQL connection URI (`DATABASE_URL`) from **Project Settings → Database** (Session pooler or Direct connection) and replace the password placeholder with your database password.
4. Remote PostgreSQL connections automatically enforce verified TLS (`rejectUnauthorized: true`) using the bundled certificate at `database/certs/prod-ca-2021.crt` (or `DATABASE_SSL_CA_PATH` if explicitly configured).

## Stripe Test Mode Setup

Complete this section **before** running the database initialization scripts or starting the server, because `src/config/env.ts` validates all required Stripe variables (including `STRIPE_WEBHOOK_SECRET`) at startup.

1. Switch the Stripe Dashboard to **Test Mode**.
2. Create a product (e.g., **Pro Plan**) with an **active recurring monthly USD price of `$10.00`** (`unit_amount: 1000`, `interval: month`).
3. Set `STRIPE_SECRET_KEY` (`sk_test_...`) and `STRIPE_PRO_PRICE_ID` (`price_...`) in `.env`.
4. Authenticate the Stripe CLI and start forwarding webhook events to your local API (leave `stripe listen` running in a separate terminal when testing webhooks):

   ```bash
   stripe login
   ```

   ```bash
   stripe listen --forward-to localhost:3000/webhooks/stripe
   ```

5. Copy the webhook signing secret printed by `stripe listen` (`whsec_...`) into `STRIPE_WEBHOOK_SECRET` in `.env`.

## Database Migrations

> **Prerequisite:** Ensure both **Supabase Setup** and **Stripe Test Mode Setup** (including `STRIPE_SECRET_KEY`, `STRIPE_PRO_PRICE_ID`, and `STRIPE_WEBHOOK_SECRET` from `stripe listen`) are populated in `.env` first, since environment validation runs before database scripts initialize.

Run the initialization scripts in this exact order:

```bash
npm run db:test

npm run db:migrate

npm run db:seed

npm run db:stripe-price
```

- `npm run db:test` verifies PostgreSQL connectivity and prints the connected database name and server timestamp.
- `npm run db:migrate` creates `schema_migrations` (with RLS enabled) and applies all pending SQL migrations in `database/migrations/` transactionally and idempotently.
- `npm run db:seed` seeds the `Free` and `Pro` plans plus the two demonstration tenants idempotently (`ON CONFLICT DO NOTHING`).
- `npm run db:stripe-price` retrieves `STRIPE_PRO_PRICE_ID` from Stripe and verifies it is an **active, test-mode (`livemode: false`), recurring monthly (`interval=month`, `interval_count=1`) USD price of `$10.00` (`1000` cents)** before persisting it onto the `Pro` row in `plans`.

## Demo Data

`npm run db:seed` creates two demonstration tenants on the `Free` plan using fixed UUIDs (without overwriting any existing upgraded subscriptions):

| Tenant | Tenant UUID | Initial Plan | Subscription Status |
| --- | --- | --- | --- |
| Company A | `11111111-1111-4111-8111-111111111111` | Free | active |
| Company B | `22222222-2222-4222-8222-222222222222` | Free | active |

## Authentication Setup

`npm run db:seed` creates tenants, plans, and subscriptions, but it does **not** create Supabase Auth users or `tenant_memberships` rows. Follow these steps to authenticate against protected endpoints (`POST /generate`, `GET /usage`, `POST /checkout`):

1. **Create two Supabase Auth test users:**
   Open **Supabase Dashboard → Authentication → Users → Add user → Create new user** (with **Auto Confirm User** enabled) and create one user for Company A (e.g., `alice@companya.example`) and one for Company B (e.g., `charlie@companyb.example`). Optionally create a second Company A user (e.g., `bob@companya.example`) with role `member` to verify RBAC on `POST /checkout`.
2. **Obtain their user UUIDs:**
   Copy each user's UUID from the Users table (or run `SELECT id, email FROM auth.users;` in the Supabase SQL Editor).
3. **Associate each user with a demo tenant:**
   Run the following SQL in the Supabase SQL Editor, replacing `<user-a-uuid>` and `<user-b-uuid>` with the actual Supabase Auth UUIDs you copied:

   ```sql
   INSERT INTO tenant_memberships (
       user_id,
       tenant_id,
       role
   )
   VALUES
   (
       '<user-a-uuid>',
       '11111111-1111-4111-8111-111111111111',
       'owner'
   ),
   (
       '<user-b-uuid>',
       '22222222-2222-4222-8222-222222222222',
       'owner'
   );
   ```

4. **Sign in and obtain a JWT access token:**
   Variables in `.env` are loaded by the Node.js application via `dotenv`, not automatically exported to shell commands like `curl`. Export your Supabase values in your terminal session first:

   ```bash
   export SUPABASE_URL="https://your-project.supabase.co"
   export SUPABASE_PUBLISHABLE_KEY="your-publishable-key"
   ```

   Then request a password-grant access token from Supabase Auth:

   ```bash
   curl -s -X POST "${SUPABASE_URL}/auth/v1/token?grant_type=password" \
     -H "apikey: ${SUPABASE_PUBLISHABLE_KEY}" \
     -H "Content-Type: application/json" \
     -d '{"email":"alice@companya.example","password":"<your-test-password>"}'
   ```

   After obtaining the access token from the JSON response, export `ACCESS_TOKEN` in your terminal session:

   ```bash
   export ACCESS_TOKEN="<your-access-token>"
   ```

5. **Use the token in API requests:**
   Pass `Authorization: Bearer ${ACCESS_TOKEN}` on protected requests. Never include `tenantId` in request bodies or query strings — the backend derives it strictly from the verified token and `tenant_memberships`.

## Running the Application

Start the API server in development mode:

```bash
npm run dev
```

Or build and run the compiled JavaScript output:

```bash
npm run build
npm start
```

The background webhook worker starts automatically inside `src/server.ts` alongside the Express HTTP server. Pressing `Ctrl+C` (`SIGINT`) or sending `SIGTERM` triggers a graceful shutdown of the HTTP server, webhook worker, and PostgreSQL pool with a bounded 10-second timeout.

Verify the running service:

```bash
curl http://localhost:3000/health
curl http://localhost:3000/ready
```

## API Endpoints

| Method | Path | Authentication | Required Role | Purpose |
| --- | --- | --- | --- | --- |
| `GET` | `/health` | Public | None | Liveness probe returning service status and UTC timestamp |
| `GET` | `/ready` | Public | None | Readiness probe executing `SELECT 1` with a bounded timeout (`200` / `503`) |
| `POST` | `/generate` | Supabase Bearer JWT | `member`, `owner` | Meter 1 API call and AI tokens with idempotency and quota enforcement |
| `GET` | `/usage` | Supabase Bearer JWT | `member`, `owner` | Retrieve current UTC monthly usage, remaining quotas, and microdollar costs |
| `POST` | `/checkout` | Supabase Bearer JWT | `owner` | Create a retry-safe Stripe test-mode Checkout session for upgrading to `Pro` |
| `GET` | `/checkout/success` | Public | None | Checkout completion acknowledgment (does not mutate subscriptions) |
| `GET` | `/checkout/cancel` | Public | None | Checkout cancellation acknowledgment (does not mutate subscriptions) |
| `POST` | `/webhooks/stripe` | `Stripe-Signature` HMAC | None (Stripe) | Verify and queue Stripe subscription lifecycle events |

See [API Contract](./docs/API.md) for complete schemas, status codes, and error codes.

## Example Requests

### Health and Readiness Checks

```bash
curl -s http://localhost:3000/health
curl -s http://localhost:3000/ready
```

### Submit a Billable Generation (`POST /generate`)

```bash
curl -s -X POST http://localhost:3000/generate \
  -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: req-demo-001" \
  -d '{
    "inputTokens": 1800,
    "cachedInputTokens": 600,
    "outputTokens": 950,
    "reasoningTokens": 250
  }'
```

Re-sending the exact same `Idempotency-Key` and payload replays the original `200 OK` response without creating a second `usage_events` row. Re-sending the same `Idempotency-Key` with different token quantities returns `409 IDEMPOTENCY_KEY_CONFLICT`.

### Query Monthly Usage and Cost (`GET /usage`)

```bash
curl -s http://localhost:3000/usage \
  -H "Authorization: Bearer ${ACCESS_TOKEN}"
```

### Create a Stripe Pro Checkout Session (`POST /checkout`)

```bash
curl -s -X POST http://localhost:3000/checkout \
  -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: checkout-demo-001" \
  -d '{"plan":"Pro"}'
```

## Running Automated Tests

Automated tests are strictly isolated from the application database:

- `tests/setup.ts` runs before any application module is imported, validates `TEST_DATABASE_URL`, and aborts startup if `TEST_DATABASE_URL` is missing, malformed, or resolves to the same database or Supabase project as `DATABASE_URL` / `SUPABASE_URL`.
- In `NODE_ENV=test`, `src/config/stripe.ts` installs a blocking HTTP client so unmocked live Stripe network requests fail immediately while local signature helpers (`constructEvent` / `generateTestHeaderString`) continue to work natively.

### Option 1 — Local Docker PostgreSQL Test Database (Recommended)

Start an isolated PostgreSQL 16 container on port `5433`:

```bash
docker run -d \
  --name metering-billing-test-db \
  --restart unless-stopped \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=metering_billing_test \
  -p 127.0.0.1:5433:5432 \
  postgres:16-alpine
```

Set `TEST_DATABASE_URL` in `.env`:

```env
TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5433/metering_billing_test
```

Bootstrap, migrate, and seed the test database, then run the full test suite:

```bash
npm run db:test:setup
npm test
```

### Option 2 — Separate Supabase Test Project

Create a dedicated Supabase project strictly for testing, set its PostgreSQL URI in `TEST_DATABASE_URL` in `.env`, then initialize it and run tests:

```bash
npm run db:test:setup
npm test
```

`npm run db:test:setup` safely detects whether `anon`/`authenticated` roles and `auth.users` already exist (skipping bootstrap creation on Supabase test projects), applies all SQL migrations in `database/migrations/`, and seeds `database/seeds/001_seed_demo_data.sql` against `TEST_DATABASE_URL`.

## Background Worker

`src/jobs/webhook.worker.ts` runs automatically inside `src/server.ts` and processes queued Stripe events from `webhook_events`:

- **Polling & claiming:** Polls every `2` seconds and claims one eligible event at a time using `FOR UPDATE SKIP LOCKED`, incrementing `attempts` and setting `status = 'processing'`.
- **Authoritative reconciliation:** Fetches the current subscription object from Stripe and updates `subscriptions`, `checkout_sessions`, and `webhook_events` atomically inside a tenant-locked transaction guarded by optimistic concurrency (`subscriptions.sync_version`).
- **Retry policy:** Retries failed processing up to `3` total attempts (`10s` delay after attempt 1, `30s` delay after attempt 2).
- **Abandoned job recovery:** Reclaims `processing` events stalled longer than `5` minutes; events that have reached attempt `3` transition to `failed`.
- **Alerting:** Emits a structured `[WEBHOOK_ALERT]` log entry whenever a webhook event exhausts all `3` attempts.

## Known Limitations

- Simulated AI token consumption (no live LLM provider calls).
- Simulated pinned usage pricing (`src/config/pricing.ts`, version `1.0.0`) rather than live provider billing rates.
- Stripe test mode only (`sk_live_...` keys and `livemode: true` events are explicitly rejected).
- Two subscription plans (`Free` and `Pro`).
- One tenant membership per authenticated user (`tenant_memberships.user_id` is unique).
- Fixed UTC calendar-month quota resets rather than rolling subscription anniversary windows.
- Fixed pricing version without historical rate versioning or retroactive repricing.
- Background webhook worker runs in-process alongside the Express API rather than as a separate horizontally scaled worker deployment.
- Webhook exhaustion alerts are emitted to structured application logs (`[WEBHOOK_ALERT]`) rather than an external alerting or paging service.
- No overage billing, invoice generation, proration, or automated usage threshold notifications.

## Documentation

- [Capstone Manifest](./capstone.yaml)
- [System Design](./docs/DESIGN.md)
- [Database Schema](./docs/DATABASE.md)
- [API Contract](./docs/API.md)
- [Verification Evidence](./EVIDENCE.md)
- [Build Log](./BUILDLOG.md)
