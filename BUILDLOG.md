# Build Log

## Phase 1 - System Design

### Session 1

**Date:** 2026-12-20

**What I worked on**

- Understanding the capstone requirements
- Selecting the technology stack
- Setting up the repository

**How AI helped**

- Explained multi-tenancy and idempotency
- Suggested a layered backend architecture
- Provided guidance on repository configuration

**What I learned**

- Learned concepts of multi-tenancy and idempotency
- Learned how to analyze a system requirement and plan its architecture

**What I changed or corrected**

- Initially i planned to use single table for the subscription and the plan tables to be one, but I realized that it would be better to have separate tables for them, because changing the price would mean changing the price for N number of clients instead of just one table that is referenced to it.

### Session 2 - Database Design

**Date:** 2026-12-21

**What I worked on**

- Designed the tenants and plans tables.
- Defined database constraints.
- Designed the subscriptions table.
- Designed the usage_events table.
- Designed the webhook_events table.
- Defined the indexes and constraints needed for the database.
- Created the entity relationship diagram

**How AI helped**

- Explained different sql concepts and data types
- Helped me design database constraints
- Explained how webhooks work
- Helped me design webhook events table

**What I learned**

- Learned how to design tables and relationships.
- Learned about different sql data types and when to use them.
- Learned about database constraints
- Learned about how to use trigger functions.
- I learned that combining tenant_id and idempotency_key in a unique constraint prevents duplicate usage while allowing different tenants to independently use the same idempotency key.
- I learned about webhook events in stripe.
- I initially thought checking whether a customer existed in our database was enough to verify a Stripe webhook. I learned that the webhook signature must be verified before processing the event, because someone could submit fabricated data containing valid customer identifiers.
- I learned how to create an ERD.

**What I changed or corrected**

- I changed how price should be in integers to avoid floating point arithmetic errors.
- I also added more constraints to some columns in the tables to ensure data integrity.
- I also added composite unique constraint to the usage_events table to prevent duplicate usage for the same api_call.
- I initially thought both user_id and tenant_id should be unique in tenant_memberships, but I realized only user_id should be unique so a user can only belong to one tenant while a tenant can still have multiple users.
- I corrected my understanding of why usage is tied to tenants instead of individual users. Since the tenant owns the subscription and quota is shared across its members, tying it to the tenant also keeps the billing history even if a user account is deleted.
- I realized we need to verify a JWT and not just check if it can be decoded, because even an invalid or forged token can have a readable payload.
- I initially answered 401 when an authenticated user has no tenant membership, but it should be 403 since they already have a valid access token and are just missing authorization to access a tenant.

### Session 3 - API Design

**Date:** 2026-12-22

**What I worked on**

- Reviewed the Supabase Auth and tenant membership reinforcement exercises.
- Documented the `POST /generate` endpoint contract in `docs/API.md` including headers, validation rules, idempotency behavior, quota enforcement, and error responses.
- Documented the `GET /usage` endpoint contract in `docs/API.md` including UTC monthly boundaries, usage and cost structure, downgrade behavior, and empty usage handling.
- Documented `POST /checkout`, `POST /webhooks/stripe`, subscription and quota policies, and the standardized error format in `docs/API.md`.

**How AI helped**

- Explained how idempotency should work
- Helped me design the headers for the API request
- Helped me think about edge cases for the API requests

**What I learned**

