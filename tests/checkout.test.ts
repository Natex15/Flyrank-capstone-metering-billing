import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import request from "supertest";
import { pool } from "../src/config/database.js";
import { env } from "../src/config/env.js";
import { stripe } from "../src/config/stripe.js";
import { supabase } from "../src/config/supabase.js";
import * as membershipRepository from "../src/repositories/membership.repository.js";
import type { TenantMembership } from "../src/repositories/membership.repository.js";
import { markCheckoutCompleted } from "../src/repositories/checkout.repository.js";
import { createCheckoutSession } from "../src/services/checkout.service.js";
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

const tenantFreeId = randomUUID();
const tenantActiveProId = randomUUID();
const tenantUnpaidProId = randomUUID();
const tenantPastDueProId = randomUUID();
const tenantRetryId = randomUUID();
const tenantConflictId = randomUUID();
const tenantConcurrentDiffKeyId = randomUUID();
const tenantConcurrentSameKeyId = randomUUID();
const tenantStripeDownId = randomUUID();
const tenantExistingCustomerId = randomUUID();
const tenantExpiredSessionId = randomUUID();
const tenantAbandonedNoCustId = randomUUID();
const tenantAbandonedWithCustExpiredSessionId = randomUUID();
const tenantAbandonedWithCustOpenSessionId = randomUUID();
const tenantDefinitiveRejectId = randomUUID();
const tenantActivationFlowId = randomUUID();
const tenantAbandonedActivationKeepId = randomUUID();
const tenantAbandonedActivationReleaseId = randomUUID();
const tenantRaceRecoveryFirstId = randomUUID();
const tenantRaceOriginalFirstId = randomUUID();
const tenantRaceLostClaimId = randomUUID();
const tenantFailedMidCreateId = randomUUID();
const tenantUncertainReconciliationId = randomUUID();
const tenantUncertainRetryRejectId = randomUUID();

const allTestTenantIds = [
  tenantFreeId,
  tenantActiveProId,
  tenantUnpaidProId,
  tenantPastDueProId,
  tenantRetryId,
  tenantConflictId,
  tenantConcurrentDiffKeyId,
  tenantConcurrentSameKeyId,
  tenantStripeDownId,
  tenantExistingCustomerId,
  tenantExpiredSessionId,
  tenantAbandonedNoCustId,
  tenantAbandonedWithCustExpiredSessionId,
  tenantAbandonedWithCustOpenSessionId,
  tenantDefinitiveRejectId,
  tenantActivationFlowId,
  tenantAbandonedActivationKeepId,
  tenantAbandonedActivationReleaseId,
  tenantRaceRecoveryFirstId,
  tenantRaceOriginalFirstId,
  tenantRaceLostClaimId,
  tenantFailedMidCreateId,
  tenantUncertainReconciliationId,
  tenantUncertainRetryRejectId,
];

const testTokens: Record<
  string,
  { userId: string; membership: TenantMembership | null }
> = {
  "checkout-free-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantFreeId, role: "owner" },
  },
  "checkout-free-member": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantFreeId, role: "member" },
  },
  "checkout-no-membership": {
    userId: randomUUID(),
    membership: null,
  },
  "checkout-active-pro-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantActiveProId, role: "owner" },
  },
  "checkout-unpaid-pro-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantUnpaidProId, role: "owner" },
  },
  "checkout-past-due-pro-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantPastDueProId, role: "owner" },
  },
  "checkout-retry-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantRetryId, role: "owner" },
  },
  "checkout-conflict-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantConflictId, role: "owner" },
  },
  "checkout-concurrent-diff-owner": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantConcurrentDiffKeyId,
      role: "owner",
    },
  },
  "checkout-concurrent-same-owner": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantConcurrentSameKeyId,
      role: "owner",
    },
  },
  "checkout-stripe-down-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantStripeDownId, role: "owner" },
  },
  "checkout-existing-customer-owner": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantExistingCustomerId,
      role: "owner",
    },
  },
  "checkout-expired-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantExpiredSessionId, role: "owner" },
  },
  "checkout-definitive-reject-owner": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantDefinitiveRejectId,
      role: "owner",
    },
  },
  "checkout-activation-owner": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantActivationFlowId,
      role: "owner",
    },
  },
  "checkout-failed-mid-create-owner": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantFailedMidCreateId,
      role: "owner",
    },
  },
  "checkout-uncertain-retry-reject-owner": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantUncertainRetryRejectId,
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

let proPlanId = "";
let proStripePriceId = "";

function buildStripeSession(overrides: {
  id: string;
  url?: string | null;
  status?: "open" | "complete" | "expired";
  payment_status?: "paid" | "unpaid" | "no_payment_required";
  subscription?: string | { id: string; status: string } | null;
  expires_at?: number;
  client_reference_id?: string | null;
  metadata?: Record<string, string>;
}): Stripe.Checkout.Session {
  const defaultExpiresAt = Math.floor(Date.now() / 1000) + 3600;
  return {
    id: overrides.id,
    object: "checkout.session",
    url:
      overrides.url === undefined
        ? `https://checkout.stripe.com/c/pay/${overrides.id}`
        : overrides.url,
    status: overrides.status ?? "open",
    payment_status: overrides.payment_status,
    subscription: overrides.subscription,
    expires_at: overrides.expires_at ?? defaultExpiresAt,
    client_reference_id: overrides.client_reference_id ?? null,
    metadata: overrides.metadata ?? {},
  } as unknown as Stripe.Checkout.Session;
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function buildStripeCustomer(id: string): Stripe.Customer {
  return {
    id,
    object: "customer",
  } as unknown as Stripe.Customer;
}

beforeAll(async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const plansResult = await client.query<{
      id: string;
      name: string;
      stripe_price_id: string | null;
    }>("SELECT id, name, stripe_price_id FROM plans WHERE name IN ('Free', 'Pro');");

    const freePlan = plansResult.rows.find((row) => row.name === "Free");
    const proPlan = plansResult.rows.find((row) => row.name === "Pro");

    if (!freePlan || !proPlan || !proPlan.stripe_price_id) {
      throw new Error("Expected seeded Free and Pro plans to exist.");
    }

    proPlanId = proPlan.id;
    proStripePriceId = proPlan.stripe_price_id;

    const tenantValues: string[] = [];
    const tenantParams: Array<string | null> = [];
    for (let i = 0; i < allTestTenantIds.length; i += 1) {
      const id = allTestTenantIds[i]!;
      const existingStripeCustomer =
        id === tenantExistingCustomerId
          ? `cus_existing_${runId}`
          : id === tenantAbandonedWithCustExpiredSessionId
            ? `cus_abandoned_exp_${runId}`
            : id === tenantAbandonedWithCustOpenSessionId
              ? `cus_abandoned_open_${runId}`
              : id === tenantActivationFlowId
                ? `cus_activation_${runId}`
                : id === tenantAbandonedActivationKeepId
                  ? `cus_act_keep_${runId}`
                  : id === tenantAbandonedActivationReleaseId
                    ? `cus_act_release_${runId}`
                    : id === tenantRaceRecoveryFirstId
                      ? `cus_race_rec_${runId}`
                      : id === tenantRaceOriginalFirstId
                        ? `cus_race_orig_${runId}`
                        : id === tenantRaceLostClaimId
                          ? `cus_race_lost_${runId}`
                          : id === tenantFailedMidCreateId
                            ? `cus_fail_mid_${runId}`
                            : id === tenantUncertainReconciliationId
                              ? `cus_uncertain_${runId}`
                              : id === tenantUncertainRetryRejectId
                                ? `cus_uncertain_retry_${runId}`
                                : null;
      const base = i * 3;
      tenantValues.push(`($${base + 1}, $${base + 2}, $${base + 3})`);
      tenantParams.push(
        id,
        `Test Checkout Tenant ${i + 1} (${runId})`,
        existingStripeCustomer,
      );
    }

    await client.query(
      `INSERT INTO tenants (id, name, stripe_customer_id)
       VALUES ${tenantValues.join(", ")};`,
      tenantParams,
    );

    const periodStart = new Date("2026-12-01T00:00:00.000Z");
    const periodEnd = new Date("2027-01-01T00:00:00.000Z");

    const subValues: string[] = [];
    const subParams: Array<string | Date | null> = [];
    for (let i = 0; i < allTestTenantIds.length; i += 1) {
      const id = allTestTenantIds[i]!;
      const base = i * 6;
      subValues.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6})`,
      );
      if (id === tenantActiveProId) {
        subParams.push(
          id,
          proPlan.id,
          "active",
          `sub_active_${runId}`,
          periodStart,
          periodEnd,
        );
      } else if (id === tenantUnpaidProId) {
        subParams.push(
          id,
          proPlan.id,
          "unpaid",
          `sub_unpaid_${runId}`,
          periodStart,
          periodEnd,
        );
      } else if (id === tenantPastDueProId) {
        subParams.push(
          id,
          proPlan.id,
          "past_due",
          `sub_pastdue_${runId}`,
          periodStart,
          periodEnd,
        );
      } else {
        subParams.push(id, freePlan.id, "active", null, null, null);
      }
    }

    await client.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, stripe_sub_id, current_period_start, current_period_end)
       VALUES ${subValues.join(", ")};`,
      subParams,
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}, 30_000);

