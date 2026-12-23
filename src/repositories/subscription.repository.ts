import type { Pool, PoolClient } from "pg";
import type {
  SubscriptionStatus,
  TenantSubscription,
} from "../types/usage.types.js";

type Queryable = Pool | PoolClient;

interface SubscriptionRow {
  status: SubscriptionStatus;
  name: string;
  monthly_api_limit: number;
  monthly_token_limit: number;
  current_time: Date | string;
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
