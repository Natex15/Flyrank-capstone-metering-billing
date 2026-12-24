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

**What I learned**

- I learned that `supabase.auth.getClaims()` verifies the JWT signature instead of just decoding it, and that we should return `503` for auth or database outages instead of `401` or `403` so clients don't get falsely logged out during temporary infrastructure issues.
- I learned why capturing one PostgreSQL `clock_timestamp()` after acquiring the tenant's `SELECT ... FOR UPDATE` lock matters: if a request waits on a lock across a UTC month rollover, reusing that post-lock timestamp keeps the quota check and the inserted `usage_events.created_at` in the exact same month.
- I learned why keeping `express.json()` scoped to JSON routes instead of globally on `app` makes it easier to preserve raw request bodies for Stripe webhook verification later.
- I learned that when pricing isn't implemented yet, it's better to return an explicit `pending` cost state on `GET /usage` rather than returning placeholder or fake numbers.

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

**What I learned**

- I learned how Express `body-parser` classifies request body failures into specific error types like `entity.too.large` (`413`), `charset.unsupported` / `encoding.unsupported` (`415`), and `entity.parse.failed` (`400`), and why `utf-*` charsets are allowed for JSON under RFC 7159 while non-UTF charsets like `iso-8859-1` are rejected.
- I learned that `Retry-After` should only be included on `429` responses if retrying after the UTC monthly reset could actually succeed, which means checking both API call and token limits even when API quota fails first.
- I learned that PostgreSQL `JSONB` reorders object keys when storing and reading back JSON, so comparing replayed idempotent responses should check structural equality rather than raw key order.
- I confirmed in practice with real Supabase Auth users (Alice, Bob, and Charlie) that members of the same tenant share one usage total while separate tenants remain completely isolated.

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

**What I learned**

- I learned that we should never hold a PostgreSQL transaction open while calling an external API like Stripe. Using a `creating` -> `open` reservation row with a partial unique index prevents duplicate Checkout sessions without blocking database connections during network calls.
- I learned why temporary Stripe timeouts have to preserve the `creating` reservation: reusing the reservation's UUID as the Stripe idempotency key (`checkout:<uuid>`) makes retries safe so Stripe returns the same session instead of creating a second one.
- I learned that `POST /checkout` should only read pricing from our `plans` table and never trust client-supplied prices or upgrade the local subscription early before Stripe confirms payment.
- I learned that running overlapping queries with `Promise.all` on a single `pg` `PoolClient` triggers a deprecation warning and should be run sequentially inside a transaction instead.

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

**What I learned**

- I learned that marking a Checkout session `completed` before the webhook worker updates `subscriptions` leaves a race window where a user could create a second payable Checkout session while still showing as `Free`. Keeping an intermediate `awaiting_activation` state inside the partial unique index closes that gap until the webhook finalizes the upgrade.
- I learned how database-backed lease columns (`processing_claim_id` and `processing_claimed_until`) coordinate retries and abandoned-session recovery safely across multiple server instances, whereas an in-memory `Map` only protects a single Node process.
- I learned that not finding a session in `stripe.checkout.sessions.list` doesn't prove the original Checkout creation failed, so uncertain reservations should be preserved instead of marked `failed`, and we must never return a Stripe Checkout URL if persisting it to PostgreSQL failed.

**What I changed or corrected**

- Replaced direct `markCheckoutCompleted` calls in `src/services/checkout.service.ts` with `markCheckoutAwaitingActivation` so only the webhook worker marks a Checkout session `completed` alongside the local `subscriptions` update.
- Updated `reconcileAbandonedCreatingCheckout` to paginate `stripe.checkout.sessions.list` (`limit: 100`) and preserve uncertain `creating` reservations when no match is found, only releasing reservations on definitive creation failures, confirmed pre-customer abandonment, or confirmed expiration.
- Replaced the fallthrough return in `executeStripeCheckoutCreation` with strict persistence verification that only returns an existing `open` row matching the exact `stripe_session_id` (and reconciles lost-claim `creating` rows before rejecting with `409 CHECKOUT_IN_PROGRESS`).