afterAll(async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "DELETE FROM checkout_sessions WHERE tenant_id = ANY($1::uuid[]);",
      [allTestTenantIds],
    );
    await client.query(
      "DELETE FROM subscriptions WHERE tenant_id = ANY($1::uuid[]);",
      [allTestTenantIds],
    );
    await client.query("DELETE FROM tenants WHERE id = ANY($1::uuid[]);", [
      allTestTenantIds,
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

beforeEach(() => {
  vi.spyOn(supabase.auth, "getClaims").mockImplementation(async (jwt) => {
    if (typeof jwt === "string" && jwt in testTokens) {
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
      error: Object.assign(new Error("Invalid JWT"), {
        name: "AuthApiError",
        status: 401,
      }) as never,
    };
  });

  mockedFindMembership.mockImplementation(async (userId: string) => {
    return membershipByUserId.get(userId) ?? null;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  mockedFindMembership.mockReset();
});

describe("POST /checkout authentication, authorization, and validation", () => {
  it("rejects missing authentication with 401", async () => {
    const response = await request(app)
      .post("/checkout")
      .set("Idempotency-Key", `unauth-${runId}`)
      .send({ plan: "Pro" });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects member requesting Checkout with 403 without calling Stripe", async () => {
    const createCustomerSpy = vi.spyOn(stripe.customers, "create");
    const createSessionSpy = vi.spyOn(stripe.checkout.sessions, "create");

    const response = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-free-member")
      .set("Idempotency-Key", `member-forbidden-${runId}`)
      .send({ plan: "Pro" });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("FORBIDDEN");
    expect(createCustomerSpy).not.toHaveBeenCalled();
    expect(createSessionSpy).not.toHaveBeenCalled();
  });

  it("rejects invalid plan values with 400", async () => {
    for (const body of [{ plan: "Free" }, { plan: "Enterprise" }, {}]) {
      const response = await request(app)
        .post("/checkout")
        .set("Authorization", "Bearer checkout-free-owner")
        .set("Idempotency-Key", `invalid-plan-${randomUUID()}`)
        .send(body);

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("rejects client-supplied price, Stripe identifiers, tenantId, and query parameters with 400", async () => {
    const forbiddenBodies = [
      { plan: "Pro", price: 100 },
      { plan: "Pro", monthlyPriceCents: 100 },
      { plan: "Pro", stripePriceId: "price_attacker" },
      { plan: "Pro", stripeCustomerId: "cus_attacker" },
      { plan: "Pro", tenantId: tenantFreeId },
    ];

    for (const body of forbiddenBodies) {
      const response = await request(app)
        .post("/checkout")
        .set("Authorization", "Bearer checkout-free-owner")
        .set("Idempotency-Key", `forbidden-field-${randomUUID()}`)
        .send(body);

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    }

    const queryResponse = await request(app)
      .post(`/checkout?tenantId=${tenantFreeId}`)
      .set("Authorization", "Bearer checkout-free-owner")
      .set("Idempotency-Key", `forbidden-query-${randomUUID()}`)
      .send({ plan: "Pro" });

    expect(queryResponse.status).toBe(400);
    expect(queryResponse.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects missing, empty, whitespace, and overly long Idempotency-Key with 400", async () => {
    const missing = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-free-owner")
      .send({ plan: "Pro" });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe("VALIDATION_ERROR");

    for (const badKey of ["", "   ", "has space", "a".repeat(129)]) {
      const response = await request(app)
        .post("/checkout")
        .set("Authorization", "Bearer checkout-free-owner")
        .set("Idempotency-Key", badKey)
        .send({ plan: "Pro" });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    }
  });
});

describe("POST /checkout subscription guards", () => {
  it("rejects existing active Pro subscription with 409", async () => {
    const createSessionSpy = vi.spyOn(stripe.checkout.sessions, "create");

    const response = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-active-pro-owner")
      .set("Idempotency-Key", `active-pro-${runId}`)
      .send({ plan: "Pro" });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("ALREADY_SUBSCRIBED");
    expect(createSessionSpy).not.toHaveBeenCalled();
  });

  it("rejects existing unpaid Pro subscription with 409", async () => {
    const createSessionSpy = vi.spyOn(stripe.checkout.sessions, "create");

    const response = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-unpaid-pro-owner")
      .set("Idempotency-Key", `unpaid-pro-${runId}`)
      .send({ plan: "Pro" });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("ALREADY_SUBSCRIBED");
    expect(createSessionSpy).not.toHaveBeenCalled();
  });

  it("rejects existing past-due Pro subscription with 409", async () => {
    const createSessionSpy = vi.spyOn(stripe.checkout.sessions, "create");

    const response = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-past-due-pro-owner")
      .set("Idempotency-Key", `past-due-pro-${runId}`)
      .send({ plan: "Pro" });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("ALREADY_SUBSCRIBED");
    expect(createSessionSpy).not.toHaveBeenCalled();
  });
});

describe("POST /checkout session creation, idempotency, concurrency, and recovery", () => {
  it("allows owner to create a Checkout session while keeping subscription on Free", async () => {
    const customerId = `cus_test_owner_${runId}`;
    const sessionId = `cs_test_owner_${runId}`;
    const sessionUrl = `https://checkout.stripe.com/c/pay/${sessionId}`;

    const createCustomerSpy = vi
      .spyOn(stripe.customers, "create")
      .mockResolvedValueOnce(buildStripeCustomer(customerId) as never);
    const createSessionSpy = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockResolvedValueOnce(
        buildStripeSession({ id: sessionId, url: sessionUrl }) as never,
      );

    const response = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-free-owner")
      .set("Idempotency-Key", `owner-create-${runId}`)
      .send({ plan: "Pro" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      data: {
        checkoutSessionId: sessionId,
        checkoutUrl: sessionUrl,
      },
    });

    expect(createCustomerSpy).toHaveBeenCalledTimes(1);
    expect(createCustomerSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { tenantId: tenantFreeId },
      }),
      { idempotencyKey: `customer:${tenantFreeId}` },
    );

    const checkoutRows = await pool.query<{
      id: string;
      status: string;
      stripe_session_id: string;
      checkout_url: string;
      expires_at: Date;
    }>(
      `SELECT id, status, stripe_session_id, checkout_url, expires_at
       FROM checkout_sessions
       WHERE tenant_id = $1;`,
      [tenantFreeId],
    );
    expect(checkoutRows.rows).toHaveLength(1);
    const persisted = checkoutRows.rows[0]!;
    expect(persisted.status).toBe("open");
    expect(persisted.stripe_session_id).toBe(sessionId);
    expect(persisted.checkout_url).toBe(sessionUrl);
    expect(persisted.expires_at).toBeInstanceOf(Date);

    expect(createSessionSpy).toHaveBeenCalledTimes(1);
    expect(createSessionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "subscription",
        customer: customerId,
        line_items: [{ price: proStripePriceId, quantity: 1 }],
        client_reference_id: tenantFreeId,
        metadata: expect.objectContaining({
          tenantId: tenantFreeId,
          checkoutId: persisted.id,
        }),
        subscription_data: {
          metadata: {
            tenantId: tenantFreeId,
          },
        },
        success_url: env.CHECKOUT_SUCCESS_URL,
        cancel_url: env.CHECKOUT_CANCEL_URL,
      }),
      { idempotencyKey: `checkout:${persisted.id}` },
    );

    const tenantRow = await pool.query<{ stripe_customer_id: string | null }>(
      "SELECT stripe_customer_id FROM tenants WHERE id = $1;",
      [tenantFreeId],
    );
    expect(tenantRow.rows[0]?.stripe_customer_id).toBe(customerId);

    // Subscription must remain Free until webhook synchronization runs.
    const subRow = await pool.query<{
      plan_name: string;
      status: string;
      stripe_sub_id: string | null;
    }>(
      `SELECT p.name AS plan_name, s.status, s.stripe_sub_id
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = $1;`,
      [tenantFreeId],
    );
    expect(subRow.rows[0]).toEqual({
      plan_name: "Free",
      status: "active",
      stripe_sub_id: null,
    });
  });

  it("reuses existing tenant stripe_customer_id without creating a new Stripe customer", async () => {
    const sessionId = `cs_test_existing_cus_${runId}`;
    const createCustomerSpy = vi.spyOn(stripe.customers, "create");
    const createSessionSpy = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockResolvedValueOnce(buildStripeSession({ id: sessionId }) as never);

    const response = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-existing-customer-owner")
      .set("Idempotency-Key", `existing-cus-${runId}`)
      .send({ plan: "Pro" });

    expect(response.status).toBe(200);
    expect(createCustomerSpy).not.toHaveBeenCalled();
    expect(createSessionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: `cus_existing_${runId}`,
      }),
      expect.any(Object),
    );
  });

  it("replays the exact same Checkout session on identical retry without calling Stripe again", async () => {
    const customerId = `cus_test_retry_${runId}`;
    const sessionId = `cs_test_retry_${runId}`;
    const sessionUrl = `https://checkout.stripe.com/c/pay/${sessionId}`;

    const createCustomerSpy = vi
      .spyOn(stripe.customers, "create")
      .mockResolvedValueOnce(buildStripeCustomer(customerId) as never);
    const createSessionSpy = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockResolvedValueOnce(
        buildStripeSession({ id: sessionId, url: sessionUrl }) as never,
      );

    const key = `retry-key-${runId}`;

    const first = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-retry-owner")
      .set("Idempotency-Key", key)
      .send({ plan: "Pro" });

    const second = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-retry-owner")
      .set("Idempotency-Key", key)
      .send({ plan: "Pro" });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(createCustomerSpy).toHaveBeenCalledTimes(1);
    expect(createSessionSpy).toHaveBeenCalledTimes(1);
  });

  it("rejects a different Idempotency-Key while another Checkout session is outstanding with 409", async () => {
    const customerId = `cus_test_conflict_${runId}`;
    const sessionId = `cs_test_conflict_${runId}`;

    vi.spyOn(stripe.customers, "create").mockResolvedValueOnce(
      buildStripeCustomer(customerId) as never,
    );
    const createSessionSpy = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockResolvedValueOnce(buildStripeSession({ id: sessionId }) as never);

    const first = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-conflict-owner")
      .set("Idempotency-Key", `conflict-first-${runId}`)
      .send({ plan: "Pro" });
    expect(first.status).toBe(200);

    const second = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-conflict-owner")
      .set("Idempotency-Key", `conflict-second-${runId}`)
      .send({ plan: "Pro" });

    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("CHECKOUT_IN_PROGRESS");
    expect(createSessionSpy).toHaveBeenCalledTimes(1);
  });

  it("creates strictly one reservation under simultaneous Checkout requests with different keys", async () => {
    const customerId = `cus_test_conc_diff_${runId}`;
    const sessionId = `cs_test_conc_diff_${runId}`;

    const createCustomerSpy = vi
      .spyOn(stripe.customers, "create")
      .mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return buildStripeCustomer(customerId) as never;
      });
    const createSessionSpy = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return buildStripeSession({ id: sessionId }) as never;
      });

    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        request(app)
          .post("/checkout")
          .set("Authorization", "Bearer checkout-concurrent-diff-owner")
          .set("Idempotency-Key", `conc-diff-${runId}-${index}`)
          .send({ plan: "Pro" }),
      ),
    );

    const succeeded = responses.filter((res) => res.status === 200);
    const conflicted = responses.filter((res) => res.status === 409);

    expect(succeeded).toHaveLength(1);
    expect(conflicted).toHaveLength(5);
    for (const conflict of conflicted) {
      expect(conflict.body.error.code).toBe("CHECKOUT_IN_PROGRESS");
    }

    expect(createCustomerSpy).toHaveBeenCalledTimes(1);
    expect(createSessionSpy).toHaveBeenCalledTimes(1);

    const rows = await pool.query<{ id: string; status: string }>(
      "SELECT id, status FROM checkout_sessions WHERE tenant_id = $1;",
      [tenantConcurrentDiffKeyId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.status).toBe("open");
  }, 20_000);

  it("creates strictly one reservation and returns the same session for simultaneous identical requests", async () => {
    const customerId = `cus_test_conc_same_${runId}`;
    const sessionId = `cs_test_conc_same_${runId}`;
    const sharedKey = `conc-same-${runId}`;

    const createCustomerSpy = vi
      .spyOn(stripe.customers, "create")
      .mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return buildStripeCustomer(customerId) as never;
      });
    const createSessionSpy = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return buildStripeSession({ id: sessionId }) as never;
      });

    const responses = await Promise.all(
      Array.from({ length: 6 }, () =>
        request(app)
          .post("/checkout")
          .set("Authorization", "Bearer checkout-concurrent-same-owner")
          .set("Idempotency-Key", sharedKey)
          .send({ plan: "Pro" }),
      ),
    );

    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        data: {
          checkoutSessionId: sessionId,
          checkoutUrl: `https://checkout.stripe.com/c/pay/${sessionId}`,
        },
      });
    }

    expect(createCustomerSpy).toHaveBeenCalledTimes(1);
    expect(createSessionSpy).toHaveBeenCalledTimes(1);

    const rows = await pool.query<{ id: string; status: string }>(
      "SELECT id, status FROM checkout_sessions WHERE tenant_id = $1;",
      [tenantConcurrentSameKeyId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.status).toBe("open");
  }, 20_000);

  it("returns 503 when Stripe is temporarily unavailable, preserves the reservation, and recovers on retry with the same Stripe idempotency key", async () => {
    const customerId = `cus_test_down_${runId}`;
    const sessionId = `cs_test_recovered_${runId}`;
    const key = `stripe-down-${runId}`;

    vi.spyOn(stripe.customers, "create").mockResolvedValueOnce(
      buildStripeCustomer(customerId) as never,
    );

    const createSessionSpy = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockRejectedValueOnce(
        new Stripe.errors.StripeConnectionError({
          message: "Request timed out contacting Stripe",
        }),
      )
      .mockResolvedValueOnce(buildStripeSession({ id: sessionId }) as never);

    const failedAttempt = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-stripe-down-owner")
      .set("Idempotency-Key", key)
      .send({ plan: "Pro" });

    expect(failedAttempt.status).toBe(503);
    expect(failedAttempt.body.error.code).toBe("SERVICE_UNAVAILABLE");

    // Verify reservation stays in 'creating' state rather than being prematurely released.
    const pendingRows = await pool.query<{ id: string; status: string }>(
      "SELECT id, status FROM checkout_sessions WHERE tenant_id = $1;",
      [tenantStripeDownId],
    );
    expect(pendingRows.rows).toHaveLength(1);
    const reservationId = pendingRows.rows[0]!.id;
    expect(pendingRows.rows[0]!.status).toBe("creating");

    // A different key must still be blocked while recovery is pending.
    const otherKeyAttempt = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-stripe-down-owner")
      .set("Idempotency-Key", `stripe-down-other-${runId}`)
      .send({ plan: "Pro" });
    expect(otherKeyAttempt.status).toBe(409);
    expect(otherKeyAttempt.body.error.code).toBe("CHECKOUT_IN_PROGRESS");

    // Retrying with the original key reuses the same persisted checkout UUID as Stripe idempotency key.
    const recoveredAttempt = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-stripe-down-owner")
      .set("Idempotency-Key", key)
      .send({ plan: "Pro" });

    expect(recoveredAttempt.status).toBe(200);
    expect(recoveredAttempt.body).toEqual({
      data: {
        checkoutSessionId: sessionId,
        checkoutUrl: `https://checkout.stripe.com/c/pay/${sessionId}`,
      },
    });

    expect(createSessionSpy).toHaveBeenCalledTimes(2);
    expect(createSessionSpy.mock.calls[0]?.[1]).toEqual({
      idempotencyKey: `checkout:${reservationId}`,
    });
    expect(createSessionSpy.mock.calls[1]?.[1]).toEqual({
      idempotencyKey: `checkout:${reservationId}`,
    });

    const completedRows = await pool.query<{ status: string }>(
      "SELECT status FROM checkout_sessions WHERE id = $1;",
      [reservationId],
    );
    expect(completedRows.rows[0]?.status).toBe("open");
  }, 20_000);

  it("releases a confirmed expired Checkout session so a new Idempotency-Key can succeed", async () => {
    const expiredStripeId = `cs_test_expired_${runId}`;
    const freshStripeId = `cs_test_fresh_${runId}`;
    const expiredKey = `expired-key-${runId}`;

    await pool.query(
      `INSERT INTO checkout_sessions (tenant_id, idempotency_key, plan_id, stripe_session_id, checkout_url, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'open', now() - interval '10 minutes');`,
      [
        tenantExpiredSessionId,
        expiredKey,
        proPlanId,
        expiredStripeId,
        `https://checkout.stripe.com/c/pay/${expiredStripeId}`,
      ],
    );

    const retrieveSpy = vi
      .spyOn(stripe.checkout.sessions, "retrieve")
      .mockResolvedValueOnce(
        buildStripeSession({
          id: expiredStripeId,
          status: "expired",
          url: null,
        }) as never,
      );
    vi.spyOn(stripe.customers, "create").mockResolvedValueOnce(
      buildStripeCustomer(`cus_test_expired_${runId}`) as never,
    );
    vi.spyOn(stripe.checkout.sessions, "create").mockResolvedValueOnce(
      buildStripeSession({ id: freshStripeId }) as never,
    );

    const response = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-expired-owner")
      .set("Idempotency-Key", `fresh-after-expired-${runId}`)
      .send({ plan: "Pro" });

    expect(response.status).toBe(200);
    expect(response.body.data.checkoutSessionId).toBe(freshStripeId);
    expect(retrieveSpy).toHaveBeenCalledWith(expiredStripeId);

    const oldRow = await pool.query<{ status: string }>(
      "SELECT status FROM checkout_sessions WHERE tenant_id = $1 AND idempotency_key = $2;",
      [tenantExpiredSessionId, expiredKey],
    );
    expect(oldRow.rows[0]?.status).toBe("expired");

    // Retrying the old expired idempotency key returns 409 IDEMPOTENCY_KEY_CONFLICT.
    const oldKeyRetry = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-expired-owner")
      .set("Idempotency-Key", expiredKey)
      .send({ plan: "Pro" });
    expect(oldKeyRetry.status).toBe(409);
    expect(oldKeyRetry.body.error.code).toBe("IDEMPOTENCY_KEY_CONFLICT");
  }, 20_000);

  it("recovers abandoned creating reservations safely with and without existing Stripe customers", async () => {
    // 1. Abandoned creating row where tenant had no stripe_customer_id yet (sessions.create never ran).
    await pool.query(
      `INSERT INTO checkout_sessions (tenant_id, idempotency_key, plan_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'creating', now() - interval '15 minutes', now() - interval '15 minutes');`,
      [tenantAbandonedNoCustId, `abandoned-nocust-${runId}`, proPlanId],
    );

    vi.spyOn(stripe.customers, "create").mockResolvedValueOnce(
      buildStripeCustomer(`cus_recovered_nocust_${runId}`) as never,
    );
    vi.spyOn(stripe.checkout.sessions, "create").mockResolvedValueOnce(
      buildStripeSession({ id: `cs_recovered_nocust_${runId}` }) as never,
    );

    const noCustResult = await createCheckoutSession(
      tenantAbandonedNoCustId,
      `new-after-abandoned-nocust-${runId}`,
      { plan: "Pro" },
      { abandonedCreatingTimeoutMs: 60_000 },
    );
    expect(noCustResult.data.checkoutSessionId).toBe(
      `cs_recovered_nocust_${runId}`,
    );

    const oldNoCust = await pool.query<{ status: string }>(
      "SELECT status FROM checkout_sessions WHERE tenant_id = $1 AND idempotency_key = $2;",
      [tenantAbandonedNoCustId, `abandoned-nocust-${runId}`],
    );
    expect(oldNoCust.rows[0]?.status).toBe("failed");

    // 2. Abandoned creating row with stripe_customer_id where Stripe confirms expiration.
    const expiredAbandonedInsert = await pool.query<{ id: string }>(
      `INSERT INTO checkout_sessions (tenant_id, idempotency_key, plan_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'creating', now() - interval '15 minutes', now() - interval '15 minutes')
       RETURNING id;`,
      [
        tenantAbandonedWithCustExpiredSessionId,
        `abandoned-withcust-exp-${runId}`,
        proPlanId,
      ],
    );
    const expiredAbandonedId = expiredAbandonedInsert.rows[0]!.id;

    vi.spyOn(stripe.checkout.sessions, "list").mockResolvedValueOnce({
      object: "list",
      data: [
        buildStripeSession({
          id: `cs_abandoned_confirmed_expired_${runId}`,
          status: "expired",
          url: null,
          client_reference_id: tenantAbandonedWithCustExpiredSessionId,
          metadata: {
            tenantId: tenantAbandonedWithCustExpiredSessionId,
            checkoutId: expiredAbandonedId,
          },
        }),
      ],
      has_more: false,
      url: "/v1/checkout/sessions",
    } as never);
    vi.spyOn(stripe.checkout.sessions, "create").mockResolvedValueOnce(
      buildStripeSession({ id: `cs_recovered_withcust_${runId}` }) as never,
    );

    const withCustExpiredResult = await createCheckoutSession(
      tenantAbandonedWithCustExpiredSessionId,
      `new-after-abandoned-withcust-${runId}`,
      { plan: "Pro" },
      { abandonedCreatingTimeoutMs: 60_000 },
    );
    expect(withCustExpiredResult.data.checkoutSessionId).toBe(
      `cs_recovered_withcust_${runId}`,
    );

    const oldWithCustExpired = await pool.query<{ status: string }>(
      "SELECT status FROM checkout_sessions WHERE id = $1;",
      [expiredAbandonedId],
    );
    expect(oldWithCustExpired.rows[0]?.status).toBe("expired");

    // 3. Abandoned creating row with stripe_customer_id where Stripe DID create an open session.
    const insertedAbandoned = await pool.query<{ id: string }>(
      `INSERT INTO checkout_sessions (tenant_id, idempotency_key, plan_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'creating', now() - interval '15 minutes', now() - interval '15 minutes')
       RETURNING id;`,
      [
        tenantAbandonedWithCustOpenSessionId,
        `abandoned-withcust-open-${runId}`,
        proPlanId,
      ],
    );
    const abandonedId = insertedAbandoned.rows[0]!.id;
    const discoveredSessionId = `cs_discovered_open_${runId}`;

    vi.spyOn(stripe.checkout.sessions, "list").mockResolvedValueOnce({
      object: "list",
      data: [
        buildStripeSession({
          id: discoveredSessionId,
          status: "open",
          client_reference_id: tenantAbandonedWithCustOpenSessionId,
          metadata: {
            tenantId: tenantAbandonedWithCustOpenSessionId,
            checkoutId: abandonedId,
          },
        }),
      ],
      has_more: false,
      url: "/v1/checkout/sessions",
    } as never);

    await expect(
      createCheckoutSession(
        tenantAbandonedWithCustOpenSessionId,
        `new-blocked-by-discovered-${runId}`,
        { plan: "Pro" },
        { abandonedCreatingTimeoutMs: 60_000 },
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CHECKOUT_IN_PROGRESS",
    });

    // Verify the discovered session was backfilled into checkout_sessions as 'open'.
    const backfilled = await pool.query<{
      status: string;
      stripe_session_id: string | null;
    }>("SELECT status, stripe_session_id FROM checkout_sessions WHERE id = $1;", [
      abandonedId,
    ]);
    expect(backfilled.rows[0]).toEqual({
      status: "open",
      stripe_session_id: discoveredSessionId,
    });
  }, 20_000);

  it("marks definitive Stripe rejections as failed so the tenant reservation is released", async () => {
    vi.spyOn(stripe.customers, "create").mockResolvedValueOnce(
      buildStripeCustomer(`cus_definitive_${runId}`) as never,
    );
    vi.spyOn(stripe.checkout.sessions, "create").mockRejectedValueOnce(
      new Stripe.errors.StripeInvalidRequestError({
        message: "No such price: price_invalid_secret_detail",
        type: "invalid_request_error",
      }),
    );

    const response = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-definitive-reject-owner")
      .set("Idempotency-Key", `definitive-fail-${runId}`)
      .send({ plan: "Pro" });

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe("INTERNAL_SERVER_ERROR");
    expect(JSON.stringify(response.body)).not.toContain(
      "price_invalid_secret_detail",
    );

    const rows = await pool.query<{ status: string }>(
      "SELECT status FROM checkout_sessions WHERE tenant_id = $1;",
      [tenantDefinitiveRejectId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.status).toBe("failed");
  });
});

