# Usage Metering & Billing Engine — System Design

## 1. Problem Statement

AI-powered SaaS products require an accurate, tenant-isolated system to meter API calls and token consumption, enforce monthly plan limits, calculate usage costs, and synchronize subscription state with a billing provider. This backend service tracks billable usage per tenant, prevents duplicate charges from retried requests, enforces Free and Pro monthly quotas under concurrent load, computes integer microdollar usage costs, and manages subscription lifecycle changes through Stripe test mode.

## 2. Technology Stack

- **Runtime & Language:** Node.js, TypeScript (ESM / `NodeNext`)
- **HTTP & Validation:** Express.js, Zod
- **Database & Auth:** PostgreSQL via `pg` (hosted on Supabase), Supabase Auth (JWT verification)
- **Billing:** Stripe (test mode Checkout Sessions and signed Webhooks)
- **Testing:** Vitest, Supertest

## 3. Data Model

The relational schema separates tenant identity, membership authorization, plan definitions, active subscriptions, Checkout session reservations, billable usage history, and durable webhook ingestion across seven PostgreSQL tables:

- **`tenants`** — Organization records and optional `stripe_customer_id`.
- **`tenant_memberships`** — Maps each Supabase `auth.users` ID (unique) to one tenant with an application role (`owner` or `member`).
- **`plans`** — Reusable plan definitions (`Free`, `Pro`), monthly quotas, integer `monthly_price_cents`, and `stripe_price_id` for paid tiers.
- **`subscriptions`** — One-to-one tenant subscription state (`active`, `past_due`, `unpaid`, `canceled`), `stripe_sub_id`, billing period bounds, and optimistic concurrency `sync_version`.
- **`checkout_sessions`** — Tracks tenant Checkout reservations (`creating`, `open`, `awaiting_activation`, `completed`, `expired`, `failed`) with composite `(tenant_id, idempotency_key)` uniqueness, PostgreSQL processing-claim leases (`processing_claim_id`, `processing_claimed_until`) for cross-instance recovery coordination, and a partial unique index preventing multiple outstanding or pending-activation Checkouts per tenant.
- **`usage_events`** — Immutable billable records storing `api_calls`, token breakdowns (`input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_tokens`), `idempotency_key`, and original `response_body`.
- **`webhook_events`** — Durable queue of verified Stripe events keyed by unique `stripe_event_id`, with `status`, `attempts` (max 3), `last_attempt_at`, `next_attempt_at`, and `processed_at`.

For full table definitions, constraints, indexes, triggers, and the ERD, see [Database Schema](./DATABASE.md).

## 4. API Surface

| Method | Endpoint | Auth / Role | Purpose |
| ------ | -------- | ----------- | ------- |
| `GET` | `/health` | Public | Verify service availability |
| `GET` | `/ready` | Public | Verify PostgreSQL readiness (`SELECT 1`) with bounded timeout |
| `POST` | `/generate` | Supabase JWT (`member`, `owner`) | Simulate a billable AI request, enforce quotas, and record usage |
| `GET` | `/usage` | Supabase JWT (`member`, `owner`) | Return current UTC monthly usage, remaining quotas, and usage costs |
| `POST` | `/checkout` | Supabase JWT (`owner`) | Create a Stripe test-mode Checkout session for upgrading to `Pro` |
| `POST` | `/webhooks/stripe` | Stripe signature | Verify and durably store Stripe subscription lifecycle events |

Protected endpoints derive the tenant ID and role strictly from the verified JWT and `tenant_memberships` (client-supplied `tenantId` fields are rejected with `400`). For full request/response schemas, status codes, and policies, see [API Contract](./API.md).

## 5. Architecture

```text
Client
  |
Express Routes
  |
Authentication & Validation
  |
Controllers
  |
Services
  |
Repositories
  |
Supabase PostgreSQL

Stripe → Webhook → Event Storage → Background Worker
```

The HTTP API uses a layered Express architecture separating routing, authentication/Zod validation, controllers, business rules, and SQL repositories. Stripe webhooks verify raw-body signatures before standard JSON parsing, persist verified events into `webhook_events`, and acknowledge delivery immediately; a background worker reconciles local `subscriptions` asynchronously against authoritative Stripe state (up to 3 total attempts with retry scheduling and timeout recovery).

## 6. Idempotency and Concurrency Strategy

To guarantee exactly-once metering and prevent race conditions across concurrent requests or retried deliveries, the system relies on six core decisions:

- **Composite uniqueness on `(tenant_id, idempotency_key)`** — Enforced in PostgreSQL on `usage_events`, allowing different tenants to independently use the same key without colliding while preventing duplicate charges per tenant.
- **Original successful responses stored in `response_body`** — Identical retries replay the exact stored `200 OK` JSON payload without recounting usage; reusing a key with different validated inputs returns `409 Conflict`.
- **Duplicate detection before quota enforcement** — Existing keys are checked before subscription status and quota checks so retrying a previously succeeded request still replays safely even if quotas are now exhausted.
- **PostgreSQL transactions with tenant-level `SELECT FOR UPDATE`** — Locking the tenant row serializes concurrent `/generate` requests for the same tenant without blocking other tenants.
- **Atomic quota checking and usage recording** — Reading subscription/plan state, aggregating current UTC monthly usage, checking API and token limits, and inserting the usage event execute inside a single transaction.
- **Unique Stripe event IDs, optimistic concurrency control, and atomic subscription synchronization** — `webhook_events.stripe_event_id` deduplicates redeliveries, workers capture `subscriptions.sync_version` before retrieving authoritative Stripe state and retry with a fresh Stripe fetch if `sync_version` changed before acquiring the tenant `FOR UPDATE` lock, and every committed reconciliation increments `sync_version` and marks the webhook event `processed` within one database transaction (while `POST /checkout` uses a tenant-scoped Stripe idempotency key).

Metering transactions follow this sequence:

```sql
BEGIN;

-- Lock the tenant row using SELECT FOR UPDATE.
-- Check for an existing idempotency key.
-- Retrieve subscription and plan.
-- Calculate current monthly usage.
-- Check both quotas.
-- Insert the usage event and original response.

COMMIT;
```

If any check or write fails, the transaction rolls back so no partial usage is recorded and no idempotency key is consumed.

## 7. Pricing Service and Integer Arithmetic

Monthly usage costs are computed on demand from the tenant's current UTC calendar month `usage_events` totals using a dedicated, pure domain pricing module:

- **Pinned pricing configuration (`src/config/pricing.ts`):** Defines `PRICING_CONFIG` with `as const`, pinning `version` (`"1.0.0"`), `currency` (`"USD"`), `unit` (`"microdollars"`), `microdollarsPerUsd` (`1,000,000`), and integer unit rates: `1,000` microdollars per API call (`$0.001`), `2` microdollars per fresh input token (`$2 / 1M`), `1` microdollar per cached input token (`$1 / 1M`), and `8` microdollars per output token (`$8 / 1M`, including reasoning tokens).
- **Single-query monthly aggregation (`src/repositories/usage.repository.ts`):** `getMonthlyUsage()` aggregates `api_calls`, total `tokens` (`input_tokens + output_tokens`), `input_tokens`, `cached_input_tokens`, `output_tokens`, and `reasoning_tokens` in one tenant-scoped PostgreSQL `COALESCE(SUM(...::bigint), 0)` query bounded by `[period.start, period.end)` UTC, validating every aggregated total as a nonnegative safe integer.
- **Pure calculation (`src/services/pricing.service.ts`):** `calculateUsageCost()` has no database, HTTP, or Stripe dependencies. It derives `freshInput = inputTokens - cachedInputTokens`, applies discounted cached-input rates separately from fresh input, and bills `outputTokens` once without double-counting `reasoningTokens` (which are already a subset of `outputTokens`).
- **Exact integer arithmetic and overflow protection:** All monetary values are represented in integer microdollars rather than floating-point USD decimals to eliminate binary floating-point rounding drift. `calculateUsageCost()` validates every input quantity, subset invariant (`cachedInputTokens <= inputTokens`, `reasoningTokens <= outputTokens`), and rate, evaluates every intermediate and final product/sum with exact `BigInt` arithmetic, and rejects any result exceeding JavaScript's safe integer range (`0 <= value <= Number.MAX_SAFE_INTEGER`) with a `RangeError` (surfaced safely as a generic `500 INTERNAL_SERVER_ERROR` without leaking internals).

## 8. Plan Limits

| Plan | API calls/month | Tokens/month | Proposed subscription price |
|---|---:|---:|---:|
| Free | 1,000 | 100,000 | $0 |
| Pro | 10,000 | 1,000,000 | $10 |

Quotas are enforced independently over the current UTC calendar month `[period.start, period.end)`. Historical usage is preserved across upgrades and downgrades, with remaining allowance clamped at `0`.

## 9. Non-Goals

The following capabilities are outside the scope of this capstone:

- Live payments.
- Actual AI model integration.
- Invoice generation.
- Proration.
- Overage billing.
