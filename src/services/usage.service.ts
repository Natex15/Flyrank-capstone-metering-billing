import { pool } from "../config/database.js";
import { findSubscriptionByTenantId } from "../repositories/subscription.repository.js";
import { getMonthlyUsage } from "../repositories/usage.repository.js";
import { calculateUsageCost } from "./pricing.service.js";
import type { UsageResponseBody } from "../types/usage.types.js";
import { AppError } from "../utils/app-error.js";
import { getUtcMonthPeriod } from "../utils/utc-period.js";

export async function getTenantMonthlyUsage(
  tenantId: string,
): Promise<UsageResponseBody> {
  const subscription = await findSubscriptionByTenantId(pool, tenantId);

  if (!subscription) {
    throw new AppError(
      404,
      "NOT_FOUND",
      "Subscription not found for tenant.",
    );
  }

  const period = getUtcMonthPeriod(subscription.currentTimestamp);
  const monthlyUsage = await getMonthlyUsage(
    pool,
    tenantId,
    period.start,
    period.end,
  );
  const cost = calculateUsageCost(monthlyUsage);

  return {
    data: {
      plan: subscription.planName,
      subscriptionStatus: subscription.status,
      period: {
        start: period.start.toISOString(),
        end: period.end.toISOString(),
      },
      usage: {
        apiCalls: {
          used: monthlyUsage.apiCalls,
          limit: subscription.monthlyApiLimit,
          remaining: Math.max(
            0,
            subscription.monthlyApiLimit - monthlyUsage.apiCalls,
          ),
        },
        tokens: {
          used: monthlyUsage.tokens,
          limit: subscription.monthlyTokenLimit,
          remaining: Math.max(
            0,
            subscription.monthlyTokenLimit - monthlyUsage.tokens,
          ),
        },
      },
      cost,
    },
  };
}
