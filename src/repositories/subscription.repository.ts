import type { Pool, PoolClient } from "pg";
import type {
  SubscriptionStatus,
  TenantSubscription,
} from "../types/usage.types.js";

type Queryable = Pool | PoolClient;

export interface SubscriptionDetails {
  id: string;
  tenantId: string;
  planId: string;
  planName: string;
  monthlyPriceCents: number;
  status: SubscriptionStatus;
  stripeSubId: string | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  syncVersion: string;
}

export interface PlanRecord {
  id: string;
  name: string;
  monthlyPriceCents: number;
  stripePriceId: string | null;
}

export interface TenantByCustomerRecord {
  id: string;
  name: string;
  stripeCustomerId: string | null;
}

export interface UpdateSubscriptionToProParams {
  tenantId: string;
  proPlanId: string;
  status: "active" | "past_due" | "unpaid";
  stripeSubId: string;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  expectedSyncVersion: string;
}

export interface DowngradeSubscriptionToFreeParams {
  tenantId: string;
  freePlanId: string;
  stripeSubId: string;
  expectedSyncVersion: string;
}

export interface RestrictLinkedSubscriptionToUnpaidParams {
  tenantId: string;
  stripeSubId: string;
  expectedSyncVersion: string;
  currentPeriodStart?: Date | null;
  currentPeriodEnd?: Date | null;
}

interface SubscriptionRow {
  status: SubscriptionStatus;
  name: string;
  monthly_api_limit: number;
  monthly_token_limit: number;
  current_time: Date | string;
}

interface SubscriptionDetailsRow {
  id: string;
  tenant_id: string;
  plan_id: string;
  plan_name: string;
  monthly_price_cents: number;
  status: SubscriptionStatus;
  stripe_sub_id: string | null;
  current_period_start: Date | string | null;
  current_period_end: Date | string | null;
  sync_version: string | number;
}

interface PlanRow {
  id: string;
  name: string;
  monthly_price_cents: number;
  stripe_price_id: string | null;
}

interface TenantRow {
  id: string;
  name: string;
  stripe_customer_id: string | null;
}

function toNullableDate(value: Date | string | null): Date | null {
  if (value === null) {
    return null;
  }
  return value instanceof Date ? value : new Date(value);
}

export async function findSubscriptionByTenantId(
  client: Queryable,
  tenantId: string,
): Promise<TenantSubscription | null> {
  const result = await client.query<SubscriptionRow>(
    `SELECT
        s.status,
        p.name,
        p.monthly_api_limit,
        p.monthly_token_limit,
        clock_timestamp() AS current_time
    FROM subscriptions s
    JOIN plans p ON p.id = s.plan_id
    WHERE s.tenant_id = $1;`,
    [tenantId],
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    status: row.status,
    planName: row.name,
    monthlyApiLimit: Number(row.monthly_api_limit),
    monthlyTokenLimit: Number(row.monthly_token_limit),
    currentTimestamp:
      row.current_time instanceof Date
        ? row.current_time
        : new Date(row.current_time),
  };
}

export async function findSubscriptionDetailsByTenantId(
  client: Queryable,
  tenantId: string,
): Promise<SubscriptionDetails | null> {
  const result = await client.query<SubscriptionDetailsRow>(
    `SELECT
        s.id,
        s.tenant_id,
        s.plan_id,
        p.name AS plan_name,
        p.monthly_price_cents,
        s.status,
        s.stripe_sub_id,
        s.current_period_start,
        s.current_period_end,
        s.sync_version
     FROM subscriptions s
     JOIN plans p ON p.id = s.plan_id
     WHERE s.tenant_id = $1;`,
    [tenantId],
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    tenantId: row.tenant_id,
    planId: row.plan_id,
    planName: row.plan_name,
    monthlyPriceCents: Number(row.monthly_price_cents),
    status: row.status,
    stripeSubId: row.stripe_sub_id,
    currentPeriodStart: toNullableDate(row.current_period_start),
    currentPeriodEnd: toNullableDate(row.current_period_end),
    syncVersion: String(row.sync_version),
  };
}

