import { randomUUID } from "node:crypto";
import { pool } from "../config/database.js";
import { findSubscriptionByTenantId } from "../repositories/subscription.repository.js";
import {
  findUsageByKey,
  getMonthlyUsage,
  insertUsageEvent,
  lockTenant,
} from "../repositories/usage.repository.js";
import type { GenerateInput } from "../schemas/generate.schema.js";
import type { GenerateResponseBody } from "../types/usage.types.js";
import { AppError } from "../utils/app-error.js";
import { getUtcMonthPeriod } from "../utils/utc-period.js";

function computeRetryAfterSeconds(now: Date, resetAt: Date): number {
  return Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 1000));
}

function buildRetryAfterHeaders(
  canFitAfterReset: boolean,
  now: Date,
  resetAt: Date,
): Record<string, string> | undefined {
  if (!canFitAfterReset) {
    return undefined;
  }

  return {
    "Retry-After": String(computeRetryAfterSeconds(now, resetAt)),
  };
}

export async function recordUsage(
  tenantId: string,
  idempotencyKey: string,
  input: GenerateInput,
): Promise<GenerateResponseBody> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    await lockTenant(client, tenantId);

    const existingEvent = await findUsageByKey(client, tenantId, idempotencyKey);
    if (existingEvent) {
      const isSameRequest =
        existingEvent.inputTokens === input.inputTokens &&
        existingEvent.cachedInputTokens === input.cachedInputTokens &&
        existingEvent.outputTokens === input.outputTokens &&
        existingEvent.reasoningTokens === input.reasoningTokens;

      if (!isSameRequest) {
        throw new AppError(
          409,
          "IDEMPOTENCY_KEY_CONFLICT",
          "This idempotency key was already used with different request data.",
        );
      }

      await client.query("COMMIT");
      return existingEvent.responseBody;
    }

    const subscription = await findSubscriptionByTenantId(client, tenantId);
    if (!subscription) {
      throw new AppError(
        404,
        "NOT_FOUND",
        "Subscription not found for tenant.",
      );
    }

    if (
      subscription.status === "past_due" ||
      subscription.status === "unpaid"
    ) {
      throw new AppError(
        402,
        "PAYMENT_REQUIRED",
        "Your subscription requires payment before generating new content.",
        { subscriptionStatus: subscription.status },
      );
    }

    if (subscription.status !== "active") {
      throw new AppError(
        402,
        "PAYMENT_REQUIRED",
        "An active subscription is required before generating new content.",
        { subscriptionStatus: subscription.status },
      );
    }

    // Use one consistent post-lock UTC timestamp for both the monthly window and stored event.
    const eventTimestamp = subscription.currentTimestamp;
    const period = getUtcMonthPeriod(eventTimestamp);
    const monthlyUsage = await getMonthlyUsage(
      client,
      tenantId,
      period.start,
      period.end,
    );

    const requestedTokens = input.inputTokens + input.outputTokens;
    const canFitAfterReset =
      subscription.monthlyApiLimit >= 1 &&
      requestedTokens <= subscription.monthlyTokenLimit;
    const retryHeaders = buildRetryAfterHeaders(
      canFitAfterReset,
      eventTimestamp,
      period.end,
    );

    const projectedApiCalls = monthlyUsage.apiCalls + 1;
    if (projectedApiCalls > subscription.monthlyApiLimit) {
      throw new AppError(
        429,
        "API_QUOTA_EXCEEDED",
        "Monthly API call quota exceeded.",
        {
          used: monthlyUsage.apiCalls,
          limit: subscription.monthlyApiLimit,
          requested: 1,
          remaining: Math.max(
            0,
            subscription.monthlyApiLimit - monthlyUsage.apiCalls,
          ),
          resetAt: period.end.toISOString(),
        },
        retryHeaders,
      );
    }

    const projectedTokens = monthlyUsage.tokens + requestedTokens;
    if (projectedTokens > subscription.monthlyTokenLimit) {
      throw new AppError(
        429,
        "TOKEN_QUOTA_EXCEEDED",
        "Monthly AI token quota exceeded.",
        {
          used: monthlyUsage.tokens,
          limit: subscription.monthlyTokenLimit,
          requested: requestedTokens,
          remaining: Math.max(
            0,
            subscription.monthlyTokenLimit - monthlyUsage.tokens,
          ),
          resetAt: period.end.toISOString(),
        },
        retryHeaders,
      );
    }

    const eventId = randomUUID();
    const responseBody: GenerateResponseBody = {
      data: {
        eventId,
        consumed: {
          apiCalls: 1,
          tokens: requestedTokens,
        },
        usage: {
          apiCalls: {
            used: projectedApiCalls,
            limit: subscription.monthlyApiLimit,
            remaining: Math.max(
              0,
              subscription.monthlyApiLimit - projectedApiCalls,
            ),
          },
          tokens: {
            used: projectedTokens,
            limit: subscription.monthlyTokenLimit,
            remaining: Math.max(
              0,
              subscription.monthlyTokenLimit - projectedTokens,
            ),
          },
        },
      },
    };

    await insertUsageEvent(client, {
      id: eventId,
      tenantId,
      idempotencyKey,
      inputTokens: input.inputTokens,
      cachedInputTokens: input.cachedInputTokens,
      outputTokens: input.outputTokens,
      reasoningTokens: input.reasoningTokens,
      responseBody,
      createdAt: eventTimestamp,
    });

    await client.query("COMMIT");
    return responseBody;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore rollback errors if the connection was already terminated.
    }
    throw error;
  } finally {
    client.release();
  }
}
