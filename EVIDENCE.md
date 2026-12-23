# Verification Evidence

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
- `npm test -- --reporter=verbose` — Passed (3/3 test files, 29/29 tests passed: `tests/health.test.ts` 1/1, `tests/auth-and-errors.test.ts` 10/10, `tests/metering.test.ts` 18/18)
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
