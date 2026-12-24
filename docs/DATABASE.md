# Usage Metering & Billing Engine — Database Design

## 1. Problem Statement

Businesses that offer AI-powered products or services need a reliable way to track customer API calls and AI token consumption, enforce monthly subscription limits, and calculate usage costs. This application records billable activity for each tenant while preventing duplicate charges caused by retried requests. It supports Free and Pro subscription plans and uses Stripe test mode to manage subscription changes. Accurate metering ensures customers are charged fairly and cannot exceed their allocated resources.

## 2. Database Design

### 2.1 Tenants

| Column | Data Type | Constraints | Description |
| ------ | --------- | ----------- | ----------- |
| id | UUID | PRIMARY KEY, default gen_random_uuid() | Unique tenant identifier |
| name | TEXT | NOT NULL | Organization name |
| stripe_customer_id | TEXT | UNIQUE, NULLABLE | Stripe customer identifier |
| created_at | TIMESTAMPTZ | NOT NULL, default now() | Creation timestamp |
| updated_at | TIMESTAMPTZ | NOT NULL, default now() | Last modification timestamp |

### 2.2 Plans

| Column | Data Type | Constraints | Description |
| ------ | --------- | ----------- | ----------- |
| id | UUID | PRIMARY KEY, DEFAULT gen_random_uuid() | Unique plan identifier |
| name | TEXT | UNIQUE, NOT NULL | Plan name |
| monthly_api_limit | INTEGER | NOT NULL, CHECK (monthly_api_limit >= 0) | Monthly API call limit |
| monthly_token_limit | INTEGER | NOT NULL, CHECK (monthly_token_limit >= 0) | Monthly token usage limit |
| monthly_price_cents | INTEGER | NOT NULL, DEFAULT 0, CHECK (monthly_price_cents >= 0) | Price for the monthly subscription in cents |
| stripe_price_id | TEXT | UNIQUE | Stripe price identifier for paid subscription (nullable for free plans) |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() | Creation timestamp |
| updated_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() | Last modification timestamp |

**Table-level constraints**

| Name | Type | Expression | Description |
| ---- | ---- | ---------- | ----------- |
| chk_plans_stripe_price_required | CHECK | `monthly_price_cents = 0 OR stripe_price_id IS NOT NULL` | Paid plans must specify a Stripe price ID |

**Additional Business Rule**
- A plan cannot change between free and paid classifications after creation. Subscription upgrades and downgrades are performed by changing the subscription's plan reference.

### 2.3 Subscriptions

| Column | Data Type | Constraints | Description |
| ------ | --------- | ----------- | ----------- |
| id | UUID | PRIMARY KEY, DEFAULT gen_random_uuid() | Unique subscription identifier |
| tenant_id | UUID | NOT NULL, UNIQUE, REFERENCES tenants(id) ON DELETE RESTRICT | Tenant foreign key |
| plan_id | UUID | NOT NULL, REFERENCES plans(id) ON DELETE RESTRICT | Plan foreign key |
| status | TEXT | NOT NULL | Status of the subscription |
| stripe_sub_id | TEXT | UNIQUE | Stripe subscription identifier |
| current_period_start | TIMESTAMPTZ | NULLABLE | Start of the current subscription period |
| current_period_end | TIMESTAMPTZ | NULLABLE | End of the current subscription period |
| sync_version | BIGINT | NOT NULL, DEFAULT 0, CHECK (sync_version >= 0) | Monotonically incremented optimistic concurrency version for webhook subscription reconciliation |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() | Creation timestamp |
| updated_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() | Last modification timestamp |

**Table-level constraints**

| Name | Type | Expression | Description |
| ---- | ---- | ---------- | ----------- |
| chk_subscriptions_status | CHECK | `status IN ('active', 'past_due', 'unpaid', 'canceled')` | Status must be one of the allowed values |
| chk_subscriptions_period_valid | CHECK | `((current_period_start IS NULL AND current_period_end IS NULL) OR (current_period_start IS NOT NULL AND current_period_end IS NOT NULL)) AND (current_period_start < current_period_end)` | Both timestamps must be NULL or both must exist, with the start strictly earlier than the end. |
| chk_subscriptions_sync_version_nonnegative | CHECK | `sync_version >= 0` | Optimistic concurrency synchronization version cannot be negative |

