# Usage Metering & Billing Engine — API Contract

## 1. Overview

This API lets client applications simulate billable AI requests, retrieve monthly usage and calculated costs, initiate Stripe subscription checkouts, and receive Stripe webhook events. It also provides a health check endpoint to verify that the service is running.

- **Local base URL:** `http://localhost:3000`
- **Data format:** Requests and responses use JSON (`Content-Type: application/json`).
- **Naming convention:** JSON properties use `camelCase` (for example, `tenantId`, `inputTokens`, `cachedInputTokens`, and `createdAt`). The application layer translates these fields to and from `snake_case` PostgreSQL columns.
- **Tenant isolation:** Each authenticated user can only access the usage and subscription data of the tenant they belong to. The backend derives the tenant identity and role from the verified Supabase Auth access token and the user's `tenant_memberships` record. Client-supplied tenant identifiers (such as an unexpected `tenantId` field in request bodies or query parameters) are rejected with HTTP `400`.

## 2. Authentication

### 2.1 Supabase Authentication and Tenant Authorization

Protected endpoints authenticate callers using a Supabase Auth JWT access token passed in the `Authorization` header:

```text
Authorization: Bearer <supabase-access-token>
```

For each protected request, the backend follows this flow:
- Extract the Bearer access token from the `Authorization` header.
- Verify the token using Supabase Auth's supported verification mechanism (such as `supabase.auth.getClaims()`), returning HTTP `401` if the token is missing, invalid, or expired.
- Retrieve the authenticated user ID (`sub` claim) from the verified token payload.
- Look up the user's record in `tenant_memberships` to resolve their tenant ID and application role (`owner` or `member`), returning HTTP `403` if no membership exists.
- Check that the user's role satisfies the endpoint's required permissions, returning HTTP `403` if the caller is not authorized for that action.
- Execute the operation strictly within the authorized tenant's scope and reject any unexpected client-supplied tenant identifier with HTTP `400`.

Supabase Auth handles user authentication (email and password sign-in, token issuance, and session management), while the Express backend enforces tenant resolution and role-based access control. Supabase's built-in `authenticated` database role is distinct from this application's `owner` and `member` tenant roles. For the capstone, demonstration users and tenant memberships are seeded rather than created through public registration endpoints.

### 2.2 Stripe Webhook Verification

The `POST /webhooks/stripe` endpoint does not use Supabase access tokens or tenant membership authentication because Stripe is an independent service delivering events rather than an authenticated tenant user. Instead, the backend verifies the authenticity and integrity of the incoming request using the raw request body, the `Stripe-Signature` header, and Stripe's webhook endpoint signing secret before storing or processing the event.

- Reject requests with missing or invalid signatures using HTTP `400`.
- Store verified events with a `pending` status for background worker processing.

## 3. Available Endpoints

| Method | Endpoint | Authentication | Required Role | Purpose |
| ------ | -------- | -------------- | ------------- | ------- |
| GET | `/health` | Public | None | Check whether the service is running |
| POST | `/generate` | Supabase access token | `member`, `owner` | Simulate a billable AI generation and record usage |
| GET | `/usage` | Supabase access token | `member`, `owner` | Retrieve current monthly usage and calculated costs |
| POST | `/checkout` | Supabase access token | `owner` | Create a Stripe Checkout session |
| POST | `/webhooks/stripe` | Stripe signature | None (Stripe) | Receive Stripe subscription events |

## 4. HTTP Status Codes

| Status Code | Meaning | When Returned |
| ----------- | ------- | ------------- |
| 200 | OK | Successful request, including usage retrieval and successful `/generate` calls (including identical retries) |
| 201 | Created | A new resource was created |
| 400 | Bad Request | Invalid request data (such as invalid token quantities or unexpected fields like `tenantId`) or invalid Stripe webhook signature |
| 401 | Unauthorized | Missing access token, invalid access token, or expired access token |
| 402 | Payment Required | Payment or subscription action is required |
| 403 | Forbidden | Authenticated user has no tenant membership or lacks the required role/permissions for the operation (for example, a `member` calling `POST /checkout`) |
| 404 | Not Found | Unknown resource |
| 409 | Conflict | Idempotency key reused with different request data |
| 429 | Too Many Requests | Monthly API call or token quota exceeded |
| 500 | Internal Server Error | Unexpected server failure |
| 503 | Service Unavailable | Required infrastructure temporarily unavailable |

## 5. Generate

### 5.1 Endpoint

- **Method & Path:** `POST /generate`
- **Authentication:** Required (Supabase Auth JWT access token)
- **Permitted Roles:** `member`, `owner` (resolved from `tenant_memberships`)
- **Purpose:** Simulates a billable AI generation request for the authenticated user's tenant. Each accepted request consumes exactly `1` API call and `inputTokens + outputTokens` total AI tokens, enforces the tenant's monthly quotas, and records a `usage_events` entry.

### 5.2 Required Headers

| Header | Required | Description |
| ------ | -------- | ----------- |
| `Authorization` | Yes | `Bearer <supabase-access-token>` used to authenticate the caller and derive the tenant and role |
| `Content-Type` | Yes | Must be `application/json` |
| `Idempotency-Key` | Yes | Client-generated key identifying a logical generation request and its retries (nonempty string, maximum 128 characters, no whitespace; e.g., a UUID) |

The client must generate a new `Idempotency-Key` for every new logical operation and reuse the exact same key only when retrying that same operation.

### 5.3 Request Body

All four simulated token fields are explicit and required:

| Field | Type | Required | Description |
| ----- | ---- | -------- | ----------- |
| `inputTokens` | Integer | Yes | Total input tokens for the simulated generation |
| `cachedInputTokens` | Integer | Yes | Subset of `inputTokens` served from prompt cache |
| `outputTokens` | Integer | Yes | Total output tokens generated |
| `reasoningTokens` | Integer | Yes | Subset of `outputTokens` used for reasoning |

Total tokens consumed by a request are calculated as `inputTokens + outputTokens`. `cachedInputTokens` and `reasoningTokens` are subsets used for cost calculation and do not add extra tokens on top of `inputTokens` and `outputTokens`.

#### Example Request

```http
POST /generate HTTP/1.1
Host: localhost:3000
Authorization: Bearer <supabase-access-token>
Content-Type: application/json
Idempotency-Key: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d

{
  "inputTokens": 1800,
  "cachedInputTokens": 600,
  "outputTokens": 950,
  "reasoningTokens": 250
}
```

### 5.4 Validation Rules

Validation is enforced across three layers: Zod at the API boundary (for clear client errors), the business service layer (for quotas and subscription rules), and PostgreSQL constraints (for persistent data integrity).

