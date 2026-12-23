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
- `npm test` — Passed (`tests/health.test.ts`: 1/1 passed)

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