### Session 12 - Stripe Webhook Processing, Subscription Synchronization, and Background Worker

**Date:** 2026-12-24

**What I worked on**

- Fixed the Checkout uncertain-creation followed by a rejected retry edge case in `src/services/checkout.service.ts` by tracking `isNewReservation` so only initial creation rejections mark a reservation `failed`, hardened `reconcileLostClaimCreationToOpen` in `src/repositories/checkout.repository.ts` so authoritative paid subscriptions take priority over late Checkout creation responses, and added a stateful regression test in `tests/checkout.test.ts`.
- Extended `src/config/env.ts` to validate `STRIPE_WEBHOOK_SECRET` (`whsec_...`) and configured raw-body Stripe webhook ingestion in `src/routes/webhook.routes.ts`, `src/controllers/webhook.controller.ts`, and `src/app.ts` with signature verification, live-mode rejection, unsupported event ignoring, sanitized payload storage, and `503` responses when PostgreSQL is unavailable.
- Implemented `src/repositories/webhook.repository.ts` (`insertWebhookEvent`, `claimNextWebhookEvent` using `FOR UPDATE SKIP LOCKED`, `verifyWebhookEventClaim`, `markWebhookProcessed`, `markWebhookFailed`, `scheduleWebhookRetry`, and `recoverAbandonedEvents`) and added subscription reconciliation helpers in `src/repositories/subscription.repository.ts`.
- Implemented authoritative Stripe subscription synchronization for `checkout.session.completed`, `customer.subscription.updated`, and `customer.subscription.deleted` in `src/services/webhook.service.ts` inside tenant-locked PostgreSQL transactions, plus the polling background worker with retries (`10s` / `30s`), abandoned timeout recovery (`5m`), structured `[WEBHOOK_ALERT]` logging, and graceful shutdown in `src/jobs/webhook.worker.ts` and `src/server.ts`.
- Added 21 automated webhook tests in `tests/webhook.test.ts` (bringing the suite to 77 passing tests across 5 files), verified a live Stripe test-mode upgrade (`Free` -> `Pro`), duplicate delivery protection, and live cancellation downgrade using `stripe listen` and the running server, and updated `docs/API.md` and `EVIDENCE.md`.

**How AI helped**

- Helped me learn why a definitive Stripe rejection on a retry of an existing `creating` reservation does not prove the earlier timed-out attempt failed, and why tracking `isNewReservation` prevents unlocking a second payable Checkout session.
- Helped me learn how `FOR UPDATE SKIP LOCKED` claims jobs safely across concurrent workers and how using `attempts` as a generation check inside the subscription-update transaction stops a stale worker from overwriting a newer worker's state.
- Helped me learn that newer Stripe API versions (`2026-12-16.endive`) expose subscription billing period bounds on `SubscriptionItem` rather than the top-level `Subscription` object, and how to read item-level period bounds with a safe fallback.

**What I learned**

- I learned that even a definitive Stripe error like an authentication failure on a retry doesn't tell us whether an earlier timed-out Checkout request actually created a session on Stripe, so we should only mark a reservation `failed` on a definitive failure of the initial creation attempt.
- I learned how `FOR UPDATE SKIP LOCKED` lets multiple background workers claim distinct webhook rows without blocking each other, and why verifying `status = 'processing' AND attempts = $2` inside the same transaction that updates `subscriptions`, `checkout_sessions`, and `webhook_events` guarantees both atomicity and protection against stale workers.
- I learned why webhook handlers shouldn't trust raw event payloads in arrival order or store sensitive customer fields: storing only minimal sanitized identifiers and always fetching the authoritative Stripe subscription state protects against out-of-order deliveries and stale cancellations downgrading newer subscriptions.
- I learned to keep background worker startup in `src/server.ts` instead of `src/app.ts` so automated tests importing `app` don't spin up polling loops unexpectedly, while still supporting graceful `SIGINT`/`SIGTERM` shutdown.

**What I changed or corrected**