**Cross-table rules**

| Name | Mechanism | Rule | Description |
| ---- | --------- | ---- | ----------- |
| trg_subscriptions_stripe_sub_required | `BEFORE INSERT OR UPDATE` trigger | If `plans.monthly_price_cents > 0 `, then `stripe_sub_id IS NOT NULL AND current_period_start IS NOT NULL AND current_period_end IS NOT NULL` | Paid subscriptions must specify a Stripe subscription ID |


### 2.4 Usage Events

| Column | Data Type | Constraints | Description |
| ------ | --------- | ----------- | ----------- |
| id | UUID | PRIMARY KEY, DEFAULT gen_random_uuid() | Unique usage identifier |
| tenant_id | UUID | NOT NULL, REFERENCES tenants(id) ON DELETE RESTRICT | Tenant foreign key |
| idempotency_key | TEXT | NOT NULL | This is the key for fixing duplicate calls |
| api_calls | INTEGER | NOT NULL, CHECK (api_calls = 1), DEFAULT 1 | Number of API calls |
| input_tokens | INTEGER | NOT NULL, CHECK (input_tokens >= 0) | Number of input tokens |
| cached_input_tokens | INTEGER | NOT NULL | Number of cached input tokens |
| output_tokens | INTEGER | NOT NULL, CHECK (output_tokens >= 0) | Number of output tokens |
| reasoning_tokens | INTEGER | NOT NULL | Number of reasoning tokens |
| response_body | JSONB | NOT NULL | The response of the api call |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() | Creation timestamp |

**Table-level constraints**

| Name | Type | Expression | Description |
| ---- | ---- | ---------- | ----------- |
| uq_usage_events_tenant_idempotency_key | UNIQUE | `(tenant_id, idempotency_key)` | Prevents duplicate usage for the same api_call |
| chk_usage_events_cached_input_tokens | CHECK | `cached_input_tokens >= 0 AND input_tokens >= cached_input_tokens` | The number of cached input tokens cannot be negative and cannot be greater than the total number of input tokens |
| chk_usage_events_reasoning_tokens | CHECK | `reasoning_tokens >= 0 AND output_tokens >= reasoning_tokens` | The number of reasoning tokens cannot be negative and cannot be greater than the total number of output tokens |

### 2.5 Webhook Events

| Column | Data Type | Constraints | Description |
| ------ | --------- | ----------- | ----------- |
| id | UUID | PRIMARY KEY, DEFAULT gen_random_uuid() | Unique webhook identifier |
| tenant_id | UUID | REFERENCES tenants(id) ON DELETE RESTRICT | Tenant foreign key |
| stripe_event_id | TEXT | UNIQUE, NOT NULL | Stripe webhook event identifier |
| type | TEXT | NOT NULL | Type of webhook event |
| status | TEXT | NOT NULL, DEFAULT 'pending' | Status of webhook event |
| payload | JSONB | NOT NULL | Verified Stripe event data required for processing |
| processed_at | TIMESTAMPTZ | NULLABLE | Timestamp of when the webhook event was processed |
| attempts | INTEGER | NOT NULL, DEFAULT 0, CHECK (attempts >= 0) | Number of attempts to process the webhook event |
| error_message | TEXT | NULLABLE | Sanitized processing error without secrets or sensitive customer information |
| last_attempt_at | TIMESTAMPTZ | NULLABLE | Timestamp when the most recent processing attempt began |
| next_attempt_at | TIMESTAMPTZ | NULLABLE | Earliest timestamp at which a failed event may be retried |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() | Creation timestamp |

**Table-level constraints**

| Name | Type | Expression | Description |
| ---- | ---- | ---------- | ----------- |
| chk_webhook_events_status | CHECK | `status IN ('pending', 'processing', 'processed', 'failed')` | Status must be one of the allowed values |
| chk_webhook_events_attempts | CHECK | `attempts <= 3` | Maximum number of attempts is 3 |
| chk_webhook_events_processed_at | CHECK | `(status = 'processed' AND processed_at IS NOT NULL) OR (status <> 'processed' AND processed_at IS NULL)` | `processed_at` must be set if and only if the event status is `processed` |

