import type { Pool, PoolClient } from "pg";

type Queryable = Pool | PoolClient;

export type WebhookEventStatus =
  | "pending"
  | "processing"
  | "processed"
  | "failed";

export type SupportedStripeWebhookEventType =
  | "checkout.session.completed"
  | "customer.subscription.updated"
  | "customer.subscription.deleted";

export interface SanitizedCheckoutWebhookData {
  objectType: "checkout.session";
  objectId: string;
  mode: string | null;
  status: string | null;
  paymentStatus: string | null;
  customerId: string | null;
  subscriptionId: string | null;
  clientReferenceId: string | null;
  metadata: {
    tenantId?: string;
    checkoutId?: string;
  };
  expiresAt: number | null;
  livemode: boolean;
}

export interface SanitizedSubscriptionWebhookData {
  objectType: "subscription";
  objectId: string;
  customerId: string | null;
  status: string | null;
  metadata: {
    tenantId?: string;
  };
  priceIds: string[];
  cancelAtPeriodEnd: boolean;
  canceledAt: number | null;
  endedAt: number | null;
  livemode: boolean;
}

export interface SanitizedWebhookPayload {
  id: string;
  type: SupportedStripeWebhookEventType;
  created: number;
  livemode: boolean;
  apiVersion: string | null;
  data: SanitizedCheckoutWebhookData | SanitizedSubscriptionWebhookData;
}

export interface WebhookEventRecord {
  id: string;
  tenantId: string | null;
  stripeEventId: string;
  type: string;
  status: WebhookEventStatus;
  payload: SanitizedWebhookPayload;
  processedAt: Date | null;
  attempts: number;
  errorMessage: string | null;
  lastAttemptAt: Date | null;
  nextAttemptAt: Date | null;
  createdAt: Date;
}

export interface InsertWebhookEventParams {
  stripeEventId: string;
  type: SupportedStripeWebhookEventType;
  payload: SanitizedWebhookPayload;
}

export interface InsertWebhookEventResult {
  id: string | null;
  inserted: boolean;
}

export interface MarkWebhookProcessedParams {
  id: string;
  attempts: number;
  tenantId?: string | null;
}

export interface MarkWebhookFailedParams {
  id: string;
  attempts: number;
  errorMessage: string;
}

export interface ScheduleWebhookRetryParams {
  id: string;
  attempts: number;
  errorMessage: string;
  retryDelayMs: number;
}

export interface RecoveredWebhookEvent {
  id: string;
  stripeEventId: string;
  attempts: number;
}

interface WebhookEventRow {
  id: string;
  tenant_id: string | null;
  stripe_event_id: string;
  type: string;
  status: WebhookEventStatus;
  payload: SanitizedWebhookPayload;
  processed_at: Date | string | null;
  attempts: number;
  error_message: string | null;
  last_attempt_at: Date | string | null;
  next_attempt_at: Date | string | null;
  created_at: Date | string;
}

interface RecoveredWebhookEventRow {
  id: string;
  stripe_event_id: string;
  attempts: number;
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

function mapWebhookEventRow(row: WebhookEventRow): WebhookEventRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    stripeEventId: row.stripe_event_id,
    type: row.type,
    status: row.status,
    payload: row.payload,
    processedAt: toNullableDate(row.processed_at),
    attempts: Number(row.attempts),
    errorMessage: row.error_message,
    lastAttemptAt: toNullableDate(row.last_attempt_at),
    nextAttemptAt: toNullableDate(row.next_attempt_at),
    createdAt: toDate(row.created_at),
  };
}

export async function insertWebhookEvent(
  client: Queryable,
  params: InsertWebhookEventParams,
): Promise<InsertWebhookEventResult> {
  const result = await client.query<{ id: string }>(
    `INSERT INTO webhook_events (
        stripe_event_id,
        type,
        payload,
        status
     )
     VALUES ($1, $2, $3::jsonb, 'pending')
     ON CONFLICT (stripe_event_id)
     DO NOTHING
     RETURNING id;`,
    [params.stripeEventId, params.type, JSON.stringify(params.payload)],
  );

  const row = result.rows[0];
  return {
    id: row?.id ?? null,
    inserted: Boolean(row),
  };
}