export async function findPlanByName(
  client: Queryable,
  planName: "Free" | "Pro",
): Promise<PlanRecord | null> {
  const result = await client.query<PlanRow>(
    `SELECT id, name, monthly_price_cents, stripe_price_id
     FROM plans
     WHERE name = $1;`,
    [planName],
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    name: row.name,
    monthlyPriceCents: Number(row.monthly_price_cents),
    stripePriceId: row.stripe_price_id,
  };
}

export async function findTenantByStripeCustomerId(
  client: Queryable,
  stripeCustomerId: string,
): Promise<TenantByCustomerRecord | null> {
  const result = await client.query<TenantRow>(
    `SELECT id, name, stripe_customer_id
     FROM tenants
     WHERE stripe_customer_id = $1;`,
    [stripeCustomerId],
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    name: row.name,
    stripeCustomerId: row.stripe_customer_id,
  };
}

export async function findTenantIdByStripeSubscriptionId(
  client: Queryable,
  stripeSubId: string,
): Promise<string | null> {
  const result = await client.query<{ tenant_id: string }>(
    `SELECT tenant_id
     FROM subscriptions
     WHERE stripe_sub_id = $1;`,
    [stripeSubId],
  );

  return result.rows[0]?.tenant_id ?? null;
}

export async function updateSubscriptionToPro(
  client: Queryable,
  params: UpdateSubscriptionToProParams,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE subscriptions
     SET
         plan_id = $2,
         status = $3,
         stripe_sub_id = $4,
         current_period_start = $5,
         current_period_end = $6,
         sync_version = sync_version + 1
     WHERE tenant_id = $1
       AND sync_version = $7
     RETURNING id;`,
    [
      params.tenantId,
      params.proPlanId,
      params.status,
      params.stripeSubId,
      params.currentPeriodStart,
      params.currentPeriodEnd,
      params.expectedSyncVersion,
    ],
  );

  return result.rows.length > 0;
}

export async function downgradeSubscriptionToFree(
  client: Queryable,
  params: DowngradeSubscriptionToFreeParams,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE subscriptions
     SET
         plan_id = $1,
         status = 'active',
         stripe_sub_id = NULL,
         current_period_start = NULL,
         current_period_end = NULL,
         sync_version = sync_version + 1
     WHERE tenant_id = $2
       AND stripe_sub_id = $3
       AND sync_version = $4
     RETURNING id;`,
    [
      params.freePlanId,
      params.tenantId,
      params.stripeSubId,
      params.expectedSyncVersion,
    ],
  );

  return result.rows.length > 0;
}

export async function restrictLinkedSubscriptionToUnpaid(
  client: Queryable,
  params: RestrictLinkedSubscriptionToUnpaidParams,
): Promise<boolean> {
  const hasValidPeriod =
    params.currentPeriodStart instanceof Date &&
    params.currentPeriodEnd instanceof Date &&
    params.currentPeriodStart.getTime() < params.currentPeriodEnd.getTime();

  const result = await client.query<{ id: string }>(
    `UPDATE subscriptions
     SET
         status = 'unpaid',
         current_period_start = CASE
             WHEN $4::timestamptz IS NOT NULL AND $5::timestamptz IS NOT NULL
                 THEN $4
             ELSE current_period_start
         END,
         current_period_end = CASE
             WHEN $4::timestamptz IS NOT NULL AND $5::timestamptz IS NOT NULL
                 THEN $5
             ELSE current_period_end
         END,
         sync_version = sync_version + 1
     WHERE tenant_id = $1
       AND stripe_sub_id = $2
       AND sync_version = $3
     RETURNING id;`,
    [
      params.tenantId,
      params.stripeSubId,
      params.expectedSyncVersion,
      hasValidPeriod ? params.currentPeriodStart : null,
      hasValidPeriod ? params.currentPeriodEnd : null,
    ],
  );

  return result.rows.length > 0;
}

export async function incrementSubscriptionSyncVersion(
  client: Queryable,
  tenantId: string,
  expectedSyncVersion: string,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE subscriptions
     SET sync_version = sync_version + 1
     WHERE tenant_id = $1
       AND sync_version = $2
     RETURNING id;`,
    [tenantId, expectedSyncVersion],
  );

  return result.rows.length > 0;
}
