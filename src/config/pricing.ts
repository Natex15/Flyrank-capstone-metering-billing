/**
 * Pinned simulated usage pricing configuration.
 *
 * Monetary amounts use integer microdollars ($1 USD = 1,000,000 microdollars)
 * to avoid floating-point arithmetic errors.
 *
 * Rates:
 * - API call: $0.001 per call -> 1,000 microdollars per call
 * - Fresh input tokens: $2 per 1,000,000 tokens -> 2 microdollars per token
 * - Cached input tokens: $1 per 1,000,000 tokens -> 1 microdollar per token
 * - Output tokens (including reasoning tokens): $8 per 1,000,000 tokens -> 8 microdollars per token
 */
export const PRICING_CONFIG = {
  version: "1.0.0",
  currency: "USD",
  unit: "microdollars",
  microdollarsPerUsd: 1_000_000,
  rates: {
    apiCall: 1_000,
    freshInputToken: 2,
    cachedInputToken: 1,
    outputToken: 8,
  },
} as const;

export type PricingConfig = typeof PRICING_CONFIG;

export interface PricingRates {
  readonly apiCall: number;
  readonly freshInputToken: number;
  readonly cachedInputToken: number;
  readonly outputToken: number;
}
