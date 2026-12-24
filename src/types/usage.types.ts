import type { PricingConfig } from "../config/pricing.js";

export type SubscriptionStatus = "active" | "past_due" | "unpaid" | "canceled";

export interface TenantSubscription {
  status: SubscriptionStatus;
  planName: string;
  monthlyApiLimit: number;
  monthlyTokenLimit: number;
  currentTimestamp: Date;
}

export interface QuotaMetric {
  used: number;
  limit: number;
  remaining: number;
}

export interface GenerateResponseData {
  eventId: string;
  consumed: {
    apiCalls: number;
    tokens: number;
  };
  usage: {
    apiCalls: QuotaMetric;
    tokens: QuotaMetric;
  };
}

export interface GenerateResponseBody {
  data: GenerateResponseData;
}

export interface CalculatedCostSummary {
  status: "calculated";
  currency: PricingConfig["currency"];
  unit: PricingConfig["unit"];
  apiCalls: number;
  tokens: number;
  total: number;
}

export interface UsageCostInput {
  apiCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
}

export interface UsageResponseData {
  plan: string;
  subscriptionStatus: SubscriptionStatus;
  period: {
    start: string;
    end: string;
  };
  usage: {
    apiCalls: QuotaMetric;
    tokens: QuotaMetric;
  };
  cost: CalculatedCostSummary;
}

export interface UsageResponseBody {
  data: UsageResponseData;
}

export interface ExistingUsageEvent {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  responseBody: GenerateResponseBody;
}

export interface MonthlyUsageTotals {
  apiCalls: number;
  tokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

export interface InsertUsageEventParams {
  id: string;
  tenantId: string;
  idempotencyKey: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  responseBody: GenerateResponseBody;
  createdAt: Date;
}
