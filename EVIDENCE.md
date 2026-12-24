# Verification Evidence

## Verification Summary

| Requirement | Evidence Section | Result |
| --- | --- | --- |
| Idempotent metering | [Authentication, Authorization, and Core Metering API](#authentication-authorization-and-core-metering-api) / [End-to-End Behavioral Acceptance Verification](#end-to-end-behavioral-acceptance-verification) | PASS |
| Quota enforcement | [Authentication, Authorization, and Core Metering API](#authentication-authorization-and-core-metering-api) / [End-to-End Behavioral Acceptance Verification](#end-to-end-behavioral-acceptance-verification) | PASS |
| Tenant isolation | [Live Supabase Authentication and Tenant Isolation Verification](#live-supabase-authentication-and-tenant-isolation-verification) | PASS |
| Pricing calculations | [Usage Cost Calculation and Pricing Verification](#usage-cost-calculation-and-pricing-verification) | PASS |
| Stripe Checkout | [Stripe Checkout Integration](#stripe-checkout-integration) | PASS |
| Webhook processing | [Stripe Webhook Processing and Subscription Synchronization](#stripe-webhook-processing-and-subscription-synchronization) | PASS |
| Background retries | [Webhook Automated Verification Suite](#webhook-automated-verification-suite) | PASS |
| Database persistence | [Database Connection, Migrations, and Seed Data](#database-connection-migrations-and-seed-data) | PASS |
| Readiness & graceful shutdown | [Operational Readiness, Sanitized Logging, and Graceful Shutdown](#operational-readiness-sanitized-logging-and-graceful-shutdown) | PASS |
| Test isolation & secret protection | [Operational Readiness, Sanitized Logging, and Graceful Shutdown](#operational-readiness-sanitized-logging-and-graceful-shutdown) | PASS |
| Clean installation | [Clean Installation Verification](#clean-installation-verification) | PASS |

## Environment Configuration and Secret Protection

### Git Ignore Check

```text
$ git check-ignore .env
.env
```

### Environment Validation Redaction Check

Verified `src/config/env.ts` rejects malformed configuration without printing credential values:

```text
Invalid environment configuration:
- DATABASE_URL: DATABASE_URL must be a valid PostgreSQL connection URL
- SUPABASE_URL: SUPABASE_URL must be a valid HTTPS URL
- SUPABASE_PUBLISHABLE_KEY: SUPABASE_PUBLISHABLE_KEY must be a non-empty string
```

## TypeScript Compilation and Automated Tests

- `npm run typecheck` — Passed (0 errors)
- `npm run build` — Passed (0 errors)
- Separate script and test typecheck (`tsc --ignoreConfig --noEmit ... tests/*.ts scripts/*.ts`) — Passed (0 errors)
- `npm test -- --reporter=verbose` — Passed (7/7 test files, 112/112 tests passed against isolated `TEST_DATABASE_URL`: `tests/health.test.ts` 4/4, `tests/auth-and-errors.test.ts` 10/10, `tests/hardening.test.ts` 10/10, `tests/metering.test.ts` 18/18, `tests/checkout.test.ts` 27/27, `tests/webhook.test.ts` 27/27, `tests/pricing.test.ts` 16/16)
- `git diff --check` — Passed (no whitespace or formatting issues)

## Database Connection, Migrations, and Seed Data

### Database Connection

```text
$ npm run db:test
Database connection successful
Database: postgres
Current time: 2026-12-23T13:25:18.211Z
```

### Migration Runner Idempotency

First execution:

```text
$ npm run db:migrate
Applied 001_create_tenants_and_plans.sql
Applied 002_create_subscriptions.sql
Applied 003_create_usage_events.sql
Applied 004_create_webhook_events.sql
Applied 005_create_tenant_memberships.sql
Applied 006_create_indexes.sql
Applied 007_create_triggers.sql

7 migrations applied.
```

Second execution:

```text
$ npm run db:migrate
0 migrations applied.
```

### Seed Runner Idempotency

First execution:

```text
$ npm run db:seed
Seed data applied successfully.
```

Second execution:

```text
$ npm run db:seed
Seed data applied successfully.
```

### Schema, Row Level Security, and Data Verification

#### Public Tables and Row Level Security

| table_name | rowsecurity |
| --- | --- |
| plans | true |
| schema_migrations | true |
| subscriptions | true |
| tenant_memberships | true |
| tenants | true |
| usage_events | true |
| webhook_events | true |

#### Plans

| name | monthly_api_limit | monthly_token_limit | monthly_price_cents |
| --- | ---: | ---: | ---: |
| Free | 1000 | 100000 | 0 |
| Pro | 10000 | 1000000 | 1000 |

#### Tenant Subscriptions

| tenant | plan | status |
| --- | --- | --- |
| Company A | Free | active |
| Company B | Free | active |

#### Database Triggers

| table_name | trigger_name |
| --- | --- |
| plans | trg_plans_prevent_classification_change |
| plans | trg_plans_updated_at |
| subscriptions | trg_subscriptions_stripe_sub_required |
| subscriptions | trg_subscriptions_updated_at |
| tenants | trg_tenants_updated_at |

## Authentication, Authorization, and Core Metering API

### Verification Suite Results

Executed `npm run typecheck`, `npm run build`, `git diff --check`, and `npm test -- --reporter=verbose` against Express routes (`GET /health`, `POST /generate`, `GET /usage`) and PostgreSQL transactions (using isolated temporary tenants cleaned up after execution):

```text
 ✓ tests/health.test.ts > GET /health > returns 200 with service health payload
 ✓ tests/auth-and-errors.test.ts > UTC month boundary calculation > computes [start, end) for standard months and year rollovers
 ✓ tests/auth-and-errors.test.ts > Role authorization and error middleware > allows owner and rejects member on owner-only routes
 ✓ tests/auth-and-errors.test.ts > Role authorization and error middleware > returns 404 in standard error format for unknown routes
 ✓ tests/auth-and-errors.test.ts > Role authorization and error middleware > keeps Supabase auth infrastructure errors separate from invalid credentials (503 vs 401)
 ✓ tests/auth-and-errors.test.ts > Role authorization and error middleware > rejects forged JWT with unsupported alg claim as 401 instead of 503
 ✓ tests/auth-and-errors.test.ts > Role authorization and error middleware > returns 503 instead of 401/403 when membership DB lookup encounters a connection error
 ✓ tests/auth-and-errors.test.ts > Role authorization and error middleware > returns generic 500 without leaking internal SQL errors or stack traces
 ✓ tests/auth-and-errors.test.ts > Role authorization and error middleware > returns 400 VALIDATION_ERROR for malformed JSON bodies on authenticated requests
 ✓ tests/auth-and-errors.test.ts > Role authorization and error middleware > returns 413 PAYLOAD_TOO_LARGE for oversized JSON request bodies
 ✓ tests/auth-and-errors.test.ts > Role authorization and error middleware > returns 415 UNSUPPORTED_MEDIA_TYPE for unsupported request charset and content encoding
 ✓ tests/metering.test.ts > Authentication and authorization > rejects missing authentication with 401 on POST /generate and GET /usage
 ✓ tests/metering.test.ts > Authentication and authorization > rejects invalid Bearer tokens with 401 via real Supabase getClaims
 ✓ tests/metering.test.ts > Authentication and authorization > rejects authenticated users without tenant membership with 403
 ✓ tests/metering.test.ts > Request validation > rejects missing, empty, whitespace, and overly long Idempotency-Key with 400
 ✓ tests/metering.test.ts > Request validation > rejects negative, non-integer, and invalid subset token quantities with 400
 ✓ tests/metering.test.ts > Request validation > rejects client-supplied tenantId in body and query parameters with 400
 ✓ tests/metering.test.ts > Monthly usage, metering, idempotency, and tenant isolation > returns 200 with zero usage and pending cost for a tenant with no usage events
 ✓ tests/metering.test.ts > Monthly usage, metering, idempotency, and tenant isolation > records valid generation, replays identical retries, rejects conflicting keys, and isolates tenants using the same key
 ✓ tests/metering.test.ts > Monthly usage, metering, idempotency, and tenant isolation > ignores supplied Idempotency-Key and request body on GET /usage
 ✓ tests/metering.test.ts > Monthly usage, metering, idempotency, and tenant isolation > rejects reusing an idempotency key with different token categories but identical total consumption
 ✓ tests/metering.test.ts > Quota boundaries, payment restrictions, downgrade behavior, and concurrency > allows exact API call quota boundary, rejects excess with 429 + Retry-After, and replays final retry
 ✓ tests/metering.test.ts > Quota boundaries, payment restrictions, downgrade behavior, and concurrency > allows exact token quota boundary and rejects excess with 429 without recording partial usage
 ✓ tests/metering.test.ts > Quota boundaries, payment restrictions, downgrade behavior, and concurrency > blocks POST /generate with 402 during past_due while still allowing GET /usage
 ✓ tests/metering.test.ts > Quota boundaries, payment restrictions, downgrade behavior, and concurrency > preserves historical usage after a downgrade and clamps remaining to 0
 ✓ tests/metering.test.ts > Quota boundaries, payment restrictions, downgrade behavior, and concurrency > serializes simultaneous requests competing for the final API call quota slot
 ✓ tests/metering.test.ts > Quota boundaries, payment restrictions, downgrade behavior, and concurrency > serializes simultaneous requests competing for remaining token quota
 ✓ tests/metering.test.ts > Quota boundaries, payment restrictions, downgrade behavior, and concurrency > creates exactly one usage event when simultaneous identical requests share an idempotency key
 ✓ tests/metering.test.ts > Quota boundaries, payment restrictions, downgrade behavior, and concurrency > omits Retry-After when a request exceeds the entire monthly token allowance (both before and after API quota exhaustion)

 Test Files  3 passed (3)
      Tests  29 passed (29)
```

### Verified Scenarios

| Scenario | Verified Outcome |
| --- | --- |
| Health endpoint (`GET /health`) | `200 OK` with service status and UTC ISO timestamp |
| Missing authentication (`POST /generate`, `GET /usage`) | `401 UNAUTHORIZED` |
| Invalid or malformed Bearer token (live `supabase.auth.getClaims()` + forged `alg`) | `401 UNAUTHORIZED` |
| Auth or database infrastructure outage during authentication | `503 SERVICE_UNAVAILABLE` (kept separate from `401`/`403`) |
| Authenticated user without `tenant_memberships` record | `403 FORBIDDEN` |
| Role authorization (`requireRole("owner")`) | Allows `owner` (`200`), rejects `member` (`403 FORBIDDEN`) |
| Malformed JSON body | `400 VALIDATION_ERROR` |
| Oversized JSON body (`entity.too.large`) | `413 PAYLOAD_TOO_LARGE` with controlled error message |
| Unsupported request charset (`charset.unsupported`) or content encoding (`encoding.unsupported`) | `415 UNSUPPORTED_MEDIA_TYPE` with controlled error message |
| Missing, whitespace, or >128-char `Idempotency-Key` | `400 VALIDATION_ERROR` |
| Negative, non-integer, `cachedInputTokens > inputTokens`, or `reasoningTokens > outputTokens` | `400 VALIDATION_ERROR` |
| Client-supplied `tenantId` (body or query parameter) | `400 VALIDATION_ERROR` |
| `GET /usage` with supplied `Idempotency-Key` or JSON body | `200 OK` (ignored per contract; unexpected query parameters still return `400`) |
| Empty monthly usage (`GET /usage`) | `200 OK` with `0` used, full remaining allowance, UTC `[start, end)`, and `cost.status = "pending"` (`null` amounts) |
| Valid generation (`POST /generate`) | `200 OK`, event persisted with matching `eventId` and `response_body` |
| Identical retry with same `Idempotency-Key` | `200 OK`, replays exact stored `response_body` without duplicating usage (including after quota exhaustion) |
| Concurrent duplicate requests sharing an `Idempotency-Key` (8 simultaneous requests) | All return `200 OK` with identical `eventId` and body; exactly `1` `usage_events` row persisted (`0` duplicates) |
| Same `Idempotency-Key` with different token quantities or different token categories (`cachedInputTokens` / `reasoningTokens`) at identical total token count | `409 IDEMPOTENCY_KEY_CONFLICT` with no additional usage recorded |
| Different tenants reusing the same `Idempotency-Key` | Both accepted (`200 OK`) with isolated tenant usage totals (`GET /usage` verified per tenant) |
| Exact API call and token quota boundaries | `200 OK` when projected usage equals monthly limit (`2/2` API calls, `1000/1000` tokens) |
| Exceeded API call or token quota (retryable after reset) | `429` (`API_QUOTA_EXCEEDED` / `TOKEN_QUOTA_EXCEEDED`) with positive `Retry-After` header and no partial usage recorded |
| Request exceeding the plan's entire monthly token allowance (both before and after API quota exhaustion) | `429` (`TOKEN_QUOTA_EXCEEDED` / `API_QUOTA_EXCEEDED`) with `Retry-After` header omitted |
| Payment-restricted (`past_due`) subscription | `POST /generate` blocked with `402 PAYMENT_REQUIRED`; `GET /usage` still allowed (`200 OK`) |
| Post-downgrade historical usage | Historical `used` preserved, `remaining` clamped to `0`, deterministic `API_QUOTA_EXCEEDED` priority |
| Simultaneous requests competing for final API call or token quota | Serialized via `SELECT ... FOR UPDATE`; one accepted (`200 OK`) and one rejected (`429`) with exact quota totals |
| Unknown routes and unexpected internal errors | `404 NOT_FOUND` / generic `500 INTERNAL_SERVER_ERROR` without exposing SQL, credentials, or stack traces |

### Live Supabase Authentication and Tenant Isolation Verification

Verified the full production authentication path against a running local Express server (`http://localhost:3000`) using genuine JWT access tokens issued by Supabase Auth (`supabase.auth.signInWithPassword()`) with live `supabase.auth.getClaims()` verification and live PostgreSQL `tenant_memberships` lookups (all credentials and tokens redacted):

#### Seeded Demonstration Memberships

| tenant | role | email |
| --- | --- | --- |
| Company A | owner | alice@companya.example |
| Company A | member | bob@companya.example |
| Company B | owner | charlie@companyb.example |

#### Live Request Verification (Sanitized)

1. Initial `GET /usage` via `curl http://localhost:3000/usage -H "Authorization: Bearer <redacted>"` returned `200 OK` (`plan: "Free"`, `subscriptionStatus: "active"`, `apiCalls.used: 0`, `tokens.used: 0`, `cost.status: "pending"`) for Alice, Bob, and Charlie.
2. Submitted one authenticated `POST /generate` as Alice (`Company A`, `owner`) with `{ inputTokens: 100, cachedInputTokens: 20, outputTokens: 50, reasoningTokens: 10 }` -> returned `200 OK` (`consumed: { apiCalls: 1, tokens: 150 }`).
3. Re-queried `GET /usage` with each user's live Supabase access token:
   - **Alice (`Company A`, `owner`)**: `200 OK` — `apiCalls: { used: 1, limit: 1000, remaining: 999 }`, `tokens: { used: 150, limit: 100000, remaining: 99850 }`
   - **Bob (`Company A`, `member`)**: `200 OK` — `apiCalls: { used: 1, limit: 1000, remaining: 999 }`, `tokens: { used: 150, limit: 100000, remaining: 99850 }` (confirms shared `Company A` usage)
   - **Charlie (`Company B`, `owner`)**: `200 OK` — `apiCalls: { used: 0, limit: 1000, remaining: 1000 }`, `tokens: { used: 0, limit: 100000, remaining: 100000 }` (confirms strict `Company B` tenant isolation)
4. Removed the temporary verification usage event and re-checked Alice's `GET /usage` (`200 OK`, `apiCalls.used: 0`, `tokens.used: 0`) so demonstration tenants remain clean.

## Stripe Checkout Integration

### Stripe Environment Validation Redaction Check

Verified `src/config/env.ts` rejects live-mode Stripe keys, malformed price identifiers, and invalid return URLs without exposing raw values:

```text
Invalid environment configuration:
- STRIPE_SECRET_KEY: STRIPE_SECRET_KEY must be a Stripe test-mode secret key starting with sk_test_
- STRIPE_PRO_PRICE_ID: STRIPE_PRO_PRICE_ID must be a Stripe price ID starting with price_
- CHECKOUT_SUCCESS_URL: CHECKOUT_SUCCESS_URL must be a valid HTTP or HTTPS URL
- CHECKOUT_CANCEL_URL: CHECKOUT_CANCEL_URL must be a valid HTTP or HTTPS URL
```

### Checkout Sessions Migration and Stripe Price Sync

Applied `008_create_checkout_sessions.sql` and `009_protect_checkout_activation.sql` and verified idempotency:

```text
$ npm run db:migrate
Applied 008_create_checkout_sessions.sql

1 migration applied.

$ npm run db:migrate
0 migrations applied.

$ npm run db:migrate
Applied 009_protect_checkout_activation.sql

1 migration applied.

$ npm run db:migrate
0 migrations applied.
```

Verified `checkout_sessions` schema protections in PostgreSQL:

- Row Level Security enabled (`rowsecurity = true`) and privileges revoked from `anon` and `authenticated`.
- Constraints verified: `chk_checkout_sessions_status` (`creating`, `open`, `awaiting_activation`, `completed`, `expired`, `failed`), `chk_checkout_sessions_open_details`, `chk_checkout_sessions_claim_pair` (paired `processing_claim_id` and `processing_claimed_until`), and `uq_checkout_sessions_tenant_idempotency_key`.
- Indexes verified: `checkout_sessions_pkey`, `checkout_sessions_stripe_session_id_key`, `uq_checkout_sessions_tenant_idempotency_key`, `uq_checkout_sessions_active_tenant` (partial unique index on `tenant_id` where `status IN ('creating', 'open', 'awaiting_activation')`), and `idx_checkout_sessions_plan_id`.
- Trigger verified: `trg_checkout_sessions_updated_at`.

Synchronized the verified Stripe test-mode `Pro` price ($10.00/month USD recurring, active, `livemode: false`) into the `plans` table:

```text
$ npm run db:stripe-price
Updated Pro plan (<redacted-plan-id>) with verified Stripe test price <redacted-price-id>.
```

### Checkout Automated Verification Suite

Executed `npm run typecheck`, `npm run build`, separate script/test typecheck, and `npm test -- --reporter=verbose` with mocked Stripe SDK calls against PostgreSQL:

```text
 ✓ tests/checkout.test.ts > POST /checkout authentication, authorization, and validation > rejects missing authentication with 401
 ✓ tests/checkout.test.ts > POST /checkout authentication, authorization, and validation > rejects member requesting Checkout with 403 without calling Stripe
 ✓ tests/checkout.test.ts > POST /checkout authentication, authorization, and validation > rejects invalid plan values with 400
 ✓ tests/checkout.test.ts > POST /checkout authentication, authorization, and validation > rejects client-supplied price, Stripe identifiers, tenantId, and query parameters with 400
 ✓ tests/checkout.test.ts > POST /checkout authentication, authorization, and validation > rejects missing, empty, whitespace, and overly long Idempotency-Key with 400
 ✓ tests/checkout.test.ts > POST /checkout subscription guards > rejects existing active Pro subscription with 409
 ✓ tests/checkout.test.ts > POST /checkout subscription guards > rejects existing unpaid Pro subscription with 409
 ✓ tests/checkout.test.ts > POST /checkout subscription guards > rejects existing past-due Pro subscription with 409
 ✓ tests/checkout.test.ts > POST /checkout session creation, idempotency, concurrency, and recovery > allows owner to create a Checkout session while keeping subscription on Free
 ✓ tests/checkout.test.ts > POST /checkout session creation, idempotency, concurrency, and recovery > reuses existing tenant stripe_customer_id without creating a new Stripe customer
 ✓ tests/checkout.test.ts > POST /checkout session creation, idempotency, concurrency, and recovery > replays the exact same Checkout session on identical retry without calling Stripe again
 ✓ tests/checkout.test.ts > POST /checkout session creation, idempotency, concurrency, and recovery > rejects a different Idempotency-Key while another Checkout session is outstanding with 409
 ✓ tests/checkout.test.ts > POST /checkout session creation, idempotency, concurrency, and recovery > creates strictly one reservation under simultaneous Checkout requests with different keys
 ✓ tests/checkout.test.ts > POST /checkout session creation, idempotency, concurrency, and recovery > creates strictly one reservation and returns the same session for simultaneous identical requests
 ✓ tests/checkout.test.ts > POST /checkout session creation, idempotency, concurrency, and recovery > returns 503 when Stripe is temporarily unavailable, preserves the reservation, and recovers on retry with the same Stripe idempotency key
 ✓ tests/checkout.test.ts > POST /checkout session creation, idempotency, concurrency, and recovery > releases a confirmed expired Checkout session so a new Idempotency-Key can succeed
 ✓ tests/checkout.test.ts > POST /checkout session creation, idempotency, concurrency, and recovery > recovers abandoned creating reservations safely with and without existing Stripe customers
 ✓ tests/checkout.test.ts > POST /checkout session creation, idempotency, concurrency, and recovery > marks definitive Stripe rejections as failed so the tenant reservation is released
 ✓ tests/checkout.test.ts > POST /checkout activation protection and concurrent recovery regressions > moves Checkout into awaiting_activation when Stripe reports complete while subscription remains Free, and blocks new keys and retries
 ✓ tests/checkout.test.ts > POST /checkout activation protection and concurrent recovery regressions > reconciles stale awaiting_activation attempts safely: preserves paid/active subscriptions and releases definitively canceled ones
 ✓ tests/checkout.test.ts > POST /checkout activation protection and concurrent recovery regressions > blocks original-key retry while abandoned recovery holds the PostgreSQL claim (at most one payable session)
 ✓ tests/checkout.test.ts > POST /checkout activation protection and concurrent recovery regressions > blocks abandoned recovery while original-key retry holds the PostgreSQL claim
 ✓ tests/checkout.test.ts > POST /checkout activation protection and concurrent recovery regressions > reconciles a late Stripe session onto the reservation when a creation claim expires before recovery finishes
 ✓ tests/checkout.test.ts > POST /checkout activation protection and concurrent recovery regressions > never returns an unpersisted session when the reservation becomes failed while Stripe creation is executing
 ✓ tests/checkout.test.ts > POST /checkout activation protection and concurrent recovery regressions > preserves the reservation and prevents duplicate creation when Stripe reconciliation cannot establish the original outcome
 ✓ tests/checkout.test.ts > POST /checkout activation protection and concurrent recovery regressions > preserves an uncertain creating reservation when an original-key retry receives a definitive Stripe rejection
 ✓ tests/checkout.test.ts > GET /checkout/success and GET /checkout/cancel > returns friendly JSON and HTML acknowledgments without changing subscriptions

 Test Files  5 passed (5)
      Tests  77 passed (77)
```

### Live Stripe Test-Mode Checkout Verification (Sanitized)

Verified end-to-end Stripe test-mode Checkout session creation using an isolated temporary `Free`-plan tenant against the live Stripe Test API and PostgreSQL:

- Created Stripe test-mode Checkout session (`cs_test_<redacted>`) hosted on `https://checkout.stripe.com`.
- Retrying with the same `Idempotency-Key` returned the exact same `checkoutSessionId` and `checkoutUrl`.
- Confirmed via `stripe.checkout.sessions.retrieve(...)`: `livemode: false`, `mode: "subscription"`, `status: "open"`, `currency: "usd"`, `amount_total: 1000`, `client_reference_id` and `metadata.tenantId` matched the tenant UUID.
- Confirmed `checkout_sessions` persisted `status = 'open'` with `stripe_session_id`, `checkout_url`, and `expires_at`, while `subscriptions` remained on `Free` (`status = 'active'`, `stripe_sub_id = NULL`).
- Expired the temporary Stripe Checkout session, deleted the temporary Stripe test customer, and removed the temporary database rows so demonstration tenants remain clean.

## Stripe Webhook Processing and Subscription Synchronization

### Webhook Environment Validation Redaction Check

Verified `src/config/env.ts` rejects malformed webhook signing secrets without printing raw values:

```text
Invalid environment configuration:
- STRIPE_WEBHOOK_SECRET: STRIPE_WEBHOOK_SECRET must be a Stripe webhook signing secret starting with whsec_
```

### Subscription Synchronization Version Migration

Applied migration `010_add_subscription_sync_version.sql` to add optimistic concurrency versioning on `subscriptions`:

```text
$ npm run db:migrate
Applied 010_add_subscription_sync_version.sql

1 migration applied.
```

Verified the new column and constraint in PostgreSQL:

- Column `subscriptions.sync_version`: `BIGINT NOT NULL DEFAULT 0`.
- Constraint `chk_subscriptions_sync_version_nonnegative`: `CHECK ((sync_version >= 0))`.

### Webhook Automated Verification Suite

Executed `npm run typecheck`, `npm run build`, separate script/test typecheck, and `npm test -- --reporter=verbose` using Stripe's test signature helper (`stripe.webhooks.generateTestHeaderString`), real signature verification (`stripe.webhooks.constructEvent`), mocked Stripe subscription retrieval, and PostgreSQL transactions:

```text
 ✓ tests/webhook.test.ts > POST /webhooks/stripe ingestion and signature verification > rejects missing webhook signature with 400
 ✓ tests/webhook.test.ts > POST /webhooks/stripe ingestion and signature verification > rejects invalid webhook signature with 400
 ✓ tests/webhook.test.ts > POST /webhooks/stripe ingestion and signature verification > rejects tampered signed payload with 400
 ✓ tests/webhook.test.ts > POST /webhooks/stripe ingestion and signature verification > rejects live-mode webhook events with 400 and does not store them
 ✓ tests/webhook.test.ts > POST /webhooks/stripe ingestion and signature verification > ignores valid unsupported events with 200 without persisting them
 ✓ tests/webhook.test.ts > POST /webhooks/stripe ingestion and signature verification > stores valid Checkout event as pending with sanitized payload and returns 200
 ✓ tests/webhook.test.ts > POST /webhooks/stripe ingestion and signature verification > deduplicates sequential duplicate webhook deliveries into one database record
 ✓ tests/webhook.test.ts > POST /webhooks/stripe ingestion and signature verification > deduplicates concurrent duplicate webhook deliveries into strictly one database record
 ✓ tests/webhook.test.ts > POST /webhooks/stripe ingestion and signature verification > returns 503 when PostgreSQL is unavailable during ingestion
 ✓ tests/webhook.test.ts > Webhook subscription synchronization > upgrades Free to Pro and marks Checkout reservation completed atomically
 ✓ tests/webhook.test.ts > Webhook subscription synchronization > blocks generation with 402 when subscription becomes past_due and allows generation again on recovery
 ✓ tests/webhook.test.ts > Webhook subscription synchronization > preserves existing Free plan when subscription update reports incomplete
 ✓ tests/webhook.test.ts > Webhook subscription synchronization > downgrades Pro to Free on subscription deletion while preserving historical usage
 ✓ tests/webhook.test.ts > Webhook subscription synchronization > preserves a newer Pro subscription when an old subscription deletion arrives
 ✓ tests/webhook.test.ts > Webhook subscription synchronization > rolls back all changes atomically if the subscription update transaction fails
 ✓ tests/webhook.test.ts > Webhook subscription synchronization > rejects customer mismatch safely without modifying the tenant subscription
 ✓ tests/webhook.test.ts > Webhook background worker retries, alerts, recovery, and concurrency > schedules a retry on temporary worker failure and succeeds on the next attempt
 ✓ tests/webhook.test.ts > Webhook background worker retries, alerts, recovery, and concurrency > marks event permanently failed and emits structured alert on the third failed attempt
 ✓ tests/webhook.test.ts > Webhook background worker retries, alerts, recovery, and concurrency > recovers abandoned processing attempts after timeout and alerts if final attempt timed out
 ✓ tests/webhook.test.ts > Webhook background worker retries, alerts, recovery, and concurrency > allows only one of two concurrent workers to claim the same pending event
 ✓ tests/webhook.test.ts > Webhook background worker retries, alerts, recovery, and concurrency > prevents a stale worker from applying subscription changes after another worker reclaims the event
 ✓ tests/webhook.test.ts > Webhook optimistic concurrency control and unsupported subscription states > keeps tenant Free when a delayed active update finishes after a concurrent cancellation
 ✓ tests/webhook.test.ts > Webhook optimistic concurrency control and unsupported subscription states > keeps subscription past_due when a delayed active update finishes after past_due until fresh reconciliation confirms recovery
 ✓ tests/webhook.test.ts > Webhook optimistic concurrency control and unsupported subscription states > keeps tenant Free when a delayed Checkout activation finishes after cancellation even when the cancellation leaves Free unchanged
 ✓ tests/webhook.test.ts > Webhook optimistic concurrency control and unsupported subscription states > processes concurrent subscription updates for different tenants independently without conflict
 ✓ tests/webhook.test.ts > Webhook optimistic concurrency control and unsupported subscription states > blocks paid access when the currently linked Pro subscription becomes paused while still protecting unrelated newer subscriptions
 ✓ tests/webhook.test.ts > Webhook optimistic concurrency control and unsupported subscription states > performs a fresh Stripe retrieval when sync_version changes during retrieval before applying changes

 Test Files  5 passed (5)
      Tests  83 passed (83)
```

### Live Stripe Test-Mode Webhook Upgrade and Lifecycle Verification (Sanitized)

Verified end-to-end webhook ingestion, signature validation, background worker synchronization, duplicate delivery protection, and subscription downgrade against a live running Express server (`http://localhost:3000`) with Stripe CLI forwarding (`stripe listen --events checkout.session.completed,customer.subscription.updated,customer.subscription.deleted --forward-to localhost:3000/webhooks/stripe`) in test mode:

1. **Live signature rejection:** Sending a request with an invalid `Stripe-Signature` header to `POST http://localhost:3000/webhooks/stripe` returned `400 Bad Request`:
   ```json
   {"error":{"code":"INVALID_WEBHOOK_SIGNATURE","message":"Stripe webhook signature verification failed."}}
   ```
2. **Initial Free tenant state:** Confirmed the isolated test tenant started on `Free` (`subscriptionStatus: "active"`, `apiCalls: { used: 0, limit: 1000, remaining: 1000 }`, `tokens: { used: 0, limit: 100000, remaining: 100000 }`).
3. **Live Checkout payment and webhook upgrade:** Created a live Stripe test-mode Checkout session (`cs_test_<redacted>`), completed payment with Stripe's test card, and observed Stripe CLI forward `checkout.session.completed` (`evt_<redacted>`) to `POST http://localhost:3000/webhooks/stripe` (`200 OK`).
4. **Atomic background worker synchronization:** Within one 2-second polling cycle, the worker verified authoritative Stripe subscription state (`sub_<redacted>`) and atomically updated PostgreSQL:
   - `subscriptions`: transitioned `Free` → `Pro` (`status: "active"`, `stripe_sub_id: "sub_<redacted>"`, valid billing period start/end).
   - `checkout_sessions`: transitioned `open` → `completed` (`processing_claim_id: null`).
   - `webhook_events`: transitioned `pending` → `processed` (`attempts: 1`, `processed_at` set, sanitized payload confirmed free of customer PII).
   - Usage check confirmed upgraded Pro limits: `apiCalls: { used: 0, limit: 10000, remaining: 10000 }`, `tokens: { used: 0, limit: 1000000, remaining: 1000000 }`.
5. **Live duplicate delivery protection:** Re-delivering the same signed `stripe_event_id` (`evt_<redacted>`) to `POST http://localhost:3000/webhooks/stripe` returned `200 OK` (`{"received":true}`) while leaving strictly `1` row in `webhook_events` (`attempts: 1`, `status: "processed"`).
6. **Live downgrade synchronization:** Canceling the temporary Stripe test subscription triggered `customer.subscription.deleted` (`evt_<redacted>`) forwarded by Stripe CLI (`200 OK`), which the background worker processed (`attempts: 1`, `status: "processed"`), restoring the tenant to `Free` (`apiCalls.limit: 1000`, `tokens.limit: 100000`).
7. **Cleanup:** Deleted the temporary Stripe test customer and removed the temporary database records, verifying `Company A` and `Company B` remained cleanly on `Free` (`active`) with `0` leftover `webhook_events` or `checkout_sessions` rows.

## Usage Cost Calculation and Pricing Verification

### Pinned Pricing Rates

Verified `src/config/pricing.ts` (`PRICING_CONFIG`, `version: "1.0.0"`, `currency: "USD"`, `unit: "microdollars"`, `$1 USD = 1,000,000 microdollars`):

| Category | Simulated USD Rate | Integer Microdollars per Unit |
| --- | ---: | ---: |
| API call | `$0.001` per call | `1,000` |
| Fresh input tokens | `$2` per 1,000,000 tokens | `2` |
| Cached input tokens | `$1` per 1,000,000 tokens | `1` |
| Output tokens (including reasoning) | `$8` per 1,000,000 tokens | `8` |

### Pricing Unit and Integration Tests

Executed `npm run typecheck`, `npm run build`, separate test/script typecheck, and Vitest against `src/services/pricing.service.ts`, `getMonthlyUsage()`, and `GET /usage` over PostgreSQL (`tests/pricing.test.ts` 16/16 passed; existing 83/83 tests across the other 5 files continue to pass with `tests/metering.test.ts` updated to verify calculated costs):

```text
 ✓ tests/pricing.test.ts > Pricing configuration and pure calculateUsageCost() > pins currency, unit, version, and integer microdollar rates
 ✓ tests/pricing.test.ts > Pricing configuration and pure calculateUsageCost() > returns zero cost for zero usage
 ✓ tests/pricing.test.ts > Pricing configuration and pure calculateUsageCost() > charges fresh input only at the full input rate (2 microdollars/token)
 ✓ tests/pricing.test.ts > Pricing configuration and pure calculateUsageCost() > charges fully cached input at the discounted cached rate (1 microdollar/token)
 ✓ tests/pricing.test.ts > Pricing configuration and pure calculateUsageCost() > applies separate rates to mixed fresh and cached input tokens
 ✓ tests/pricing.test.ts > Pricing configuration and pure calculateUsageCost() > charges reasoning tokens exactly once as part of output tokens
 ✓ tests/pricing.test.ts > Pricing configuration and pure calculateUsageCost() > matches the worked example calculation exactly (113,900 microdollars / $0.1139)
 ✓ tests/pricing.test.ts > Pricing configuration and pure calculateUsageCost() > rejects unsafe integer calculations and invalid token relationships safely
 ✓ tests/pricing.test.ts > GET /usage pricing integration > returns calculated zero cost for a tenant with zero usage
 ✓ tests/pricing.test.ts > GET /usage pricing integration > returns 113,900 microdollars for the worked example aggregated from PostgreSQL
 ✓ tests/pricing.test.ts > GET /usage pricing integration > accurately prices fresh input, cached input, mixed input, and reasoning tokens across generations
 ✓ tests/pricing.test.ts > GET /usage pricing integration > keeps cost unchanged on duplicate retries and rejected generation requests (400, 409, 429, 402)
 ✓ tests/pricing.test.ts > GET /usage pricing integration > calculates completely independent costs for different tenants
 ✓ tests/pricing.test.ts > GET /usage pricing integration > excludes previous month's and next-month boundary usage from current UTC month costs
 ✓ tests/pricing.test.ts > GET /usage pricing integration > adds no additional usage or cost across repeated GET /usage calls
 ✓ tests/pricing.test.ts > GET /usage pricing integration > handles unsafe integer cost overflow safely on GET /usage without leaking internal errors

 Test Files  1 passed (1)
      Tests  16 passed (16)
```

### Hand-Calculated Totals vs. Actual API Responses

Verified compiled `GET /usage` HTTP responses against live PostgreSQL rows using an isolated temporary `Free`-plan tenant (cleaned up after verification, leaving `Company A` and `Company B` with `0` usage events):

#### Comparison Summary

| Scenario | Quantities | Hand-Calculated Breakdown (microdollars) | Hand-Calculated Total | Actual `GET /usage` `cost` Response | Match |
| --- | --- | --- | ---: | --- | --- |
| Zero usage | `0` calls, `0` tokens | `apiCalls: 0`, `tokens: 0` | `0` (`$0.0000`) | `apiCalls: 0`, `tokens: 0`, `total: 0` | Exact |
| Worked example | `100` calls, `2,500` input (`700` cached / `1,800` fresh), `1,200` output (`400` reasoning) | `apiCalls`: `100 × 1,000 = 100,000`; `fresh`: `1,800 × 2 = 3,600`; `cached`: `700 × 1 = 700`; `output`: `1,200 × 8 = 9,600` (reasoning not double-billed); `tokens`: `13,900` | `113,900` (`$0.1139`) | `apiCalls: 100000`, `tokens: 13900`, `total: 113900` | Exact |
| Worked example + 1 `POST /generate` + identical retry | `+1` call, `+1,800` input (`+600` cached / `+1,200` fresh), `+950` output (`+250` reasoning); retry replayed without recounting | `apiCalls`: `101 × 1,000 = 101,000`; `deltaTokens`: `1,200 × 2 (2,400) + 600 × 1 (600) + 950 × 8 (7,600) = 10,600`; `tokens`: `13,900 + 10,600 = 24,500` | `125,500` (`$0.1255`) | `apiCalls: 101000`, `tokens: 24500`, `total: 125500` | Exact |

#### Actual Compiled HTTP Responses (Sanitized)

1. **Zero usage (`GET /usage` -> `200 OK`):**
   ```json
   {
     "data": {
       "plan": "Free",
       "subscriptionStatus": "active",
       "period": {
         "start": "2026-12-01T00:00:00.000Z",
         "end": "2027-01-01T00:00:00.000Z"
       },
       "usage": {
         "apiCalls": { "used": 0, "limit": 1000, "remaining": 1000 },
         "tokens": { "used": 0, "limit": 100000, "remaining": 100000 }
       },
       "cost": {
         "status": "calculated",
         "currency": "USD",
         "unit": "microdollars",
         "apiCalls": 0,
         "tokens": 0,
         "total": 0
       }
     }
   }
   ```

2. **Worked example (`100` calls, `2,500` input / `700` cached, `1,200` output / `400` reasoning -> `200 OK`):**
   ```json
   {
     "data": {
       "plan": "Free",
       "subscriptionStatus": "active",
       "period": {
         "start": "2026-12-01T00:00:00.000Z",
         "end": "2027-01-01T00:00:00.000Z"
       },
       "usage": {
         "apiCalls": { "used": 100, "limit": 1000, "remaining": 900 },
         "tokens": { "used": 3700, "limit": 100000, "remaining": 96300 }
       },
       "cost": {
         "status": "calculated",
         "currency": "USD",
         "unit": "microdollars",
         "apiCalls": 100000,
         "tokens": 13900,
         "total": 113900
       }
     }
   }
   ```

3. **After live `POST /generate` (`1,800` input / `600` cached / `950` output / `250` reasoning) plus identical retry (`GET /usage` -> `200 OK`):**
   ```json
   {
     "data": {
       "plan": "Free",
       "subscriptionStatus": "active",
       "period": {
         "start": "2026-12-01T00:00:00.000Z",
         "end": "2027-01-01T00:00:00.000Z"
       },
       "usage": {
         "apiCalls": { "used": 101, "limit": 1000, "remaining": 899 },
         "tokens": { "used": 6450, "limit": 100000, "remaining": 93550 }
       },
       "cost": {
         "status": "calculated",
         "currency": "USD",
         "unit": "microdollars",
         "apiCalls": 101000,
         "tokens": 24500,
         "total": 125500
       }
     }
   }
   ```

## Operational Readiness, Sanitized Logging, and Graceful Shutdown

### Database Readiness Endpoint (`GET /ready`)

Verified both healthy (`200 OK`) and unavailable (`503 Service Unavailable`) outcomes without authentication, without creating `usage_events`, and without making Stripe requests:

- Live server `GET http://localhost:3000/health` (`200 OK`):
  ```json
  {"data":{"status":"ok","service":"usage-metering-billing-engine","timestamp":"2026-12-24T06:05:09.107Z"}}
  ```
- Live server `GET http://localhost:3000/ready` (`200 OK`):
  ```json
  {"data":{"status":"ready","database":"connected"}}
  ```
- Automated failure & bounded-timeout verification (`tests/health.test.ts`, 4/4 passed):
  - Confirmed `200 OK` against PostgreSQL leaves `usage_events` count unchanged.
  - Confirmed database errors return `503 Service Unavailable` with `{"error":{"code":"SERVICE_UNAVAILABLE","message":"Database is temporarily unavailable."}}`, zero leaked database credentials/URLs/error codes in the response body, and sanitized error log `[DATABASE_ERROR] operation=readiness_check code=28P01`.
  - Confirmed stalled PostgreSQL queries reject cleanly within the bounded readiness timeout (`checkDatabaseReadiness(50)` rejected in `51ms`).

### Test Environment Isolation and Sanitized Error Logging

Verified dedicated test database isolation (`tests/setup.ts`, `src/utils/test-database.ts`, `scripts/setup-test-db.ts`) and centralized log sanitization (`src/utils/safe-logger.ts`):

- **Missing `TEST_DATABASE_URL` rejected before importing application modules:**
  ```text
  Error: TEST_DATABASE_URL is required to run automated tests. Configure a dedicated PostgreSQL test database isolated from DATABASE_URL.
  ```
- **`TEST_DATABASE_URL` pointing to `DATABASE_URL` rejected before importing application modules:**
  ```text
  Error: TEST_DATABASE_URL must point to an isolated test database and must not target the same database as DATABASE_URL.
  ```
- **Automated hardening tests (`tests/hardening.test.ts`, 10/10 passed):**
  - Confirmed normalization blocks identical targets across URL protocol (`postgres://` vs `postgresql://`), implicit/explicit default port `5432`, loopback aliases (`localhost`, `127.0.0.1`, `[::1]`), query parameters, differing credentials, and Supabase direct vs. pooler URLs targeting the same project reference, while allowing distinct Supabase projects sharing a regional pooler host or distinct local databases/ports.
  - Confirmed `NODE_ENV=test` blocks unmocked live Stripe network requests immediately via `BlockedTestStripeHttpClient`.
  - Confirmed `logDatabaseError`, `logServerError`, `logScriptError`, and `redactSensitiveText` omit raw dependency messages and strip Bearer tokens, `Authorization` headers, PostgreSQL URLs, Stripe secret keys, and webhook signing secrets:
    ```text
    [DATABASE_ERROR] operation=idle_client code=ECONNRESET
    [DATABASE_ERROR] operation=http_request code=ECONNREFUSED method=POST path=/webhooks/stripe status=503
    [SERVER_ERROR] operation=unhandled_request_error code=Error method=GET path=/boom status=500
    [SCRIPT_ERROR] scope=db_stripe_price operation=configure_stripe_price code=StripeAuthenticationError
    ```
- **Application database isolation check after full `npm test` run:**
  - Confirmed application Supabase database retained clean demo subscriptions (`Company A`: `Free`/`active`, `Company B`: `Free`/`active`) and `0` rows in `usage_events`, `webhook_events`, and `checkout_sessions`.

### Graceful Shutdown Verification

Started the compiled server (`node dist/server.js`), verified `GET /health` (`200 OK`) and `GET /ready` (`200 OK`), and sent `SIGINT` (`Ctrl+C`) to verify clean HTTP server, background worker, and PostgreSQL pool shutdown within the bounded 10-second timeout:

```text
Server running on http://localhost:3000
Received SIGINT. Shutting down gracefully...
Graceful shutdown complete.
```

Process exited cleanly with exit code `0` and empty stderr.

## End-to-End Behavioral Acceptance Verification

Executed all five behavioral acceptance probes against compiled Express routes and PostgreSQL using isolated temporary tenants (cleaned up after verification), complemented by live Stripe test-mode + `stripe listen` verification for Checkout and webhook synchronization:

### Probe 1 — Idempotent Duplicate Billable Requests (`PASS`)

- **Action:** Submitted two identical `POST /generate` requests with the same `Idempotency-Key` and body `{"inputTokens":400,"cachedInputTokens":100,"outputTokens":200,"reasoningTokens":50}`.
- **Expected Outcome:** Both return `200 OK` with identical payload data and `eventId`; strictly `1` `usage_events` row persisted.
- **Actual HTTP Responses:** Request 1 -> `200 OK`, Request 2 -> `200 OK` (`deepEqualResponses: true`, same `eventId`):
  ```json
  {
    "data": {
      "eventId": "<redacted-event-uuid>",
      "consumed": { "apiCalls": 1, "tokens": 600 },
      "usage": {
        "apiCalls": { "used": 1, "limit": 1000, "remaining": 999 },
        "tokens": { "used": 600, "limit": 100000, "remaining": 99400 }
      }
    }
  }
  ```
- **Database Verification:** `SELECT COUNT(*), SUM(api_calls), SUM(input_tokens + output_tokens) FROM usage_events WHERE tenant_id = $1;` -> `row_count: 1`, `api_calls: 1`, `total_tokens: 600`.
- **Result:** `PASS`

### Probe 2 — Exact Quota Boundary Acceptance and Excess Rejection (`PASS`)

- **Action:** On an isolated tenant with a `2` API calls / `500` tokens monthly plan, submitted request 1 (`300` tokens), request 2 (`200` tokens, reaching exact `2/2` calls and `500/500` tokens), and request 3 (`20` tokens, exceeding quota).
- **Expected Outcome:** Requests 1 and 2 succeed (`200 OK`, `remaining: 0`); request 3 is rejected with `429 Too Many Requests` and positive `Retry-After`, with no partial usage recorded.
- **Actual HTTP Responses:**
  - Request 1: `200 OK`
  - Request 2 (boundary): `200 OK` — `usage: { apiCalls: { used: 2, limit: 2, remaining: 0 }, tokens: { used: 500, limit: 500, remaining: 0 } }`
  - Request 3 (excess): `429 Too Many Requests` (`Retry-After` header present and positive):
    ```json
    {
      "error": {
        "code": "API_QUOTA_EXCEEDED",
        "message": "Monthly API call quota exceeded.",
        "details": {
          "used": 2,
          "limit": 2,
          "requested": 1,
          "remaining": 0,
          "resetAt": "2027-01-01T00:00:00.000Z"
        }
      }
    }
    ```
- **Database Verification:** `SELECT COUNT(*), SUM(api_calls), SUM(input_tokens + output_tokens) FROM usage_events WHERE tenant_id = $1;` -> `row_count: 2`, `api_calls: 2`, `total_tokens: 500`.
- **Result:** `PASS`

### Probe 3 — Stripe Checkout Completion Upgrades Free to Pro (`PASS`)

- **Action:** Initiated `POST /checkout` (`{"plan":"Pro"}`) for a `Free`-plan owner, delivered signed `checkout.session.completed` webhook to `POST /webhooks/stripe`, and ran the background worker reconciliation (verified both live in Stripe Test Mode with `stripe listen` as documented in [Live Stripe Test-Mode Webhook Upgrade and Lifecycle Verification (Sanitized)](#live-stripe-test-mode-webhook-upgrade-and-lifecycle-verification-sanitized) and in the compiled acceptance suite).
- **Expected Outcome:** Checkout returns `200 OK` without immediately mutating `subscriptions`; webhook processing upgrades the tenant atomically from `Free` to `Pro` (`10,000` API calls / `1,000,000` tokens).
- **Actual HTTP Responses:** `POST /checkout` -> `200 OK`, `POST /webhooks/stripe` -> `200 OK` (`{"received":true}`), worker status -> `"processed"`, subsequent `GET /usage` -> `200 OK`:
  ```json
  {
    "plan": "Pro",
    "subscriptionStatus": "active",
    "usage": {
      "apiCalls": { "used": 0, "limit": 10000, "remaining": 10000 },
      "tokens": { "used": 0, "limit": 1000000, "remaining": 1000000 }
    }
  }
  ```
- **Database Verification:** `subscriptions` joined with `plans` -> `plan: "Pro"`, `status: "active"`, `has_stripe_sub: true`, `sync_version: 1`.
- **Result:** `PASS`

### Probe 4 — Forged Webhook Rejection and Valid Event Replay Protection (`PASS`)

- **Action:** Submitted a forged `Stripe-Signature` payload to `POST /webhooks/stripe` (verified both live against `node dist/server.js` and in the compiled acceptance run), and replayed the exact same validly signed `checkout.session.completed` event after initial processing.
- **Expected Outcome:** Forged signature returns `400 INVALID_WEBHOOK_SIGNATURE` with `0` rows stored; replaying the valid event returns `200 OK` without reprocessing or duplicating rows.
- **Actual HTTP Responses:**
  - Forged webhook: `400 Bad Request`:
    ```json
    {"error":{"code":"INVALID_WEBHOOK_SIGNATURE","message":"Stripe webhook signature verification failed."}}
    ```
  - Valid event replay: `200 OK` (`{"received":true}`), subsequent worker poll -> `null` (no pending event).
- **Database Verification:** Querying `webhook_events` for both forged and valid event IDs returned strictly `1` row (only the valid event): `status: "processed"`, `attempts: 1`, `has_processed_at: true`.
- **Result:** `PASS`

### Probe 5 — Cached Input and Reasoning Tokens Exact Cost Calculation (`PASS`)

- **Action:** Submitted `POST /generate` with `{"inputTokens":1800,"cachedInputTokens":600,"outputTokens":950,"reasoningTokens":250}`, then queried `GET /usage`.
- **Expected Outcome:** `1` API call (`1,000`) + `1,200` fresh input (`2,400`) + `600` cached input (`600`) + `950` output including `250` reasoning charged once (`7,600`) = `11,600` microdollars (`$0.0116`).
- **Actual HTTP Responses:** `POST /generate` -> `200 OK`, `GET /usage` -> `200 OK`:
  ```json
  {
    "usage": {
      "apiCalls": { "used": 1, "limit": 1000, "remaining": 999 },
      "tokens": { "used": 2750, "limit": 100000, "remaining": 97250 }
    },
    "cost": {
      "status": "calculated",
      "currency": "USD",
      "unit": "microdollars",
      "apiCalls": 1000,
      "tokens": 10600,
      "total": 11600
    }
  }
  ```
- **Database Verification:** `usage_events` row confirmed `api_calls: 1`, `input_tokens: 1800`, `cached_input_tokens: 600`, `output_tokens: 950`, `reasoning_tokens: 250`.
- **Result:** `PASS`

## Clean Installation Verification

Verified clean dependency installation, TypeScript compilation, build output, application database connectivity/migrations/seeds, isolated test database setup, and full automated test suite execution on Node.js `v24.14.1` and npm `11.21.3`:

```text
$ npm ci
added 167 packages, and audited 168 packages in 1s
found 0 vulnerabilities

$ npm run typecheck
(0 errors)

$ npm run build
(0 errors)

$ npm run db:test
Database connection successful
Database: postgres
Current time: 2026-12-24T06:04:17.200Z

$ npm run db:migrate
0 migrations applied.

$ npm run db:seed
Seed data applied successfully.

$ npm run db:test:setup
Test database: 0 migrations applied.
Test database seed data applied successfully.

$ npm test
Test Files  7 passed (7)
     Tests  112 passed (112)
  Duration  3.66s
```