**Webhook Processing and Retry Policy**
- Verify Stripe signatures before storing events.
- Reject invalid signatures with HTTP 400.
- Store verified events with a `pending` status.
- Process events using a background worker.
- Allow a maximum of three processing attempts.
- Schedule retries after temporary processing failures.
- Preserve exhausted events as `failed` and generate a failure alert.
- Recover abandoned processing attempts after a timeout.

### 2.6 Tenant Memberships

| Column | Data Type | Constraints | Description |
| ------ | --------- | ----------- | ----------- |
| id | UUID | PRIMARY KEY, DEFAULT gen_random_uuid() | Unique membership identifier |
| user_id | UUID | NOT NULL, UNIQUE, REFERENCES auth.users(id) ON DELETE CASCADE | Supabase Auth user foreign key (at most one tenant per user) |
| tenant_id | UUID | NOT NULL, REFERENCES tenants(id) ON DELETE RESTRICT | Tenant foreign key (multiple users may belong to the same tenant) |
| role | TEXT | NOT NULL | Application role within the tenant (`owner` or `member`) |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() | Membership creation timestamp |

**Table-level constraints**

| Name | Type | Expression | Description |
| ---- | ---- | ---------- | ----------- |
| chk_tenant_memberships_role | CHECK | `role IN ('owner', 'member')` | Role must be either `owner` or `member` |

### 2.7 Checkout Sessions

| Column | Data Type | Constraints | Description |
| ------ | --------- | ----------- | ----------- |
| id | UUID | PRIMARY KEY, DEFAULT gen_random_uuid() | Unique Checkout attempt identifier (used as stable Stripe request key) |
| tenant_id | UUID | NOT NULL, REFERENCES tenants(id) ON DELETE RESTRICT | Tenant foreign key |
| idempotency_key | TEXT | NOT NULL | Client-provided idempotency key for Checkout creation |
| plan_id | UUID | NOT NULL, REFERENCES plans(id) ON DELETE RESTRICT | Target plan foreign key (`Pro`) |
| stripe_session_id | TEXT | UNIQUE, NULLABLE | Stripe Checkout session identifier once created |
| checkout_url | TEXT | NULLABLE | Hosted Stripe Checkout URL once created |
| status | TEXT | NOT NULL, DEFAULT 'creating' | Checkout lifecycle status (`creating`, `open`, `awaiting_activation`, `completed`, `expired`, `failed`) |
| expires_at | TIMESTAMPTZ | NULLABLE | Stripe Checkout session expiration timestamp |
| processing_claim_id | UUID | NULLABLE | Lease token identifying the request/worker currently executing an outbound Stripe operation or reconciliation on this reservation |
| processing_claimed_until | TIMESTAMPTZ | NULLABLE | Lease expiration timestamp for `processing_claim_id` (enables crash-safe takeover if a worker dies mid-operation) |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() | Creation timestamp |
| updated_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() | Last modification timestamp (maintained by `trg_checkout_sessions_updated_at`) |

**Table-level constraints**

| Name | Type | Expression | Description |
| ---- | ---- | ---------- | ----------- |
| uq_checkout_sessions_tenant_idempotency_key | UNIQUE | `(tenant_id, idempotency_key)` | Scopes Checkout idempotency keys per tenant and prevents duplicate reservations for the same key |
| chk_checkout_sessions_status | CHECK | `status IN ('creating', 'open', 'awaiting_activation', 'completed', 'expired', 'failed')` | Status must be one of the allowed Checkout lifecycle states |
| chk_checkout_sessions_open_details | CHECK | `status <> 'open' OR (stripe_session_id IS NOT NULL AND checkout_url IS NOT NULL AND expires_at IS NOT NULL)` | Open Checkout sessions must persist Stripe session ID, Checkout URL, and expiration timestamp |
| chk_checkout_sessions_claim_pair | CHECK | `(processing_claim_id IS NULL AND processing_claimed_until IS NULL) OR (processing_claim_id IS NOT NULL AND processing_claimed_until IS NOT NULL)` | Processing lease token and lease expiration timestamp must either both be set or both be `NULL` |

