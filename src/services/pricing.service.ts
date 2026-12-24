import { PRICING_CONFIG, type PricingRates } from "../config/pricing.js";
import type {
  CalculatedCostSummary,
  UsageCostInput,
} from "../types/usage.types.js";

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

function assertNonNegativeSafeInteger(value: number, label: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(
      `Invalid ${label}: expected a nonnegative safe integer.`,
    );
  }
  return BigInt(value);
}

function toNonNegativeSafeInteger(value: bigint, label: string): number {
  if (value < 0n || value > MAX_SAFE_BIGINT) {
    throw new RangeError(
      `Calculated ${label} exceeds JavaScript safe integer bounds.`,
    );
  }
  return Number(value);
}

/**
 * Pure usage cost calculation in integer microdollars.
 *
 * Formulas:
 * - freshInput = inputTokens - cachedInputTokens
 * - apiCost = apiCalls * apiRate
 * - freshInputCost = freshInput * freshInputRate
 * - cachedInputCost = cachedInputTokens * cachedInputRate
 * - outputCost = outputTokens * outputRate (reasoningTokens are already included in outputTokens)
 * - tokenCost = freshInputCost + cachedInputCost + outputCost
 * - totalCost = apiCost + tokenCost
 */
export function calculateUsageCost(
  usage: UsageCostInput,
  rates: PricingRates = PRICING_CONFIG.rates,
): CalculatedCostSummary {
  const apiCalls = assertNonNegativeSafeInteger(usage.apiCalls, "apiCalls");
  const inputTokens = assertNonNegativeSafeInteger(
    usage.inputTokens,
    "inputTokens",
  );
  const cachedInputTokens = assertNonNegativeSafeInteger(
    usage.cachedInputTokens,
    "cachedInputTokens",
  );
  const outputTokens = assertNonNegativeSafeInteger(
    usage.outputTokens,
    "outputTokens",
  );

  if (cachedInputTokens > inputTokens) {
    throw new RangeError(
      "Invalid cachedInputTokens: cannot exceed inputTokens.",
    );
  }

  if (usage.reasoningTokens !== undefined) {
    const reasoningTokens = assertNonNegativeSafeInteger(
      usage.reasoningTokens,
      "reasoningTokens",
    );
    if (reasoningTokens > outputTokens) {
      throw new RangeError(
        "Invalid reasoningTokens: cannot exceed outputTokens.",
      );
    }
  }

  const apiRate = assertNonNegativeSafeInteger(rates.apiCall, "rates.apiCall");
  const freshInputRate = assertNonNegativeSafeInteger(
    rates.freshInputToken,
    "rates.freshInputToken",
  );
  const cachedInputRate = assertNonNegativeSafeInteger(
    rates.cachedInputToken,
    "rates.cachedInputToken",
  );
  const outputRate = assertNonNegativeSafeInteger(
    rates.outputToken,
    "rates.outputToken",
  );

  const freshInput = inputTokens - cachedInputTokens;
  const apiCostBigInt = apiCalls * apiRate;
  const freshInputCostBigInt = freshInput * freshInputRate;
  const cachedInputCostBigInt = cachedInputTokens * cachedInputRate;
  // Reasoning tokens are a subset of outputTokens and are not billed a second time.
  const outputCostBigInt = outputTokens * outputRate;
  const tokenCostBigInt =
    freshInputCostBigInt + cachedInputCostBigInt + outputCostBigInt;
  const totalCostBigInt = apiCostBigInt + tokenCostBigInt;

  const apiCost = toNonNegativeSafeInteger(apiCostBigInt, "apiCost");
  toNonNegativeSafeInteger(freshInputCostBigInt, "freshInputCost");
  toNonNegativeSafeInteger(cachedInputCostBigInt, "cachedInputCost");
  toNonNegativeSafeInteger(outputCostBigInt, "outputCost");
  const tokenCost = toNonNegativeSafeInteger(tokenCostBigInt, "tokenCost");
  const totalCost = toNonNegativeSafeInteger(totalCostBigInt, "totalCost");

  return {
    status: "calculated",
    currency: PRICING_CONFIG.currency,
    unit: PRICING_CONFIG.unit,
    apiCalls: apiCost,
    tokens: tokenCost,
    total: totalCost,
  };
}
