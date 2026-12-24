import type { Pool, PoolClient } from "pg";

type Queryable = Pool | PoolClient;

export type CheckoutSessionStatus =
  | "creating"
  | "open"
  | "awaiting_activation"
  | "completed"
  | "expired"
  | "failed";

export interface CheckoutTenant {
  id: string;
  name: string;
  stripeCustomerId: string | null;
}

export interface CheckoutPlan {
  id: string;
  name: string;
  monthlyPriceCents: number;
  stripePriceId: string | null;
}

export interface CheckoutSessionRecord {
  id: string;
  tenantId: string;
  idempotencyKey: string;
  planId: string;
  stripeSessionId: string | null;
  checkoutUrl: string | null;
  status: CheckoutSessionStatus;
  expiresAt: Date | null;
  processingClaimId: string | null;
  processingClaimedUntil: Date | null;
  createdAt: Date;
  updatedAt: Date;
  currentTimestamp: Date;
}

export interface ReserveCheckoutParams {
  tenantId: string;
  idempotencyKey: string;
  planId: string;
  claimId: string;
  claimLeaseMs: number;
}

export interface ClaimCheckoutParams {
  id: string;
  claimId: string;
  claimLeaseMs: number;
  allowedStatuses: CheckoutSessionStatus[];
}

export interface CompleteCheckoutCreationParams {
  id: string;
  stripeSessionId: string;
  checkoutUrl: string;
  expiresAt: Date;
  claimId: string;
}

export interface ReconcileLostClaimCreationParams {
  id: string;
  stripeSessionId: string;
  checkoutUrl: string;
  expiresAt: Date;
}

export interface CheckoutSessionOptionalDetails {
  stripeSessionId?: string | null;
  checkoutUrl?: string | null;
  expiresAt?: Date | null;
}

interface TenantRow {
  id: string;
  name: string;
  stripe_customer_id: string | null;
}

interface PlanRow {
  id: string;
  name: string;
  monthly_price_cents: number;
  stripe_price_id: string | null;
}

interface CheckoutSessionRow {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  plan_id: string;
  stripe_session_id: string | null;
  checkout_url: string | null;
  status: CheckoutSessionStatus;
  expires_at: Date | string | null;
  processing_claim_id: string | null;
  processing_claimed_until: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  current_time: Date | string;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function toNullableDate(value: Date | string | null): Date | null {
  if (value === null) {
    return null;
  }
  return toDate(value);
}

function mapCheckoutSessionRow(row: CheckoutSessionRow): CheckoutSessionRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    idempotencyKey: row.idempotency_key,
    planId: row.plan_id,
    stripeSessionId: row.stripe_session_id,
    checkoutUrl: row.checkout_url,
    status: row.status,
    expiresAt: toNullableDate(row.expires_at),
    processingClaimId: row.processing_claim_id,
    processingClaimedUntil: toNullableDate(row.processing_claimed_until),
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
    currentTimestamp: toDate(row.current_time),
  };
}

const CHECKOUT_SESSION_SELECT_COLUMNS = `
    id,
    tenant_id,
    idempotency_key,
    plan_id,
    stripe_session_id,
    checkout_url,
    status,
    expires_at,
    processing_claim_id,
    processing_claimed_until,
    created_at,
    updated_at,
    clock_timestamp() AS current_time
`;