**Checkout Lifecycle and PostgreSQL Recovery Coordination**
- **Activation window protection (`awaiting_activation`):** When Stripe reports a Checkout session is `complete` before the webhook worker has updated `subscriptions`, the session transitions to `awaiting_activation` (not `completed`). Because `awaiting_activation` remains inside `uq_checkout_sessions_active_tenant`, additional Checkout creation is blocked until the webhook worker atomically upgrades `subscriptions` and marks the Checkout session `completed` in the same transaction. Stale `awaiting_activation` rows are only released (to `failed` or `expired`) if authoritative Stripe checks confirm the session expired or its resulting subscription was `canceled` or `incomplete_expired`.
- **PostgreSQL claim leases (`processing_claim_id`, `processing_claimed_until`):** Both initial Checkout creation, original-key retries, and stale reservation recovery atomically acquire a time-bounded lease inside a tenant-locked (`SELECT ... FOR UPDATE`) transaction before calling Stripe, and clear or release that lease once the operation finishes. Competing original-key retries and recovery attempts respect active leases across multiple backend instances.
- **Claim-gated persistence and safe recovery:** State transitions from `creating` require matching `processing_claim_id`, preventing unpersisted Checkout URLs from ever being returned if a reservation changes state mid-request. If an operation loses an expired lease after creating a Stripe session while the row is still `creating`, it reconciles that session onto the reservation as `open` before rejecting the caller so no replacement can be created. Uncertain `creating` reservations are preserved rather than marked `failed` when Stripe session listing finds no match, and are only released after a definitive Stripe rejection, confirmed pre-session abandonment (no `stripe_customer_id`), or confirmed expiration.

## 3. Database Indexes

| Index Name | Table | Columns | Purpose |
| ---------- | ----- | ------- | ------- |
| idx_usage_events_tenant_created_at | usage_events | (tenant_id, created_at) | Efficiently aggregates usage per tenant over a billing period or monthly range (`created_at >= $start AND created_at < $end`) |
| idx_subscriptions_plan_id | subscriptions | (plan_id) | Fast lookup of subscriptions by plan and `ON DELETE RESTRICT` checks on `plans` |
| idx_webhook_events_tenant_id | webhook_events | (tenant_id) | Fast lookup of webhook events for a specific tenant and `ON DELETE RESTRICT` checks on `tenants` |
| idx_webhook_events_retry_queue | webhook_events | (status, next_attempt_at) `WHERE status IN ('pending', 'failed') AND attempts < 3` | Efficiently selects pending events and scheduled retries that have remaining attempts |
| idx_tenant_memberships_tenant_id | tenant_memberships | (tenant_id) | Fast lookup of all members belonging to a tenant and `ON DELETE RESTRICT` checks on `tenants` |
| uq_checkout_sessions_active_tenant | checkout_sessions | (tenant_id) `WHERE status IN ('creating', 'open', 'awaiting_activation')` | Partial unique index ensuring at most one outstanding or pending-activation Checkout session per tenant at any time |
| idx_checkout_sessions_plan_id | checkout_sessions | (plan_id) | Fast lookup of Checkout sessions by plan and `ON DELETE RESTRICT` checks on `plans` |

> Note: PostgreSQL automatically creates unique B-tree indexes for `UNIQUE` constraints, so no separate manual indexes are needed for `subscriptions(tenant_id)`, `webhook_events(stripe_event_id)`, `usage_events(tenant_id, idempotency_key)`, `tenant_memberships(user_id)`, `checkout_sessions(tenant_id, idempotency_key)`, or `checkout_sessions(stripe_session_id)`.

## 4. Entity Relationship Diagram