- I learned that the client has to generate the `Idempotency-Key` instead of the backend, because otherwise retries would get a new key every time and the server wouldn't know they belong to the same request.
- I learned why we validate requests in multiple layers: Zod for clear client errors, the business service for quota and subscription checks, and PostgreSQL for persistent data integrity.
- I learned that an identical retry should return the original stored `response_body` instead of recalculating newer totals, and reusing the same key with different request data should return `409 Conflict`.
- I learned that API call and token quotas are checked independently, and if either one is exceeded we reject the whole request with `429 Too Many Requests` (with a `Retry-After` header) without recording partial usage.
- I learned that after a plan downgrade, we should keep the tenant's historical usage and clamp `remaining` to `0` (`Math.max(0, limit - used)`) so we don't show negative remaining quota.
- I learned that a tenant with no usage events yet should still get a `200 OK` from `GET /usage` with `0` used, full remaining allowance, and `0` cost, and in PostgreSQL we should use `COALESCE(SUM(...), 0)` so empty totals don't come back as `NULL`.
- I learned how concurrent requests for the same tenant can race on quota checks and how PostgreSQL row-level locking (`SELECT ... FOR UPDATE` inside a transaction) serializes requests per tenant so the second request waits until the first one commits, without blocking other tenants.
- I learned that when both API call and token quotas are exceeded at once, checking API calls first and tokens second keeps the error response deterministic and easy to test.
- I learned how Stripe Checkout sessions work and why creating a session should not upgrade the tenant right away. The backend controls the `stripe_price_id` from the `plans` table, returns the Checkout URL, and waits for a verified webhook before updating the subscription.
- I learned about eventual consistency in asynchronous payment confirmation: there is a short gap between when the user finishes paying on Stripe and when the background worker finishes updating the local subscription.
- I learned what makes webhook delivery reliable: verifying the `Stripe-Signature` against the raw unparsed request body, durably storing supported events in `webhook_events` before returning `200 OK` (or returning `503` if the database is down so Stripe retries), and deduplicating deliveries with `stripe_event_id`.
- I learned that webhook processing is limited to three total attempts, including the initial attempt (one initial attempt and two retries), after which the application generates a failure alert, and that workers should increment `attempts` when claiming an event before processing begins so crashed workers do not infinitely retry without advancing the counter.
- I learned that Stripe webhooks can arrive out of order, so the worker shouldn't blindly apply event payloads in arrival order. Instead it fetches the current subscription state from Stripe, checks tenant ownership, and makes sure old subscription IDs can't overwrite newer ones.
- I learned that updating `subscriptions` and marking a webhook event as `processed` must happen inside one PostgreSQL transaction (atomicity), so if the worker crashes midway both changes roll back instead of leaving the database half-updated.
- I learned the difference between HTTP `402` and `429` (`402` is when a `past_due` or `unpaid` subscription needs payment before generating, while `429` is when an active plan hits its monthly quota) and why `GET /usage` should still work when a subscription is `past_due`, along with keeping all API errors in one consistent format that never leaks secrets, SQL, or stack traces.

**What I changed or corrected**

- In the reinforcement review, I answered with the used amount (750) instead of the remaining amount (250) on the deleted-user question and only wrote the used amount on the shared billing question, so I made sure to clearly distinguish `used`, `limit`, and `remaining` in the API responses.
- I also forgot to include the `401 Unauthorized` status code when explaining failed JWT verification, so I made sure to document the exact HTTP status codes for auth and error cases in `docs/API.md`.
- I initially thought about using a 1-2 millisecond delay/queue for concurrent requests of the same tenant, but I realized a timer doesn't guarantee the first request has finished updating the database and wouldn't work across multiple servers, so PostgreSQL row-level locking (`FOR UPDATE`) is much safer.
- I caught a small addition mistake in my checkpoint token calculation (4,500 + 2,500 = 7,000, not 6,700) and forgot to include the 0 usage cost for an empty tenant, and I cleaned up `docs/API.md` to specify quota error priority, clarify non-integer numeric validation, and mark pricing rates as provisional.
- I made sure all error codes across `POST /generate`, `GET /usage`, `POST /checkout`, and `POST /webhooks/stripe` match the standardized error table and follow a clear processing order (idempotency check before subscription status and quota checks).

### Session 4 - Finalizing System Design

**Date:** 2026-12-23

**What I worked on**

- Reorganized the Phase 1 documentation by renaming the detailed schema document from `docs/DESIGN.md` to `docs/DATABASE.md`.
- Wrote a concise one-page system design overview in `docs/DESIGN.md` covering problem statement, technology stack, data model, API surface, layered architecture, idempotency and concurrency strategy, plan limits, and non-goals.
- Linked `docs/DESIGN.md` directly to `docs/DATABASE.md` and `docs/API.md` to avoid duplicating detailed specifications.

**How AI helped**

- Helped structure the one-page system design document cleanly around the core architectural, idempotency, and concurrency decisions.
- Verified consistency across `docs/DESIGN.md`, `docs/DATABASE.md`, and `docs/API.md`.

**What I learned**

