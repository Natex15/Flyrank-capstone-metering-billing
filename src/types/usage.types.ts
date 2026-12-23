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

export interface PendingCostSummary {
  status: "pending";
  currency: "USD";
  unit: "microdollars";
  apiCalls: null;
  tokens: null;
  total: null;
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
  cost: PendingCostSummary;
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
