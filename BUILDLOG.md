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