- `Idempotency-Key` header must be present, nonempty, at most 128 characters long, and contain no whitespace.
- All four token fields (`inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningTokens`) must be present and must be integer numeric values (strings, non-integer numeric values such as `100.5`, booleans, and `null` are rejected; note that JavaScript's JSON parser treats `100` and `100.0` as the same numeric integer value).
- `inputTokens >= 0` and within the PostgreSQL 32-bit signed `INTEGER` range (`<= 2147483647`).
- `0 <= cachedInputTokens <= inputTokens`.
- `outputTokens >= 0` and within the PostgreSQL 32-bit signed `INTEGER` range (`<= 2147483647`).
- `0 <= reasoningTokens <= outputTokens`.
- Unexpected or unauthorized fields (such as `tenantId`) are strictly rejected.

Any request that fails validation returns `400 Bad Request`, does not create a `usage_events` row, and does not consume the `Idempotency-Key`.

### 5.5 Successful Response

- **HTTP Status:** `200 OK`

Assuming a Free-plan tenant (`1,000` API calls / `100,000` tokens monthly limits) starts the month with `145` API calls used and `32,400` tokens used, submitting the example request above consumes `1` API call and `1,800 + 950 = 2,750` tokens:

```json
{
  "data": {
    "eventId": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    "consumed": {
      "apiCalls": 1,
      "tokens": 2750
    },
    "usage": {
      "apiCalls": {
        "used": 146,
        "limit": 1000,
        "remaining": 854
      },
      "tokens": {
        "used": 35150,
        "limit": 100000,
        "remaining": 64850
      }
    }
  }
}
```

- `consumed` reports the API calls and tokens used by this specific request.
- `usage` reports the tenant's cumulative UTC monthly totals after recording this request.

### 5.6 Idempotency Behavior

Idempotency is scoped per tenant using the composite unique constraint `(tenant_id, idempotency_key)` on `usage_events`. Different tenants may independently use the same key value without colliding.

| `Idempotency-Key` | Request Body | Expected Behavior |
| ----------------- | ------------ | ----------------- |
| New | Valid | Validate, enforce quotas, persist the usage event and response, and return `200 OK` |
| Existing | Identical validated values | Return `200 OK` with the original stored `response_body` without recording additional usage or recalculating newer totals |
| Existing | Different validated values | Return `409 Conflict` (`IDEMPOTENCY_KEY_CONFLICT`) without creating a usage event |
| Missing or empty / invalid | Valid | Return `400 Bad Request` without creating a usage event |

- **Duplicate detection before quota enforcement:** Existing keys are checked before quota checks so retrying an already-succeeded request (even one that consumed the final unit of quota) safely replays the original `200 OK` response.
- **Failed requests do not consume keys:** Requests rejected due to authentication, validation, or quota errors are not persisted in `usage_events`, so the key is not reserved.

### 5.7 Quota Enforcement

Every new generation request is checked against both of the tenant's current UTC calendar month limits independently:

```text
currentApiCalls + 1 <= monthlyApiLimit
currentTokens + (inputTokens + outputTokens) <= monthlyTokenLimit
```

- **Exact boundary allowed:** Requests whose projected total equals the limit (`projected == limit`) are accepted; requests exceeding the limit (`projected > limit`) are rejected.
- **All-or-nothing rejection:** Both checks must pass. If either the API call quota or the token quota would be exceeded, the entire request is rejected with `429 Too Many Requests` and **no partial usage is recorded**.
- **Deterministic error priority:** If a request would exceed both quotas at the same time, the backend evaluates them in a fixed order: (1) check API call quota (`API_QUOTA_EXCEEDED`), then (2) check token quota (`TOKEN_QUOTA_EXCEEDED`), returning the first applicable error.
- **`Retry-After` header:** `429` responses include a `Retry-After` header (in seconds) indicating how long until the next UTC calendar month quota reset when retrying after reset would succeed.

### 5.8 Error Responses

| Status Code | Error Code | When Returned |
| ----------- | ---------- | ------------- |
| `400` | `VALIDATION_ERROR` | Invalid or missing token fields, negative numbers, `cachedInputTokens > inputTokens`, `reasoningTokens > outputTokens`, non-integer or out-of-range values, unexpected fields (e.g., `tenantId`), or missing/empty/invalid `Idempotency-Key` header |
| `401` | `UNAUTHORIZED` | Missing, invalid, or expired Supabase access token |
| `402` | `PAYMENT_REQUIRED` | Tenant subscription status (`past_due` or `unpaid`) requires payment before billable generation (see Section 9.4) |
| `403` | `FORBIDDEN` | Authenticated user has no `tenant_memberships` record or lacks an allowed role |
| `409` | `IDEMPOTENCY_KEY_CONFLICT` | `Idempotency-Key` was already used for this tenant with different request token values |
| `429` | `API_QUOTA_EXCEEDED` | Adding `1` API call would exceed `monthly_api_limit` |
| `429` | `TOKEN_QUOTA_EXCEEDED` | Adding `inputTokens + outputTokens` would exceed `monthly_token_limit` |
| `500` | `INTERNAL_SERVER_ERROR` | Unexpected server error |
| `503` | `SERVICE_UNAVAILABLE` | Required backing infrastructure is temporarily unavailable |

#### Example — Conflicting Idempotency Key (`409 Conflict`)

```json
{
  "error": {
    "code": "IDEMPOTENCY_KEY_CONFLICT",
    "message": "This idempotency key was already used with different request data."
  }
}
```

#### Example — API Quota Exhausted (`429 Too Many Requests`)

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
Retry-After: 820800

{
  "error": {
    "code": "API_QUOTA_EXCEEDED",
    "message": "Monthly API call quota exceeded.",
    "details": {
      "used": 1000,
      "limit": 1000,
      "requested": 1,
      "remaining": 0,
      "resetAt": "2027-01-01T00:00:00Z"
    }
  }
}
```

#### Example — Token Quota Exhausted (`429 Too Many Requests`)

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
Retry-After: 820800

{
  "error": {
    "code": "TOKEN_QUOTA_EXCEEDED",
    "message": "Monthly AI token quota exceeded.",
    "details": {
      "used": 98500,
      "limit": 100000,
      "requested": 2750,
      "remaining": 1500,
      "resetAt": "2027-01-01T00:00:00Z"
    }
  }
}
```

#### Example — Invalid Request (`400 Bad Request`)

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed.",
    "details": {
      "field": "cachedInputTokens",
      "reason": "cachedInputTokens must be between 0 and inputTokens."
    }
  }
}
```

## 6. Monthly Usage

### 6.1 Endpoint

- **Method & Path:** `GET /usage`
- **Authentication:** Required (Supabase Auth JWT access token)
- **Permitted Roles:** `member`, `owner` (resolved from `tenant_memberships`)
- **Purpose:** Returns the authenticated tenant's current subscription plan and status, current UTC calendar month window, organization-wide API call and token consumption, remaining quotas, and calculated usage costs.
- Does not accept a request body, `Idempotency-Key`, or client-supplied `tenantId` (any unexpected `tenantId` query parameter is rejected with `400 Bad Request`).

### 6.2 Required Headers

| Header | Required | Description |
| ------ | -------- | ----------- |
| `Authorization` | Yes | `Bearer <supabase-access-token>` used to authenticate the caller and derive the tenant and role |

#### Example Request

```http
GET /usage HTTP/1.1
Host: localhost:3000
Authorization: Bearer <supabase-access-token>
```

### 6.3 Monthly Usage Calculation

- **UTC calendar month boundaries:** Usage is aggregated across the tenant's `usage_events` within the current UTC calendar month using a half-open interval `[period.start, period.end)`:
  - `period.start`: First instant of the current UTC month (`YYYY-MM-01T00:00:00Z`, inclusive: `created_at >= period.start`).
  - `period.end`: First instant of the next UTC month (`created_at < period.end`, exclusive).
- **Organization-wide aggregation:** Totals sum all events belonging to the tenant (`tenant_id`), shared across all members of that tenant, and retain historical events even if an individual user is deleted.
  - `apiCalls.used`: Sum of `api_calls` for the period.
  - `tokens.used`: Sum of `input_tokens + output_tokens` for the period.
- **Remaining allowance:** Calculated as `Math.max(0, limit - used)` for both API calls and tokens.
- **Calculated usage cost:** Expressed as integer `microdollars` in `USD` (avoiding floating-point rounding errors) broken down into `apiCalls`, `tokens`, and `total`. Pricing rates are provisional until established during the cost calculation phase; this figure represents calculated usage cost and is distinct from any flat monthly subscription fee.
- **Post-downgrade behavior:** If a tenant downgrades to a plan with lower limits after accumulating higher usage earlier in the same UTC month (for example, `5,000` API calls used on Pro, then downgraded to Free with a `1,000` limit), historical usage is preserved in full while `remaining` is clamped to `0` rather than returning a negative number:

```json
{
  "used": 5000,
  "limit": 1000,
  "remaining": 0
}
```

- **Empty usage behavior:** If a tenant has no `usage_events` in the current UTC month (such as a newly created tenant or at the start of a new month), the endpoint still returns `200 OK` with `used: 0`, `remaining` equal to the plan's full monthly `limit`, and all `cost` values (`apiCalls`, `tokens`, `total`) set to `0`.

### 6.4 Successful Response

- **HTTP Status:** `200 OK`

#### Example — Tenant With Recorded Usage (Illustrative Cost Amounts)

```json
{
  "data": {
    "plan": "Free",
    "subscriptionStatus": "active",
    "period": {
      "start": "2026-12-01T00:00:00Z",
      "end": "2027-01-01T00:00:00Z"
    },
    "usage": {
      "apiCalls": {
        "used": 146,
        "limit": 1000,
        "remaining": 854
      },
      "tokens": {
        "used": 35150,
        "limit": 100000,
        "remaining": 64850
      }
    },
    "cost": {
      "currency": "USD",
      "unit": "microdollars",
      "apiCalls": 14600,
      "tokens": 82000,
      "total": 96600
    }
  }
}
```

#### Example — Tenant With No Usage Events

```json
{
  "data": {
    "plan": "Free",
    "subscriptionStatus": "active",
    "period": {
      "start": "2026-12-01T00:00:00Z",
      "end": "2027-01-01T00:00:00Z"
    },
    "usage": {
      "apiCalls": {
        "used": 0,
        "limit": 1000,
        "remaining": 1000
      },
      "tokens": {
        "used": 0,
        "limit": 100000,
        "remaining": 100000
      }
    },
    "cost": {
      "currency": "USD",
      "unit": "microdollars",
      "apiCalls": 0,
      "tokens": 0,
      "total": 0
    }
  }
}
```

### 6.5 Error Responses

| Status Code | Error Code | When Returned |
| ----------- | ---------- | ------------- |
| `400` | `VALIDATION_ERROR` | Unexpected query parameters such as a client-supplied `tenantId` |
| `401` | `UNAUTHORIZED` | Missing, invalid, or expired Supabase access token |
| `403` | `FORBIDDEN` | Authenticated user has no `tenant_memberships` record |
| `500` | `INTERNAL_SERVER_ERROR` | Unexpected server error |
| `503` | `SERVICE_UNAVAILABLE` | Required backing infrastructure is temporarily unavailable |

## 7. Stripe Checkout

### 7.1 Endpoint

- **Method & Path:** `POST /checkout`
- **Authentication:** Required (Supabase Auth JWT access token)
- **Permitted Roles:** `owner` only (resolved from `tenant_memberships`; `member` callers receive `403 Forbidden`)
- **Stripe Environment:** Test mode only
- **Purpose:** Creates a Stripe-hosted Checkout session so a tenant owner can upgrade from the `Free` plan to the `Pro` plan.

Creating a Checkout session does **not** immediately upgrade the tenant's subscription. The local subscription remains unchanged until Stripe confirms the payment and our background worker processes the verified webhook event (eventual consistency).

### 7.2 Required Headers

| Header | Required | Description |
| ------ | -------- | ----------- |
| `Authorization` | Yes | `Bearer <supabase-access-token>` used to authenticate the caller and verify `owner` role |
| `Content-Type` | Yes | Must be `application/json` |
| `Idempotency-Key` | Yes | Client-generated key identifying a logical Checkout creation request and its retries (nonempty string, maximum 128 characters, no whitespace) |

### 7.3 Request Body

For this capstone, `Pro` is the only supported upgrade target, and `plan` is the only accepted field:

| Field | Type | Required | Allowed Value | Description |
| ----- | ---- | -------- | ------------- | ----------- |
| `plan` | String | Yes | `"Pro"` | Target subscription plan to purchase |

#### Example Request

```http
POST /checkout HTTP/1.1
Host: localhost:3000
Authorization: Bearer <supabase-access-token>
Content-Type: application/json
Idempotency-Key: checkout-9f4e2a10-6b8c-4d1e-9a3f-1c2b3d4e5f6a

