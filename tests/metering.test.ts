import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { pool } from "../src/config/database.js";
import { supabase } from "../src/config/supabase.js";
import * as membershipRepository from "../src/repositories/membership.repository.js";
import type { TenantMembership } from "../src/repositories/membership.repository.js";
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

const mockedFindMembership = vi.mocked(
  membershipRepository.findMembershipByUserId,
);

const runId = randomUUID().slice(0, 8);

const tenantAlphaId = randomUUID();
const tenantBetaId = randomUUID();
const tenantApiLimitId = randomUUID();
const tenantTokenLimitId = randomUUID();
const tenantConcurrencyApiId = randomUUID();
const tenantConcurrencyTokenId = randomUUID();
const tenantPastDueId = randomUUID();
const tenantDowngradedId = randomUUID();
const tenantConcurrencyDupId = randomUUID();
const tenantCategoryConflictId = randomUUID();
const tenantOversizedRequestId = randomUUID();

const allTestTenantIds = [
  tenantAlphaId,
  tenantBetaId,
  tenantApiLimitId,
  tenantTokenLimitId,
  tenantConcurrencyApiId,
  tenantConcurrencyTokenId,
  tenantPastDueId,
  tenantDowngradedId,
  tenantConcurrencyDupId,
  tenantCategoryConflictId,
  tenantOversizedRequestId,
];

const tightApiPlanId = randomUUID();
const tightTokenPlanId = randomUUID();
const tightDowngradePlanId = randomUUID();
const singleCallTightTokenPlanId = randomUUID();
const allTestPlanIds = [
  tightApiPlanId,
  tightTokenPlanId,
  tightDowngradePlanId,
  singleCallTightTokenPlanId,
];

const testTokens: Record<string, { userId: string; membership: TenantMembership | null }> = {
  "token-alpha-owner": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantAlphaId,
      role: "owner",
    },
  },
  "token-alpha-member": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantAlphaId,
      role: "member",
    },
  },
  "token-beta-owner": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantBetaId,
      role: "owner",
    },
  },
  "token-no-membership": {
    userId: randomUUID(),
    membership: null,
  },
  "token-api-limit": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantApiLimitId,
      role: "owner",
    },
  },
  "token-token-limit": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantTokenLimitId,
      role: "owner",
    },
  },
  "token-concurrency-api": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantConcurrencyApiId,
      role: "owner",
    },
  },
  "token-concurrency-token": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantConcurrencyTokenId,
      role: "owner",
    },
  },
  "token-past-due": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantPastDueId,
      role: "owner",
    },
  },
  "token-downgraded": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantDowngradedId,
      role: "owner",
    },
  },
  "token-concurrency-dup": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantConcurrencyDupId,
      role: "owner",
    },
  },
  "token-category-conflict": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantCategoryConflictId,
      role: "owner",
    },
  },
  "token-oversized-request": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantOversizedRequestId,
      role: "owner",
    },
  },
};

const membershipByUserId = new Map<string, TenantMembership>();
for (const entry of Object.values(testTokens)) {
  if (entry.membership) {
    entry.membership.userId = entry.userId;
    membershipByUserId.set(entry.userId, entry.membership);
  }
}