describe("POST /checkout activation protection and concurrent recovery regressions", () => {
  it("moves Checkout into awaiting_activation when Stripe reports complete while subscription remains Free, and blocks new keys and retries", async () => {
    const completedStripeId = `cs_test_complete_pre_webhook_${runId}`;
    const originalKey = `activation-orig-${runId}`;

    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO checkout_sessions (tenant_id, idempotency_key, plan_id, stripe_session_id, checkout_url, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'open', now() - interval '10 minutes')
       RETURNING id;`,
      [
        tenantActivationFlowId,
        originalKey,
        proPlanId,
        completedStripeId,
        `https://checkout.stripe.com/c/pay/${completedStripeId}`,
      ],
    );
    const checkoutId = inserted.rows[0]!.id;

    const retrieveSpy = vi
      .spyOn(stripe.checkout.sessions, "retrieve")
      .mockResolvedValueOnce(
        buildStripeSession({
          id: completedStripeId,
          status: "complete",
          payment_status: "paid",
        }) as never,
      );
    const createSessionSpy = vi.spyOn(stripe.checkout.sessions, "create");
    const listSessionsSpy = vi.spyOn(stripe.checkout.sessions, "list");

    // 1. Stripe reports complete while local subscription is still Free -> enters awaiting_activation.
    const firstConflict = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-activation-owner")
      .set("Idempotency-Key", `activation-check-${runId}`)
      .send({ plan: "Pro" });

    expect(firstConflict.status).toBe(409);
    expect(firstConflict.body).toEqual({
      error: {
        code: "CHECKOUT_IN_PROGRESS",
        message: "Payment was completed and subscription activation is pending.",
      },
    });
    expect(retrieveSpy).toHaveBeenCalledTimes(1);
    expect(createSessionSpy).not.toHaveBeenCalled();

    const afterCompleteRow = await pool.query<{
      status: string;
      processing_claim_id: string | null;
    }>(
      "SELECT status, processing_claim_id FROM checkout_sessions WHERE id = $1;",
      [checkoutId],
    );
    expect(afterCompleteRow.rows[0]).toEqual({
      status: "awaiting_activation",
      processing_claim_id: null,
    });

    // 2. Another key arrives during activation -> 409, no new Stripe session.
    const secondKeyConflict = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-activation-owner")
      .set("Idempotency-Key", `activation-another-key-${runId}`)
      .send({ plan: "Pro" });

    expect(secondKeyConflict.status).toBe(409);
    expect(secondKeyConflict.body.error.code).toBe("CHECKOUT_IN_PROGRESS");
    expect(createSessionSpy).not.toHaveBeenCalled();
    expect(listSessionsSpy).not.toHaveBeenCalled();

    // 3. Even when abandonedCreatingTimeoutMs has elapsed (0 ms < ageMs < abandonedActivationTimeoutMs),
    // awaiting_activation must NOT fall through into abandoned-creating recovery.
    await expect(
      createCheckoutSession(
        tenantActivationFlowId,
        `activation-past-creating-timeout-${runId}`,
        { plan: "Pro" },
        {
          abandonedCreatingTimeoutMs: 0,
          abandonedActivationTimeoutMs: 60_000,
        },
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CHECKOUT_IN_PROGRESS",
      message: "Payment was completed and subscription activation is pending.",
    });

    // 4. Multiple sequential and concurrent retries (original + new keys) create zero new sessions.
    const retryResponses = await Promise.all([
      request(app)
        .post("/checkout")
        .set("Authorization", "Bearer checkout-activation-owner")
        .set("Idempotency-Key", originalKey)
        .send({ plan: "Pro" }),
      request(app)
        .post("/checkout")
        .set("Authorization", "Bearer checkout-activation-owner")
        .set("Idempotency-Key", `activation-retry-1-${runId}`)
        .send({ plan: "Pro" }),
      request(app)
        .post("/checkout")
        .set("Authorization", "Bearer checkout-activation-owner")
        .set("Idempotency-Key", `activation-retry-2-${runId}`)
        .send({ plan: "Pro" }),
    ]);

    for (const res of retryResponses) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("CHECKOUT_IN_PROGRESS");
    }
    expect(createSessionSpy).not.toHaveBeenCalled();
    expect(listSessionsSpy).not.toHaveBeenCalled();

    const allRows = await pool.query<{ id: string; status: string }>(
      "SELECT id, status FROM checkout_sessions WHERE tenant_id = $1;",
      [tenantActivationFlowId],
    );
    expect(allRows.rows).toEqual([
      { id: checkoutId, status: "awaiting_activation" },
    ]);

    // 5. Partial unique index blocks a second active row at the PostgreSQL layer as well.
    await expect(
      pool.query(
        `INSERT INTO checkout_sessions (tenant_id, idempotency_key, plan_id, status)
         VALUES ($1, $2, $3, 'creating');`,
        [tenantActivationFlowId, `direct-insert-blocked-${runId}`, proPlanId],
      ),
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "uq_checkout_sessions_active_tenant",
    });

    // 6. Future webhook worker can transition awaiting_activation -> completed.
    const markedCompleted = await markCheckoutCompleted(pool, checkoutId);
    expect(markedCompleted).toBe(true);
    const completedRow = await pool.query<{ status: string }>(
      "SELECT status FROM checkout_sessions WHERE id = $1;",
      [checkoutId],
    );
    expect(completedRow.rows[0]?.status).toBe("completed");
  }, 20_000);

  it("reconciles stale awaiting_activation attempts safely: preserves paid/active subscriptions and releases definitively canceled ones", async () => {
    // 1. Stale awaiting_activation where Stripe still reports an active paid subscription -> preserve!
    const paidSessionId = `cs_act_keep_${runId}`;
    const keepInsert = await pool.query<{ id: string }>(
      `INSERT INTO checkout_sessions (tenant_id, idempotency_key, plan_id, stripe_session_id, checkout_url, status, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'awaiting_activation', now() - interval '30 minutes')
       RETURNING id;`,
      [
        tenantAbandonedActivationKeepId,
        `act-keep-orig-${runId}`,
        proPlanId,
        paidSessionId,
        `https://checkout.stripe.com/c/pay/${paidSessionId}`,
      ],
    );

    vi.spyOn(stripe.checkout.sessions, "retrieve").mockResolvedValueOnce(
      buildStripeSession({
        id: paidSessionId,
        status: "complete",
        payment_status: "paid",
        subscription: `sub_act_keep_${runId}`,
      }) as never,
    );
    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce({
      id: `sub_act_keep_${runId}`,
      status: "active",
    } as never);
    const createSessionSpy = vi.spyOn(stripe.checkout.sessions, "create");

    await expect(
      createCheckoutSession(
        tenantAbandonedActivationKeepId,
        `act-keep-new-${runId}`,
        { plan: "Pro" },
        { abandonedActivationTimeoutMs: 60_000 },
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CHECKOUT_IN_PROGRESS",
    });
    expect(createSessionSpy).not.toHaveBeenCalled();

    const keptRow = await pool.query<{
      status: string;
      processing_claim_id: string | null;
    }>(
      "SELECT status, processing_claim_id FROM checkout_sessions WHERE id = $1;",
      [keepInsert.rows[0]!.id],
    );
    expect(keptRow.rows[0]).toEqual({
      status: "awaiting_activation",
      processing_claim_id: null,
    });

    // 2. Stale awaiting_activation where Stripe confirms subscription is canceled -> mark failed and allow replacement.
    const canceledSessionId = `cs_act_canceled_${runId}`;
    const replacementSessionId = `cs_act_replacement_${runId}`;
    const releaseInsert = await pool.query<{ id: string }>(
      `INSERT INTO checkout_sessions (tenant_id, idempotency_key, plan_id, stripe_session_id, checkout_url, status, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'awaiting_activation', now() - interval '30 minutes')
       RETURNING id;`,
      [
        tenantAbandonedActivationReleaseId,
        `act-release-orig-${runId}`,
        proPlanId,
        canceledSessionId,
        `https://checkout.stripe.com/c/pay/${canceledSessionId}`,
      ],
    );

    vi.spyOn(stripe.checkout.sessions, "retrieve").mockResolvedValueOnce(
      buildStripeSession({
        id: canceledSessionId,
        status: "complete",
        payment_status: "unpaid",
        subscription: `sub_act_canceled_${runId}`,
      }) as never,
    );
    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce({
      id: `sub_act_canceled_${runId}`,
      status: "canceled",
    } as never);
    createSessionSpy.mockResolvedValueOnce(
      buildStripeSession({ id: replacementSessionId }) as never,
    );

    const replacement = await createCheckoutSession(
      tenantAbandonedActivationReleaseId,
      `act-release-new-${runId}`,
      { plan: "Pro" },
      { abandonedActivationTimeoutMs: 60_000 },
    );
    expect(replacement.data.checkoutSessionId).toBe(replacementSessionId);

    const releasedRow = await pool.query<{ status: string }>(
      "SELECT status FROM checkout_sessions WHERE id = $1;",
      [releaseInsert.rows[0]!.id],
    );
    expect(releasedRow.rows[0]?.status).toBe("failed");
  }, 20_000);

  it("blocks original-key retry while abandoned recovery holds the PostgreSQL claim (at most one payable session)", async () => {
    const origKeyA = `race-orig-a-${runId}`;
    const insertA = await pool.query<{ id: string }>(
      `INSERT INTO checkout_sessions (tenant_id, idempotency_key, plan_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'creating', now() - interval '15 minutes', now() - interval '15 minutes')
       RETURNING id;`,
      [tenantRaceRecoveryFirstId, origKeyA, proPlanId],
    );
    const checkoutIdA = insertA.rows[0]!.id;

    const listStartedA = createDeferred();
    const releaseListA = createDeferred();

    vi.spyOn(stripe.checkout.sessions, "list").mockImplementationOnce((() => {
      listStartedA.resolve();
      return releaseListA.promise.then(() => ({
        object: "list",
        data: [
          buildStripeSession({
            id: `cs_race_a_expired_${runId}`,
            status: "expired",
            url: null,
            metadata: {
              tenantId: tenantRaceRecoveryFirstId,
              checkoutId: checkoutIdA,
            },
          }),
        ],
        has_more: false,
        url: "/v1/checkout/sessions",
      }));
    }) as never);

    const createSpyA = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockResolvedValueOnce(
        buildStripeSession({ id: `cs_race_a_replacement_${runId}` }) as never,
      );

    const recoveryPromiseA = createCheckoutSession(
      tenantRaceRecoveryFirstId,
      `race-new-a-${runId}`,
      { plan: "Pro" },
      { abandonedCreatingTimeoutMs: 60_000 },
    );

    await listStartedA.promise;

    // Original-key retry arrives while recovery holds the PostgreSQL claim -> must reject with 409.
    await expect(
      createCheckoutSession(
        tenantRaceRecoveryFirstId,
        origKeyA,
        { plan: "Pro" },
        { abandonedCreatingTimeoutMs: 60_000 },
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CHECKOUT_IN_PROGRESS",
    });

    releaseListA.resolve();
    const recoveryResultA = await recoveryPromiseA;
    expect(recoveryResultA.data.checkoutSessionId).toBe(
      `cs_race_a_replacement_${runId}`,
    );
    expect(createSpyA).toHaveBeenCalledTimes(1);

    const rowsA = await pool.query<{
      status: string;
      stripe_session_id: string | null;
    }>(
      "SELECT status, stripe_session_id FROM checkout_sessions WHERE tenant_id = $1 ORDER BY created_at ASC;",
      [tenantRaceRecoveryFirstId],
    );
    expect(rowsA.rows).toEqual([
      { status: "expired", stripe_session_id: `cs_race_a_expired_${runId}` },
      { status: "open", stripe_session_id: `cs_race_a_replacement_${runId}` },
    ]);
  }, 25_000);

  it("blocks abandoned recovery while original-key retry holds the PostgreSQL claim", async () => {
    const origKeyB = `race-orig-b-${runId}`;
    await pool.query(
      `INSERT INTO checkout_sessions (tenant_id, idempotency_key, plan_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'creating', now() - interval '15 minutes', now() - interval '15 minutes');`,
      [tenantRaceOriginalFirstId, origKeyB, proPlanId],
    );

    const createStartedB = createDeferred();
    const releaseCreateB = createDeferred();
    const listSpyB = vi.spyOn(stripe.checkout.sessions, "list");

    const createSpyB = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockImplementationOnce(async () => {
        createStartedB.resolve();
        await releaseCreateB.promise;
        return buildStripeSession({
          id: `cs_race_b_original_${runId}`,
        }) as never;
      });

    const originalPromiseB = createCheckoutSession(
      tenantRaceOriginalFirstId,
      origKeyB,
      { plan: "Pro" },
      { abandonedCreatingTimeoutMs: 60_000 },
    );

    await createStartedB.promise;

    // Abandoned recovery arrives while original-key retry holds the PostgreSQL claim -> must reject with 409.
    await expect(
      createCheckoutSession(
        tenantRaceOriginalFirstId,
        `race-new-b-${runId}`,
        { plan: "Pro" },
        { abandonedCreatingTimeoutMs: 60_000 },
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CHECKOUT_IN_PROGRESS",
    });

    releaseCreateB.resolve();
    const originalResultB = await originalPromiseB;
    expect(originalResultB.data.checkoutSessionId).toBe(
      `cs_race_b_original_${runId}`,
    );
    expect(createSpyB).toHaveBeenCalledTimes(1);
    expect(listSpyB).not.toHaveBeenCalled();
  }, 25_000);

  it("reconciles a late Stripe session onto the reservation when a creation claim expires before recovery finishes", async () => {
    const origKeyC = `race-orig-c-${runId}`;
    const insertC = await pool.query<{ id: string }>(
      `INSERT INTO checkout_sessions (tenant_id, idempotency_key, plan_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'creating', now() - interval '15 minutes', now() - interval '15 minutes')
       RETURNING id;`,
      [tenantRaceLostClaimId, origKeyC, proPlanId],
    );
    const checkoutIdC = insertC.rows[0]!.id;

    const createStartedC = createDeferred();
    const releaseCreateC = createDeferred();
    const listStartedC = createDeferred();
    const releaseListC = createDeferred();

    vi.spyOn(stripe.checkout.sessions, "create").mockImplementationOnce(
      async () => {
        createStartedC.resolve();
        await releaseCreateC.promise;
        return buildStripeSession({
          id: `cs_race_c_late_${runId}`,
          metadata: {
            tenantId: tenantRaceLostClaimId,
            checkoutId: checkoutIdC,
          },
        }) as never;
      },
    );

    vi.spyOn(stripe.checkout.sessions, "list").mockImplementationOnce((() => {
      listStartedC.resolve();
      return releaseListC.promise.then(() => ({
        object: "list",
        data: [
          buildStripeSession({
            id: `cs_race_c_late_${runId}`,
            status: "expired",
            url: null,
            metadata: {
              tenantId: tenantRaceLostClaimId,
              checkoutId: checkoutIdC,
            },
          }),
        ],
        has_more: false,
        url: "/v1/checkout/sessions",
      }));
    }) as never);

    const lateOriginalPromiseC = createCheckoutSession(
      tenantRaceLostClaimId,
      origKeyC,
      { plan: "Pro" },
      { processingClaimLeaseMs: 40 },
    );
    await createStartedC.promise;

    // Wait for the short lease to expire so recovery can steal the expired claim.
    await new Promise((resolve) => setTimeout(resolve, 90));

    const recoveryPromiseC = createCheckoutSession(
      tenantRaceLostClaimId,
      `race-new-c-${runId}`,
      { plan: "Pro" },
      { abandonedCreatingTimeoutMs: 0 },
    );
    await listStartedC.promise;

    // Late original finishes after losing its claim: reconciles to 'open' and rejects with 409.
    releaseCreateC.resolve();
    await expect(lateOriginalPromiseC).rejects.toMatchObject({
      statusCode: 409,
      code: "CHECKOUT_IN_PROGRESS",
    });

    // Competing recovery now fails its claim-checked update and cannot create a replacement.
    releaseListC.resolve();
    await expect(recoveryPromiseC).rejects.toMatchObject({
      statusCode: 409,
      code: "CHECKOUT_IN_PROGRESS",
    });

    const rowsC = await pool.query<{
      status: string;
      stripe_session_id: string | null;
    }>(
      "SELECT status, stripe_session_id FROM checkout_sessions WHERE tenant_id = $1;",
      [tenantRaceLostClaimId],
    );
    expect(rowsC.rows).toEqual([
      { status: "open", stripe_session_id: `cs_race_c_late_${runId}` },
    ]);
  }, 25_000);

  it("never returns an unpersisted session when the reservation becomes failed while Stripe creation is executing", async () => {
    const unpersistedSessionId = `cs_unpersisted_${runId}`;

    vi.spyOn(stripe.checkout.sessions, "create").mockImplementationOnce(
      async () => {
        await pool.query(
          `UPDATE checkout_sessions
           SET status = 'failed',
               processing_claim_id = NULL,
               processing_claimed_until = NULL
           WHERE tenant_id = $1
             AND status = 'creating';`,
          [tenantFailedMidCreateId],
        );
        return buildStripeSession({
          id: unpersistedSessionId,
          status: "open",
        }) as never;
      },
    );

    const response = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-failed-mid-create-owner")
      .set("Idempotency-Key", `fail-mid-create-${runId}`)
      .send({ plan: "Pro" });

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: {
        code: "CHECKOUT_IN_PROGRESS",
        message: "Checkout state changed during processing.",
      },
    });
    expect(JSON.stringify(response.body)).not.toContain(unpersistedSessionId);

    const rows = await pool.query<{
      status: string;
      stripe_session_id: string | null;
    }>(
      "SELECT status, stripe_session_id FROM checkout_sessions WHERE tenant_id = $1;",
      [tenantFailedMidCreateId],
    );
    expect(rows.rows).toEqual([{ status: "failed", stripe_session_id: null }]);
  }, 20_000);

  it("preserves the reservation and prevents duplicate creation when Stripe reconciliation cannot establish the original outcome", async () => {
    const origKey = `uncertain-orig-${runId}`;
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO checkout_sessions (tenant_id, idempotency_key, plan_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'creating', now() - interval '15 minutes', now() - interval '15 minutes')
       RETURNING id;`,
      [tenantUncertainReconciliationId, origKey, proPlanId],
    );
    const reservationId = inserted.rows[0]!.id;

    // 1. Empty session list does NOT establish creation failure -> preserve reservation, reject new key.
    const listSpy = vi
      .spyOn(stripe.checkout.sessions, "list")
      .mockResolvedValueOnce({
        object: "list",
        data: [],
        has_more: false,
        url: "/v1/checkout/sessions",
      } as never);
    const createSpy = vi.spyOn(stripe.checkout.sessions, "create");

    await expect(
      createCheckoutSession(
        tenantUncertainReconciliationId,
        `uncertain-new-1-${runId}`,
        { plan: "Pro" },
        { abandonedCreatingTimeoutMs: 60_000 },
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CHECKOUT_IN_PROGRESS",
    });

    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).not.toHaveBeenCalled();

    const preservedAfterEmpty = await pool.query<{
      status: string;
      processing_claim_id: string | null;
    }>(
      "SELECT status, processing_claim_id FROM checkout_sessions WHERE id = $1;",
      [reservationId],
    );
    expect(preservedAfterEmpty.rows[0]).toEqual({
      status: "creating",
      processing_claim_id: null,
    });

    // 2. Paginated list (has_more: true) without a matching checkoutId also preserves the reservation.
    listSpy.mockImplementation(((params?: Stripe.Checkout.SessionListParams) => {
      const suffix = params?.starting_after ?? "page0";
      return Promise.resolve({
        object: "list",
        data: [
          buildStripeSession({
            id: `cs_unrelated_${suffix}_${runId}`,
            status: "expired",
            url: null,
            metadata: { checkoutId: randomUUID() },
          }),
        ],
        has_more: true,
        url: "/v1/checkout/sessions",
      });
    }) as never);

    await expect(
      createCheckoutSession(
        tenantUncertainReconciliationId,
        `uncertain-new-2-${runId}`,
        { plan: "Pro" },
        { abandonedCreatingTimeoutMs: 0 },
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CHECKOUT_IN_PROGRESS",
    });
    expect(createSpy).not.toHaveBeenCalled();

    // 3. Past Stripe's idempotency retention window, even an original-key retry reconciles instead of blindly recreating.
    listSpy.mockResolvedValueOnce({
      object: "list",
      data: [],
      has_more: false,
      url: "/v1/checkout/sessions",
    } as never);
    await expect(
      createCheckoutSession(
        tenantUncertainReconciliationId,
        origKey,
        { plan: "Pro" },
        { stripeIdempotencyWindowMs: 0 },
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CHECKOUT_IN_PROGRESS",
    });
    expect(createSpy).not.toHaveBeenCalled();

    // 4. Within Stripe's idempotency window, retrying the original Idempotency-Key safely reuses the preserved reservation UUID.
    const recoveredSessionId = `cs_uncertain_recovered_${runId}`;
    createSpy.mockResolvedValueOnce(
      buildStripeSession({ id: recoveredSessionId }) as never,
    );

    const recovered = await createCheckoutSession(
      tenantUncertainReconciliationId,
      origKey,
      { plan: "Pro" },
    );
    expect(recovered.data.checkoutSessionId).toBe(recoveredSessionId);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith(expect.any(Object), {
      idempotencyKey: `checkout:${reservationId}`,
    });
  }, 25_000);

  it("preserves an uncertain creating reservation when an original-key retry receives a definitive Stripe rejection", async () => {
    const origKey = `uncertain-retry-orig-${runId}`;
    const newKey = `uncertain-retry-new-${runId}`;
    const createdByStripeIdempotencyKey = new Map<
      string,
      Stripe.Checkout.Session
    >();
    let stripeCallCount = 0;

    const createSpy = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockImplementation((async (
        params?: Stripe.Checkout.SessionCreateParams,
        options?: Stripe.RequestOptions,
      ) => {
        stripeCallCount += 1;
        const stripeIdempKey = options?.idempotencyKey ?? `call_${stripeCallCount}`;

        if (stripeCallCount === 1) {
          // Simulate Stripe creating the Checkout session before the network times out.
          const created = buildStripeSession({
            id: `cs_uncertain_timeout_${runId}`,
            metadata: {
              tenantId: tenantUncertainRetryRejectId,
              checkoutId: String(params?.metadata?.checkoutId ?? ""),
            },
          });
          createdByStripeIdempotencyKey.set(stripeIdempKey, created);
          throw new Stripe.errors.StripeConnectionError({
            message: "Simulated network timeout after Stripe created session.",
          });
        }

        if (stripeCallCount === 2) {
          // Simulate a definitive auth rejection on retry; this does not prove attempt 1 failed.
          throw new Stripe.errors.StripeAuthenticationError({
            message: "Simulated temporary Stripe authentication failure.",
          });
        }

        const existing = createdByStripeIdempotencyKey.get(stripeIdempKey);
        if (existing) {
          return existing as never;
        }

        const extra = buildStripeSession({
          id: `cs_duplicate_should_not_happen_${stripeCallCount}_${runId}`,
        });
        createdByStripeIdempotencyKey.set(stripeIdempKey, extra);
        return extra as never;
      }) as never);

    // 1. First request hits timeout after Stripe creates the session -> 503.
    const firstResponse = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-uncertain-retry-reject-owner")
      .set("Idempotency-Key", origKey)
      .send({ plan: "Pro" });

    expect(firstResponse.status).toBe(503);
    expect(firstResponse.body.error.code).toBe("SERVICE_UNAVAILABLE");

    // 2. Original-key retry hits StripeAuthenticationError -> 500, but reservation must stay 'creating'.
    const retryResponse = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-uncertain-retry-reject-owner")
      .set("Idempotency-Key", origKey)
      .send({ plan: "Pro" });

    expect(retryResponse.status).toBe(500);
    expect(retryResponse.body.error.code).toBe("INTERNAL_SERVER_ERROR");

    const preservedRow = await pool.query<{
      status: string;
      processing_claim_id: string | null;
    }>(
      "SELECT status, processing_claim_id FROM checkout_sessions WHERE tenant_id = $1 AND idempotency_key = $2;",
      [tenantUncertainRetryRejectId, origKey],
    );
    expect(preservedRow.rows).toEqual([
      { status: "creating", processing_claim_id: null },
    ]);

    // 3. New Checkout request with a different key MUST be blocked with 409 (no second Stripe session!).
    const newKeyResponse = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-uncertain-retry-reject-owner")
      .set("Idempotency-Key", newKey)
      .send({ plan: "Pro" });

    expect(newKeyResponse.status).toBe(409);
    expect(newKeyResponse.body.error.code).toBe("CHECKOUT_IN_PROGRESS");
    expect(createdByStripeIdempotencyKey.size).toBe(1);

    // 4. Once auth recovers, retrying the original key replays the original Stripe session.
    const recoveredResponse = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer checkout-uncertain-retry-reject-owner")
      .set("Idempotency-Key", origKey)
      .send({ plan: "Pro" });

    expect(recoveredResponse.status).toBe(200);
    expect(recoveredResponse.body.data.checkoutSessionId).toBe(
      `cs_uncertain_timeout_${runId}`,
    );
    expect(createdByStripeIdempotencyKey.size).toBe(1);
    expect(createSpy).toHaveBeenCalledTimes(3);
  }, 25_000);
});

describe("GET /checkout/success and GET /checkout/cancel", () => {
  it("returns friendly JSON and HTML acknowledgments without changing subscriptions", async () => {
    const successJson = await request(app).get("/checkout/success");
    expect(successJson.status).toBe(200);
    expect(successJson.body.data.status).toBe("success");

    const successHtml = await request(app)
      .get("/checkout/success")
      .set("Accept", "text/html");
    expect(successHtml.status).toBe(200);
    expect(successHtml.headers["content-type"]).toContain("text/html");
    expect(successHtml.text).toContain("Checkout Submitted");

    const cancelJson = await request(app).get("/checkout/cancel");
    expect(cancelJson.status).toBe(200);
    expect(cancelJson.body.data.status).toBe("canceled");

    const cancelHtml = await request(app)
      .get("/checkout/cancel")
      .set("Accept", "text/html");
    expect(cancelHtml.status).toBe(200);
    expect(cancelHtml.headers["content-type"]).toContain("text/html");
    expect(cancelHtml.text).toContain("Checkout Canceled");
  });
});