{
  "plan": "Pro"
}
```

### 7.4 Validation and Authorization

- **Authentication & Role:** Caller must provide a valid Supabase access token (`401` if missing/invalid/expired), belong to a tenant, and hold the `owner` role (`403` if no membership or role is `member`).
- **Plan validation:** `plan` must be `"Pro"`. Missing, non-string, or unsupported plan names return `400 Bad Request`.
- **Server-controlled pricing and identifiers:** The backend loads the `Pro` plan's `stripe_price_id` from the `plans` table and the tenant's `stripe_customer_id` from the `tenants` table. Client-supplied fields such as `tenantId`, `userId`, `price`, `monthlyPriceCents`, `stripePriceId`, `stripeCustomerId`, `role`, or `subscriptionStatus` are strictly rejected with `400 Bad Request`.
- **Existing Stripe customer handling:**
  - If the tenant already has a `stripe_customer_id`, the backend passes it when creating the Stripe Checkout session.
  - If the tenant does not have a `stripe_customer_id` yet, the backend creates a Stripe customer in a retry-safe manner (or creates one through Stripe Checkout) and persists the returned customer ID on `tenants`.
  - The session also sets `client_reference_id` to the tenant's ID and configures server-side `success_url` and `cancel_url`.
- **Subscription state check:** If the tenant already has an active `Pro` subscription, the request is rejected with `409 Conflict` (`ALREADY_SUBSCRIBED`).

### 7.5 Successful Response

- **HTTP Status:** `200 OK`

```json
{
  "data": {
    "checkoutSessionId": "cs_test_a1b2c3d4e5f6g7h8i9j0",
    "checkoutUrl": "https://checkout.stripe.com/c/pay/cs_test_a1b2c3d4e5f6g7h8i9j0"
  }
}
```

The client opens `checkoutUrl` to complete payment in Stripe test mode. No changes are written to `subscriptions` at this step because the customer may still cancel, close the browser, or enter a declined test card.

### 7.6 Idempotency Behavior

Checkout idempotency prevents network retries or repeated clicks from creating multiple payable Checkout sessions and duplicate subscriptions:

- **Tenant-scoped Stripe request key:** The backend derives an outbound Stripe idempotency key scoped to the tenant and operation from the caller's `Idempotency-Key` and reuses it when retrying the same logical Checkout request.
- **Identical retry:** Retrying `POST /checkout` with the same `Idempotency-Key` and identical parameters returns the original valid Checkout session (`200 OK`) before treating the request as a separate pending Checkout.
- **Conflicting reuse:** Reusing an existing `Idempotency-Key` with different request parameters returns `409 Conflict` (`IDEMPOTENCY_KEY_CONFLICT`).
- **Coordinated session tracking:** While a distinct payable Checkout session is already open for the same tenant, a new request with a different `Idempotency-Key` is rejected with `409 Conflict` (`CHECKOUT_IN_PROGRESS`).
- **Separate from `usage_events`:** Checkout idempotency keys are never stored in `usage_events` because creating a Checkout session is not billable API usage.

| Operation | Idempotency Identifier | What It Protects Against |
| --------- | ---------------------- | ------------------------ |
| Usage metering (`POST /generate`) | `(tenant_id, idempotency_key)` | Duplicate billable usage recording |
| Checkout creation (`POST /checkout`) | Tenant-scoped Stripe request key | Duplicate Checkout session creation on retries |
| Webhook processing (`POST /webhooks/stripe`) | `stripe_event_id` | Duplicate webhook event processing |

### 7.7 Error Responses

| Status Code | Error Code | When Returned |
| ----------- | ---------- | ------------- |
| `400` | `VALIDATION_ERROR` | Invalid or missing `plan`, missing/invalid `Idempotency-Key`, or unexpected fields (e.g., `price`, `stripePriceId`, `tenantId`) |
| `401` | `UNAUTHORIZED` | Missing, invalid, or expired Supabase access token |
| `403` | `FORBIDDEN` | Authenticated user has no tenant membership or is a `member` instead of an `owner` |
| `409` | `ALREADY_SUBSCRIBED` | Tenant already has an active `Pro` subscription |
| `409` | `CHECKOUT_IN_PROGRESS` | Another distinct payable Checkout session is already pending for this tenant |
| `409` | `IDEMPOTENCY_KEY_CONFLICT` | `Idempotency-Key` was already used with conflicting request parameters |
| `500` | `INTERNAL_SERVER_ERROR` | Unexpected application error |
| `503` | `SERVICE_UNAVAILABLE` | Stripe API or required backing infrastructure is temporarily unavailable |

#### Example — Already Subscribed (`409 Conflict`)

```json
{
  "error": {
    "code": "ALREADY_SUBSCRIBED",
    "message": "Your tenant already has an active Pro subscription."
  }
}
```

#### Example — Checkout In Progress (`409 Conflict`)

```json
{
  "error": {
    "code": "CHECKOUT_IN_PROGRESS",
    "message": "A Checkout session is already in progress for this tenant."
  }
}
```

#### Example — Stripe Unavailable (`503 Service Unavailable`)

```json
{
  "error": {
    "code": "SERVICE_UNAVAILABLE",
    "message": "Stripe Checkout is temporarily unavailable. Please try again later."
  }
}
```

## 8. Stripe Webhooks

### 8.1 Endpoint

- **Method & Path:** `POST /webhooks/stripe`
- **Authentication:** Stripe webhook signature (`Stripe-Signature` header)
- **Supabase JWT:** Not required (Stripe is the caller, not an authenticated tenant user)
- **Request Format:** Raw JSON payload bytes as delivered by Stripe
- **Purpose:** Receives Stripe test-mode subscription lifecycle events, verifies authenticity, durably persists supported events for asynchronous background processing, and acknowledges delivery.

### 8.2 Signature Verification

- **Raw request body requirement:** This route must capture the exact raw request body bytes before standard JSON body parsing (`express.json()`) runs. Re-serializing parsed JSON can alter whitespace or key formatting and break Stripe's HMAC signature check.
- **Verification step:** Using the raw request body, the `Stripe-Signature` header, and the configured webhook signing secret, the backend verifies the event before reading or storing it.
- **Rejection:** Requests with a missing or invalid `Stripe-Signature` header are rejected immediately with `400 Bad Request` (`INVALID_WEBHOOK_SIGNATURE`) and are not stored in `webhook_events`.

### 8.3 Supported Events

| Stripe Event Type | Application Responsibility |
| ----------------- | -------------------------- |
| `checkout.session.completed` | Associate and synchronize a completed Checkout subscription |
| `customer.subscription.updated` | Synchronize subscription status, renewal, or billing period changes |
| `customer.subscription.deleted` | Remove ended `Pro` entitlement and restore `Free` access |

- **`checkout.session.completed`:** Identifies the tenant from the trusted Checkout association, retrieves the corresponding Stripe subscription, confirms the Stripe customer belongs to the expected tenant, verifies the subscription contains our configured `Pro` `stripe_price_id`, confirms the subscription state qualifies for `Pro` access (initially scoped to immediate card-based test payments), updates the local subscription, and marks the event processed.
- **`customer.subscription.updated`:** Synchronizes changes such as renewals, overdue payments (`past_due`), unpaid states (`unpaid`), payment recovery back to `active`, scheduled cancellations, and period updates. An update event does not automatically mean the plan changed.
- **`customer.subscription.deleted`:** Confirms the event refers to the tenant's current paid subscription (preventing a stale cancellation from downgrading a newer subscription), restores the tenant to `Free` (`active`), and preserves all historical monthly usage.
- **Unsupported events:** Any other verified Stripe event type is ignored safely and acknowledged with `200 OK` so Stripe does not keep retrying unhandled event types.

### 8.4 Event Persistence and Deduplication

- **Durable storage before acknowledgment:** For supported events, the backend inserts a record into `webhook_events` with `status = 'pending'` **before** returning `200 OK`. If PostgreSQL is unavailable and the event cannot be persisted, the backend returns `503 Service Unavailable` so Stripe retries later instead of silently losing the event.
- **Deduplication via `stripe_event_id`:** `webhook_events.stripe_event_id` has a `UNIQUE` constraint. If Stripe delivers the same verified event multiple times (whether the existing row is `pending`, `processing`, `processed`, or `failed`), no second database record or duplicate processing job is created, and the endpoint returns `200 OK`.

### 8.5 Successful Acknowledgment

- **HTTP Status:** `200 OK`

```json
{
  "received": true
}
```

Returned once a supported event is durably stored in `webhook_events`, when a verified duplicate event already exists, or when a verified event type is unsupported and safely ignored.

### 8.6 Background Processing

- **Asynchronous worker:** A background worker claims `pending` events from `webhook_events` and reconciles the tenant's local `subscriptions` record (eventual consistency).
- **Retries and failure alerts:**
  - Temporary failures increment `attempts` (up to a maximum of `3` attempts) and schedule a retry via `next_attempt_at`.
  - Abandoned `processing` attempts are recovered after a timeout so crashed workers do not leave events stuck.
  - Events that exhaust all `3` attempts remain stored with `status = 'failed'` and a sanitized `error_message` (no secrets or sensitive customer data) and trigger a failure alert.
- **Out-of-order event handling:** Because Stripe does not guarantee delivery order (for example, a cancellation arriving before an activation), the worker does not blindly apply raw event payloads in arrival order. Instead, it retrieves the current authoritative subscription state from Stripe, verifies tenant ownership, coordinates updates affecting the same tenant, and ensures stale subscription IDs cannot override newer subscriptions.
- **Atomic database updates:** Updating `subscriptions` and marking the `webhook_events` row as `processed` (setting `processed_at`) execute inside a single PostgreSQL transaction (`BEGIN ... COMMIT`, rolling back both changes on failure). This prevents a crash between steps from leaving a tenant upgraded while the event stays unprocessed.

### 8.7 Error Responses

| Status Code | Error Code | When Returned |
| ----------- | ---------- | ------------- |
| `400` | `INVALID_WEBHOOK_SIGNATURE` | Missing or invalid `Stripe-Signature` header or signature verification failure |
| `500` | `INTERNAL_SERVER_ERROR` | Unexpected server failure |
| `503` | `SERVICE_UNAVAILABLE` | PostgreSQL is temporarily unavailable and the verified event could not be durably stored |

#### Example — Invalid Signature (`400 Bad Request`)

```json
{
  "error": {
    "code": "INVALID_WEBHOOK_SIGNATURE",
    "message": "Stripe webhook signature verification failed."
  }
}
```

## 9. Subscription and Quota Policies

### 9.1 Subscription Status Mapping

Local subscription statuses are restricted to `active`, `past_due`, `unpaid`, and `canceled`. Stripe subscription states map to application behavior as follows:

| Stripe Subscription State | Local Plan & Status | New Billable Requests (`POST /generate`) |
| ------------------------- | ------------------- | ---------------------------------------- |
| `active` (with recognized `Pro` price) | `Pro`, `active` | Allowed within `Pro` monthly quotas |
| `past_due` | `Pro`, `past_due` | Blocked with `402 Payment Required` |
| `unpaid` | `Pro`, `unpaid` | Blocked with `402 Payment Required` |
| `canceled` | `Free`, `active` | Allowed within `Free` monthly quotas |
| `incomplete` | Existing eligible plan unchanged (no new `Pro` access) | Governed by existing eligible plan |
| `incomplete_expired` | Existing eligible plan unchanged (no `Pro` access) | Governed by existing eligible plan |

Trials and paused subscriptions are outside initial scope. Any unexpected Stripe status is handled explicitly without granting paid access.

### 9.2 Upgrade Behavior

- Upgrades from `Free` to `Pro` are asynchronous: `POST /checkout` only creates the Stripe Checkout session, and `Pro` limits (`10,000` API calls and `1,000,000` tokens per UTC calendar month) take effect once the background worker processes the verified webhook event and updates `subscriptions`.
- Existing usage recorded earlier in the same UTC calendar month is retained and evaluated against the new `Pro` limits.

### 9.3 Downgrade Behavior

- **Ended subscription:** When a `Pro` subscription ends (`customer.subscription.deleted` / `canceled`), the tenant returns to `Free` (`active`) with `1,000` API calls and `100,000` tokens monthly limits.
- **Preserved history and clamped remaining quota:** Usage events already recorded during the current UTC month are never deleted. If existing usage exceeds the `Free` plan's limits, `remaining` is clamped to `0` (`Math.max(0, limit - used)`) and new `POST /generate` requests are rejected with `429 Too Many Requests` until the next UTC month or a new upgrade.
- **Scheduled cancellation vs. ended subscription:** If a customer cancels mid-period (for example, canceling on January 10 while paid through January 31) and Stripe keeps the subscription `active` until the end of the billing period, the tenant retains `Pro` access until the subscription actually ends on January 31.
- **Stale event protection:** A cancellation event is only applied if it matches the tenant's current paid `stripe_sub_id`, preventing an old subscription's cancellation from downgrading a newer active subscription.

### 9.4 Payment Restrictions

This API distinguishes payment-related subscription blocks (`402`) from monthly quota exhaustion (`429`):

- **`402 Payment Required` (`PAYMENT_REQUIRED`):** Returned on `POST /generate` when the tenant's subscription is `past_due` or `unpaid`. Under our application policy, `past_due` subscriptions are blocked immediately with no grace period until payment succeeds.
- **`429 Too Many Requests` (`API_QUOTA_EXCEEDED` / `TOKEN_QUOTA_EXCEEDED`):** Returned on `POST /generate` when an active subscription has exhausted its monthly API call or token allowance.
- **Read access during payment restrictions:** Tenants with `past_due` or `unpaid` subscriptions can still call `GET /usage` to view their current usage, costs, and subscription status.

#### Example — Payment Required (`402 Payment Required`)

```json
{
  "error": {
    "code": "PAYMENT_REQUIRED",
    "message": "Your subscription requires payment before generating new content.",
    "details": {
      "subscriptionStatus": "past_due"
    }
  }
}
```

#### Status Code Decision Matrix

| Scenario | HTTP Status |
| -------- | ----------- |
| Active `Free` tenant with remaining quota calling `POST /generate` | `200` |
| Active `Pro` tenant with remaining quota calling `POST /generate` | `200` |
| `Free` tenant exceeding API quota on `POST /generate` | `429` |
| `Pro` tenant exceeding token quota on `POST /generate` | `429` |
| `Pro` tenant with `past_due` subscription calling `POST /generate` | `402` |
| `Pro` tenant with `unpaid` subscription calling `POST /generate` | `402` |
| `Pro` tenant with `past_due` subscription calling `GET /usage` | `200` |
| Missing, invalid, or expired Supabase access token | `401` |
| `member` calling `POST /checkout` | `403` |
| Reused `Idempotency-Key` with different request data | `409` |
| Invalid Stripe webhook signature on `POST /webhooks/stripe` | `400` |

### 9.5 Quota Enforcement Priority

For `POST /generate`, requests are evaluated in this deterministic logical order:

1. **Authenticate user** — verify Supabase access token (`401 UNAUTHORIZED`).
2. **Resolve tenant membership and role** — look up `tenant_memberships` (`403 FORBIDDEN`).
3. **Validate headers and request body** — verify `Idempotency-Key` and token fields (`400 VALIDATION_ERROR`).
4. **Check existing `Idempotency-Key`** — identical validated request replays stored `200 OK` response; different validated values return `409 IDEMPOTENCY_KEY_CONFLICT`.
5. **Check subscription eligibility** — if `past_due` or `unpaid`, return `402 PAYMENT_REQUIRED`.
6. **Check API call quota** — if `currentApiCalls + 1 > monthlyApiLimit`, return `429 API_QUOTA_EXCEEDED`.
7. **Check token quota** — if `currentTokens + requestedTokens > monthlyTokenLimit`, return `429 TOKEN_QUOTA_EXCEEDED`.
8. **Record usage event and response** — persist `usage_events` row with `response_body`.
9. **Return response** — `200 OK`.

Checking idempotency before subscription and quota checks ensures that retrying a previously completed generation safely replays the original `200 OK` response without double-charging, even if the quota has since been exhausted or the subscription later became `past_due`. Checking API quota before token quota guarantees `API_QUOTA_EXCEEDED` is returned deterministically whenever both limits are exceeded at once.

## 10. Standard Error Format

### 10.1 Error Structure

All error responses across the API follow a single consistent JSON envelope:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed.",
    "details": {
      "field": "inputTokens",
      "reason": "Must be a nonnegative integer."
    }
  }
}
```