- Keeping a concise top-level `DESIGN.md` that links out to dedicated `DATABASE.md` and `API.md` specs makes the architecture easy to review while keeping detailed schemas and contracts maintainable in one place.
- Expressing the metering flow as an explicit `BEGIN ... COMMIT` PostgreSQL transaction with tenant-level `SELECT FOR UPDATE` clarifies how idempotency checks, quota enforcement, and usage insertion stay atomic under concurrent load.

**What I changed or corrected**

- Separated the detailed database specification into `docs/DATABASE.md` (updating its heading to Database Design) so `docs/DESIGN.md` serves purely as the high-level system design summary completing Phase 1.

## Phase 2 - Core Billing Logic

### Session 5 - Backend Initialization and Health Endpoint

**Date:** 2026-12-23

**What I worked on**

- Initialized the Node.js TypeScript ESM (`NodeNext`) backend package (`flyrank-capstone-metering-billing`) with Express, `pg`, Zod, `dotenv`, `@supabase/supabase-js`, Stripe, TypeScript, `tsx`, Vitest, and Supertest.
- Configured `tsconfig.json`, npm scripts (`dev`, `build`, `start`, `typecheck`, `test`, `test:watch`), environment files (`.env`, `.env.example`), and the layered project folder structure under `src/`, `database/`, and `tests/`.
- Implemented `GET /health` across `src/controllers/health.controller.ts`, `src/routes/health.routes.ts`, `src/app.ts`, and `src/server.ts`.
- Wrote an automated Supertest + Vitest suite in `tests/health.test.ts` and verified `npm run typecheck`, `npm run build`, live `/health` responses via `npm run dev`, and `npm test`.

**How AI helped**

- Helped plan the TypeScript backend configuration, layered directories, `GET /health` endpoint, and Vitest/Supertest integration test.

**What I learned**

- Separating `src/app.ts` (Express app creation and route registration) from `src/server.ts` (environment loading and `app.listen()`) lets Supertest import and test the Express app directly without binding a network port.
- Using TypeScript with `"module": "NodeNext"` and `"type": "module"` requires `.js` extensions in relative ESM imports inside `.ts` source files so compiled output resolves properly in Node.js.
- Holding off on global `express.json()` middleware until Stripe webhook routing is wired prevents accidental body parsing before raw-body signature verification.

**What I changed or corrected**

- Configured `package.json` directly with `"name": "flyrank-capstone-metering-billing"` since the workspace folder name contains `&`, which `npm init -y` rejects as an invalid package name.

### Session 6 - Supabase Setup, Migrations, and Seed Data

**Date:** 2026-12-23

**What I worked on**

- Updated `.env.example` and configured `.env` for Supabase and PostgreSQL while verifying `.env` is ignored by Git.
- Implemented Zod environment validation in `src/config/env.ts` and updated `src/server.ts` to use the validated `env.PORT`.
- Implemented the shared PostgreSQL connection pool in `src/config/database.ts` with verified TLS settings and an idle client error handler.
- Wrote the seven SQL migration files under `database/migrations/` covering `tenants`, `plans`, `subscriptions`, `usage_events`, `webhook_events`, `tenant_memberships`, indexes, triggers, and RLS/privilege restrictions.
- Created `database/seeds/001_seed_demo_data.sql` for the Free and Pro plans, Company A and Company B tenants, and their initial active Free subscriptions.
- Implemented `scripts/test-db.ts`, `scripts/migrate.ts`, and `scripts/seed.ts`, and wired `db:test`, `db:migrate`, and `db:seed` in `package.json`.

**How AI helped**

- Helped translate the table constraints, indexes, and trigger rules from `docs/DATABASE.md` into PostgreSQL migration scripts.
- Helped design the transaction-safe migration and seed runners and diagnose the IPv6 connection timeout with Supabase's direct connection host.

**What I learned**

