import type { Pool, PoolClient } from "pg";
import type {
  ExistingUsageEvent,
  GenerateResponseBody,
  InsertUsageEventParams,
  MonthlyUsageTotals,
} from "../types/usage.types.js";
import { AppError } from "../utils/app-error.js";

type Queryable = Pool | PoolClient;

interface TenantLockRow {
  id: string;
}

interface ExistingUsageEventRow {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  response_body: GenerateResponseBody;
}

interface MonthlyUsageRow {
  api_calls: string | number;
  tokens: string | number;
  input_tokens: string | number;
  cached_input_tokens: string | number;
  output_tokens: string | number;
  reasoning_tokens: string | number;
}

function parseNonNegativeSafeInteger(
  value: string | number,
  label: string,
): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid aggregated ${label} value from database.`);
  }
  return parsed;
}

export async function lockTenant(
  client: PoolClient,
  tenantId: string,
): Promise<void> {
  const result = await client.query<TenantLockRow>(
    `SELECT id
    FROM tenants
    WHERE id = $1
    FOR UPDATE;`,
    [tenantId],
  );

  if (result.rows.length === 0) {
    throw new AppError(404, "NOT_FOUND", "Tenant not found.");
  }
}

export async function findUsageByKey(
  client: PoolClient,
  tenantId: string,
  idempotencyKey: string,
): Promise<ExistingUsageEvent | null> {
  const result = await client.query<ExistingUsageEventRow>(
    `SELECT
        input_tokens,
        cached_input_tokens,
        output_tokens,
        reasoning_tokens,
        response_body
    FROM usage_events
    WHERE tenant_id = $1
      AND idempotency_key = $2;`,
    [tenantId, idempotencyKey],
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    inputTokens: Number(row.input_tokens),
    cachedInputTokens: Number(row.cached_input_tokens),
    outputTokens: Number(row.output_tokens),
    reasoningTokens: Number(row.reasoning_tokens),
    responseBody: row.response_body,
  };
}

export async function getMonthlyUsage(
  client: Queryable,
  tenantId: string,
  periodStart: Date,
  periodEnd: Date,
): Promise<MonthlyUsageTotals> {
  const result = await client.query<MonthlyUsageRow>(
    `SELECT
        COALESCE(SUM(api_calls::bigint), 0) AS api_calls,
        COALESCE(
            SUM(input_tokens::bigint + output_tokens),
            0
        ) AS tokens,
        COALESCE(SUM(input_tokens::bigint), 0) AS input_tokens,
        COALESCE(SUM(cached_input_tokens::bigint), 0) AS cached_input_tokens,
        COALESCE(SUM(output_tokens::bigint), 0) AS output_tokens,
        COALESCE(SUM(reasoning_tokens::bigint), 0) AS reasoning_tokens
    FROM usage_events
    WHERE tenant_id = $1
      AND created_at >= $2
      AND created_at < $3;`,
    [tenantId, periodStart, periodEnd],
  );

  const row = result.rows[0];
  if (!row) {
    return {
      apiCalls: 0,
      tokens: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    };
  }

  return {
    apiCalls: parseNonNegativeSafeInteger(row.api_calls, "api_calls"),
    tokens: parseNonNegativeSafeInteger(row.tokens, "tokens"),
    inputTokens: parseNonNegativeSafeInteger(row.input_tokens, "input_tokens"),
    cachedInputTokens: parseNonNegativeSafeInteger(
      row.cached_input_tokens,
      "cached_input_tokens",
    ),
    outputTokens: parseNonNegativeSafeInteger(
      row.output_tokens,
      "output_tokens",
    ),
    reasoningTokens: parseNonNegativeSafeInteger(
      row.reasoning_tokens,
      "reasoning_tokens",
    ),
  };
}

export async function insertUsageEvent(
  client: PoolClient,
  params: InsertUsageEventParams,
): Promise<void> {
  await client.query(
    `INSERT INTO usage_events (
        id,
        tenant_id,
        idempotency_key,
        api_calls,
        input_tokens,
        cached_input_tokens,
        output_tokens,
        reasoning_tokens,
        response_body,
        created_at
    )
    VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8::jsonb, $9);`,
    [
      params.id,
      params.tenantId,
      params.idempotencyKey,
      params.inputTokens,
      params.cachedInputTokens,
      params.outputTokens,
      params.reasoningTokens,
      JSON.stringify(params.responseBody),
      params.createdAt,
    ],
  );
}