| Field | Type | Required | Purpose |
| ----- | ---- | -------- | ------- |
| `error` | Object | Yes | Top-level error container |
| `error.code` | String | Yes | Stable machine-readable error identifier |
| `error.message` | String | Yes | Clear human-readable explanation |
| `error.details` | Object | No | Optional safe metadata (such as failing field, quota counts, or subscription status) |

### 10.2 Error Codes

| Error Code | HTTP Status | Endpoints | Meaning |
| ---------- | ----------- | --------- | ------- |
| `VALIDATION_ERROR` | `400` | `/generate`, `/usage`, `/checkout` | Invalid request body, headers, query parameters, or unexpected fields |
| `INVALID_WEBHOOK_SIGNATURE` | `400` | `/webhooks/stripe` | Missing or invalid Stripe webhook signature |
| `UNAUTHORIZED` | `401` | `/generate`, `/usage`, `/checkout` | Missing, invalid, or expired Supabase access token |
| `PAYMENT_REQUIRED` | `402` | `/generate` | Subscription is `past_due` or `unpaid` and requires payment action |
| `FORBIDDEN` | `403` | `/generate`, `/usage`, `/checkout` | Authenticated caller has no tenant membership or lacks the required role |
| `NOT_FOUND` | `404` | All | Requested route or resource does not exist |
| `IDEMPOTENCY_KEY_CONFLICT` | `409` | `/generate`, `/checkout` | `Idempotency-Key` reused with different validated request parameters |
| `ALREADY_SUBSCRIBED` | `409` | `/checkout` | Tenant already has an active `Pro` subscription |
| `CHECKOUT_IN_PROGRESS` | `409` | `/checkout` | Another distinct payable Checkout session is already open for this tenant |
| `API_QUOTA_EXCEEDED` | `429` | `/generate` | Monthly API call limit would be exceeded |
| `TOKEN_QUOTA_EXCEEDED` | `429` | `/generate` | Monthly AI token limit would be exceeded |
| `INTERNAL_SERVER_ERROR` | `500` | All | Unexpected server error |
| `SERVICE_UNAVAILABLE` | `503` | All | Stripe, PostgreSQL, or other required infrastructure is temporarily unavailable |