const realGetClaims = supabase.auth.getClaims.bind(supabase.auth);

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
       VALUES
         ($1, $2, 2, 100000, 0, NULL),
         ($3, $4, 1000, 1000, 0, NULL),
         ($5, $6, 1, 500, 0, NULL),
         ($7, $8, 1, 1000, 0, NULL);`,
      [
        tightApiPlanId,
        `TestTightApi-${runId}`,
        tightTokenPlanId,
        `TestTightToken-${runId}`,
        tightDowngradePlanId,
        `TestDowngrade-${runId}`,
        singleCallTightTokenPlanId,
        `TestSingleCallTightToken-${runId}`,
      ],
    );

    await client.query(
      `INSERT INTO tenants (id, name)
       VALUES
         ($1, $12),
         ($2, $13),
         ($3, $14),
         ($4, $15),
         ($5, $16),
         ($6, $17),
         ($7, $18),
         ($8, $19),
         ($9, $20),
         ($10, $21),
         ($11, $22);`,
      [
        tenantAlphaId,
        tenantBetaId,
        tenantApiLimitId,
        tenantTokenLimitId,
        tenantConcurrencyApiId,
        tenantConcurrencyTokenId,
        tenantPastDueId,
        tenantDowngradedId,
        tenantConcurrencyDupId,
        tenantCategoryConflictId,
        tenantOversizedRequestId,
        `Test Alpha ${runId}`,
        `Test Beta ${runId}`,
        `Test ApiLimit ${runId}`,
        `Test TokenLimit ${runId}`,
        `Test ConcurrencyApi ${runId}`,
        `Test ConcurrencyToken ${runId}`,
        `Test PastDue ${runId}`,
        `Test Downgraded ${runId}`,
        `Test ConcurrencyDup ${runId}`,
        `Test CategoryConflict ${runId}`,
        `Test OversizedRequest ${runId}`,
      ],
    );

    const periodStart = new Date(Date.now() - 86_400_000);
    const periodEnd = new Date(Date.now() + 29 * 86_400_000);

    await client.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, stripe_sub_id, current_period_start, current_period_end)
       VALUES
         ($1, $12, 'active', NULL, NULL, NULL),
         ($2, $12, 'active', NULL, NULL, NULL),
         ($3, $13, 'active', NULL, NULL, NULL),
         ($4, $14, 'active', NULL, NULL, NULL),
         ($5, $13, 'active', NULL, NULL, NULL),
         ($6, $14, 'active', NULL, NULL, NULL),
         ($7, $15, 'past_due', $16, $17, $18),
         ($8, $19, 'active', NULL, NULL, NULL),
         ($9, $12, 'active', NULL, NULL, NULL),
         ($10, $12, 'active', NULL, NULL, NULL),
         ($11, $20, 'active', NULL, NULL, NULL);`,
      [
        tenantAlphaId,
        tenantBetaId,
        tenantApiLimitId,
        tenantTokenLimitId,
        tenantConcurrencyApiId,
        tenantConcurrencyTokenId,
        tenantPastDueId,
        tenantDowngradedId,
        tenantConcurrencyDupId,
        tenantCategoryConflictId,
        tenantOversizedRequestId,
        freePlanId,
        tightApiPlanId,
        tightTokenPlanId,
        proPlanId,
        `sub_test_past_due_${runId}`,
        periodStart,
        periodEnd,
        tightDowngradePlanId,
        singleCallTightTokenPlanId,
      ],
    );

    // Pre-populate downgraded tenant with historical usage exceeding its current lower plan limits
    await client.query(
      `INSERT INTO usage_events (
         id, tenant_id, idempotency_key, api_calls,
         input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, response_body
       )
       VALUES
         ($1, $2, $3, 1, 600, 100, 200, 50, '{"data":{"historical":true}}'::jsonb),
         ($4, $2, $5, 1, 300, 0, 100, 0, '{"data":{"historical":true}}'::jsonb);`,
      [
        randomUUID(),
        tenantDowngradedId,
        `downgrade-seed-1-${runId}`,
        randomUUID(),
        `downgrade-seed-2-${runId}`,
      ],
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}, 30_000);