export async function claimNextWebhookEvent(
  client: Queryable,
): Promise<WebhookEventRecord | null> {
  const result = await client.query<WebhookEventRow>(
    `WITH candidate AS (
        SELECT id
        FROM webhook_events
        WHERE attempts < 3
          AND (
              status = 'pending'
              OR (
                  status = 'failed'
                  AND next_attempt_at IS NOT NULL
                  AND next_attempt_at <= clock_timestamp()
              )
          )
        ORDER BY created_at ASC, id ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
     )
     UPDATE webhook_events AS w
     SET
         status = 'processing',
         attempts = attempts + 1,
         last_attempt_at = clock_timestamp(),
         next_attempt_at = NULL
     FROM candidate
     WHERE w.id = candidate.id
     RETURNING w.*;`,
  );

  const row = result.rows[0];
  return row ? mapWebhookEventRow(row) : null;
}

export async function verifyWebhookEventClaim(
  client: PoolClient,
  id: string,
  attempts: number,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `SELECT id
     FROM webhook_events
     WHERE id = $1
       AND status = 'processing'
       AND attempts = $2
     FOR UPDATE;`,
    [id, attempts],
  );

  return result.rows.length > 0;
}

export async function markWebhookProcessed(
  client: Queryable,
  params: MarkWebhookProcessedParams,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE webhook_events
     SET
         status = 'processed',
         processed_at = clock_timestamp(),
         error_message = NULL,
         next_attempt_at = NULL,
         tenant_id = COALESCE(tenant_id, $3)
     WHERE id = $1
       AND status = 'processing'
       AND attempts = $2
     RETURNING id;`,
    [params.id, params.attempts, params.tenantId ?? null],
  );

  return result.rows.length > 0;
}

export async function markWebhookFailed(
  client: Queryable,
  params: MarkWebhookFailedParams,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE webhook_events
     SET
         status = 'failed',
         error_message = $3,
         next_attempt_at = NULL
     WHERE id = $1
       AND status = 'processing'
       AND attempts = $2
     RETURNING id;`,
    [params.id, params.attempts, params.errorMessage],
  );

  return result.rows.length > 0;
}

export async function scheduleWebhookRetry(
  client: Queryable,
  params: ScheduleWebhookRetryParams,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE webhook_events
     SET
         status = 'failed',
         error_message = $3,
         next_attempt_at = clock_timestamp() + ($4 * interval '1 millisecond')
     WHERE id = $1
       AND status = 'processing'
       AND attempts = $2
     RETURNING id;`,
    [params.id, params.attempts, params.errorMessage, params.retryDelayMs],
  );

  return result.rows.length > 0;
}

export async function recoverAbandonedEvents(
  client: Queryable,
  timeoutMs: number,
): Promise<RecoveredWebhookEvent[]> {
  const result = await client.query<RecoveredWebhookEventRow>(
    `UPDATE webhook_events
     SET
         status = 'failed',
         error_message = CASE
             WHEN attempts >= 3 THEN 'Webhook processing attempt timed out on final attempt.'
             ELSE 'Webhook processing attempt timed out and was recovered for retry.'
         END,
         next_attempt_at = CASE
             WHEN attempts >= 3 THEN NULL
             ELSE clock_timestamp()
         END
     WHERE status = 'processing'
       AND last_attempt_at IS NOT NULL
       AND last_attempt_at <= clock_timestamp() - ($1 * interval '1 millisecond')
     RETURNING id, stripe_event_id, attempts;`,
    [timeoutMs],
  );

  return result.rows.map((row) => ({
    id: row.id,
    stripeEventId: row.stripe_event_id,
    attempts: Number(row.attempts),
  }));
}