### 10.3 Sensitive Information Handling

Centralized Express error handling ensures unexpected failures always return a generic, safe error payload:

```json
{
  "error": {
    "code": "INTERNAL_SERVER_ERROR",
    "message": "An unexpected error occurred."
  }
}
```

Error responses (and persisted `webhook_events.error_message` fields) must never expose:

- Database credentials or connection strings.
- Stripe API keys or webhook signing secrets.
- Supabase JWTs or service role keys.
- Internal SQL queries, table schemas, or constraint internals.
- Stack traces or server file paths.
- Sensitive customer or payment details.

## 7. Stripe Checkout

### 7.1 Endpoint

- **Method & Path:** `POST /checkout`
- **Authentication:** Required (Supabase Auth JWT access token)
- **Permitted Roles:** `owner` only (resolved from `tenant_memberships`; `member` callers receive `403 Forbidden`)
- **Stripe Environment:** Test mode only
- **Purpose:** Creates a Stripe-hosted Checkout session so a tenant owner can upgrade from the `Free` plan to the `Pro` plan.

Creating a Checkout session does **not** immediately upgrade the tenant's subscription. The local subscription remains unchanged until Stripe confirms the payment and our background worker processes the verified webhook event (eventual consistency).

### 7.2 Required Headers

| Header | Required | Description |
| ------ | -------- | ----------- |
| `Authorization` | Yes | `Bearer <supabase-access-token>` used to authenticate the caller and verify `owner` role |
| `Content-Type` | Yes | Must be `application/json` |
| `Idempotency-Key` | Yes | Client-generated key identifying a logical Checkout creation request and its retries (nonempty string, maximum 128 characters, no whitespace) |