- I learned that `pg` connection pools let requests share a bounded number of database connections instead of opening a new connection per HTTP request, and that multi-statement transactions must run on a single checked-out `PoolClient` rather than separate `pool.query()` calls.
- I learned why we need to enable Row Level Security and `REVOKE ALL` from `anon` and `authenticated` on our billing tables and `schema_migrations` in Supabase, since direct client access should be blocked while the Express backend handles tenant-scoped authorization.
- I learned how PostgreSQL triggers enforce cross-table and update-only rules that plain `CHECK` constraints cannot express, like requiring `stripe_sub_id` and billing period timestamps for paid plans and blocking plans from switching between free and paid after creation.
- I learned that making seed scripts idempotent with fixed UUIDs and `ON CONFLICT ... DO NOTHING` lets us rerun seeds safely without creating duplicates or wiping out a tenant's later Pro upgrade.
- I learned that `DATABASE_URL` validation should never dump raw env values on failure, and that stripping `sslmode` query params before passing explicit `ssl: { rejectUnauthorized: true }` options prevents `pg` from silently overriding TLS settings.

**What I changed or corrected**

- I initially put the `current_period_start < current_period_end` check next to the nullable checks using `AND`, so in the SQL migration I grouped it cleanly inside the `NOT NULL` branch of `chk_subscriptions_period_valid` instead of relying on SQL `NULL`/`UNKNOWN` behavior.
- When running `npm run db:test`, I hit a connection timeout because `.env` used Supabase's direct connection host (`db.<project>.supabase.co`), which is IPv6-only on this network. I noted that `.env` needs the IPv4-compatible Session pooler URL on port `5432` before re-running `db:test`, `db:migrate`, and `db:seed`.

### Session 7 - Pooler TLS Verification and Database Migration Run

**Date:** 2026-12-23

**What I worked on**

- Switched `DATABASE_URL` in `.env` to Supabase's IPv4-compatible Session pooler on port `5432`.
- Added Supabase's official `prod-ca-2021.crt` root CA certificate under `database/certs/` and wired `src/config/database.ts` to verify TLS against it instead of disabling certificate verification.
- Ran `npm run db:test`, `npm run db:migrate` twice, and `npm run db:seed` twice against Supabase, then verified all tables, RLS status, triggers, plans, and tenant subscriptions.
- Recorded sanitized verification results in `EVIDENCE.md` and added project guidelines to `AGENTS.md`.

**How AI helped**

- Helped diagnose the `SELF_SIGNED_CERT_IN_CHAIN` TLS error with the Supabase pooler and configure verified TLS using Supabase's root CA certificate.
- Verified the database tables, triggers, RLS flags, and idempotent migration/seed runs.

**What I learned**

- I learned that Supabase's pooler uses Supabase's own root CA (`Supabase Root 2021 CA`), which Node.js does not trust by default. Passing the official `prod-ca-2021.crt` certificate into `pg`'s `ssl.ca` option lets us keep `rejectUnauthorized: true` enabled instead of turning off TLS verification.
- I confirmed in practice that running `npm run db:migrate` a second time applies `0` migrations and running `npm run db:seed` twice leaves `Free`, `Pro`, `Company A`, and `Company B` with no duplicate rows.

**What I changed or corrected**

- Updated `src/config/database.ts` to load `database/certs/prod-ca-2021.crt` by default (with optional `DATABASE_SSL_CA_PATH` override) so verified TLS works cleanly with Supabase's Session pooler.


### Session 8 - Authentication, Core Metering, and Monthly Usage Endpoints

**Date:** 2026-12-23

**What I worked on**

- Hardened PostgreSQL SSL URL handling in `src/config/database.ts` to strip all conflicting SSL query parameters (`sslmode`, `sslcert`, `sslkey`, `sslrootcert`, `ssl`), documented `DATABASE_SSL_CA_PATH` in `.env.example`, and committed the database setup milestone.
- Configured the shared Supabase Auth client in `src/config/supabase.ts`, added Express `req.auth` declaration merging in `src/types/express.d.ts`, and implemented `findMembershipByUserId` in `src/repositories/membership.repository.ts`.
- Implemented `requireAuth` in `src/middleware/auth.middleware.ts`, `requireRole` in `src/middleware/role.middleware.ts`, `AppError` in `src/utils/app-error.ts`, and centralized error handling in `src/middleware/error.middleware.ts`.
- Implemented strict Zod request and `Idempotency-Key` validation in `src/schemas/generate.schema.ts` and transactional PostgreSQL repositories in `src/repositories/subscription.repository.ts` and `src/repositories/usage.repository.ts`.
- Implemented transactional usage metering with `SELECT ... FOR UPDATE` tenant locking in `src/services/meter.service.ts` and monthly usage retrieval (with cost calculation explicitly marked as pending rather than fabricated) in `src/services/usage.service.ts`.
- Wired `POST /generate` and `GET /usage` controllers and routes with route-scoped `express.json()` so future Stripe webhook routes preserve raw bodies, updated `docs/API.md` to document the pending cost shape, and verified all scenarios with Vitest and Supertest in `tests/auth-and-errors.test.ts` and `tests/metering.test.ts`.

