import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { pool } from "../src/config/database.js";
import { PRICING_CONFIG } from "../src/config/pricing.js";
import { supabase } from "../src/config/supabase.js";
import * as membershipRepository from "../src/repositories/membership.repository.js";
import type { TenantMembership } from "../src/repositories/membership.repository.js";
import * as usageRepository from "../src/repositories/usage.repository.js";
import { calculateUsageCost } from "../src/services/pricing.service.js";
import app from "../src/app.js";

vi.mock("../src/repositories/membership.repository.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../src/repositories/membership.repository.js")
    >();
  return {
    ...actual,
    findMembershipByUserId: vi.fn(actual.findMembershipByUserId),
  };
});

vi.mock("../src/repositories/usage.repository.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../src/repositories/usage.repository.js")
    >();
  return {
    ...actual,
    getMonthlyUsage: vi.fn(actual.getMonthlyUsage),
  };
});

const mockedFindMembership = vi.mocked(
  membershipRepository.findMembershipByUserId,
);
const mockedGetMonthlyUsage = vi.mocked(usageRepository.getMonthlyUsage);

const runId = randomUUID().slice(0, 8);

const tenantZeroId = randomUUID();
const tenantExampleId = randomUUID();
const tenantCategoryId = randomUUID();
const tenantRetryRejectId = randomUUID();
const tenantPastDueId = randomUUID();
const tenantIsolationAId = randomUUID();
const tenantIsolationBId = randomUUID();
const tenantPrevMonthId = randomUUID();
const tenantOverflowId = randomUUID();

const allTestTenantIds = [
  tenantZeroId,
  tenantExampleId,
  tenantCategoryId,
  tenantRetryRejectId,
  tenantPastDueId,
  tenantIsolationAId,
  tenantIsolationBId,
  tenantPrevMonthId,
  tenantOverflowId,
];

const tightPricingPlanId = randomUUID();

const testTokens: Record<
  string,
  { userId: string; membership: TenantMembership }
> = {
  "pricing-zero": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantZeroId, role: "owner" },
  },
  "pricing-example": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantExampleId, role: "owner" },
  },
  "pricing-category": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantCategoryId, role: "owner" },
  },
  "pricing-retry-reject": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantRetryRejectId, role: "owner" },
  },
  "pricing-past-due": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantPastDueId, role: "owner" },
  },
  "pricing-iso-a": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantIsolationAId, role: "owner" },
  },
  "pricing-iso-b": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantIsolationBId, role: "owner" },
  },
  "pricing-prev-month": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantPrevMonthId, role: "owner" },
  },
  "pricing-overflow": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantOverflowId, role: "owner" },
  },
};

const membershipByUserId = new Map<string, TenantMembership>();
for (const entry of Object.values(testTokens)) {
  entry.membership.userId = entry.userId;
  membershipByUserId.set(entry.userId, entry.membership);
}