### 7.3 Request Body

For this capstone, `Pro` is the only supported upgrade target, and `plan` is the only accepted field:

| Field | Type | Required | Allowed Value | Description |
| ----- | ---- | -------- | ------------- | ----------- |
| `plan` | String | Yes | `"Pro"` | Target subscription plan to purchase |

#### Example Request

```http
POST /checkout HTTP/1.1
Host: localhost:3000
Authorization: Bearer <supabase-access-token>
Content-Type: application/json
Idempotency-Key: checkout-9f4e2a10-6b8c-4d1e-9a3f-1c2b3d4e5f6a

{
  "plan": "Pro"
}
```

### 7.4 Validation and Authorization

- **Authentication & Role:** Caller must provide a valid Supabase access token (`401` if missing/invalid/expired), belong to a tenant, and hold the `owner` role (`403` if no membership or role is `member`).
- **Plan validation:** `plan` must be `"Pro"`. Missing, non-string, or unsupported plan names return `400 Bad Request`.
- **Server-controlled pricing and identifiers:** The backend loads the `Pro` plan's `stripe_price_id` from the `plans` table and the tenant's `stripe_customer_id` from the `tenants` table. Client-supplied fields such as `tenantId`, `userId`, `price`, `monthlyPriceCents`, `stripePriceId`, `stripeCustomerId`, `role`, or `subscriptionStatus` are strictly rejected with `400 Bad Request`.
- **Existing Stripe customer handling:**
  - If the tenant already has a `stripe_customer_id`, the backend passes it when creating the Stripe Checkout session.
  - If the tenant does not have a `stripe_customer_id` yet, the backend creates a Stripe customer in a retry-safe manner (or creates one through Stripe Checkout) and persists the returned customer ID on `tenants`.
  - The session also sets `client_reference_id` to the tenant's ID and configures server-side `success_url` and `cancel_url`.
- **Subscription state check:** If the tenant already has an active `Pro` subscription, the request is rejected with `409 Conflict` (`ALREADY_SUBSCRIBED`).

### 7.5 Successful Response

- **HTTP Status:** `200 OK`

```json
{
  "data": {
    "checkoutSessionId": "cs_test_a1b2c3d4e5f6g7h8i9j0",
    "checkoutUrl": "https://checkout.stripe.com/c/pay/cs_test_a1b2c3d4e5f6g7h8i9j0"
  }
}
```

The client opens `checkoutUrl` to complete payment in Stripe test mode. No changes are written to `subscriptions` at this step because the customer may still cancel, close the browser, or enter a declined test card.

### 7.6 Idempotency Behavior

Checkout idempotency prevents network retries or repeated clicks from creating multiple payable Checkout sessions and duplicate subscriptions:

- **Tenant-scoped Stripe request key:** The backend derives an outbound Stripe idempotency key scoped to the tenant and operation from the caller's `Idempotency-Key` and reuses it when retrying the same logical Checkout request.
- **Identical retry:** Retrying `POST /checkout` with the same `Idempotency-Key` and identical parameters returns the original valid Checkout session (`200 OK`) before treating the request as a separate pending Checkout.
- **Conflicting reuse:** Reusing an existing `Idempotency-Key` with different request parameters returns `409 Conflict` (`IDEMPOTENCY_KEY_CONFLICT`).
- **Coordinated session tracking:** While a distinct payable Checkout session is already open for the same tenant, a new request with a different `Idempotency-Key` is rejected with `409 Conflict` (`CHECKOUT_IN_PROGRESS`).
- **Separate from `usage_events`:** Checkout idempotency keys are never stored in `usage_events` because creating a Checkout session is not billable API usage.

| Operation | Idempotency Identifier | What It Protects Against |
| --------- | ---------------------- | ------------------------ |
| Usage metering (`POST /generate`) | `(tenant_id, idempotency_key)` | Duplicate billable usage recording |
| Checkout creation (`POST /checkout`) | Tenant-scoped Stripe request key | Duplicate Checkout session creation on retries |
| Webhook processing (`POST /webhooks/stripe`) | `stripe_event_id` | Duplicate webhook event processing |

### 7.7 Error Responses

| Status Code | Error Code | When Returned |
| ----------- | ---------- | ------------- |
| `400` | `VALIDATION_ERROR` | Invalid or missing `plan`, missing/invalid `Idempotency-Key`, or unexpected fields (e.g., `price`, `stripePriceId`, `tenantId`) |
| `401` | `UNAUTHORIZED` | Missing, invalid, or expired Supabase access token |
| `403` | `FORBIDDEN` | Authenticated user has no tenant membership or is a `member` instead of an `owner` |
| `409` | `ALREADY_SUBSCRIBED` | Tenant already has an active `Pro` subscription |
| `409` | `CHECKOUT_IN_PROGRESS` | Another distinct payable Checkout session is already pending for this tenant |
| `409` | `IDEMPOTENCY_KEY_CONFLICT` | `Idempotency-Key` was already used with conflicting request parameters |
| `500` | `INTERNAL_SERVER_ERROR` | Unexpected application error |
| `503` | `SERVICE_UNAVAILABLE` | Stripe API or required backing infrastructure is temporarily unavailable |