beforeEach(() => {
  vi.restoreAllMocks();

  vi.spyOn(supabase.auth, "getClaims").mockImplementation(async (jwt?: string) => {
    if (jwt && jwt in testTokens) {
      const entry = testTokens[jwt]!;
      return {
        data: {
          claims: {
            sub: entry.userId,
          },
          header: { alg: "ES256", typ: "JWT" },
          signature: new Uint8Array(),
        } as never,
        error: null,
      };
    }

    // Exercise real Supabase JWT verification for non-test tokens
    return realGetClaims(jwt);
  });

  mockedFindMembership.mockImplementation(async (userId: string) => {
    if (membershipByUserId.has(userId)) {
      return membershipByUserId.get(userId)!;
    }
    // Exercise real PostgreSQL query against tenant_memberships for users without test overrides
    const actual = await vi.importActual<
      typeof import("../src/repositories/membership.repository.js")
    >("../src/repositories/membership.repository.js");
    return actual.findMembershipByUserId(userId);
  });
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
    await client.query("DELETE FROM plans WHERE id = ANY($1::uuid[]);", [
      allTestPlanIds,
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

describe("Authentication and authorization", { timeout: 15_000 }, () => {
  it("rejects missing authentication with 401 on POST /generate and GET /usage", async () => {
    const genRes = await request(app).post("/generate").send({
      inputTokens: 100,
      cachedInputTokens: 0,
      outputTokens: 50,
      reasoningTokens: 0,
    });
    expect(genRes.status).toBe(401);
    expect(genRes.body.error.code).toBe("UNAUTHORIZED");

    const usageRes = await request(app).get("/usage");
    expect(usageRes.status).toBe(401);
    expect(usageRes.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects invalid Bearer tokens with 401 via real Supabase getClaims", async () => {
    const genRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer not-a-valid-jwt")
      .set("Idempotency-Key", `invalid-tok-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(genRes.status).toBe(401);
    expect(genRes.body.error.code).toBe("UNAUTHORIZED");

    const badSchemeRes = await request(app)
      .get("/usage")
      .set("Authorization", "Basic dXNlcjpwYXNz");
    expect(badSchemeRes.status).toBe(401);
    expect(badSchemeRes.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects authenticated users without tenant membership with 403", async () => {
    const genRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-no-membership")
      .set("Idempotency-Key", `no-mem-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(genRes.status).toBe(403);
    expect(genRes.body.error.code).toBe("FORBIDDEN");

    const usageRes = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer token-no-membership");
    expect(usageRes.status).toBe(403);
    expect(usageRes.body.error.code).toBe("FORBIDDEN");
  });
});

describe("Request validation", () => {
  it("rejects missing, empty, whitespace, and overly long Idempotency-Key with 400", async () => {
    const payload = {
      inputTokens: 100,
      cachedInputTokens: 10,
      outputTokens: 50,
      reasoningTokens: 5,
    };

    const missingKey = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-alpha-owner")
      .send(payload);
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.error.code).toBe("VALIDATION_ERROR");

    const whitespaceKey = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-alpha-owner")
      .set("Idempotency-Key", "bad key with spaces")
      .send(payload);
    expect(whitespaceKey.status).toBe(400);
    expect(whitespaceKey.body.error.code).toBe("VALIDATION_ERROR");

    const tooLongKey = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-alpha-owner")
      .set("Idempotency-Key", "k".repeat(129))
      .send(payload);
    expect(tooLongKey.status).toBe(400);
    expect(tooLongKey.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects negative, non-integer, and invalid subset token quantities with 400", async () => {
    const negative = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-alpha-owner")
      .set("Idempotency-Key", `val-neg-${runId}`)
      .send({
        inputTokens: -1,
        cachedInputTokens: 0,
        outputTokens: 10,
        reasoningTokens: 0,
      });
    expect(negative.status).toBe(400);
    expect(negative.body.error.code).toBe("VALIDATION_ERROR");

    const cachedExceedsInput = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-alpha-owner")
      .set("Idempotency-Key", `val-cached-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 101,
        outputTokens: 50,
        reasoningTokens: 10,
      });
    expect(cachedExceedsInput.status).toBe(400);
    expect(cachedExceedsInput.body.error.code).toBe("VALIDATION_ERROR");

    const reasoningExceedsOutput = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-alpha-owner")
      .set("Idempotency-Key", `val-reason-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 10,
        outputTokens: 50,
        reasoningTokens: 51,
      });
    expect(reasoningExceedsOutput.status).toBe(400);
    expect(reasoningExceedsOutput.body.error.code).toBe("VALIDATION_ERROR");

    const floatToken = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-alpha-owner")
      .set("Idempotency-Key", `val-float-${runId}`)
      .send({
        inputTokens: 100.5,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(floatToken.status).toBe(400);
    expect(floatToken.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects client-supplied tenantId in body and query parameters with 400", async () => {
    const bodyTenantId = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-alpha-owner")
      .set("Idempotency-Key", `val-tenant-body-${runId}`)
      .send({
        tenantId: tenantBetaId,
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(bodyTenantId.status).toBe(400);
    expect(bodyTenantId.body.error.code).toBe("VALIDATION_ERROR");
    expect(bodyTenantId.body.error.details.field).toBe("tenantId");

    const usageQueryTenantId = await request(app)
      .get(`/usage?tenantId=${tenantBetaId}`)
      .set("Authorization", "Bearer token-alpha-owner");
    expect(usageQueryTenantId.status).toBe(400);
    expect(usageQueryTenantId.body.error.code).toBe("VALIDATION_ERROR");
    expect(usageQueryTenantId.body.error.details.field).toBe("tenantId");
  });
});

describe("Monthly usage, metering, idempotency, and tenant isolation", { timeout: 30_000 }, () => {
  it("returns 200 with zero usage and calculated zero cost for a tenant with no usage events", async () => {
    const response = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer token-alpha-owner");

    expect(response.status).toBe(200);
    expect(response.body.data.plan).toBe("Free");
    expect(response.body.data.subscriptionStatus).toBe("active");
    expect(response.body.data.usage).toEqual({
      apiCalls: { used: 0, limit: 1000, remaining: 1000 },
      tokens: { used: 0, limit: 100000, remaining: 100000 },
    });
    expect(response.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 0,
      tokens: 0,
      total: 0,
    });
    expect(Date.parse(response.body.data.period.start)).toBeLessThan(
      Date.parse(response.body.data.period.end),
    );
  });

  it("records valid generation, replays identical retries, rejects conflicting keys, and isolates tenants using the same key", async () => {
    const sharedKey = `shared-idem-key-${runId}`;
    const payload = {
      inputTokens: 1800,
      cachedInputTokens: 600,
      outputTokens: 950,
      reasoningTokens: 250,
    };

    // Valid generation for Tenant Alpha (owner)
    const firstRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-alpha-owner")
      .set("Idempotency-Key", sharedKey)
      .send(payload);

    expect(firstRes.status).toBe(200);
    expect(typeof firstRes.body.data.eventId).toBe("string");
    expect(firstRes.body.data.consumed).toEqual({ apiCalls: 1, tokens: 2750 });
    expect(firstRes.body.data.usage).toEqual({
      apiCalls: { used: 1, limit: 1000, remaining: 999 },
      tokens: { used: 2750, limit: 100000, remaining: 97250 },
    });

    // Different request from Tenant Alpha (member) advances tenant-wide totals
    const memberRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-alpha-member")
      .set("Idempotency-Key", `alpha-second-${runId}`)
      .send({
        inputTokens: 200,
        cachedInputTokens: 50,
        outputTokens: 50,
        reasoningTokens: 10,
      });

    expect(memberRes.status).toBe(200);
    expect(memberRes.body.data.usage).toEqual({
      apiCalls: { used: 2, limit: 1000, remaining: 998 },
      tokens: { used: 3000, limit: 100000, remaining: 97000 },
    });

    // Identical retry of first request replays exact original response (used: 1, not 2 or 3!)
    const retryRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-alpha-owner")
      .set("Idempotency-Key", sharedKey)
      .send(payload);

    expect(retryRes.status).toBe(200);
    expect(retryRes.body).toEqual(firstRes.body);

    // Same key with different quantities returns 409 Conflict
    const conflictRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-alpha-owner")
      .set("Idempotency-Key", sharedKey)
      .send({
        ...payload,
        outputTokens: 951,
      });

    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.error.code).toBe("IDEMPOTENCY_KEY_CONFLICT");

    // Different tenant (Tenant Beta) using the EXACT SAME idempotency key succeeds independently
    const betaRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-beta-owner")
      .set("Idempotency-Key", sharedKey)
      .send({
        inputTokens: 500,
        cachedInputTokens: 0,
        outputTokens: 250,
        reasoningTokens: 0,
      });

    expect(betaRes.status).toBe(200);
    expect(betaRes.body.data.eventId).not.toBe(firstRes.body.data.eventId);
    expect(betaRes.body.data.usage).toEqual({
      apiCalls: { used: 1, limit: 1000, remaining: 999 },
      tokens: { used: 750, limit: 100000, remaining: 99250 },
    });

    // Verify GET /usage reflects exact isolated totals and calculated costs per tenant
    // Tenant Alpha: 2 calls (2,000) + 1,350 fresh * 2 (2,700) + 650 cached * 1 (650) + 1,000 output * 8 (8,000) = 13,350
    const alphaUsage = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer token-alpha-member");
    expect(alphaUsage.status).toBe(200);
    expect(alphaUsage.body.data.usage.apiCalls.used).toBe(2);
    expect(alphaUsage.body.data.usage.tokens.used).toBe(3000);
    expect(alphaUsage.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 2000,
      tokens: 11350,
      total: 13350,
    });

    // Tenant Beta: 1 call (1,000) + 500 fresh * 2 (1,000) + 0 cached * 1 (0) + 250 output * 8 (2,000) = 4,000
    const betaUsage = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer token-beta-owner");
    expect(betaUsage.status).toBe(200);
    expect(betaUsage.body.data.usage.apiCalls.used).toBe(1);
    expect(betaUsage.body.data.usage.tokens.used).toBe(750);
    expect(betaUsage.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 1000,
      tokens: 3000,
      total: 4000,
    });
  });

  it("ignores supplied Idempotency-Key and request body on GET /usage", async () => {
    const response = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer token-beta-owner")
      .set("Idempotency-Key", `ignored-usage-key-${runId}`)
      .set("Content-Type", "application/json")
      .send({ tenantId: tenantAlphaId });

    expect(response.status).toBe(200);
    expect(response.body.data.usage.apiCalls.used).toBe(1);
    expect(response.body.data.usage.tokens.used).toBe(750);
  });

  it("rejects reusing an idempotency key with different token categories but identical total consumption", async () => {
    const key = `cat-conflict-${runId}`;

    const initialRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-category-conflict")
      .set("Idempotency-Key", key)
      .send({
        inputTokens: 1000,
        cachedInputTokens: 100,
        outputTokens: 500,
        reasoningTokens: 100,
      });

    expect(initialRes.status).toBe(200);
    expect(initialRes.body.data.consumed).toEqual({
      apiCalls: 1,
      tokens: 1500,
    });

    // Different cachedInputTokens, identical total (1500) -> 409 Conflict
    const differentCachedRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-category-conflict")
      .set("Idempotency-Key", key)
      .send({
        inputTokens: 1000,
        cachedInputTokens: 900,
        outputTokens: 500,
        reasoningTokens: 100,
      });

    expect(differentCachedRes.status).toBe(409);
    expect(differentCachedRes.body.error.code).toBe("IDEMPOTENCY_KEY_CONFLICT");

    // Different reasoningTokens, identical total (1500) -> 409 Conflict
    const differentReasoningRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-category-conflict")
      .set("Idempotency-Key", key)
      .send({
        inputTokens: 1000,
        cachedInputTokens: 100,
        outputTokens: 500,
        reasoningTokens: 400,
      });

    expect(differentReasoningRes.status).toBe(409);
    expect(differentReasoningRes.body.error.code).toBe(
      "IDEMPOTENCY_KEY_CONFLICT",
    );

    const usageRes = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer token-category-conflict");
    expect(usageRes.status).toBe(200);
    expect(usageRes.body.data.usage.apiCalls.used).toBe(1);
    expect(usageRes.body.data.usage.tokens.used).toBe(1500);
  });
});

describe("Quota boundaries, payment restrictions, downgrade behavior, and concurrency", { timeout: 30_000 }, () => {
  it("allows exact API call quota boundary, rejects excess with 429 + Retry-After, and replays final retry", async () => {
    const firstKey = `api-bound-1-${runId}`;
    const secondKey = `api-bound-2-${runId}`;
    const body = {
      inputTokens: 100,
      cachedInputTokens: 0,
      outputTokens: 50,
      reasoningTokens: 0,
    };

    const call1 = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-api-limit")
      .set("Idempotency-Key", firstKey)
      .send(body);
    expect(call1.status).toBe(200);
    expect(call1.body.data.usage.apiCalls).toEqual({
      used: 1,
      limit: 2,
      remaining: 1,
    });

    // Exact boundary: 2 / 2 API calls allowed
    const call2 = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-api-limit")
      .set("Idempotency-Key", secondKey)
      .send(body);
    expect(call2.status).toBe(200);
    expect(call2.body.data.usage.apiCalls).toEqual({
      used: 2,
      limit: 2,
      remaining: 0,
    });

    // Exceeded API call quota -> 429 API_QUOTA_EXCEEDED
    const call3 = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-api-limit")
      .set("Idempotency-Key", `api-bound-3-${runId}`)
      .send(body);
    expect(call3.status).toBe(429);
    expect(call3.body.error.code).toBe("API_QUOTA_EXCEEDED");
    expect(Number(call3.headers["retry-after"])).toBeGreaterThan(0);

    // Retrying the request that took the final slot still replays 200 OK
    const replayFinal = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-api-limit")
      .set("Idempotency-Key", secondKey)
      .send(body);
    expect(replayFinal.status).toBe(200);
    expect(replayFinal.body).toEqual(call2.body);
  });

  it("allows exact token quota boundary and rejects excess with 429 without recording partial usage", async () => {
    const call1 = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-token-limit")
      .set("Idempotency-Key", `tok-bound-1-${runId}`)
      .send({
        inputTokens: 600,
        cachedInputTokens: 100,
        outputTokens: 400,
        reasoningTokens: 50,
      });

    // Exact boundary: 1000 / 1000 tokens
    expect(call1.status).toBe(200);
    expect(call1.body.data.usage.tokens).toEqual({
      used: 1000,
      limit: 1000,
      remaining: 0,
    });

    const call2 = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-token-limit")
      .set("Idempotency-Key", `tok-bound-2-${runId}`)
      .send({
        inputTokens: 1,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      });

    expect(call2.status).toBe(429);
    expect(call2.body.error.code).toBe("TOKEN_QUOTA_EXCEEDED");
    expect(Number(call2.headers["retry-after"])).toBeGreaterThan(0);

    // Confirm failed request did not record partial API call or token usage
    const usage = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer token-token-limit");
    expect(usage.status).toBe(200);
    expect(usage.body.data.usage.apiCalls.used).toBe(1);
    expect(usage.body.data.usage.tokens.used).toBe(1000);
  });

  it("blocks POST /generate with 402 during past_due while still allowing GET /usage", async () => {
    const genRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-past-due")
      .set("Idempotency-Key", `past-due-${runId}`)
      .send({
        inputTokens: 10,
        cachedInputTokens: 0,
        outputTokens: 10,
        reasoningTokens: 0,
      });

    expect(genRes.status).toBe(402);
    expect(genRes.body.error.code).toBe("PAYMENT_REQUIRED");
    expect(genRes.body.error.details).toEqual({
      subscriptionStatus: "past_due",
    });

    const usageRes = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer token-past-due");

    expect(usageRes.status).toBe(200);
    expect(usageRes.body.data.plan).toBe("Pro");
    expect(usageRes.body.data.subscriptionStatus).toBe("past_due");
  });

  it("preserves historical usage after a downgrade and clamps remaining to 0", async () => {
    const usageRes = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer token-downgraded");

    expect(usageRes.status).toBe(200);
    expect(usageRes.body.data.usage.apiCalls).toEqual({
      used: 2,
      limit: 1,
      remaining: 0,
    });
    expect(usageRes.body.data.usage.tokens).toEqual({
      used: 1200,
      limit: 500,
      remaining: 0,
    });
    // Historical usage: 2 calls (2,000) + 800 fresh * 2 (1,600) + 100 cached * 1 (100) + 300 output * 8 (2,400) = 6,100
    expect(usageRes.body.data.cost).toEqual({
      status: "calculated",
      currency: "USD",
      unit: "microdollars",
      apiCalls: 2000,
      tokens: 4100,
      total: 6100,
    });

    // When both API calls and tokens exceed limits, API_QUOTA_EXCEEDED is returned deterministically first
    const genRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-downgraded")
      .set("Idempotency-Key", `downgrade-blocked-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(genRes.status).toBe(429);
    expect(genRes.body.error.code).toBe("API_QUOTA_EXCEEDED");
  });

  it("serializes simultaneous requests competing for the final API call quota slot", async () => {
    const body = {
      inputTokens: 100,
      cachedInputTokens: 0,
      outputTokens: 50,
      reasoningTokens: 0,
    };

    // Consume 1 of 2 API calls first so exactly 1 slot remains
    const setupRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-concurrency-api")
      .set("Idempotency-Key", `conc-api-setup-${runId}`)
      .send(body);
    expect(setupRes.status).toBe(200);

    // Fire two simultaneous requests competing for the single remaining API call
    const [resA, resB] = await Promise.all([
      request(app)
        .post("/generate")
        .set("Authorization", "Bearer token-concurrency-api")
        .set("Idempotency-Key", `conc-api-race-a-${runId}`)
        .send(body),
      request(app)
        .post("/generate")
        .set("Authorization", "Bearer token-concurrency-api")
        .set("Idempotency-Key", `conc-api-race-b-${runId}`)
        .send(body),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 429]);

    const rejected = resA.status === 429 ? resA : resB;
    expect(rejected.body.error.code).toBe("API_QUOTA_EXCEEDED");

    const usageRes = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer token-concurrency-api");
    expect(usageRes.status).toBe(200);
    expect(usageRes.body.data.usage.apiCalls).toEqual({
      used: 2,
      limit: 2,
      remaining: 0,
    });
  });

  it("serializes simultaneous requests competing for remaining token quota", async () => {
    const body = {
      inputTokens: 400,
      cachedInputTokens: 100,
      outputTokens: 200,
      reasoningTokens: 50,
    };

    // Limit is 1000 tokens; two simultaneous 600-token requests cannot both fit
    const [resA, resB] = await Promise.all([
      request(app)
        .post("/generate")
        .set("Authorization", "Bearer token-concurrency-token")
        .set("Idempotency-Key", `conc-tok-race-a-${runId}`)
        .send(body),
      request(app)
        .post("/generate")
        .set("Authorization", "Bearer token-concurrency-token")
        .set("Idempotency-Key", `conc-tok-race-b-${runId}`)
        .send(body),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 429]);

    const rejected = resA.status === 429 ? resA : resB;
    expect(rejected.body.error.code).toBe("TOKEN_QUOTA_EXCEEDED");

    const usageRes = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer token-concurrency-token");
    expect(usageRes.status).toBe(200);
    expect(usageRes.body.data.usage.tokens).toEqual({
      used: 600,
      limit: 1000,
      remaining: 400,
    });
  });

  it("creates exactly one usage event when simultaneous identical requests share an idempotency key", async () => {
    const key = `conc-dup-key-${runId}`;
    const body = {
      inputTokens: 200,
      cachedInputTokens: 50,
      outputTokens: 100,
      reasoningTokens: 20,
    };

    const concurrentCount = 8;
    const responses = await Promise.all(
      Array.from({ length: concurrentCount }, () =>
        request(app)
          .post("/generate")
          .set("Authorization", "Bearer token-concurrency-dup")
          .set("Idempotency-Key", key)
          .send(body),
      ),
    );

    expect(responses.map((res) => res.status)).toEqual(
      Array(concurrentCount).fill(200),
    );

    const uniqueEventIds = new Set(
      responses.map((res) => res.body.data.eventId as string),
    );
    expect(uniqueEventIds.size).toBe(1);

    const firstBody = responses[0]!.body;
    for (const res of responses) {
      expect(res.body).toEqual(firstBody);
    }

    const countResult = await pool.query<{ count: number }>(
      "SELECT COUNT(*)::int AS count FROM usage_events WHERE tenant_id = $1 AND idempotency_key = $2;",
      [tenantConcurrencyDupId, key],
    );
    expect(countResult.rows[0]?.count).toBe(1);

    const usageRes = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer token-concurrency-dup");
    expect(usageRes.status).toBe(200);
    expect(usageRes.body.data.usage.apiCalls.used).toBe(1);
    expect(usageRes.body.data.usage.tokens.used).toBe(300);
  });

  it("omits Retry-After when a request exceeds the entire monthly token allowance (both before and after API quota exhaustion)", async () => {
    // Tenant plan limits: 1 API call / month, 1,000 tokens / month.
    // Case 1: API quota still available, but requested tokens (1,200) exceed full monthly allowance (1,000).
    const tokenExceedsLimitRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-oversized-request")
      .set("Idempotency-Key", `oversized-tok-only-${runId}`)
      .send({
        inputTokens: 700,
        cachedInputTokens: 0,
        outputTokens: 500,
        reasoningTokens: 0,
      });

    expect(tokenExceedsLimitRes.status).toBe(429);
    expect(tokenExceedsLimitRes.body.error.code).toBe("TOKEN_QUOTA_EXCEEDED");
    expect(tokenExceedsLimitRes.headers["retry-after"]).toBeUndefined();

    // Consume the single allowed API call (1 / 1 API calls used).
    const validRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-oversized-request")
      .set("Idempotency-Key", `oversized-consume-slot-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(validRes.status).toBe(200);

    // Case 2a: API quota exhausted, but request fits within full monthly limits -> Retry-After IS included.
    const retryableApiExceededRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-oversized-request")
      .set("Idempotency-Key", `oversized-api-retryable-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(retryableApiExceededRes.status).toBe(429);
    expect(retryableApiExceededRes.body.error.code).toBe("API_QUOTA_EXCEEDED");
    expect(Number(retryableApiExceededRes.headers["retry-after"])).toBeGreaterThan(
      0,
    );

    // Case 2b: API quota exhausted AND requested tokens (1,200) exceed entire monthly token limit (1,000)
    // -> Retry-After MUST be omitted because retrying after reset would still fail.
    const nonRetryableApiExceededRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer token-oversized-request")
      .set("Idempotency-Key", `oversized-api-and-tok-${runId}`)
      .send({
        inputTokens: 700,
        cachedInputTokens: 0,
        outputTokens: 500,
        reasoningTokens: 0,
      });

    expect(nonRetryableApiExceededRes.status).toBe(429);
    expect(nonRetryableApiExceededRes.body.error.code).toBe(
      "API_QUOTA_EXCEEDED",
    );
    expect(nonRetryableApiExceededRes.headers["retry-after"]).toBeUndefined();
  });
});
