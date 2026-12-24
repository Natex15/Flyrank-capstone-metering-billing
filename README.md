# Usage Metering & Billing Engine

A multi-tenant backend service that tracks billable AI usage, enforces monthly subscription quotas, calculates integer microdollar usage costs, and synchronizes Free/Pro subscriptions through Stripe test mode.

## Technology Stack

- Node.js & TypeScript (ESM / `NodeNext`)
- Express.js & Zod
- PostgreSQL (Supabase) & Supabase Auth
- Stripe (test mode Checkout & signed Webhooks)
- Vitest & Supertest

## Subscription Plans

| Plan | API Calls / Month | Tokens / Month | Monthly Price |
| ---- | ----------------: | -------------: | ------------: |
| Free | 1,000 | 100,000 | $0 |
| Pro | 10,000 | 1,000,000 | $10 |

## Pinned Simulated Pricing Rates

Usage costs returned by `GET /usage` are calculated in integer microdollars (`$1 USD = 1,000,000 microdollars`, pricing version `1.0.0`) from `src/config/pricing.ts` to avoid floating-point rounding errors:

| Category | Simulated USD Rate | Integer Microdollars per Unit |
| -------- | -----------------: | ----------------------------: |
| API call | `$0.001` per call | `1,000` |
| Fresh input tokens | `$2` per 1,000,000 tokens | `2` |
| Cached input tokens | `$1` per 1,000,000 tokens | `1` |
| Output tokens (including reasoning) | `$8` per 1,000,000 tokens | `8` |

`freshInput = inputTokens - cachedInputTokens`, and `reasoningTokens` are already included within `outputTokens` so they are never charged twice.

## Useful Commands

```bash
npm run dev              # Start development server with watch mode
npm run typecheck        # Run TypeScript compiler checks
npm run build            # Compile TypeScript to dist/
npm test                 # Run automated Vitest test suite
npm run db:test          # Verify PostgreSQL connection
npm run db:migrate       # Apply pending SQL migrations
npm run db:seed          # Seed Free/Pro plans and demo tenants
npm run db:stripe-price  # Sync verified Stripe test-mode Pro price
```

## Documentation

- [System Design](./docs/DESIGN.md)
- [Database Schema](./docs/DATABASE.md)
- [API Contract](./docs/API.md)
- [Verification Evidence](./EVIDENCE.md)
- [Build Log](./BUILDLOG.md)