export async function findTenantById(
  client: Queryable,
  tenantId: string,
  options?: { forUpdate?: boolean },
): Promise<CheckoutTenant | null> {
  const lockClause = options?.forUpdate ? "FOR UPDATE" : "";
  const result = await client.query<TenantRow>(
    `SELECT id, name, stripe_customer_id
     FROM tenants
     WHERE id = $1
     ${lockClause};`,
    [tenantId],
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

export async function findProPlan(
  client: Queryable,
): Promise<CheckoutPlan | null> {
  const result = await client.query<PlanRow>(
    `SELECT id, name, monthly_price_cents, stripe_price_id
     FROM plans
     WHERE name = 'Pro';`,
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

export async function findCheckoutById(
  client: Queryable,
  checkoutId: string,
): Promise<CheckoutSessionRecord | null> {
  const result = await client.query<CheckoutSessionRow>(
    `SELECT ${CHECKOUT_SESSION_SELECT_COLUMNS}
     FROM checkout_sessions
     WHERE id = $1;`,
    [checkoutId],
  );

  const row = result.rows[0];
  return row ? mapCheckoutSessionRow(row) : null;
}

export async function findCheckoutByStripeSessionId(
  client: Queryable,
  stripeSessionId: string,
): Promise<CheckoutSessionRecord | null> {
  const result = await client.query<CheckoutSessionRow>(
    `SELECT ${CHECKOUT_SESSION_SELECT_COLUMNS}
     FROM checkout_sessions
     WHERE stripe_session_id = $1;`,
    [stripeSessionId],
  );

  const row = result.rows[0];
  return row ? mapCheckoutSessionRow(row) : null;
}

export async function findCheckoutByKey(
  client: Queryable,
  tenantId: string,
  idempotencyKey: string,
): Promise<CheckoutSessionRecord | null> {
  const result = await client.query<CheckoutSessionRow>(
    `SELECT ${CHECKOUT_SESSION_SELECT_COLUMNS}
     FROM checkout_sessions
     WHERE tenant_id = $1
       AND idempotency_key = $2;`,
    [tenantId, idempotencyKey],
  );

  const row = result.rows[0];
  return row ? mapCheckoutSessionRow(row) : null;
}

export async function findActiveCheckout(
  client: Queryable,
  tenantId: string,
): Promise<CheckoutSessionRecord | null> {
  const result = await client.query<CheckoutSessionRow>(
    `SELECT ${CHECKOUT_SESSION_SELECT_COLUMNS}
     FROM checkout_sessions
     WHERE tenant_id = $1
       AND status IN ('creating', 'open', 'awaiting_activation')
     LIMIT 1;`,
    [tenantId],
  );

  const row = result.rows[0];
  return row ? mapCheckoutSessionRow(row) : null;
}

export async function reserveCheckout(
  client: PoolClient,
  params: ReserveCheckoutParams,
): Promise<CheckoutSessionRecord> {
  const result = await client.query<CheckoutSessionRow>(
    `INSERT INTO checkout_sessions (
        tenant_id,
        idempotency_key,
        plan_id,
        status,
        processing_claim_id,
        processing_claimed_until
     )
     VALUES (
        $1,
        $2,
        $3,
        'creating',
        $4,
        clock_timestamp() + ($5 * interval '1 millisecond')
     )
     RETURNING ${CHECKOUT_SESSION_SELECT_COLUMNS};`,
    [
      params.tenantId,
      params.idempotencyKey,
      params.planId,
      params.claimId,
      params.claimLeaseMs,
    ],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error("Failed to reserve Checkout session record.");
  }

  return mapCheckoutSessionRow(row);
}

export async function claimCheckoutForProcessing(
  client: Queryable,
  params: ClaimCheckoutParams,
): Promise<CheckoutSessionRecord | null> {
  const result = await client.query<CheckoutSessionRow>(
    `UPDATE checkout_sessions
     SET processing_claim_id = $2,
         processing_claimed_until = clock_timestamp() + ($3 * interval '1 millisecond')
     WHERE id = $1
       AND status = ANY($4::text[])
       AND (
         processing_claim_id IS NULL
         OR processing_claimed_until <= clock_timestamp()
       )
     RETURNING ${CHECKOUT_SESSION_SELECT_COLUMNS};`,
    [params.id, params.claimId, params.claimLeaseMs, params.allowedStatuses],
  );

  const row = result.rows[0];
  return row ? mapCheckoutSessionRow(row) : null;
}

export async function renewCheckoutClaim(
  client: Queryable,
  params: {
    id: string;
    claimId: string;
    claimLeaseMs: number;
    allowedStatuses?: CheckoutSessionStatus[];
  },
): Promise<boolean> {
  const allowedStatuses = params.allowedStatuses ?? ["creating"];
  const result = await client.query<{ id: string }>(
    `UPDATE checkout_sessions
     SET processing_claimed_until = clock_timestamp() + ($3 * interval '1 millisecond')
     WHERE id = $1
       AND status = ANY($4::text[])
       AND processing_claim_id = $2
     RETURNING id;`,
    [params.id, params.claimId, params.claimLeaseMs, allowedStatuses],
  );

  return result.rows.length > 0;
}

export async function releaseCheckoutClaim(
  client: Queryable,
  checkoutId: string,
  claimId: string,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE checkout_sessions
     SET processing_claim_id = NULL,
         processing_claimed_until = NULL
     WHERE id = $1
       AND processing_claim_id = $2
     RETURNING id;`,
    [checkoutId, claimId],
  );

  return result.rows.length > 0;
}

export async function saveStripeCustomerId(
  client: Queryable,
  tenantId: string,
  stripeCustomerId: string,
): Promise<CheckoutTenant> {
  const result = await client.query<TenantRow>(
    `UPDATE tenants
     SET stripe_customer_id = $2
     WHERE id = $1
       AND (stripe_customer_id IS NULL OR stripe_customer_id = $2)
     RETURNING id, name, stripe_customer_id;`,
    [tenantId, stripeCustomerId],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error(
      "Unable to save Stripe customer ID for tenant (missing tenant or conflicting customer ID).",
    );
  }

  return {
    id: row.id,
    name: row.name,
    stripeCustomerId: row.stripe_customer_id,
  };
}

export async function completeCheckoutCreation(
  client: Queryable,
  params: CompleteCheckoutCreationParams,
): Promise<CheckoutSessionRecord | null> {
  const result = await client.query<CheckoutSessionRow>(
    `UPDATE checkout_sessions
     SET stripe_session_id = $2,
         checkout_url = $3,
         expires_at = $4,
         status = 'open',
         processing_claim_id = NULL,
         processing_claimed_until = NULL
     WHERE id = $1
       AND status = 'creating'
       AND processing_claim_id = $5
     RETURNING ${CHECKOUT_SESSION_SELECT_COLUMNS};`,
    [
      params.id,
      params.stripeSessionId,
      params.checkoutUrl,
      params.expiresAt,
      params.claimId,
    ],
  );

  const row = result.rows[0];
  return row ? mapCheckoutSessionRow(row) : null;
}

export async function reconcileLostClaimCreationToOpen(
  client: Queryable,
  params: ReconcileLostClaimCreationParams,
): Promise<CheckoutSessionRecord | null> {
  const result = await client.query<CheckoutSessionRow>(
    `UPDATE checkout_sessions
     SET stripe_session_id = $2,
         checkout_url = $3,
         expires_at = $4,
         status = 'open',
         processing_claim_id = NULL,
         processing_claimed_until = NULL
     WHERE id = $1
       AND status = 'creating'
       AND NOT EXISTS (
         SELECT 1
         FROM subscriptions s
         JOIN plans p ON p.id = s.plan_id
         WHERE s.tenant_id = checkout_sessions.tenant_id
           AND p.monthly_price_cents > 0
       )
     RETURNING ${CHECKOUT_SESSION_SELECT_COLUMNS};`,
    [params.id, params.stripeSessionId, params.checkoutUrl, params.expiresAt],
  );

  const row = result.rows[0];
  return row ? mapCheckoutSessionRow(row) : null;
}

export async function markCheckoutFailed(
  client: Queryable,
  checkoutId: string,
  claimId: string,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE checkout_sessions
     SET status = 'failed',
         processing_claim_id = NULL,
         processing_claimed_until = NULL
     WHERE id = $1
       AND status = 'creating'
       AND processing_claim_id = $2
     RETURNING id;`,
    [checkoutId, claimId],
  );

  return result.rows.length > 0;
}

export async function markUnclaimedCreatingCheckoutFailed(
  client: Queryable,
  checkoutId: string,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE checkout_sessions
     SET status = 'failed',
         processing_claim_id = NULL,
         processing_claimed_until = NULL
     WHERE id = $1
       AND status = 'creating'
       AND (
         processing_claim_id IS NULL
         OR processing_claimed_until <= clock_timestamp()
       )
     RETURNING id;`,
    [checkoutId],
  );

  return result.rows.length > 0;
}

export async function markCheckoutActivationFailed(
  client: Queryable,
  checkoutId: string,
  claimId?: string,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE checkout_sessions
     SET status = 'failed',
         processing_claim_id = NULL,
         processing_claimed_until = NULL
     WHERE id = $1
       AND status = 'awaiting_activation'
       AND ($2::uuid IS NULL OR processing_claim_id = $2)
     RETURNING id;`,
    [checkoutId, claimId ?? null],
  );

  return result.rows.length > 0;
}

export async function markCheckoutExpired(
  client: Queryable,
  checkoutId: string,
  details?: CheckoutSessionOptionalDetails,
  claimId?: string,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE checkout_sessions
     SET status = 'expired',
         stripe_session_id = COALESCE(stripe_session_id, $2),
         checkout_url = COALESCE(checkout_url, $3),
         expires_at = COALESCE(expires_at, $4),
         processing_claim_id = NULL,
         processing_claimed_until = NULL
     WHERE id = $1
       AND status IN ('creating', 'open', 'awaiting_activation')
       AND ($5::uuid IS NULL OR processing_claim_id = $5)
     RETURNING id;`,
    [
      checkoutId,
      details?.stripeSessionId ?? null,
      details?.checkoutUrl ?? null,
      details?.expiresAt ?? null,
      claimId ?? null,
    ],
  );

  return result.rows.length > 0;
}

export async function markCheckoutAwaitingActivation(
  client: Queryable,
  checkoutId: string,
  details?: CheckoutSessionOptionalDetails,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE checkout_sessions
     SET status = 'awaiting_activation',
         stripe_session_id = COALESCE(stripe_session_id, $2),
         checkout_url = COALESCE(checkout_url, $3),
         expires_at = COALESCE(expires_at, $4),
         processing_claim_id = NULL,
         processing_claimed_until = NULL
     WHERE id = $1
       AND status IN ('creating', 'open')
     RETURNING id;`,
    [
      checkoutId,
      details?.stripeSessionId ?? null,
      details?.checkoutUrl ?? null,
      details?.expiresAt ?? null,
    ],
  );

  return result.rows.length > 0;
}

export async function markCheckoutCompleted(
  client: Queryable,
  checkoutId: string,
  details?: CheckoutSessionOptionalDetails,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE checkout_sessions
     SET status = 'completed',
         stripe_session_id = COALESCE(stripe_session_id, $2),
         checkout_url = COALESCE(checkout_url, $3),
         expires_at = COALESCE(expires_at, $4),
         processing_claim_id = NULL,
         processing_claimed_until = NULL
     WHERE id = $1
       AND status IN ('creating', 'open', 'awaiting_activation')
     RETURNING id;`,
    [
      checkoutId,
      details?.stripeSessionId ?? null,
      details?.checkoutUrl ?? null,
      details?.expiresAt ?? null,
    ],
  );

  return result.rows.length > 0;
}