- Updated `extractSubscriptionPeriod` in `src/services/webhook.service.ts` to read `current_period_start` and `current_period_end` from the matching `Stripe.SubscriptionItem` first with a top-level fallback after checking the installed Stripe SDK v23 (`2026-12-16.endive`) types.
- Expanded `isDatabaseUnavailableError` in `src/middleware/error.middleware.ts` to cover additional PostgreSQL connection error codes (`08001`, `08004`, `53300`) so ingestion outages consistently return `503 SERVICE_UNAVAILABLE`.
- Updated `docs/API.md` to document live-mode webhook rejection (`400 VALIDATION_ERROR`), retry timing, and demo monitoring of `[WEBHOOK_ALERT]` failure logs.


### Session 13 - Webhook Optimistic Concurrency Control and Unsupported Subscription States

**Date:** 2026-12-24

**What I worked on**

- Resolved the concurrent webhook subscription synchronization race where two workers processing distinct events for the same tenant could retrieve different Stripe states before acquiring the tenant lock and allow a delayed stale `active` response to overwrite a committed cancellation or `past_due` restriction.
- Created and applied `database/migrations/010_add_subscription_sync_version.sql` to add `sync_version BIGINT NOT NULL DEFAULT 0` (with `chk_subscriptions_sync_version_nonnegative`) to `subscriptions`.
- Updated `src/repositories/subscription.repository.ts` to select `sync_version` in `findSubscriptionDetailsByTenantId`, guard and increment `sync_version` in `updateSubscriptionToPro` and `downgradeSubscriptionToFree`, and add `restrictLinkedSubscriptionToUnpaid` and `incrementSubscriptionSyncVersion`.
- Updated both `handleCheckoutSessionCompleted()` and `handleSubscriptionLifecycleEvent()` in `src/services/webhook.service.ts` to resolve the tenant and read `sync_version` before retrieving the authoritative Stripe subscription state, compare `sync_version` after acquiring the tenant `FOR UPDATE` lock and verifying the webhook claim, roll back and retry with a fresh Stripe retrieval whenever `sync_version` changed while Stripe was in flight, and increment `sync_version` on every committed reconciliation (including reconciliations that intentionally leave the local subscription unchanged).
- Defined and implemented an explicit unsupported subscription state policy: unsupported Stripe statuses (such as `paused`, `trialing`, or unrecognized states) affecting the currently linked paid subscription immediately transition the local subscription to `Pro` (`unpaid`) so paid generation is blocked with `402 PAYMENT_REQUIRED` and duplicate Checkout creation is blocked with `409 ALREADY_SUBSCRIBED`, while unrelated or older subscriptions never overwrite a `Free` tenant or a newer active `Pro` subscription.
- Added 6 regression tests in `tests/webhook.test.ts` (bringing the suite to 83 passing tests across 5 test files) and updated `docs/DATABASE.md` (including the ERD), `docs/DESIGN.md`, `docs/API.md`, and `EVIDENCE.md`.

**How AI helped**

- Helped me learn how optimistic concurrency control with a monotonic `sync_version` column prevents a delayed Stripe API response from overwriting a newer committed subscription state across concurrent workers processing different webhook events for the same tenant.
- Helped me learn why `sync_version` has to be captured before calling Stripe and incremented even on reconciliations that intentionally leave the local subscription unchanged (such as a cancellation arriving while the tenant is still `Free`), so a delayed `checkout.session.completed` activation still detects the commit and re-fetches authoritative Stripe state.
- Helped me learn how transitioning the currently linked `Pro` subscription to local `unpaid` status for unsupported Stripe states like `paused` revokes active paid access immediately while keeping `stripe_sub_id` linked for clean future recovery or cancellation and preserving unrelated newer subscriptions.

**What I learned**