**How AI helped**

- Helped me learn how Supabase Auth verifies JWTs with `supabase.auth.getClaims()` and how to keep transient authentication or database infrastructure failures (`503`) separate from invalid credentials (`401`) and missing tenant memberships (`403`).
- Helped me learn why capturing a single post-lock PostgreSQL `clock_timestamp()` prevents subtle UTC month-boundary mismatches between quota evaluation and stored `usage_events.created_at` values when requests wait on a row lock.
- Helped me learn how to structure strict Zod v4 schemas, route-scoped JSON body parsing, and real concurrent PostgreSQL tests that clean up temporary tenants without disturbing seeded demo data.

**What I changed or corrected**

- Clarified that my local agent guidelines live under `.agents/AGENTS.md` (which is intentionally ignored in `.gitignore`), and kept previous build log entries untouched so `BUILDLOG.md` remains strictly append-only.
- Returned `clock_timestamp()` directly alongside the subscription query after acquiring the tenant lock, which both ensures a single consistent post-lock UTC timestamp and eliminates an extra remote database round-trip per request.
- Marked `cost` in `GET /usage` as `{ status: "pending", currency: "USD", unit: "microdollars", apiCalls: null, tokens: null, total: null }` until the dedicated pricing service is built so the endpoint never returns fabricated pricing numbers.


### Session 9 - Metering Edge-Case Fixes, Live Supabase Auth Verification, and Stripe Preparation

**Date:** 2026-12-23

**What I worked on**

- Extended centralized error handling in `src/middleware/error.middleware.ts` to map body-parser errors (`entity.too.large` to `413 PAYLOAD_TOO_LARGE`, `charset.unsupported` and `encoding.unsupported` to `415 UNSUPPORTED_MEDIA_TYPE`, and `entity.parse.failed` to `400 VALIDATION_ERROR`) and classify `pg-pool` connection timeouts as `503 SERVICE_UNAVAILABLE`.
- Updated `src/services/meter.service.ts` to compute `requestedTokens` and `canFitAfterReset` before both quota checks and reuse a shared `buildRetryAfterHeaders` helper so `Retry-After` is omitted whenever a single request exceeds the plan's entire monthly token allowance.
- Updated `docs/API.md` to document `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `Retry-After` omission rules, and `GET /usage` ignoring supplied request bodies and `Idempotency-Key` headers while rejecting unexpected query parameters.
- Added regression tests in `tests/auth-and-errors.test.ts` and `tests/metering.test.ts` covering oversized JSON (`413`), unsupported request charset and content encoding (`415`), simultaneous identical requests creating exactly one usage event, `Retry-After` omission before and after API quota exhaustion, `409` conflicts for identical total tokens with different token categories (`cachedInputTokens` / `reasoningTokens`), and `GET /usage` extra-input handling.
- Created the three demonstration Supabase Auth users (Alice, Bob, and Charlie), linked them to Company A and Company B in `tenant_memberships`, and verified live `GET /usage` and `POST /generate` calls against `http://localhost:3000` with genuine Supabase access tokens.
- Updated `EVIDENCE.md` with full verbose test output (29/29 passing) and sanitized live authentication results, and prepared the Stripe test product, `.env` / `.env.example` placeholders, and placeholder files for Phase 3.

**How AI helped**

- Helped me learn how Express `body-parser` categorizes request-body errors (`entity.parse.failed`, `entity.too.large`, `charset.unsupported`, `encoding.unsupported`) and why RFC 7159 treats `utf-*` charsets differently from non-UTF charsets like `iso-8859-1`.
- Helped me learn why `Retry-After` must check both `monthlyApiLimit >= 1` and `requestedTokens <= monthlyTokenLimit` even when the API call quota check triggers first.
- Helped me learn why PostgreSQL `JSONB` canonicalizes object key order on readback, so replayed responses should be verified with structural deep equality rather than key-order-sensitive string comparisons.