beforeAll(async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const plansResult = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM plans WHERE name IN ('Free', 'Pro');",
    );
    const freePlanId = plansResult.rows.find((row) => row.name === "Free")?.id;
    const proPlanId = plansResult.rows.find((row) => row.name === "Pro")?.id;

    if (!freePlanId || !proPlanId) {
      throw new Error("Expected seeded Free and Pro plans to exist.");
    }

    await client.query(
      `INSERT INTO plans (id, name, monthly_api_limit, monthly_token_limit, monthly_price_cents, stripe_price_id)
       VALUES ($1, $2, 10, 1000, 0, NULL);`,
      [tightPricingPlanId, `TestPricingTight-${runId}`],
    );

    await client.query(
      `INSERT INTO tenants (id, name)
       VALUES
         ($1, $10),
         ($2, $11),
         ($3, $12),
         ($4, $13),
         ($5, $14),
         ($6, $15),
         ($7, $16),
         ($8, $17),
         ($9, $18);`,
      [
        tenantZeroId,
        tenantExampleId,
        tenantCategoryId,
        tenantRetryRejectId,
        tenantPastDueId,
        tenantIsolationAId,
        tenantIsolationBId,
        tenantPrevMonthId,
        tenantOverflowId,
        `Pricing Zero ${runId}`,
        `Pricing Example ${runId}`,
        `Pricing Category ${runId}`,
        `Pricing RetryReject ${runId}`,
        `Pricing PastDue ${runId}`,
        `Pricing IsoA ${runId}`,
        `Pricing IsoB ${runId}`,
        `Pricing PrevMonth ${runId}`,
        `Pricing Overflow ${runId}`,
      ],
    );

    const periodStart = new Date(Date.now() - 86_400_000);
    const periodEnd = new Date(Date.now() + 29 * 86_400_000);

    await client.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, stripe_sub_id, current_period_start, current_period_end)
       VALUES
         ($1, $10, 'active', NULL, NULL, NULL),
         ($2, $10, 'active', NULL, NULL, NULL),
         ($3, $10, 'active', NULL, NULL, NULL),
         ($4, $11, 'active', NULL, NULL, NULL),
         ($5, $12, 'past_due', $13, $14, $15),
         ($6, $10, 'active', NULL, NULL, NULL),
         ($7, $10, 'active', NULL, NULL, NULL),
         ($8, $10, 'active', NULL, NULL, NULL),
         ($9, $10, 'active', NULL, NULL, NULL);`,
      [
        tenantZeroId,
        tenantExampleId,
        tenantCategoryId,
        tenantRetryRejectId,
        tenantPastDueId,
        tenantIsolationAId,
        tenantIsolationBId,
        tenantPrevMonthId,
        tenantOverflowId,
        freePlanId,
        tightPricingPlanId,
        proPlanId,
        `sub_pricing_past_due_${runId}`,
        periodStart,
        periodEnd,
      ],
    );

    // Seed 100 current-month events matching the exact worked example:
    // 100 API calls, 2,500 input (700 cached / 1,800 fresh), 1,200 output (400 reasoning).
    await client.query(
      `INSERT INTO usage_events (
         id, tenant_id, idempotency_key, api_calls,
         input_tokens, cached_input_tokens, output_tokens, reasoning_tokens,
         response_body, created_at
       )
       SELECT
         gen_random_uuid(),
         $1,
         $2 || '-' || gs::text,
         1,
         25,
         7,
         12,
         4,
         '{"data":{"seeded":true}}'::jsonb,
         date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + INTERVAL '1 hour'
       FROM generate_series(1, 100) AS gs;`,
      [tenantExampleId, `example-calc-${runId}`],
    );

    // Seed previous-month usage (including exact last millisecond before current UTC month)
    // and next-month boundary usage (exact period.end) for tenantPrevMonthId.
    await client.query(
      `WITH bounds AS (
         SELECT
           (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS month_start
       )
       INSERT INTO usage_events (
         id, tenant_id, idempotency_key, api_calls,
         input_tokens, cached_input_tokens, output_tokens, reasoning_tokens,
         response_body, created_at
       )
       SELECT
         gen_random_uuid(),
         $1::uuid,
         $2,
         1,
         5000,
         1000,
         2000,
         500,
         '{"data":{"previousMonth":true}}'::jsonb,
         bounds.month_start - INTERVAL '15 days'
       FROM bounds
       UNION ALL
       SELECT
         gen_random_uuid(),
         $1::uuid,
         $3,
         1,
         3000,
         500,
         1000,
         250,
         '{"data":{"previousMonthBoundary":true}}'::jsonb,
         bounds.month_start - INTERVAL '1 millisecond'
       FROM bounds
       UNION ALL
       SELECT
         gen_random_uuid(),
         $1::uuid,
         $4,
         1,
         4000,
         0,
         1000,
         0,
         '{"data":{"nextMonthBoundary":true}}'::jsonb,
         bounds.month_start + INTERVAL '1 month'
       FROM bounds;`,
      [
        tenantPrevMonthId,
        `prev-mid-${runId}`,
        `prev-boundary-${runId}`,
        `next-boundary-${runId}`,
      ],
    );

    // Seed baseline current-month event on past_due tenant so we can verify blocked calls do not alter cost.
    await client.query(
      `INSERT INTO usage_events (
         id, tenant_id, idempotency_key, api_calls,
         input_tokens, cached_input_tokens, output_tokens, reasoning_tokens,
         response_body, created_at
       )
       VALUES (
         $1, $2, $3, 1, 200, 50, 100, 20, '{"data":{"baseline":true}}'::jsonb,
         date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + INTERVAL '1 hour'
       );`,
      [randomUUID(), tenantPastDueId, `past-due-baseline-${runId}`],
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}, 30_000);

beforeEach(async () => {
  vi.restoreAllMocks();

  vi.spyOn(supabase.auth, "getClaims").mockImplementation(async (jwt?: string) => {
    if (jwt && jwt in testTokens) {
      const entry = testTokens[jwt]!;
      return {
        data: {
          claims: { sub: entry.userId },
          header: { alg: "ES256", typ: "JWT" },
          signature: new Uint8Array(),
        } as never,
        error: null,
      };
    }

    return {
      data: null,
      error: Object.assign(new Error("Invalid token"), { status: 401 }) as never,
    };
  });

  mockedFindMembership.mockImplementation(async (userId: string) => {
    return membershipByUserId.get(userId) ?? null;
  });

  const actualUsageRepo = await vi.importActual<
    typeof import("../src/repositories/usage.repository.js")
  >("../src/repositories/usage.repository.js");
  mockedGetMonthlyUsage.mockImplementation(actualUsageRepo.getMonthlyUsage);
});

afterAll(async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "DELETE FROM usage_events WHERE tenant_id = ANY($1::uuid[]);",
      [allTestTenantIds],
    );
    await client.query(
      "DELETE FROM subscriptions WHERE tenant_id = ANY($1::uuid[]);",
      [allTestTenantIds],
    );
    await client.query("DELETE FROM tenants WHERE id = ANY($1::uuid[]);", [
      allTestTenantIds,
    ]);
    await client.query("DELETE FROM plans WHERE id = $1;", [
      tightPricingPlanId,
    ]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}, 30_000);

describe("Pricing configuration and pure calculateUsageCost()", () => {
  it("pins currency, unit, version, and integer microdollar rates", () => {
    expect(PRICING_CONFIG).toEqual({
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
    });
  });

  it("returns zero cost for zero usage", () => {
    expect(
      calculateUsageCost({
        apiCalls: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      }),
    ).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 0,
      tokens: 0,
      total: 0,
    });
  });

  it("charges fresh input only at the full input rate (2 microdollars/token)", () => {
    expect(
      calculateUsageCost({
        apiCalls: 1,
        inputTokens: 1_500,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      }),
    ).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 1_000,
      tokens: 3_000,
      total: 4_000,
    });
  });

  it("charges fully cached input at the discounted cached rate (1 microdollar/token)", () => {
    expect(
      calculateUsageCost({
        apiCalls: 1,
        inputTokens: 1_500,
        cachedInputTokens: 1_500,
        outputTokens: 0,
        reasoningTokens: 0,
      }),
    ).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 1_000,
      tokens: 1_500,
      total: 2_500,
    });
  });

  it("applies separate rates to mixed fresh and cached input tokens", () => {
    // 2,500 input with 700 cached -> 1,800 fresh * 2 (3,600) + 700 cached * 1 (700) = 4,300
    expect(
      calculateUsageCost({
        apiCalls: 0,
        inputTokens: 2_500,
        cachedInputTokens: 700,
        outputTokens: 0,
        reasoningTokens: 0,
      }),
    ).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 0,
      tokens: 4_300,
      total: 4_300,
    });
  });

  it("charges reasoning tokens exactly once as part of output tokens", () => {
    const noReasoning = calculateUsageCost({
      apiCalls: 1,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 1_200,
      reasoningTokens: 0,
    });
    const partialReasoning = calculateUsageCost({
      apiCalls: 1,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 1_200,
      reasoningTokens: 400,
    });
    const allReasoning = calculateUsageCost({
      apiCalls: 1,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 1_200,
      reasoningTokens: 1_200,
    });

    const expected = {
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 1_000,
      tokens: 9_600,
      total: 10_600,
    };

    expect(noReasoning).toEqual(expected);
    expect(partialReasoning).toEqual(expected);
    expect(allReasoning).toEqual(expected);
  });

  it("matches the worked example calculation exactly (113,900 microdollars / $0.1139)", () => {
    expect(
      calculateUsageCost({
        apiCalls: 100,
        inputTokens: 2_500,
        cachedInputTokens: 700,
        outputTokens: 1_200,
        reasoningTokens: 400,
      }),
    ).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 100_000,
      tokens: 13_900,
      total: 113_900,
    });
  });

  it("rejects unsafe integer calculations and invalid token relationships safely", () => {
    // apiCost exceeds Number.MAX_SAFE_INTEGER
    expect(() =>
      calculateUsageCost({
        apiCalls: Math.floor(Number.MAX_SAFE_INTEGER / 1_000) + 1,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      }),
    ).toThrow(RangeError);

    // freshInputCost exceeds Number.MAX_SAFE_INTEGER
    expect(() =>
      calculateUsageCost({
        apiCalls: 0,
        inputTokens: Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      }),
    ).toThrow(RangeError);

    // outputCost exceeds Number.MAX_SAFE_INTEGER
    expect(() =>
      calculateUsageCost({
        apiCalls: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: Math.floor(Number.MAX_SAFE_INTEGER / 8) + 1,
        reasoningTokens: 0,
      }),
    ).toThrow(RangeError);

    // Each individual component is safe, but totalCost = apiCost + tokenCost overflows
    const safeApiCalls = Math.floor(Number.MAX_SAFE_INTEGER / 1_000);
    expect(() =>
      calculateUsageCost({
        apiCalls: safeApiCalls,
        inputTokens: 1_000,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      }),
    ).toThrow(RangeError);

    // Unsafe input integer (> MAX_SAFE_INTEGER)
    expect(() =>
      calculateUsageCost({
        apiCalls: Number.MAX_SAFE_INTEGER + 1,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
      }),
    ).toThrow(RangeError);

    // Negative, float, NaN, and subset violations
    expect(() =>
      calculateUsageCost({
        apiCalls: -1,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculateUsageCost({
        apiCalls: 1.5,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculateUsageCost({
        apiCalls: Number.NaN,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculateUsageCost({
        apiCalls: 1,
        inputTokens: 100,
        cachedInputTokens: 101,
        outputTokens: 0,
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculateUsageCost({
        apiCalls: 1,
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 51,
      }),
    ).toThrow(RangeError);
  });
});

describe("GET /usage pricing integration", { timeout: 30_000 }, () => {
  it("returns calculated zero cost for a tenant with zero usage", async () => {
    const res = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-zero");

    expect(res.status).toBe(200);
    expect(res.body.data.usage).toEqual({
      apiCalls: { used: 0, limit: 1000, remaining: 1000 },
      tokens: { used: 0, limit: 100000, remaining: 100000 },
    });
    expect(res.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 0,
      tokens: 0,
      total: 0,
    });
  });

  it("returns 113,900 microdollars for the worked example aggregated from PostgreSQL", async () => {
    const res = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-example");

    expect(res.status).toBe(200);
    expect(res.body.data.usage).toEqual({
      apiCalls: { used: 100, limit: 1000, remaining: 900 },
      tokens: { used: 3700, limit: 100000, remaining: 96300 },
    });
    expect(res.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 100_000,
      tokens: 13_900,
      total: 113_900,
    });
  });

  it("accurately prices fresh input, cached input, mixed input, and reasoning tokens across generations", async () => {
    // 1. Fresh input only: 1 call (1,000) + 500 fresh * 2 (1,000) = 2,000
    const freshRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer pricing-category")
      .set("Idempotency-Key", `cat-fresh-${runId}`)
      .send({
        inputTokens: 500,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      });
    expect(freshRes.status).toBe(200);

    const usageAfterFresh = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-category");
    expect(usageAfterFresh.status).toBe(200);
    expect(usageAfterFresh.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 1_000,
      tokens: 1_000,
      total: 2_000,
    });

    // 2. Fully cached input: +1 call (1,000) + 500 cached * 1 (500) -> apiCalls: 2,000, tokens: 1,500, total: 3,500
    const cachedRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer pricing-category")
      .set("Idempotency-Key", `cat-cached-${runId}`)
      .send({
        inputTokens: 500,
        cachedInputTokens: 500,
        outputTokens: 0,
        reasoningTokens: 0,
      });
    expect(cachedRes.status).toBe(200);

    const usageAfterCached = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-category");
    expect(usageAfterCached.status).toBe(200);
    expect(usageAfterCached.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 2_000,
      tokens: 1_500,
      total: 3_500,
    });

    // 3. Mixed input + output with reasoning tokens:
    // +1 call (1,000) + 700 fresh * 2 (1,400) + 300 cached * 1 (300) + 400 output * 8 (3,200; 150 reasoning not double-counted)
    // Cumulative: apiCalls: 3,000, tokens: 1,500 + 4,900 = 6,400, total: 9,400
    const mixedRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer pricing-category")
      .set("Idempotency-Key", `cat-mixed-${runId}`)
      .send({
        inputTokens: 1_000,
        cachedInputTokens: 300,
        outputTokens: 400,
        reasoningTokens: 150,
      });
    expect(mixedRes.status).toBe(200);

    const usageAfterMixed = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-category");
    expect(usageAfterMixed.status).toBe(200);
    expect(usageAfterMixed.body.data.usage.apiCalls.used).toBe(3);
    expect(usageAfterMixed.body.data.usage.tokens.used).toBe(2_400);
    expect(usageAfterMixed.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 3_000,
      tokens: 6_400,
      total: 9_400,
    });
  });

  it("keeps cost unchanged on duplicate retries and rejected generation requests (400, 409, 429, 402)", async () => {
    const baseKey = `retry-reject-base-${runId}`;
    const basePayload = {
      inputTokens: 500,
      cachedInputTokens: 100,
      outputTokens: 200,
      reasoningTokens: 50,
    };

    // Baseline cost: 1 call (1,000) + 400 fresh * 2 (800) + 100 cached * 1 (100) + 200 output * 8 (1,600) = 3,500
    const expectedBaseCost = {
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 1_000,
      tokens: 2_500,
      total: 3_500,
    };

    const initialRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer pricing-retry-reject")
      .set("Idempotency-Key", baseKey)
      .send(basePayload);
    expect(initialRes.status).toBe(200);

    // Duplicate retry with same Idempotency-Key
    const duplicateRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer pricing-retry-reject")
      .set("Idempotency-Key", baseKey)
      .send(basePayload);
    expect(duplicateRes.status).toBe(200);
    expect(duplicateRes.body).toEqual(initialRes.body);

    const afterDuplicate = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-retry-reject");
    expect(afterDuplicate.status).toBe(200);
    expect(afterDuplicate.body.data.cost).toEqual(expectedBaseCost);

    // Rejected 400 validation error
    const invalidRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer pricing-retry-reject")
      .set("Idempotency-Key", `reject-400-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 200,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(invalidRes.status).toBe(400);

    // Rejected 409 idempotency conflict
    const conflictRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer pricing-retry-reject")
      .set("Idempotency-Key", baseKey)
      .send({
        ...basePayload,
        outputTokens: 201,
      });
    expect(conflictRes.status).toBe(409);

    // Rejected 429 token quota exceeded (tight plan limit is 1,000 tokens; 700 used + 400 > 1,000)
    const quotaExceededRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer pricing-retry-reject")
      .set("Idempotency-Key", `reject-429-${runId}`)
      .send({
        inputTokens: 300,
        cachedInputTokens: 0,
        outputTokens: 100,
        reasoningTokens: 0,
      });
    expect(quotaExceededRes.status).toBe(429);

    const afterRejections = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-retry-reject");
    expect(afterRejections.status).toBe(200);
    expect(afterRejections.body.data.cost).toEqual(expectedBaseCost);

    // Rejected 402 payment required on past_due tenant keeps baseline cost unchanged
    // Baseline: 1 call (1,000) + 150 fresh * 2 (300) + 50 cached * 1 (50) + 100 output * 8 (800) = 2,150
    const paymentRequiredRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer pricing-past-due")
      .set("Idempotency-Key", `reject-402-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(paymentRequiredRes.status).toBe(402);

    const pastDueUsage = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-past-due");
    expect(pastDueUsage.status).toBe(200);
    expect(pastDueUsage.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 1_000,
      tokens: 1_150,
      total: 2_150,
    });
  });

  it("calculates completely independent costs for different tenants", async () => {
    const sharedKey = `iso-shared-${runId}`;

    const resA = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer pricing-iso-a")
      .set("Idempotency-Key", sharedKey)
      .send({
        inputTokens: 1_000,
        cachedInputTokens: 200,
        outputTokens: 300,
        reasoningTokens: 100,
      });
    expect(resA.status).toBe(200);

    const resB = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer pricing-iso-b")
      .set("Idempotency-Key", sharedKey)
      .send({
        inputTokens: 400,
        cachedInputTokens: 400,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(resB.status).toBe(200);

    // Tenant A: 1 call (1,000) + 800 fresh * 2 (1,600) + 200 cached * 1 (200) + 300 output * 8 (2,400) = 5,200
    const usageA = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-iso-a");
    expect(usageA.status).toBe(200);
    expect(usageA.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 1_000,
      tokens: 4_200,
      total: 5_200,
    });

    // Tenant B: 1 call (1,000) + 0 fresh * 2 (0) + 400 cached * 1 (400) + 50 output * 8 (400) = 1,800
    const usageB = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-iso-b");
    expect(usageB.status).toBe(200);
    expect(usageB.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 1_000,
      tokens: 800,
      total: 1_800,
    });
  });

  it("excludes previous month's and next-month boundary usage from current UTC month costs", async () => {
    // Before any current-month event, seeded previous-month and next-month rows must yield 0 cost.
    const beforeCurrentMonth = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-prev-month");
    expect(beforeCurrentMonth.status).toBe(200);
    expect(beforeCurrentMonth.body.data.usage.apiCalls.used).toBe(0);
    expect(beforeCurrentMonth.body.data.usage.tokens.used).toBe(0);
    expect(beforeCurrentMonth.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 0,
      tokens: 0,
      total: 0,
    });

    // Record one current-month generation:
    // 1 call (1,000) + 600 fresh * 2 (1,200) + 400 cached * 1 (400) + 500 output * 8 (4,000) = 6,600
    const genRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer pricing-prev-month")
      .set("Idempotency-Key", `curr-month-${runId}`)
      .send({
        inputTokens: 1_000,
        cachedInputTokens: 400,
        outputTokens: 500,
        reasoningTokens: 200,
      });
    expect(genRes.status).toBe(200);

    const afterCurrentMonth = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-prev-month");
    expect(afterCurrentMonth.status).toBe(200);
    expect(afterCurrentMonth.body.data.usage.apiCalls.used).toBe(1);
    expect(afterCurrentMonth.body.data.usage.tokens.used).toBe(1_500);
    expect(afterCurrentMonth.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 1_000,
      tokens: 5_600,
      total: 6_600,
    });
  });

  it("adds no additional usage or cost across repeated GET /usage calls", async () => {
    const first = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-example");
    const second = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-example");
    const third = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-example");

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(third.body).toEqual(first.body);
    expect(third.body.data.cost.total).toBe(113_900);
  });

  it("handles unsafe integer cost overflow safely on GET /usage without leaking internal errors", async () => {
    mockedGetMonthlyUsage.mockResolvedValueOnce({
      apiCalls: Math.floor(Number.MAX_SAFE_INTEGER / 1_000) + 1,
      tokens: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    });

    const res = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer pricing-overflow");

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred.",
      },
    });
  });
});