- I learned that protecting a single webhook row with `FOR UPDATE SKIP LOCKED` and claim-version checks only prevents duplicate processing of the *same* event; two workers processing *different* events for the same tenant still need optimistic concurrency control (`sync_version`) around the external Stripe read so a slower network response can never overwrite a newer commit.
- I learned why incrementing `sync_version` on intentional no-op reconciliations matters: if `customer.subscription.deleted` runs while the tenant is still `Free`, bumping `sync_version` signals any concurrent `checkout.session.completed` worker with an older `active` snapshot to roll back and re-query Stripe before committing.
- I learned that silently preserving existing local state on unexpected Stripe statuses like `paused` is unsafe when the tenant is already on `Pro`, because it leaves paid privileges active; restricting only the currently linked `stripe_sub_id` to `unpaid` blocks `POST /generate` (`402`) without risking downgrading a newer unrelated subscription.

**What I changed or corrected**

- Moved tenant resolution and `preTxSub` (`sync_version`) reads ahead of `stripe.subscriptions.retrieve` in both `handleCheckoutSessionCompleted()` and `handleSubscriptionLifecycleEvent()` (with a fallback discovery fetch in lifecycle handling that still re-reads `sync_version` before the authoritative reconciliation fetch).
- Replaced the silent pass-through branch for unsupported Stripe statuses in `src/services/webhook.service.ts` with `restrictLinkedSubscriptionToUnpaid` whenever `currentSub.stripeSubId === stripeSub.id`, while keeping `incrementSubscriptionSyncVersion` as a guaranteed commit step across all branches.
- Updated `docs/DATABASE.md`, `docs/DESIGN.md`, and `docs/API.md` to document `subscriptions.sync_version`, the optimistic concurrency retry flow, and the unsupported subscription state policy.


## Phase 4 - Pricing Calculations

### Session 14 - Usage Cost Calculation and Pricing Service

**Date:** 2026-12-24

**What I worked on**

- Created pinned simulated usage pricing constants in `src/config/pricing.ts` using `as const` with `version` (`"1.0.0"`), `currency` (`"USD"`), `unit` (`"microdollars"`), `microdollarsPerUsd` (`1_000_000`), and integer unit rates (`1,000` per API call, `2` per fresh input token, `1` per cached input token, and `8` per output token including reasoning).
- Extended `MonthlyUsageTotals` in `src/types/usage.types.ts` and `getMonthlyUsage()` in `src/repositories/usage.repository.ts` to aggregate `input_tokens`, `cached_input_tokens`, `output_tokens`, and `reasoning_tokens` alongside `api_calls` and total `tokens` using PostgreSQL `COALESCE(SUM(...::bigint), 0)` while keeping existing tenant isolation, UTC monthly boundaries, safe-integer validation, and quota enforcement unchanged.
- Created the pure pricing service `src/services/pricing.service.ts` implementing `calculateUsageCost()` with zero database, HTTP, or Stripe dependencies, exact `BigInt` intermediate arithmetic, single-billing of `outputTokens` (without double-counting `reasoningTokens`), and strict nonnegative safe-integer bounds validation.
- Replaced the pending cost placeholder with `CalculatedCostSummary` (`status: "calculated"`) in `src/types/usage.types.ts` and wired `calculateUsageCost(monthlyUsage)` into `getTenantMonthlyUsage()` in `src/services/usage.service.ts`.
- Added 16 automated unit and PostgreSQL/Express integration tests in `tests/pricing.test.ts` covering zero usage, fresh input, fully cached input, mixed input, reasoning tokens charged once, the 113,900 microdollar worked example, duplicate retries, rejected requests (`400`, `409`, `429`, `402`), tenant isolation, previous-month and next-month boundary exclusion, repeated `GET /usage` calls, and unsafe integer overflow handling, and updated `tests/metering.test.ts` to assert calculated costs.
- Verified hand-calculated totals against live compiled HTTP `GET /usage` responses over PostgreSQL and updated `docs/API.md`, `docs/DESIGN.md`, `README.md`, and `EVIDENCE.md`.

**How AI helped**