**What I changed or corrected**

- Updated the unsupported charset regression test from `charset=utf-16` to `charset=iso-8859-1` because `body-parser` permits `utf-*` charsets for JSON per RFC 7159 and fails them during JSON parsing (`400`) rather than charset validation (`415`).
- Adjusted the concurrent duplicate idempotency test to compare replayed JSON responses structurally (`toEqual`) and run 8 simultaneous requests so it exercises both PostgreSQL `SELECT ... FOR UPDATE` lock contention and pool queuing reliably over remote Supabase latency.
- Cleaned up a duplicate `DATABASE_SSL_CA_PATH=` block in `.env.example` while preparing the Stripe environment placeholders.


## Phase 3 - Stripe Integration

### Session 10 - Stripe Checkout Integration

**Date:** 2026-12-24

**What I worked on**

- Extended Zod environment validation in `src/config/env.ts` to require test-mode Stripe credentials (`STRIPE_SECRET_KEY` starting with `sk_test_`, `STRIPE_PRO_PRICE_ID` starting with `price_`) and valid HTTP/HTTPS `CHECKOUT_SUCCESS_URL` and `CHECKOUT_CANCEL_URL` values, and initialized the shared Stripe client in `src/config/stripe.ts`.
- Created `scripts/configure-stripe-price.ts` (wired as `npm run db:stripe-price`) to retrieve and validate the Stripe test-mode Pro price (`livemode: false`, active, USD, monthly recurring, `1000` cents) and update the `Pro` row in `plans`.
- Created and applied `database/migrations/008_create_checkout_sessions.sql` with `(tenant_id, idempotency_key)` uniqueness, the partial unique index `uq_checkout_sessions_active_tenant` (`WHERE status IN ('creating', 'open')`), status/open-details `CHECK` constraints, `ON DELETE RESTRICT` foreign keys, `trg_checkout_sessions_updated_at`, and RLS/privilege restrictions, then updated `docs/DATABASE.md`, `docs/DESIGN.md`, and `docs/API.md`.
- Implemented strict Zod request validation in `src/schemas/checkout.schema.ts`, transactional and persistence queries in `src/repositories/checkout.repository.ts`, concurrency-safe Checkout reservation and failure/expiration recovery logic in `src/services/checkout.service.ts`, and `POST /checkout`, `GET /checkout/success`, and `GET /checkout/cancel` in `src/controllers/checkout.controller.ts`, `src/routes/checkout.routes.ts`, and `src/app.ts`.
- Added 19 automated Checkout tests in `tests/checkout.test.ts` (bringing the suite to 48 passing tests across 4 files), configured sequential test file execution and remote-DB timeouts in `vitest.config.ts`, verified a live Stripe test-mode Checkout session end-to-end, and recorded sanitized verification outputs in `EVIDENCE.md`.

**How AI helped**

- Helped me learn how a database reservation pattern (`creating` -> `open`) keeps Stripe network requests completely outside PostgreSQL transactions while preventing concurrent duplicate Checkout sessions via a partial unique index and `SELECT ... FOR UPDATE`.
- Helped me learn why uncertain network/timeout errors from Stripe must preserve the `creating` reservation so retries reuse the same persisted UUID as the Stripe idempotency key (`checkout:<uuid>`), whereas definitive 4xx rejections can mark the reservation `failed` and stale `creating` or locally expired `open` rows can be safely reconciled against Stripe before releasing the tenant lock.
- Helped me learn how `pg` handles sequential vs. overlapping queries on a single checked-out `PoolClient` (and why overlapping calls trigger a `pg@9` deprecation warning) as well as how to keep test setup fast over remote PostgreSQL using batched multi-row inserts.

**What I changed or corrected**

- Batched tenant and subscription inserts in `tests/checkout.test.ts`'s `beforeAll` hook into single multi-row `INSERT` statements and configured `fileParallelism: false` in `vitest.config.ts` so remote Supabase latency does not cause hook timeouts or pooler contention between test files.
- Removed overlapping `Promise.all` calls on a single `PoolClient` in `src/services/checkout.service.ts` after spotting `pg`'s deprecation warning, returning to clean sequential `await` calls inside the transaction and increasing `connectionTimeoutMillis` to `20000` in `src/config/database.ts`.