#### Example — Already Subscribed (`409 Conflict`)

```json
{
  "error": {
    "code": "ALREADY_SUBSCRIBED",
    "message": "Your tenant already has an active Pro subscription."
  }
}
```

#### Example — Checkout In Progress (`409 Conflict`)

```json
{
  "error": {
    "code": "CHECKOUT_IN_PROGRESS",
    "message": "A Checkout session is already in progress for this tenant."
  }
}
```

#### Example — Stripe Unavailable (`503 Service Unavailable`)

```json
{
  "error": {
    "code": "SERVICE_UNAVAILABLE",
    "message": "Stripe Checkout is temporarily unavailable. Please try again later."
  }
}
```

## 8. Stripe Webhooks

### 8.1 Endpoint

- **Method & Path:** `POST /webhooks/stripe`
- **Authentication:** Stripe webhook signature (`Stripe-Signature` header)
- **Supabase JWT:** Not required (Stripe is the caller, not an authenticated tenant user)
- **Request Format:** Raw JSON payload bytes as delivered by Stripe
- **Purpose:** Receives Stripe test-mode subscription lifecycle events, verifies authenticity, durably persists supported events for asynchronous background processing, and acknowledges delivery.

### 8.2 Signature Verification

- **Raw request body requirement:** This route must capture the exact raw request body bytes before standard JSON body parsing (`express.json()`) runs. Re-serializing parsed JSON can alter whitespace or key formatting and break Stripe's HMAC signature check.
- **Verification step:** Using the raw request body, the `Stripe-Signature` header, and the configured webhook signing secret, the backend verifies the event before reading or storing it.
- **Rejection:** Requests with a missing or invalid `Stripe-Signature` header are rejected immediately with `400 Bad Request` (`INVALID_WEBHOOK_SIGNATURE`) and are not stored in `webhook_events`.

### 8.3 Supported Events

| Stripe Event Type | Application Responsibility |
| ----------------- | -------------------------- |
| `checkout.session.completed` | Associate and synchronize a completed Checkout subscription |
| `customer.subscription.updated` | Synchronize subscription status, renewal, or billing period changes |
| `customer.subscription.deleted` | Remove ended `Pro` entitlement and restore `Free` access |

- **`checkout.session.completed`:** Identifies the tenant from the trusted Checkout association, retrieves the corresponding Stripe subscription, confirms the Stripe customer belongs to the expected tenant, verifies the subscription contains our configured `Pro` `stripe_price_id`, confirms the subscription state qualifies for `Pro` access (initially scoped to immediate card-based test payments), updates the local subscription, and marks the event processed.
- **`customer.subscription.updated`:** Synchronizes changes such as renewals, overdue payments (`past_due`), unpaid states (`unpaid`), payment recovery back to `active`, scheduled cancellations, and period updates. An update event does not automatically mean the plan changed.
- **`customer.subscription.deleted`:** Confirms the event refers to the tenant's current paid subscription (preventing a stale cancellation from downgrading a newer subscription), restores the tenant to `Free` (`active`), and preserves all historical monthly usage.
- **Unsupported events:** Any other verified Stripe event type is ignored safely and acknowledged with `200 OK` so Stripe does not keep retrying unhandled event types.

### 8.4 Event Persistence and Deduplication

- **Durable storage before acknowledgment:** For supported events, the backend inserts a record into `webhook_events` with `status = 'pending'` **before** returning `200 OK`. If PostgreSQL is unavailable and the event cannot be persisted, the backend returns `503 Service Unavailable` so Stripe retries later instead of silently losing the event.
- **Deduplication via `stripe_event_id`:** `webhook_events.stripe_event_id` has a `UNIQUE` constraint. If Stripe delivers the same verified event multiple times (whether the existing row is `pending`, `processing`, `processed`, or `failed`), no second database record or duplicate processing job is created, and the endpoint returns `200 OK`.

### 8.5 Successful Acknowledgment

- **HTTP Status:** `200 OK`

```json
{
  "received": true
}
```

Returned once a supported event is durably stored in `webhook_events`, when a verified duplicate event already exists, or when a verified event type is unsupported and safely ignored.

### 8.6 Background Processing

- **Asynchronous worker:** A background worker claims `pending` events from `webhook_events` and reconciles the tenant's local `subscriptions` record (eventual consistency).
- **Retries and failure alerts:**
  - Temporary failures increment `attempts` (up to a maximum of `3` attempts) and schedule a retry via `next_attempt_at`.
  - Abandoned `processing` attempts are recovered after a timeout so crashed workers do not leave events stuck.
  - Events that exhaust all `3` attempts remain stored with `status = 'failed'` and a sanitized `error_message` (no secrets or sensitive customer data) and trigger a failure alert.
- **Out-of-order event handling:** Because Stripe does not guarantee delivery order (for example, a cancellation arriving before an activation), the worker does not blindly apply raw event payloads in arrival order. Instead, it retrieves the current authoritative subscription state from Stripe, verifies tenant ownership, coordinates updates affecting the same tenant, and ensures stale subscription IDs cannot override newer subscriptions.
- **Atomic database updates:** Updating `subscriptions` and marking the `webhook_events` row as `processed` (setting `processed_at`) execute inside a single PostgreSQL transaction (`BEGIN ... COMMIT`, rolling back both changes on failure). This prevents a crash between steps from leaving a tenant upgraded while the event stays unprocessed.

### 8.7 Error Responses

| Status Code | Error Code | When Returned |
| ----------- | ---------- | ------------- |
| `400` | `INVALID_WEBHOOK_SIGNATURE` | Missing or invalid `Stripe-Signature` header or signature verification failure |
| `500` | `INTERNAL_SERVER_ERROR` | Unexpected server failure |
| `503` | `SERVICE_UNAVAILABLE` | PostgreSQL is temporarily unavailable and the verified event could not be durably stored |

#### Example — Invalid Signature (`400 Bad Request`)

```json
{
  "error": {
    "code": "INVALID_WEBHOOK_SIGNATURE",
    "message": "Stripe webhook signature verification failed."
  }
}
```

## 9. Subscription and Quota Policies

### 9.1 Subscription Status Mapping

Local subscription statuses are restricted to `active`, `past_due`, `unpaid`, and `canceled`. Stripe subscription states map to application behavior as follows:

| Stripe Subscription State | Local Plan & Status | New Billable Requests (`POST /generate`) |
| ------------------------- | ------------------- | ---------------------------------------- |
| `active` (with recognized `Pro` price) | `Pro`, `active` | Allowed within `Pro` monthly quotas |
| `past_due` | `Pro`, `past_due` | Blocked with `402 Payment Required` |
| `unpaid` | `Pro`, `unpaid` | Blocked with `402 Payment Required` |
| `canceled` | `Free`, `active` | Allowed within `Free` monthly quotas |
| `incomplete` | Existing eligible plan unchanged (no new `Pro` access) | Governed by existing eligible plan |
| `incomplete_expired` | Existing eligible plan unchanged (no `Pro` access) | Governed by existing eligible plan |

Trials and paused subscriptions are outside initial scope. Any unexpected Stripe status is handled explicitly without granting paid access.

### 9.2 Upgrade Behavior

- Upgrades from `Free` to `Pro` are asynchronous: `POST /checkout` only creates the Stripe Checkout session, and `Pro` limits (`10,000` API calls and `1,000,000` tokens per UTC calendar month) take effect once the background worker processes the verified webhook event and updates `subscriptions`.
- Existing usage recorded earlier in the same UTC calendar month is retained and evaluated against the new `Pro` limits.