- Helped me learn why representing usage costs in integer microdollars (`$1 = 1,000,000 microdollars`) and evaluating intermediate products and sums with `BigInt` before validating `Number.MAX_SAFE_INTEGER` prevents both binary floating-point rounding errors and silent integer overflow.
- Helped me learn why `getMonthlyUsage()` should aggregate all token categories in a single tenant-scoped SQL query with `COALESCE(SUM(...::bigint), 0)` so quota totals and cost breakdowns always come from one consistent database snapshot and never overflow 32-bit or 64-bit SQL integer sums.
- Helped me learn why PostgreSQL requires an explicit type cast (`$1::uuid`) when the same bound parameter is reused across `UNION ALL` branches in SQL queries.

**What I learned**

- I learned that because `cachedInputTokens` is a subset of `inputTokens` and `reasoningTokens` is a subset of `outputTokens`, subtracting `inputTokens - cachedInputTokens` yields fresh input tokens cleanly and `outputTokens` already covers reasoning tokens, so adding `reasoningTokens` again would double-charge customers.
- I learned that pricing linearity means aggregating monthly `SUM(input_tokens)`, `SUM(cached_input_tokens)`, and `SUM(output_tokens)` across `usage_events` produces the exact same integer microdollar cost as pricing each event individually and summing afterward, with zero rounding discrepancy.
- I learned how keeping `calculateUsageCost()` as a pure function with zero database, HTTP, or Stripe imports makes unit testing edge cases like safe-integer overflow trivial while letting `errorMiddleware` surface unexpected overflow failures safely as a generic `500` without leaking internal details.

**What I changed or corrected**

- Updated `tests/pricing.test.ts`'s `beforeAll` seed query for previous-month and next-month boundary events to explicitly cast `$1::uuid` in each `UNION ALL` branch after PostgreSQL rejected the untyped parameter as `text` for UUID column `tenant_id`.
- Replaced the temporary `PendingCostSummary` (`status: "pending"`, `null` values) in `src/types/usage.types.ts`, `src/services/usage.service.ts`, `tests/metering.test.ts`, and `docs/API.md` with `CalculatedCostSummary` (`status: "calculated"` and exact integer microdollar fields) now that the pricing service is implemented.



## Final Hardening and Submission Preparation

### Session 15 - Test Environment Isolation, Safe Logging, Readiness Endpoint, and Submission Guide

**Date:** 2026-12-24

**What I worked on**

- Created the repository submission manifest in `capstone.yaml` declaring the run (`npm run dev`), seed (`npm run db:seed`), and test (`npm test`) commands, local base URL (`http://localhost:3000`), and API endpoints (`/health`, `/ready`, `/generate`, `/usage`, `/checkout`, `/webhooks/stripe`).
- Isolated the automated test environment onto a dedicated `TEST_DATABASE_URL` (backed locally by a Docker `postgres:16-alpine` container on port `5433`) by adding `src/utils/test-database.ts`, `tests/setup.ts` wired into `vitest.config.ts` (`setupFiles`), optional `TEST_DATABASE_URL` validation in `src/config/env.ts`, `.env.example` documentation, `scripts/setup-test-db.ts` (`npm run db:test:setup`), and a test-only blocking Stripe `HttpClient` in `src/config/stripe.ts` so unmocked live Stripe network requests fail immediately during tests.
- Created `src/utils/safe-logger.ts` and sanitized production and CLI error logging across `src/config/database.ts`, `src/middleware/error.middleware.ts`, `src/jobs/webhook.worker.ts`, `scripts/configure-stripe-price.ts`, `scripts/migrate.ts`, `scripts/seed.ts`, and `scripts/test-db.ts`, preserving `[WEBHOOK_ALERT]` exhaustion alerts while ensuring bearer tokens, authorization headers, PostgreSQL connection strings, Stripe keys, and webhook secrets are never logged.
- Added the unauthenticated PostgreSQL readiness endpoint `GET /ready` in `src/controllers/health.controller.ts` and `src/routes/health.routes.ts` executing `SELECT 1;` with a bounded 3-second timeout (`200 OK` when connected, `503 SERVICE_UNAVAILABLE` without internal details when unavailable) and updated `docs/API.md` and `docs/DESIGN.md`.
- Added a bounded 10-second shutdown timeout and `server.closeIdleConnections()` call to `src/server.ts` and verified clean live `SIGINT` shutdown (`exitCode: 0`).
- Added 13 new automated tests across `tests/health.test.ts` (readiness success, sanitized 503 failure, bounded timeout) and `tests/hardening.test.ts` (test database isolation normalization, blocked Stripe network client, and log redaction), bringing the suite to 112 passing tests across 7 files.
- Expanded `README.md` into a complete clean-machine evaluator guide including the Mermaid architecture diagram, tested Node/npm versions (`24.14.1` / `11.21.3`), full environment variable table, Supabase Auth + `tenant_memberships` SQL setup, Stripe CLI webhook workflow, isolated test DB instructions, and honest known limitations, then ran clean installation verification and all 5 behavioral acceptance probes and finalized `EVIDENCE.md`.