### Session 11 - Checkout Activation Protection and Recovery Coordination

**Date:** 2026-12-24

**What I worked on**

- Fixed two high-priority concurrency and recovery bugs discovered during the Stripe Checkout implementation review: duplicate Checkout creation during the pre-webhook activation window and competing abandoned-reservation recovery vs. original-key retries.
- Created and applied `database/migrations/009_protect_checkout_activation.sql` to add the intermediate `awaiting_activation` status to `chk_checkout_sessions_status`, expand `uq_checkout_sessions_active_tenant` to cover `('creating', 'open', 'awaiting_activation')`, and add paired PostgreSQL processing lease columns (`processing_claim_id`, `processing_claimed_until`) with `chk_checkout_sessions_claim_pair`.
- Updated `src/repositories/checkout.repository.ts` to include `awaiting_activation` in `findActiveCheckout`, add `markCheckoutAwaitingActivation` and `markCheckoutActivationFailed`, allow `markCheckoutCompleted` to finalize `awaiting_activation` rows for the upcoming webhook worker, and add atomic PostgreSQL claim operations (`claimCheckoutForProcessing`, `renewCheckoutClaim`, `releaseCheckoutClaim`, `reconcileLostClaimCreationToOpen`, `markUnclaimedCreatingCheckoutFailed`) with claim-gated updates on `completeCheckoutCreation`, `markCheckoutFailed`, and `markCheckoutExpired`.
- Updated `src/services/checkout.service.ts` so Stripe `complete` sessions transition to `awaiting_activation` and return `409 CHECKOUT_IN_PROGRESS` (`"Payment was completed and subscription activation is pending."`), ensured `awaiting_activation` never falls through into abandoned-`creating` recovery, added safe stale activation reconciliation against Stripe, coordinated creation/retries/recovery through PostgreSQL claim leases, refused to release uncertain `creating` reservations solely because `sessions.list` returned no match (including paginated lists and Stripe's idempotency retention window), and guaranteed that persistence failures never fall through to return an unpersisted Checkout URL.
- Added comprehensive regression tests in `tests/checkout.test.ts` covering `awaiting_activation`, blocked retries, stale activation reconciliation, recovery vs. original-key retry races, lost-claim reconciliation, mid-creation reservation failure, and inconclusive Stripe reconciliation, and updated `docs/DATABASE.md`, `docs/DESIGN.md`, `docs/API.md`, and `EVIDENCE.md`.

**How AI helped**

- Helped me learn why marking a Checkout session `completed` as soon as Stripe reports payment completion opens a race window before webhook synchronization, and how an intermediate `awaiting_activation` state inside the partial unique index closes that gap until the webhook worker updates `subscriptions` atomically.
- Helped me learn how PostgreSQL lease tokens (`processing_claim_id` and `processing_claimed_until`) coordinate Checkout creation, original-key retries, and stale recovery safely across multiple backend instances instead of relying only on an in-memory map.
- Helped me learn why absence from `stripe.checkout.sessions.list` (especially with pagination or Stripe's idempotency retention window) does not prove the original creation failed, and why persistence failures must never fall through to return an unpersisted Stripe Checkout URL.

**What I changed or corrected**

- Replaced direct `markCheckoutCompleted` calls in `src/services/checkout.service.ts` with `markCheckoutAwaitingActivation` so only the webhook worker marks a Checkout session `completed` alongside the local `subscriptions` update.
- Updated `reconcileAbandonedCreatingCheckout` to paginate `stripe.checkout.sessions.list` (`limit: 100`) and preserve uncertain `creating` reservations when no match is found, only releasing reservations on definitive creation failures, confirmed pre-customer abandonment, or confirmed expiration.
- Replaced the fallthrough return in `executeStripeCheckoutCreation` with strict persistence verification that only returns an existing `open` row matching the exact `stripe_session_id` (and reconciles lost-claim `creating` rows before rejecting with `409 CHECKOUT_IN_PROGRESS`).