### 9.3 Downgrade Behavior

- **Ended subscription:** When a `Pro` subscription ends (`customer.subscription.deleted` / `canceled`), the tenant returns to `Free` (`active`) with `1,000` API calls and `100,000` tokens monthly limits.
- **Preserved history and clamped remaining quota:** Usage events already recorded during the current UTC month are never deleted. If existing usage exceeds the `Free` plan's limits, `remaining` is clamped to `0` (`Math.max(0, limit - used)`) and new `POST /generate` requests are rejected with `429 Too Many Requests` until the next UTC month or a new upgrade.
- **Scheduled cancellation vs. ended subscription:** If a customer cancels mid-period (for example, canceling on January 10 while paid through January 31) and Stripe keeps the subscription `active` until the end of the billing period, the tenant retains `Pro` access until the subscription actually ends on January 31.
- **Stale event protection:** A cancellation event is only applied if it matches the tenant's current paid `stripe_sub_id`, preventing an old subscription's cancellation from downgrading a newer active subscription.

### 9.4 Payment Restrictions

This API distinguishes payment-related subscription blocks (`402`) from monthly quota exhaustion (`429`):

- **`402 Payment Required` (`PAYMENT_REQUIRED`):** Returned on `POST /generate` when the tenant's subscription is `past_due` or `unpaid`. Under our application policy, `past_due` subscriptions are blocked immediately with no grace period until payment succeeds.
- **`429 Too Many Requests` (`API_QUOTA_EXCEEDED` / `TOKEN_QUOTA_EXCEEDED`):** Returned on `POST /generate` when an active subscription has exhausted its monthly API call or token allowance.
- **Read access during payment restrictions:** Tenants with `past_due` or `unpaid` subscriptions can still call `GET /usage` to view their current usage, costs, and subscription status.

#### Example — Payment Required (`402 Payment Required`)

```json
{
  "error": {
    "code": "PAYMENT_REQUIRED",
    "message": "Your subscription requires payment before generating new content.",
    "details": {
      "subscriptionStatus": "past_due"
    }
  }
}
```

#### Status Code Decision Matrix

| Scenario | HTTP Status |
| -------- | ----------- |
| Active `Free` tenant with remaining quota calling `POST /generate` | `200` |
| Active `Pro` tenant with remaining quota calling `POST /generate` | `200` |
| `Free` tenant exceeding API quota on `POST /generate` | `429` |
| `Pro` tenant exceeding token quota on `POST /generate` | `429` |
| `Pro` tenant with `past_due` subscription calling `POST /generate` | `402` |
| `Pro` tenant with `unpaid` subscription calling `POST /generate` | `402` |
| `Pro` tenant with `past_due` subscription calling `GET /usage` | `200` |
| Missing, invalid, or expired Supabase access token | `401` |
| `member` calling `POST /checkout` | `403` |
| Reused `Idempotency-Key` with different request data | `409` |
| Invalid Stripe webhook signature on `POST /webhooks/stripe` | `400` |

### 9.5 Quota Enforcement Priority

For `POST /generate`, requests are evaluated in this deterministic logical order:

1. **Authenticate user** — verify Supabase access token (`401 UNAUTHORIZED`).
2. **Resolve tenant membership and role** — look up `tenant_memberships` (`403 FORBIDDEN`).
3. **Validate headers and request body** — verify `Idempotency-Key` and token fields (`400 VALIDATION_ERROR`).
4. **Check existing `Idempotency-Key`** — identical validated request replays stored `200 OK` response; different validated values return `409 IDEMPOTENCY_KEY_CONFLICT`.
5. **Check subscription eligibility** — if `past_due` or `unpaid`, return `402 PAYMENT_REQUIRED`.
6. **Check API call quota** — if `currentApiCalls + 1 > monthlyApiLimit`, return `429 API_QUOTA_EXCEEDED`.
7. **Check token quota** — if `currentTokens + requestedTokens > monthlyTokenLimit`, return `429 TOKEN_QUOTA_EXCEEDED`.
8. **Record usage event and response** — persist `usage_events` row with `response_body`.
9. **Return response** — `200 OK`.

Checking idempotency before subscription and quota checks ensures that retrying a previously completed generation safely replays the original `200 OK` response without double-charging, even if the quota has since been exhausted or the subscription later became `past_due`. Checking API quota before token quota guarantees `API_QUOTA_EXCEEDED` is returned deterministically whenever both limits are exceeded at once.

## 10. Standard Error Format

### 10.1 Error Structure

All error responses across the API follow a single consistent JSON envelope:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed.",
    "details": {
      "field": "inputTokens",
      "reason": "Must be a nonnegative integer."
    }
  }
}
```

| Field | Type | Required | Purpose |
| ----- | ---- | -------- | ------- |
| `error` | Object | Yes | Top-level error container |
| `error.code` | String | Yes | Stable machine-readable error identifier |
| `error.message` | String | Yes | Clear human-readable explanation |
| `error.details` | Object | No | Optional safe metadata (such as failing field, quota counts, or subscription status) |

### 10.2 Error Codes

| Error Code | HTTP Status | Endpoints | Meaning |
| ---------- | ----------- | --------- | ------- |
| `VALIDATION_ERROR` | `400` | `/generate`, `/usage`, `/checkout` | Invalid request body, headers, query parameters, or unexpected fields |
| `INVALID_WEBHOOK_SIGNATURE` | `400` | `/webhooks/stripe` | Missing or invalid Stripe webhook signature |
| `UNAUTHORIZED` | `401` | `/generate`, `/usage`, `/checkout` | Missing, invalid, or expired Supabase access token |
| `PAYMENT_REQUIRED` | `402` | `/generate` | Subscription is `past_due` or `unpaid` and requires payment action |
| `FORBIDDEN` | `403` | `/generate`, `/usage`, `/checkout` | Authenticated caller has no tenant membership or lacks the required role |
| `NOT_FOUND` | `404` | All | Requested route or resource does not exist |
| `IDEMPOTENCY_KEY_CONFLICT` | `409` | `/generate`, `/checkout` | `Idempotency-Key` reused with different validated request parameters |
| `ALREADY_SUBSCRIBED` | `409` | `/checkout` | Tenant already has an active `Pro` subscription |
| `CHECKOUT_IN_PROGRESS` | `409` | `/checkout` | Another distinct payable Checkout session is already open for this tenant |
| `API_QUOTA_EXCEEDED` | `429` | `/generate` | Monthly API call limit would be exceeded |
| `TOKEN_QUOTA_EXCEEDED` | `429` | `/generate` | Monthly AI token limit would be exceeded |
| `INTERNAL_SERVER_ERROR` | `500` | All | Unexpected server error |
| `SERVICE_UNAVAILABLE` | `503` | All | Stripe, PostgreSQL, or other required infrastructure is temporarily unavailable |

### 10.3 Sensitive Information Handling

Centralized Express error handling ensures unexpected failures always return a generic, safe error payload:

```json
{
  "error": {
    "code": "INTERNAL_SERVER_ERROR",
    "message": "An unexpected error occurred."
  }
}
```

Error responses (and persisted `webhook_events.error_message` fields) must never expose:

- Database credentials or connection strings.
- Stripe API keys or webhook signing secrets.
- Supabase JWTs or service role keys.
- Internal SQL queries, table schemas, or constraint internals.
- Stack traces or server file paths.
- Sensitive customer or payment details.