```mermaid
erDiagram
    auth_users ||--o| tenant_memberships : "has"
    tenants ||--o{ tenant_memberships : "contains"
    tenants ||--o| subscriptions : "has"
    plans ||--o{ subscriptions : "assigned to"
    tenants ||--o{ usage_events : "generates"
    tenants |o--o{ webhook_events : "receives"
    tenants ||--o{ checkout_sessions : "initiates"
    plans ||--o{ checkout_sessions : "selected for"

    auth_users {
        uuid id PK "Supabase-managed auth.users"
    }

    tenant_memberships {
        uuid id PK "default gen_random_uuid()"
        uuid user_id FK,UK "NOT NULL, ON DELETE CASCADE"
        uuid tenant_id FK "NOT NULL, ON DELETE RESTRICT"
        text role "NOT NULL, owner|member"
        timestamptz created_at "NOT NULL, default now()"
    }

    tenants {
        uuid id PK "default gen_random_uuid()"
        text name "NOT NULL"
        text stripe_customer_id UK "nullable"
        timestamptz created_at "NOT NULL, default now()"
        timestamptz updated_at "NOT NULL, default now()"
    }

    plans {
        uuid id PK "default gen_random_uuid()"
        text name UK "NOT NULL"
        integer monthly_api_limit "NOT NULL, >= 0"
        integer monthly_token_limit "NOT NULL, >= 0"
        integer monthly_price_cents "NOT NULL, default 0, >= 0"
        text stripe_price_id UK "nullable for free plans"
        timestamptz created_at "NOT NULL, default now()"
        timestamptz updated_at "NOT NULL, default now()"
    }

    subscriptions {
        uuid id PK "default gen_random_uuid()"
        uuid tenant_id FK,UK "NOT NULL, ON DELETE RESTRICT"
        uuid plan_id FK "NOT NULL, ON DELETE RESTRICT"
        text status "NOT NULL, active|past_due|unpaid|canceled"
        text stripe_sub_id UK "nullable for free plans"
        timestamptz current_period_start "nullable"
        timestamptz current_period_end "nullable"
        bigint sync_version "NOT NULL, default 0, >= 0"
        timestamptz created_at "NOT NULL, default now()"
        timestamptz updated_at "NOT NULL, default now()"
    }

    usage_events {
        uuid id PK "default gen_random_uuid()"
        uuid tenant_id FK "NOT NULL, composite unique with idempotency_key"
        text idempotency_key  "NOT NULL, composite unique with tenant_id"
        integer api_calls "NOT NULL, default 1, = 1"
        integer input_tokens "NOT NULL, >= 0"
        integer cached_input_tokens "NOT NULL, 0..input_tokens"
        integer output_tokens "NOT NULL, >= 0"
        integer reasoning_tokens "NOT NULL, 0..output_tokens"
        jsonb response_body "NOT NULL"
        timestamptz created_at "NOT NULL, default now()"
    }

    webhook_events {
        uuid id PK "default gen_random_uuid()"
        uuid tenant_id FK "nullable, ON DELETE RESTRICT"
        text stripe_event_id UK "NOT NULL"
        text type "NOT NULL"
        text status "NOT NULL, default pending"
        jsonb payload "NOT NULL"
        timestamptz processed_at "nullable"
        integer attempts "NOT NULL, default 0, 0..3"
        text error_message "nullable"
        timestamptz last_attempt_at "nullable"
        timestamptz next_attempt_at "nullable"
        timestamptz created_at "NOT NULL, default now()"
    }

    checkout_sessions {
        uuid id PK "default gen_random_uuid()"
        uuid tenant_id FK "NOT NULL, composite unique with idempotency_key"
        text idempotency_key "NOT NULL, composite unique with tenant_id"
        uuid plan_id FK "NOT NULL, ON DELETE RESTRICT"
        text stripe_session_id UK "nullable"
        text checkout_url "nullable"
        text status "NOT NULL, creating|open|awaiting_activation|completed|expired|failed"
        timestamptz expires_at "nullable"
        uuid processing_claim_id "nullable, paired with processing_claimed_until"
        timestamptz processing_claimed_until "nullable, lease expiration"
        timestamptz created_at "NOT NULL, default now()"
        timestamptz updated_at "NOT NULL, default now()"
    }
```