**How AI helped**

- Helped me learn why plain string equality is insufficient for database isolation checks and how normalizing protocols, default ports, loopback aliases (`localhost`, `127.0.0.1`, `[::1]`), credentials, and Supabase direct-vs-pooler project references prevents accidental writes against the application database.
- Helped me learn how a custom test-only `Stripe.HttpClient` blocks accidental live Stripe network requests globally across Vitest tests without interfering with local webhook signature verification or `vi.spyOn` mocks.
- Helped me learn how to structure bounded readiness probes (`Promise.race` with `.catch()` cleanup and `unref()` timers) and bounded graceful shutdown timeouts (`server.closeIdleConnections()`) so stalled dependencies or idle keep-alive sockets cannot hang health checks or process termination.
- Helped me learn how to centralize structured error logging in `src/utils/safe-logger.ts` so only safe operation identifiers and error codes are recorded while raw dependency error messages and secrets are excluded.

**What I learned**

- I learned that isolating Vitest onto a dedicated `TEST_DATABASE_URL` makes automated tests both safer (preventing `claimNextWebhookEvent` or temporary test rows from ever touching the application database) and dramatically faster (the full 112-test suite dropped to ~3.6 seconds against a local Docker PostgreSQL test database).
- I learned that TLS configuration needs to differentiate between remote hosts (where verified CA TLS must always be enforced regardless of URL query parameters) and local loopback test databases (where Supabase's bundled CA certificate doesn't apply unless an explicit TLS `sslmode` is configured).
- I learned that in Vitest setup files, storing the original `DATABASE_URL` on a process-scoped symbol prevents false-positive isolation rejections if a worker process is reused across test files after `process.env.DATABASE_URL` has been reassigned to `TEST_DATABASE_URL`.
- I learned that PostgreSQL `JSONB` normalizes object key order when storing `response_body`, so verifying idempotency replay requires semantic deep equality rather than raw serialized key-order string comparison.

**What I changed or corrected**

- Fixed an initial oversight in `areSameDatabaseTarget()` inside `src/utils/test-database.ts` where comparing `(host, port, database)` before checking `supabaseProjectRef` falsely rejected two distinct Supabase projects sharing the same regional pooler hostname (`aws-0-<region>.pooler.supabase.com:6543/postgres`); updated it to compare `supabaseProjectRef` directly whenever both URLs identify Supabase projects.
- Corrected the TypeScript return type on `BlockedTestStripeHttpClient.makeRequest()` in `src/config/stripe.ts` after an initial suggestion used `Stripe.HttpClientResponseInterface` (which is not exported on the `Stripe` namespace in Stripe SDK v23) instead of `Stripe.HttpClientResponse`, and updated `tests/hardening.test.ts` to inspect Stripe's wrapped `StripeConnectionError.detail.message` when verifying blocked test network calls.
- Updated `buildSslConfig()` in `src/config/database.ts` after realizing unconditional CA enforcement would break local loopback PostgreSQL test databases, keeping strict `rejectUnauthorized: true` + CA enforcement for all remote connections while allowing plain local loopback connections unless `sslmode` explicitly requires TLS.
