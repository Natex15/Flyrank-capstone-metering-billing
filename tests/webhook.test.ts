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
import * as webhookRepository from "../src/repositories/webhook.repository.js";
import {
  processClaimedWebhookEvent,
  processNextEvent,
  recoverAndAlertAbandonedEvents,
} from "../src/jobs/webhook.worker.js";
import app from "../src/app.js";

vi.mock(
  "../src/repositories/membership.repository.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../src/repositories/membership.repository.js")
      >();
    return {
      ...actual,
      findMembershipByUserId: vi.fn(actual.findMembershipByUserId),
    };
  },
);

const mockedFindMembership = vi.mocked(
  membershipRepository.findMembershipByUserId,
);

const runId = randomUUID().slice(0, 8);

const tenantCheckoutSuccessId = randomUUID();
const tenantLifecycleId = randomUUID();
const tenantDowngradeUsageId = randomUUID();
const tenantOldCancelId = randomUUID();
const tenantIncompleteId = randomUUID();
const tenantRetryId = randomUUID();
const tenantExhaustedId = randomUUID();
const tenantAbandonedId = randomUUID();
const tenantConcurrentClaimId = randomUUID();
const tenantStaleWorkerId = randomUUID();
const tenantTxRollbackId = randomUUID();
const tenantSecurityId = randomUUID();
const tenantDelayedCancelId = randomUUID();
const tenantDelayedPastDueId = randomUUID();
const tenantDelayedCheckoutCancelId = randomUUID();
const tenantParallelAId = randomUUID();
const tenantParallelBId = randomUUID();
const tenantPausedProId = randomUUID();
const tenantPausedUnrelatedId = randomUUID();
const tenantSyncVersionChangeId = randomUUID();

const allTestTenantIds = [
  tenantCheckoutSuccessId,
  tenantLifecycleId,
  tenantDowngradeUsageId,
  tenantOldCancelId,
  tenantIncompleteId,
  tenantRetryId,
  tenantExhaustedId,
  tenantAbandonedId,
  tenantConcurrentClaimId,
  tenantStaleWorkerId,
  tenantTxRollbackId,
  tenantSecurityId,
  tenantDelayedCancelId,
  tenantDelayedPastDueId,
  tenantDelayedCheckoutCancelId,
  tenantParallelAId,
  tenantParallelBId,
  tenantPausedProId,
  tenantPausedUnrelatedId,
  tenantSyncVersionChangeId,
];

const testTokens: Record<
  string,
  { userId: string; membership: TenantMembership }
> = {
  "wh-checkout-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantCheckoutSuccessId, role: "owner" },
  },
  "wh-lifecycle-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantLifecycleId, role: "owner" },
  },
  "wh-downgrade-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantDowngradeUsageId, role: "owner" },
  },
  "wh-old-cancel-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantOldCancelId, role: "owner" },
  },
  "wh-incomplete-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantIncompleteId, role: "owner" },
  },
  "wh-delayed-pastdue-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantDelayedPastDueId, role: "owner" },
  },
  "wh-delayed-checkout-owner": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantDelayedCheckoutCancelId,
      role: "owner",
    },
  },
  "wh-paused-pro-owner": {
    userId: randomUUID(),
    membership: { userId: "", tenantId: tenantPausedProId, role: "owner" },
  },
  "wh-paused-unrelated-owner": {
    userId: randomUUID(),
    membership: {
      userId: "",
      tenantId: tenantPausedUnrelatedId,
      role: "owner",
    },
  },
};

const membershipByUserId = new Map<string, TenantMembership>();
for (const entry of Object.values(testTokens)) {
  entry.membership.userId = entry.userId;
  membershipByUserId.set(entry.userId, entry.membership);
}

let freePlanId = "";
let proPlanId = "";
let proStripePriceId = "";

const customerIdByTenant = new Map<string, string>([
  [tenantCheckoutSuccessId, `cus_wh_checkout_${runId}`],
  [tenantLifecycleId, `cus_wh_lifecycle_${runId}`],
  [tenantDowngradeUsageId, `cus_wh_downgrade_${runId}`],
  [tenantOldCancelId, `cus_wh_oldcancel_${runId}`],
  [tenantIncompleteId, `cus_wh_incomplete_${runId}`],
  [tenantRetryId, `cus_wh_retry_${runId}`],
  [tenantExhaustedId, `cus_wh_exhausted_${runId}`],
  [tenantAbandonedId, `cus_wh_abandoned_${runId}`],
  [tenantConcurrentClaimId, `cus_wh_concurrent_${runId}`],
  [tenantStaleWorkerId, `cus_wh_stale_${runId}`],
  [tenantTxRollbackId, `cus_wh_rollback_${runId}`],
  [tenantSecurityId, `cus_wh_security_${runId}`],
  [tenantDelayedCancelId, `cus_wh_delayed_cancel_${runId}`],
  [tenantDelayedPastDueId, `cus_wh_delayed_pastdue_${runId}`],
  [tenantDelayedCheckoutCancelId, `cus_wh_delayed_checkout_${runId}`],
  [tenantParallelAId, `cus_wh_parallel_a_${runId}`],
  [tenantParallelBId, `cus_wh_parallel_b_${runId}`],
  [tenantPausedProId, `cus_wh_paused_pro_${runId}`],
  [tenantPausedUnrelatedId, `cus_wh_paused_unrel_${runId}`],
  [tenantSyncVersionChangeId, `cus_wh_sync_ver_${runId}`],
]);

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function signPayload(payloadObj: Record<string, unknown>): {
  rawBody: string;
  signature: string;
} {
  const rawBody = JSON.stringify(payloadObj);
  const signature = stripe.webhooks.generateTestHeaderString({
    payload: rawBody,
    secret: env.STRIPE_WEBHOOK_SECRET,
  });
  return { rawBody, signature };
}

function buildCheckoutCompletedEventPayload(options: {
  eventId: string;
  sessionId: string;
  customerId: string;
  subscriptionId: string;
  tenantId: string;
  checkoutId?: string;
  paymentStatus?: "paid" | "unpaid" | "no_payment_required";
  livemode?: boolean;
}): Record<string, unknown> {
  return {
    id: options.eventId,
    object: "event",
    api_version: "2026-12-16.endive",
    created: Math.floor(Date.now() / 1000),
    livemode: options.livemode ?? false,
    type: "checkout.session.completed",
    data: {
      object: {
        id: options.sessionId,
        object: "checkout.session",
        mode: "subscription",
        status: "complete",
        payment_status: options.paymentStatus ?? "paid",
        customer: options.customerId,
        subscription: options.subscriptionId,
        client_reference_id: options.tenantId,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        livemode: options.livemode ?? false,
        customer_email: "sensitive-customer@example.com",
        customer_details: {
          email: "sensitive-customer@example.com",
          name: "Sensitive Name",
          phone: "+15555550100",
        },
        metadata: {
          tenantId: options.tenantId,
          ...(options.checkoutId ? { checkoutId: options.checkoutId } : {}),
        },
      },
    },
  };
}

function buildSubscriptionEventPayload(options: {
  eventId: string;
  type: "customer.subscription.updated" | "customer.subscription.deleted";
  subscriptionId: string;
  customerId: string;
  status: string;
  tenantId?: string;
  priceId?: string;
  livemode?: boolean;
}): Record<string, unknown> {
  return {
    id: options.eventId,
    object: "event",
    api_version: "2026-12-16.endive",
    created: Math.floor(Date.now() / 1000),
    livemode: options.livemode ?? false,
    type: options.type,
    data: {
      object: {
        id: options.subscriptionId,
        object: "subscription",
        customer: options.customerId,
        status: options.status,
        cancel_at_period_end: false,
        canceled_at:
          options.status === "canceled" ? Math.floor(Date.now() / 1000) : null,
        ended_at:
          options.status === "canceled" ? Math.floor(Date.now() / 1000) : null,
        livemode: options.livemode ?? false,
        metadata: options.tenantId ? { tenantId: options.tenantId } : {},
        items: {
          object: "list",
          data: [
            {
              id: `si_${options.subscriptionId}`,
              object: "subscription_item",
              price: {
                id: options.priceId ?? proStripePriceId,
                object: "price",
              },
            },
          ],
        },
      },
    },
  };
}

function buildAuthoritativeStripeSubscription(options: {
  id: string;
  customer: string;
  status: Stripe.Subscription.Status;
  tenantId?: string;
  priceId?: string;
  periodStartUnix?: number;
  periodEndUnix?: number;
  createdUnix?: number;
  livemode?: boolean;
}): Stripe.Subscription {
  const nowUnix = Math.floor(Date.now() / 1000);
  const periodStart = options.periodStartUnix ?? nowUnix - 60;
  const periodEnd = options.periodEndUnix ?? nowUnix + 30 * 24 * 60 * 60;

  return {
    id: options.id,
    object: "subscription",
    customer: options.customer,
    status: options.status,
    created: options.createdUnix ?? nowUnix,
    livemode: options.livemode ?? false,
    cancel_at_period_end: false,
    canceled_at: options.status === "canceled" ? nowUnix : null,
    ended_at: options.status === "canceled" ? nowUnix : null,
    metadata: options.tenantId ? { tenantId: options.tenantId } : {},
    items: {
      object: "list",
      data: [
        {
          id: `si_${options.id}`,
          object: "subscription_item",
          current_period_start: periodStart,
          current_period_end: periodEnd,
          price: {
            id: options.priceId ?? proStripePriceId,
            object: "price",
          },
        },
      ],
      has_more: false,
      url: `/v1/subscription_items?subscription=${options.id}`,
    },
  } as unknown as Stripe.Subscription;
}

async function cleanupTestWebhookEvents(): Promise<void> {
  await pool.query(
    `DELETE FROM webhook_events
     WHERE stripe_event_id LIKE $1
        OR tenant_id = ANY($2::uuid[]);`,
    [`%${runId}%`, allTestTenantIds],
  );
}

beforeAll(async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const plansResult = await client.query<{
      id: string;
      name: string;
      stripe_price_id: string | null;
    }>(
      "SELECT id, name, stripe_price_id FROM plans WHERE name IN ('Free', 'Pro');",
    );

    const freePlan = plansResult.rows.find((row) => row.name === "Free");
    const proPlan = plansResult.rows.find((row) => row.name === "Pro");
    if (!freePlan || !proPlan || !proPlan.stripe_price_id) {
      throw new Error("Expected seeded Free and Pro plans to exist.");
    }

    freePlanId = freePlan.id;
    proPlanId = proPlan.id;
    proStripePriceId = proPlan.stripe_price_id;

    const tenantValues: string[] = [];
    const tenantParams: Array<string | null> = [];
    for (let i = 0; i < allTestTenantIds.length; i += 1) {
      const id = allTestTenantIds[i]!;
      const base = i * 3;
      tenantValues.push(`($${base + 1}, $${base + 2}, $${base + 3})`);
      tenantParams.push(
        id,
        `Test Webhook Tenant ${i + 1} (${runId})`,
        customerIdByTenant.get(id) ?? null,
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
      if (id === tenantLifecycleId) {
        subParams.push(
          id,
          proPlanId,
          "active",
          `sub_lifecycle_${runId}`,
          periodStart,
          periodEnd,
        );
      } else if (id === tenantDowngradeUsageId) {
        subParams.push(
          id,
          proPlanId,
          "active",
          `sub_downgrade_${runId}`,
          periodStart,
          periodEnd,
        );
      } else if (id === tenantOldCancelId) {
        subParams.push(
          id,
          proPlanId,
          "active",
          `sub_newer_${runId}`,
          periodStart,
          periodEnd,
        );
      } else if (id === tenantDelayedCancelId) {
        subParams.push(
          id,
          proPlanId,
          "active",
          `sub_delayed_cancel_${runId}`,
          periodStart,
          periodEnd,
        );
      } else if (id === tenantDelayedPastDueId) {
        subParams.push(
          id,
          proPlanId,
          "active",
          `sub_delayed_pastdue_${runId}`,
          periodStart,
          periodEnd,
        );
      } else if (id === tenantPausedProId) {
        subParams.push(
          id,
          proPlanId,
          "active",
          `sub_paused_pro_${runId}`,
          periodStart,
          periodEnd,
        );
      } else if (id === tenantPausedUnrelatedId) {
        subParams.push(
          id,
          proPlanId,
          "active",
          `sub_paused_newer_${runId}`,
          periodStart,
          periodEnd,
        );
      } else if (id === tenantSyncVersionChangeId) {
        subParams.push(
          id,
          proPlanId,
          "active",
          `sub_sync_ver_${runId}`,
          periodStart,
          periodEnd,
        );
      } else {
        subParams.push(id, freePlanId, "active", null, null, null);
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
});

beforeEach(() => {
  vi.spyOn(supabase.auth, "getClaims").mockImplementation(async (jwt) => {
    const entry = jwt ? testTokens[jwt] : undefined;
    if (!entry) {
      return {
        data: null,
        error: { message: "Invalid JWT", status: 401 } as never,
      };
    }
    return {
      data: {
        claims: { sub: entry.userId },
        header: { alg: "ES256", typ: "JWT" },
        signature: new Uint8Array(),
      } as never,
      error: null,
    };
  });

  mockedFindMembership.mockImplementation(async (userId) => {
    return membershipByUserId.get(userId) ?? null;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  mockedFindMembership.mockReset();
  await cleanupTestWebhookEvents();
});

afterAll(async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `DELETE FROM webhook_events
       WHERE stripe_event_id LIKE $1
          OR tenant_id = ANY($2::uuid[]);`,
      [`%${runId}%`, allTestTenantIds],
    );
    await client.query(
      "DELETE FROM checkout_sessions WHERE tenant_id = ANY($1::uuid[]);",
      [allTestTenantIds],
    );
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
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

describe("POST /webhooks/stripe ingestion and signature verification", () => {
  it("rejects missing webhook signature with 400", async () => {
    const payload = buildCheckoutCompletedEventPayload({
      eventId: `evt_missing_sig_${runId}`,
      sessionId: `cs_missing_sig_${runId}`,
      customerId: customerIdByTenant.get(tenantCheckoutSuccessId)!,
      subscriptionId: `sub_missing_sig_${runId}`,
      tenantId: tenantCheckoutSuccessId,
    });

    const response = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .send(JSON.stringify(payload));

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: {
        code: "INVALID_WEBHOOK_SIGNATURE",
        message: "Stripe webhook signature verification failed.",
      },
    });

    const stored = await pool.query(
      "SELECT id FROM webhook_events WHERE stripe_event_id = $1;",
      [`evt_missing_sig_${runId}`],
    );
    expect(stored.rows).toHaveLength(0);
  });

  it("rejects invalid webhook signature with 400", async () => {
    const payload = buildCheckoutCompletedEventPayload({
      eventId: `evt_invalid_sig_${runId}`,
      sessionId: `cs_invalid_sig_${runId}`,
      customerId: customerIdByTenant.get(tenantCheckoutSuccessId)!,
      subscriptionId: `sub_invalid_sig_${runId}`,
      tenantId: tenantCheckoutSuccessId,
    });

    const response = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", "t=1700000000,v1=deadbeef")
      .send(JSON.stringify(payload));

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: {
        code: "INVALID_WEBHOOK_SIGNATURE",
        message: "Stripe webhook signature verification failed.",
      },
    });
  });

  it("rejects tampered signed payload with 400", async () => {
    const payload = buildCheckoutCompletedEventPayload({
      eventId: `evt_tampered_${runId}`,
      sessionId: `cs_tampered_${runId}`,
      customerId: customerIdByTenant.get(tenantCheckoutSuccessId)!,
      subscriptionId: `sub_tampered_${runId}`,
      tenantId: tenantCheckoutSuccessId,
    });
    const { rawBody, signature } = signPayload(payload);
    const tamperedBody = rawBody.replace(
      tenantCheckoutSuccessId,
      tenantLifecycleId,
    );

    const response = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signature)
      .send(tamperedBody);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("INVALID_WEBHOOK_SIGNATURE");

    const stored = await pool.query(
      "SELECT id FROM webhook_events WHERE stripe_event_id = $1;",
      [`evt_tampered_${runId}`],
    );
    expect(stored.rows).toHaveLength(0);
  });

  it("rejects live-mode webhook events with 400 and does not store them", async () => {
    const payload = buildCheckoutCompletedEventPayload({
      eventId: `evt_livemode_${runId}`,
      sessionId: `cs_livemode_${runId}`,
      customerId: customerIdByTenant.get(tenantCheckoutSuccessId)!,
      subscriptionId: `sub_livemode_${runId}`,
      tenantId: tenantCheckoutSuccessId,
      livemode: true,
    });
    const { rawBody, signature } = signPayload(payload);

    const response = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signature)
      .send(rawBody);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");

    const stored = await pool.query(
      "SELECT id FROM webhook_events WHERE stripe_event_id = $1;",
      [`evt_livemode_${runId}`],
    );
    expect(stored.rows).toHaveLength(0);
  });

  it("ignores valid unsupported events with 200 without persisting them", async () => {
    const eventId = `evt_unsupported_${runId}`;
    const { rawBody, signature } = signPayload({
      id: eventId,
      object: "event",
      api_version: "2026-12-16.endive",
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: "invoice.payment_succeeded",
      data: {
        object: {
          id: `in_test_${runId}`,
          object: "invoice",
        },
      },
    });

    const response = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signature)
      .send(rawBody);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ received: true });

    const stored = await pool.query(
      "SELECT id FROM webhook_events WHERE stripe_event_id = $1;",
      [eventId],
    );
    expect(stored.rows).toHaveLength(0);
  });

  it("stores valid Checkout event as pending with sanitized payload and returns 200", async () => {
    const eventId = `evt_valid_checkout_${runId}`;
    const payload = buildCheckoutCompletedEventPayload({
      eventId,
      sessionId: `cs_valid_store_${runId}`,
      customerId: customerIdByTenant.get(tenantCheckoutSuccessId)!,
      subscriptionId: `sub_valid_store_${runId}`,
      tenantId: tenantCheckoutSuccessId,
    });
    const { rawBody, signature } = signPayload(payload);

    const response = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signature)
      .send(rawBody);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ received: true });

    const stored = await pool.query<{
      stripe_event_id: string;
      type: string;
      status: string;
      attempts: number;
      processed_at: Date | null;
      payload: Record<string, unknown>;
    }>(
      `SELECT stripe_event_id, type, status, attempts, processed_at, payload
       FROM webhook_events
       WHERE stripe_event_id = $1;`,
      [eventId],
    );

    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]).toMatchObject({
      stripe_event_id: eventId,
      type: "checkout.session.completed",
      status: "pending",
      attempts: 0,
      processed_at: null,
    });

    const serializedStoredPayload = JSON.stringify(stored.rows[0]!.payload);
    expect(serializedStoredPayload).not.toContain(
      "sensitive-customer@example.com",
    );
    expect(serializedStoredPayload).not.toContain("Sensitive Name");
    expect(serializedStoredPayload).not.toContain("+15555550100");
  });

  it("deduplicates sequential duplicate webhook deliveries into one database record", async () => {
    const eventId = `evt_dup_seq_${runId}`;
    const payload = buildCheckoutCompletedEventPayload({
      eventId,
      sessionId: `cs_dup_seq_${runId}`,
      customerId: customerIdByTenant.get(tenantCheckoutSuccessId)!,
      subscriptionId: `sub_dup_seq_${runId}`,
      tenantId: tenantCheckoutSuccessId,
    });
    const { rawBody, signature } = signPayload(payload);

    const first = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signature)
      .send(rawBody);

    const second = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signature)
      .send(rawBody);

    expect(first.status).toBe(200);
    expect(first.body).toEqual({ received: true });
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ received: true });

    const countResult = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM webhook_events WHERE stripe_event_id = $1;",
      [eventId],
    );
    expect(Number(countResult.rows[0]!.count)).toBe(1);
  });

  it("deduplicates concurrent duplicate webhook deliveries into strictly one database record", async () => {
    const eventId = `evt_dup_concurrent_${runId}`;
    const payload = buildCheckoutCompletedEventPayload({
      eventId,
      sessionId: `cs_dup_concurrent_${runId}`,
      customerId: customerIdByTenant.get(tenantCheckoutSuccessId)!,
      subscriptionId: `sub_dup_concurrent_${runId}`,
      tenantId: tenantCheckoutSuccessId,
    });
    const { rawBody, signature } = signPayload(payload);

    const responses = await Promise.all(
      Array.from({ length: 6 }, () =>
        request(app)
          .post("/webhooks/stripe")
          .set("Content-Type", "application/json")
          .set("Stripe-Signature", signature)
          .send(rawBody),
      ),
    );

    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ received: true });
    }

    const countResult = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM webhook_events WHERE stripe_event_id = $1;",
      [eventId],
    );
    expect(Number(countResult.rows[0]!.count)).toBe(1);
  });

  it("returns 503 when PostgreSQL is unavailable during ingestion", async () => {
    const eventId = `evt_db_down_${runId}`;
    const payload = buildCheckoutCompletedEventPayload({
      eventId,
      sessionId: `cs_db_down_${runId}`,
      customerId: customerIdByTenant.get(tenantCheckoutSuccessId)!,
      subscriptionId: `sub_db_down_${runId}`,
      tenantId: tenantCheckoutSuccessId,
    });
    const { rawBody, signature } = signPayload(payload);

    const dbError = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1"), {
      code: "ECONNREFUSED",
    });
    vi.spyOn(pool, "query").mockRejectedValueOnce(dbError as never);

    const response = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signature)
      .send(rawBody);

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "Required infrastructure is temporarily unavailable.",
      },
    });
  });
});

describe("Webhook subscription synchronization", () => {
  it("upgrades Free to Pro and marks Checkout reservation completed atomically", async () => {
    const sessionId = `cs_sync_upgrade_${runId}`;
    const subId = `sub_sync_upgrade_${runId}`;
    const customerId = customerIdByTenant.get(tenantCheckoutSuccessId)!;

    // Confirm tenant starts on Free limits.
    const beforeUsage = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer wh-checkout-owner");
    expect(beforeUsage.status).toBe(200);
    expect(beforeUsage.body.data.plan).toBe("Free");
    expect(beforeUsage.body.data.usage.apiCalls.limit).toBe(1000);
    expect(beforeUsage.body.data.usage.tokens.limit).toBe(100000);

    // Seed an awaiting_activation Checkout reservation for this tenant.
    const reservationInsert = await pool.query<{ id: string }>(
      `INSERT INTO checkout_sessions (
          tenant_id,
          idempotency_key,
          plan_id,
          stripe_session_id,
          checkout_url,
          status,
          expires_at
       )
       VALUES ($1, $2, $3, $4, $5, 'awaiting_activation', now() + interval '30 minutes')
       RETURNING id;`,
      [
        tenantCheckoutSuccessId,
        `wh-checkout-key-${runId}`,
        proPlanId,
        sessionId,
        `https://checkout.stripe.com/c/pay/${sessionId}`,
      ],
    );
    const checkoutId = reservationInsert.rows[0]!.id;

    const eventId = `evt_sync_upgrade_${runId}`;
    const payload = buildCheckoutCompletedEventPayload({
      eventId,
      sessionId,
      customerId,
      subscriptionId: subId,
      tenantId: tenantCheckoutSuccessId,
      checkoutId,
    });
    const { rawBody, signature } = signPayload(payload);

    const ingestRes = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signature)
      .send(rawBody);
    expect(ingestRes.status).toBe(200);

    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: subId,
        customer: customerId,
        status: "active",
        tenantId: tenantCheckoutSuccessId,
      }) as never,
    );

    const result = await processNextEvent();
    expect(result).toMatchObject({
      stripeEventId: eventId,
      status: "processed",
      attempts: 1,
    });

    // Verify GET /usage now reflects Pro plan limits.
    const afterUsage = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer wh-checkout-owner");
    expect(afterUsage.status).toBe(200);
    expect(afterUsage.body.data.plan).toBe("Pro");
    expect(afterUsage.body.data.subscriptionStatus).toBe("active");
    expect(afterUsage.body.data.usage.apiCalls.limit).toBe(10000);
    expect(afterUsage.body.data.usage.tokens.limit).toBe(1000000);

    // Verify checkout_sessions is now completed and webhook_events is processed.
    const checkoutRow = await pool.query<{ status: string }>(
      "SELECT status FROM checkout_sessions WHERE id = $1;",
      [checkoutId],
    );
    expect(checkoutRow.rows[0]?.status).toBe("completed");

    const webhookRow = await pool.query<{
      status: string;
      processed_at: Date | null;
      tenant_id: string | null;
    }>(
      "SELECT status, processed_at, tenant_id FROM webhook_events WHERE stripe_event_id = $1;",
      [eventId],
    );
    expect(webhookRow.rows[0]?.status).toBe("processed");
    expect(webhookRow.rows[0]?.processed_at).not.toBeNull();
    expect(webhookRow.rows[0]?.tenant_id).toBe(tenantCheckoutSuccessId);
  });

  it("blocks generation with 402 when subscription becomes past_due and allows generation again on recovery", async () => {
    const subId = `sub_lifecycle_${runId}`;
    const customerId = customerIdByTenant.get(tenantLifecycleId)!;

    // 1. Transition to past_due.
    const pastDueEventId = `evt_past_due_${runId}`;
    const pastDueSigned = signPayload(
      buildSubscriptionEventPayload({
        eventId: pastDueEventId,
        type: "customer.subscription.updated",
        subscriptionId: subId,
        customerId,
        status: "past_due",
        tenantId: tenantLifecycleId,
      }),
    );

    const ingestPastDue = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", pastDueSigned.signature)
      .send(pastDueSigned.rawBody);
    expect(ingestPastDue.status).toBe(200);

    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: subId,
        customer: customerId,
        status: "past_due",
        tenantId: tenantLifecycleId,
      }) as never,
    );

    const pastDueResult = await processNextEvent();
    expect(pastDueResult?.status).toBe("processed");

    // POST /generate must return 402 PAYMENT_REQUIRED while GET /usage remains allowed.
    const blockedGen = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer wh-lifecycle-owner")
      .set("Idempotency-Key", `gen-pastdue-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(blockedGen.status).toBe(402);
    expect(blockedGen.body.error.code).toBe("PAYMENT_REQUIRED");

    const usageWhilePastDue = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer wh-lifecycle-owner");
    expect(usageWhilePastDue.status).toBe(200);
    expect(usageWhilePastDue.body.data.plan).toBe("Pro");
    expect(usageWhilePastDue.body.data.subscriptionStatus).toBe("past_due");

    // 2. Payment recovers back to active.
    const recoveredEventId = `evt_recovered_${runId}`;
    const recoveredSigned = signPayload(
      buildSubscriptionEventPayload({
        eventId: recoveredEventId,
        type: "customer.subscription.updated",
        subscriptionId: subId,
        customerId,
        status: "active",
        tenantId: tenantLifecycleId,
      }),
    );

    const ingestRecovered = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", recoveredSigned.signature)
      .send(recoveredSigned.rawBody);
    expect(ingestRecovered.status).toBe(200);

    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: subId,
        customer: customerId,
        status: "active",
        tenantId: tenantLifecycleId,
      }) as never,
    );

    const recoveredResult = await processNextEvent();
    expect(recoveredResult?.status).toBe("processed");

    const allowedGen = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer wh-lifecycle-owner")
      .set("Idempotency-Key", `gen-recovered-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(allowedGen.status).toBe(200);
    expect(allowedGen.body.data.consumed).toEqual({
      apiCalls: 1,
      tokens: 150,
    });
  });

  it("preserves existing Free plan when subscription update reports incomplete", async () => {
    const subId = `sub_incomplete_${runId}`;
    const customerId = customerIdByTenant.get(tenantIncompleteId)!;
    const eventId = `evt_incomplete_${runId}`;

    const signed = signPayload(
      buildSubscriptionEventPayload({
        eventId,
        type: "customer.subscription.updated",
        subscriptionId: subId,
        customerId,
        status: "incomplete",
        tenantId: tenantIncompleteId,
      }),
    );

    const ingest = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signed.signature)
      .send(signed.rawBody);
    expect(ingest.status).toBe(200);

    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: subId,
        customer: customerId,
        status: "incomplete",
        tenantId: tenantIncompleteId,
      }) as never,
    );

    const processed = await processNextEvent();
    expect(processed?.status).toBe("processed");

    const usage = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer wh-incomplete-owner");
    expect(usage.status).toBe(200);
    expect(usage.body.data.plan).toBe("Free");
    expect(usage.body.data.subscriptionStatus).toBe("active");
    expect(usage.body.data.usage.apiCalls.limit).toBe(1000);
  });

  it("downgrades Pro to Free on subscription deletion while preserving historical usage", async () => {
    const subId = `sub_downgrade_${runId}`;
    const customerId = customerIdByTenant.get(tenantDowngradeUsageId)!;

    // Record usage while on Pro (120,000 tokens exceeds Free's 100,000 token limit).
    const genRes = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer wh-downgrade-owner")
      .set("Idempotency-Key", `gen-before-downgrade-${runId}`)
      .send({
        inputTokens: 70000,
        cachedInputTokens: 10000,
        outputTokens: 50000,
        reasoningTokens: 5000,
      });
    expect(genRes.status).toBe(200);

    const eventId = `evt_deleted_${runId}`;
    const signed = signPayload(
      buildSubscriptionEventPayload({
        eventId,
        type: "customer.subscription.deleted",
        subscriptionId: subId,
        customerId,
        status: "canceled",
        tenantId: tenantDowngradeUsageId,
      }),
    );

    const ingest = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signed.signature)
      .send(signed.rawBody);
    expect(ingest.status).toBe(200);

    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: subId,
        customer: customerId,
        status: "canceled",
        tenantId: tenantDowngradeUsageId,
      }) as never,
    );

    const result = await processNextEvent();
    expect(result?.status).toBe("processed");

    // Verify local subscription returned to Free with cleared Stripe fields.
    const subRow = await pool.query<{
      plan_name: string;
      status: string;
      stripe_sub_id: string | null;
      current_period_start: Date | null;
      current_period_end: Date | null;
    }>(
      `SELECT p.name AS plan_name, s.status, s.stripe_sub_id, s.current_period_start, s.current_period_end
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = $1;`,
      [tenantDowngradeUsageId],
    );
    expect(subRow.rows[0]).toEqual({
      plan_name: "Free",
      status: "active",
      stripe_sub_id: null,
      current_period_start: null,
      current_period_end: null,
    });

    // Verify historical usage is preserved and remaining is clamped at 0.
    const usageAfter = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer wh-downgrade-owner");
    expect(usageAfter.status).toBe(200);
    expect(usageAfter.body.data.plan).toBe("Free");
    expect(usageAfter.body.data.usage.apiCalls).toEqual({
      used: 1,
      limit: 1000,
      remaining: 999,
    });
    expect(usageAfter.body.data.usage.tokens).toEqual({
      used: 120000,
      limit: 100000,
      remaining: 0,
    });
  });

  it("preserves a newer Pro subscription when an old subscription deletion arrives", async () => {
    const oldSubId = `sub_old_canceled_${runId}`;
    const newerSubId = `sub_newer_${runId}`;
    const customerId = customerIdByTenant.get(tenantOldCancelId)!;

    const eventId = `evt_old_cancel_${runId}`;
    const signed = signPayload(
      buildSubscriptionEventPayload({
        eventId,
        type: "customer.subscription.deleted",
        subscriptionId: oldSubId,
        customerId,
        status: "canceled",
        tenantId: tenantOldCancelId,
      }),
    );

    const ingest = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signed.signature)
      .send(signed.rawBody);
    expect(ingest.status).toBe(200);

    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: oldSubId,
        customer: customerId,
        status: "canceled",
        tenantId: tenantOldCancelId,
      }) as never,
    );

    const result = await processNextEvent();
    expect(result?.status).toBe("processed");

    // Newer subscription must remain untouched.
    const subRow = await pool.query<{
      plan_name: string;
      status: string;
      stripe_sub_id: string | null;
    }>(
      `SELECT p.name AS plan_name, s.status, s.stripe_sub_id
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = $1;`,
      [tenantOldCancelId],
    );
    expect(subRow.rows[0]).toEqual({
      plan_name: "Pro",
      status: "active",
      stripe_sub_id: newerSubId,
    });
  });

  it("rolls back all changes atomically if the subscription update transaction fails", async () => {
    const sessionId = `cs_tx_rollback_${runId}`;
    const subId = `sub_tx_rollback_${runId}`;
    const customerId = customerIdByTenant.get(tenantTxRollbackId)!;

    const reservationInsert = await pool.query<{ id: string }>(
      `INSERT INTO checkout_sessions (
          tenant_id,
          idempotency_key,
          plan_id,
          stripe_session_id,
          checkout_url,
          status,
          expires_at
       )
       VALUES ($1, $2, $3, $4, $5, 'awaiting_activation', now() + interval '30 minutes')
       RETURNING id;`,
      [
        tenantTxRollbackId,
        `tx-rollback-key-${runId}`,
        proPlanId,
        sessionId,
        `https://checkout.stripe.com/c/pay/${sessionId}`,
      ],
    );
    const checkoutId = reservationInsert.rows[0]!.id;

    const eventId = `evt_tx_rollback_${runId}`;
    const signed = signPayload(
      buildCheckoutCompletedEventPayload({
        eventId,
        sessionId,
        customerId,
        subscriptionId: subId,
        tenantId: tenantTxRollbackId,
        checkoutId,
      }),
    );

    const ingest = await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signed.signature)
      .send(signed.rawBody);
    expect(ingest.status).toBe(200);

    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: subId,
        customer: customerId,
        status: "active",
        tenantId: tenantTxRollbackId,
      }) as never,
    );

    // Inject a failure at the final step of the transaction (markWebhookProcessed)
    // after subscriptions and checkout_sessions have already been updated in the TX.
    vi.spyOn(webhookRepository, "markWebhookProcessed").mockRejectedValueOnce(
      Object.assign(new Error("Simulated DB write failure during commit"), {
        code: "40001",
      }),
    );

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await processNextEvent();
    expect(result?.status).toBe("retry_scheduled");
    expect(warnSpy).toHaveBeenCalled();

    // Confirm ZERO partial changes were committed.
    const subRow = await pool.query<{
      plan_name: string;
      stripe_sub_id: string | null;
    }>(
      `SELECT p.name AS plan_name, s.stripe_sub_id
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = $1;`,
      [tenantTxRollbackId],
    );
    expect(subRow.rows[0]).toEqual({
      plan_name: "Free",
      stripe_sub_id: null,
    });

    const checkoutRow = await pool.query<{ status: string }>(
      "SELECT status FROM checkout_sessions WHERE id = $1;",
      [checkoutId],
    );
    expect(checkoutRow.rows[0]?.status).toBe("awaiting_activation");

    const webhookRow = await pool.query<{
      status: string;
      attempts: number;
      processed_at: Date | null;
      next_attempt_at: Date | null;
    }>(
      `SELECT status, attempts, processed_at, next_attempt_at
       FROM webhook_events
       WHERE stripe_event_id = $1;`,
      [eventId],
    );
    expect(webhookRow.rows[0]?.status).toBe("failed");
    expect(webhookRow.rows[0]?.attempts).toBe(1);
    expect(webhookRow.rows[0]?.processed_at).toBeNull();
    expect(webhookRow.rows[0]?.next_attempt_at).not.toBeNull();
  });

  it("rejects customer mismatch safely without modifying the tenant subscription", async () => {
    const eventId = `evt_wrong_cust_${runId}`;
    const signed = signPayload(
      buildCheckoutCompletedEventPayload({
        eventId,
        sessionId: `cs_wrong_cust_${runId}`,
        customerId: `cus_attacker_${runId}`,
        subscriptionId: `sub_wrong_cust_${runId}`,
        tenantId: tenantSecurityId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signed.signature)
      .send(signed.rawBody)
      .expect(200);

    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: `sub_wrong_cust_${runId}`,
        customer: `cus_attacker_${runId}`,
        status: "active",
        tenantId: tenantSecurityId,
      }) as never,
    );

    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await processNextEvent();
    expect(result?.status).toBe("retry_scheduled");

    const subRow = await pool.query<{ plan_name: string }>(
      `SELECT p.name AS plan_name
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = $1;`,
      [tenantSecurityId],
    );
    expect(subRow.rows[0]?.plan_name).toBe("Free");
  });
});

describe("Webhook background worker retries, alerts, recovery, and concurrency", () => {
  it("schedules a retry on temporary worker failure and succeeds on the next attempt", async () => {
    const eventId = `evt_temp_retry_${runId}`;
    const subId = `sub_temp_retry_${runId}`;
    const customerId = customerIdByTenant.get(tenantRetryId)!;

    const signed = signPayload(
      buildCheckoutCompletedEventPayload({
        eventId,
        sessionId: `cs_temp_retry_${runId}`,
        customerId,
        subscriptionId: subId,
        tenantId: tenantRetryId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signed.signature)
      .send(signed.rawBody)
      .expect(200);

    vi.spyOn(stripe.subscriptions, "retrieve").mockRejectedValueOnce(
      new Stripe.errors.StripeConnectionError({
        message: "sk_test_secret_should_never_be_stored",
      }),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const firstAttempt = await processNextEvent();
    expect(firstAttempt).toMatchObject({
      stripeEventId: eventId,
      attempts: 1,
      status: "retry_scheduled",
    });

    const afterFailure = await pool.query<{
      status: string;
      attempts: number;
      error_message: string | null;
      next_attempt_at: Date | null;
      last_attempt_at: Date | null;
    }>(
      `SELECT status, attempts, error_message, next_attempt_at, last_attempt_at
       FROM webhook_events
       WHERE stripe_event_id = $1;`,
      [eventId],
    );
    expect(afterFailure.rows[0]?.status).toBe("failed");
    expect(afterFailure.rows[0]?.attempts).toBe(1);
    expect(afterFailure.rows[0]?.next_attempt_at).not.toBeNull();
    expect(afterFailure.rows[0]?.last_attempt_at).not.toBeNull();
    // Ensure sanitized error message never leaks secret details.
    expect(afterFailure.rows[0]?.error_message).not.toContain("sk_test_");

    // Before next_attempt_at arrives, worker must NOT reclaim the event.
    const prematureClaim = await processNextEvent();
    expect(prematureClaim).toBeNull();

    // Advance next_attempt_at to due and mock Stripe recovery.
    await pool.query(
      "UPDATE webhook_events SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE stripe_event_id = $1;",
      [eventId],
    );

    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: subId,
        customer: customerId,
        status: "active",
        tenantId: tenantRetryId,
      }) as never,
    );

    const secondAttempt = await processNextEvent();
    expect(secondAttempt).toMatchObject({
      stripeEventId: eventId,
      attempts: 2,
      status: "processed",
    });
  });

  it("marks event permanently failed and emits structured alert on the third failed attempt", async () => {
    const eventId = `evt_exhausted_${runId}`;
    const subId = `sub_exhausted_${runId}`;
    const customerId = customerIdByTenant.get(tenantExhaustedId)!;

    const signed = signPayload(
      buildCheckoutCompletedEventPayload({
        eventId,
        sessionId: `cs_exhausted_${runId}`,
        customerId,
        subscriptionId: subId,
        tenantId: tenantExhaustedId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signed.signature)
      .send(signed.rawBody)
      .expect(200);

    vi.spyOn(stripe.subscriptions, "retrieve").mockRejectedValue(
      new Stripe.errors.StripeAPIError({
        message: "Simulated persistent Stripe failure",
      }),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // Attempt 1 -> retry scheduled (10s delay).
    const attempt1 = await processNextEvent();
    expect(attempt1).toMatchObject({ attempts: 1, status: "retry_scheduled" });
    expect(errorSpy).not.toHaveBeenCalled();

    // Make attempt 2 due immediately.
    await pool.query(
      "UPDATE webhook_events SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE stripe_event_id = $1;",
      [eventId],
    );

    // Attempt 2 -> retry scheduled (30s delay).
    const attempt2 = await processNextEvent();
    expect(attempt2).toMatchObject({ attempts: 2, status: "retry_scheduled" });
    expect(errorSpy).not.toHaveBeenCalled();

    // Make attempt 3 due immediately.
    await pool.query(
      "UPDATE webhook_events SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE stripe_event_id = $1;",
      [eventId],
    );

    // Attempt 3 -> permanently failed + alert emitted.
    const attempt3 = await processNextEvent();
    expect(attempt3).toMatchObject({
      stripeEventId: eventId,
      attempts: 3,
      status: "failed",
      alerted: true,
    });

    expect(errorSpy).toHaveBeenCalledWith(
      `[WEBHOOK_ALERT] Processing exhausted\nevent=${eventId} attempts=3`,
    );

    const finalRow = await pool.query<{
      status: string;
      attempts: number;
      next_attempt_at: Date | null;
      error_message: string | null;
    }>(
      `SELECT status, attempts, next_attempt_at, error_message
       FROM webhook_events
       WHERE stripe_event_id = $1;`,
      [eventId],
    );
    expect(finalRow.rows[0]).toMatchObject({
      status: "failed",
      attempts: 3,
      next_attempt_at: null,
    });
    expect(finalRow.rows[0]?.error_message).toBeTruthy();

    // No 4th attempt is ever claimed.
    expect(await processNextEvent()).toBeNull();
  });

  it("recovers abandoned processing attempts after timeout and alerts if final attempt timed out", async () => {
    const recoverableEventId = `evt_abandoned_rec_${runId}`;
    const exhaustedAbandonedEventId = `evt_abandoned_max_${runId}`;
    const subId = `sub_abandoned_${runId}`;
    const customerId = customerIdByTenant.get(tenantAbandonedId)!;

    const signed = signPayload(
      buildCheckoutCompletedEventPayload({
        eventId: recoverableEventId,
        sessionId: `cs_abandoned_${runId}`,
        customerId,
        subscriptionId: subId,
        tenantId: tenantAbandonedId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signed.signature)
      .send(signed.rawBody)
      .expect(200);

    // Simulate a crashed worker that claimed attempt 1 over 6 minutes ago.
    await pool.query(
      `UPDATE webhook_events
       SET status = 'processing',
           attempts = 1,
           last_attempt_at = clock_timestamp() - interval '6 minutes',
           next_attempt_at = NULL
       WHERE stripe_event_id = $1;`,
      [recoverableEventId],
    );

    // Also simulate a crashed worker on its 3rd and final attempt over 6 minutes ago.
    await pool.query(
      `INSERT INTO webhook_events (
          stripe_event_id,
          type,
          status,
          payload,
          attempts,
          last_attempt_at
       )
       VALUES ($1, 'customer.subscription.updated', 'processing', '{}'::jsonb, 3, clock_timestamp() - interval '6 minutes');`,
      [exhaustedAbandonedEventId],
    );

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const recovered = await recoverAndAlertAbandonedEvents();

    expect(recovered).toHaveLength(2);
    expect(errorSpy).toHaveBeenCalledWith(
      `[WEBHOOK_ALERT] Processing exhausted\nevent=${exhaustedAbandonedEventId} attempts=3`,
    );

    // The recovered attempt-1 event is now immediately claimable and processes to completion.
    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: subId,
        customer: customerId,
        status: "active",
        tenantId: tenantAbandonedId,
      }) as never,
    );

    const processed = await processNextEvent();
    expect(processed).toMatchObject({
      stripeEventId: recoverableEventId,
      attempts: 2,
      status: "processed",
    });

    // The exhausted abandoned event remains permanently failed with no further retries.
    const exhaustedRow = await pool.query<{
      status: string;
      attempts: number;
      next_attempt_at: Date | null;
    }>(
      "SELECT status, attempts, next_attempt_at FROM webhook_events WHERE stripe_event_id = $1;",
      [exhaustedAbandonedEventId],
    );
    expect(exhaustedRow.rows[0]).toEqual({
      status: "failed",
      attempts: 3,
      next_attempt_at: null,
    });
  });

  it("allows only one of two concurrent workers to claim the same pending event", async () => {
    const eventId = `evt_concurrent_claim_${runId}`;
    const customerId = customerIdByTenant.get(tenantConcurrentClaimId)!;

    const signed = signPayload(
      buildCheckoutCompletedEventPayload({
        eventId,
        sessionId: `cs_concurrent_claim_${runId}`,
        customerId,
        subscriptionId: `sub_concurrent_claim_${runId}`,
        tenantId: tenantConcurrentClaimId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signed.signature)
      .send(signed.rawBody)
      .expect(200);

    const [claimA, claimB] = await Promise.all([
      webhookRepository.claimNextWebhookEvent(pool),
      webhookRepository.claimNextWebhookEvent(pool),
    ]);

    const successfulClaims = [claimA, claimB].filter(
      (claim) => claim !== null,
    );
    expect(successfulClaims).toHaveLength(1);
    expect(successfulClaims[0]?.stripeEventId).toBe(eventId);
    expect(successfulClaims[0]?.attempts).toBe(1);
    expect(successfulClaims[0]?.status).toBe("processing");
  });

  it("prevents a stale worker from applying subscription changes after another worker reclaims the event", async () => {
    const eventId = `evt_stale_worker_${runId}`;
    const subId = `sub_stale_worker_${runId}`;
    const customerId = customerIdByTenant.get(tenantStaleWorkerId)!;

    const signed = signPayload(
      buildCheckoutCompletedEventPayload({
        eventId,
        sessionId: `cs_stale_worker_${runId}`,
        customerId,
        subscriptionId: subId,
        tenantId: tenantStaleWorkerId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signed.signature)
      .send(signed.rawBody)
      .expect(200);

    // Worker 1 claims attempt 1.
    const worker1Claim = await webhookRepository.claimNextWebhookEvent(pool);
    expect(worker1Claim?.attempts).toBe(1);

    // Simulate Worker 1 stalling while another worker recovers and reclaims attempt 2.
    await pool.query(
      `UPDATE webhook_events
       SET status = 'processing',
           attempts = 2,
           last_attempt_at = clock_timestamp()
       WHERE id = $1;`,
      [worker1Claim!.id],
    );

    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: subId,
        customer: customerId,
        status: "active",
        tenantId: tenantStaleWorkerId,
      }) as never,
    );

    // Stale Worker 1 attempts to process with its old attempts=1 generation token.
    const staleResult = await processClaimedWebhookEvent(worker1Claim!);
    expect(staleResult.status).toBe("stale_claim");

    // Neither subscriptions nor webhook_events should have been overwritten by Worker 1.
    const subRow = await pool.query<{ plan_name: string }>(
      `SELECT p.name AS plan_name
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = $1;`,
      [tenantStaleWorkerId],
    );
    expect(subRow.rows[0]?.plan_name).toBe("Free");

    const webhookRow = await pool.query<{ status: string; attempts: number }>(
      "SELECT status, attempts FROM webhook_events WHERE id = $1;",
      [worker1Claim!.id],
    );
    expect(webhookRow.rows[0]).toEqual({
      status: "processing",
      attempts: 2,
    });
  });
});

describe("Webhook optimistic concurrency control and unsupported subscription states", () => {
  it("keeps tenant Free when a delayed active update finishes after a concurrent cancellation", async () => {
    const subId = `sub_delayed_cancel_${runId}`;
    const customerId = customerIdByTenant.get(tenantDelayedCancelId)!;
    const activeEventId = `evt_delayed_active_${runId}`;
    const cancelEventId = `evt_concurrent_cancel_${runId}`;

    const activeSigned = signPayload(
      buildSubscriptionEventPayload({
        eventId: activeEventId,
        type: "customer.subscription.updated",
        subscriptionId: subId,
        customerId,
        status: "active",
        tenantId: tenantDelayedCancelId,
      }),
    );
    const cancelSigned = signPayload(
      buildSubscriptionEventPayload({
        eventId: cancelEventId,
        type: "customer.subscription.deleted",
        subscriptionId: subId,
        customerId,
        status: "canceled",
        tenantId: tenantDelayedCancelId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", activeSigned.signature)
      .send(activeSigned.rawBody)
      .expect(200);
    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", cancelSigned.signature)
      .send(cancelSigned.rawBody)
      .expect(200);

    const claimA = await webhookRepository.claimNextWebhookEvent(pool);
    const claimB = await webhookRepository.claimNextWebhookEvent(pool);
    expect(claimA?.stripeEventId).toBe(activeEventId);
    expect(claimB?.stripeEventId).toBe(cancelEventId);

    const workerARetrieveStarted = createDeferred<void>();
    const workerAStaleActive = createDeferred<Stripe.Subscription>();
    let retrieveCount = 0;

    const retrieveSpy = vi
      .spyOn(stripe.subscriptions, "retrieve")
      .mockImplementation(async () => {
        retrieveCount += 1;
        if (retrieveCount === 1) {
          // Worker A captured sync_version=0 before this Stripe fetch started.
          workerARetrieveStarted.resolve();
          return workerAStaleActive.promise as never;
        }
        // Both Worker B's retrieval and Worker A's fresh retry see canceled.
        return buildAuthoritativeStripeSubscription({
          id: subId,
          customer: customerId,
          status: "canceled",
          tenantId: tenantDelayedCancelId,
        }) as never;
      });

    const workerAPromise = processClaimedWebhookEvent(claimA!);
    await workerARetrieveStarted.promise;

    const workerBResult = await processClaimedWebhookEvent(claimB!);
    expect(workerBResult.status).toBe("processed");

    // Verify cancellation committed and incremented sync_version to 1.
    const afterCancel = await pool.query<{
      plan_name: string;
      status: string;
      stripe_sub_id: string | null;
      sync_version: string;
    }>(
      `SELECT p.name AS plan_name, s.status, s.stripe_sub_id, s.sync_version
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = $1;`,
      [tenantDelayedCancelId],
    );
    expect(afterCancel.rows[0]).toEqual({
      plan_name: "Free",
      status: "active",
      stripe_sub_id: null,
      sync_version: "1",
    });

    // Release Worker A's stale 'active' Stripe response.
    workerAStaleActive.resolve(
      buildAuthoritativeStripeSubscription({
        id: subId,
        customer: customerId,
        status: "active",
        tenantId: tenantDelayedCancelId,
      }),
    );

    const workerAResult = await workerAPromise;
    expect(workerAResult.status).toBe("processed");
    expect(retrieveSpy).toHaveBeenCalledTimes(3);

    // Tenant must remain Free (never re-upgraded by stale active snapshot).
    const afterDelayedActive = await pool.query<{
      plan_name: string;
      status: string;
      stripe_sub_id: string | null;
      sync_version: string;
    }>(
      `SELECT p.name AS plan_name, s.status, s.stripe_sub_id, s.sync_version
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = $1;`,
      [tenantDelayedCancelId],
    );
    expect(afterDelayedActive.rows[0]).toEqual({
      plan_name: "Free",
      status: "active",
      stripe_sub_id: null,
      sync_version: "2",
    });
  });

  it("keeps subscription past_due when a delayed active update finishes after past_due until fresh reconciliation confirms recovery", async () => {
    const subId = `sub_delayed_pastdue_${runId}`;
    const customerId = customerIdByTenant.get(tenantDelayedPastDueId)!;
    const staleActiveEventId = `evt_delayed_active_pd_${runId}`;
    const pastDueEventId = `evt_concurrent_pastdue_${runId}`;
    const recoveryEventId = `evt_fresh_recovery_pd_${runId}`;

    const staleActiveSigned = signPayload(
      buildSubscriptionEventPayload({
        eventId: staleActiveEventId,
        type: "customer.subscription.updated",
        subscriptionId: subId,
        customerId,
        status: "active",
        tenantId: tenantDelayedPastDueId,
      }),
    );
    const pastDueSigned = signPayload(
      buildSubscriptionEventPayload({
        eventId: pastDueEventId,
        type: "customer.subscription.updated",
        subscriptionId: subId,
        customerId,
        status: "past_due",
        tenantId: tenantDelayedPastDueId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", staleActiveSigned.signature)
      .send(staleActiveSigned.rawBody)
      .expect(200);
    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", pastDueSigned.signature)
      .send(pastDueSigned.rawBody)
      .expect(200);

    const claimA = await webhookRepository.claimNextWebhookEvent(pool);
    const claimB = await webhookRepository.claimNextWebhookEvent(pool);
    expect(claimA?.stripeEventId).toBe(staleActiveEventId);
    expect(claimB?.stripeEventId).toBe(pastDueEventId);

    const workerARetrieveStarted = createDeferred<void>();
    const workerAStaleActive = createDeferred<Stripe.Subscription>();
    let retrieveCount = 0;

    const retrieveSpy = vi
      .spyOn(stripe.subscriptions, "retrieve")
      .mockImplementation(async () => {
        retrieveCount += 1;
        if (retrieveCount === 1) {
          workerARetrieveStarted.resolve();
          return workerAStaleActive.promise as never;
        }
        if (retrieveCount === 2 || retrieveCount === 3) {
          return buildAuthoritativeStripeSubscription({
            id: subId,
            customer: customerId,
            status: "past_due",
            tenantId: tenantDelayedPastDueId,
          }) as never;
        }
        return buildAuthoritativeStripeSubscription({
          id: subId,
          customer: customerId,
          status: "active",
          tenantId: tenantDelayedPastDueId,
        }) as never;
      });

    const workerAPromise = processClaimedWebhookEvent(claimA!);
    await workerARetrieveStarted.promise;

    const workerBResult = await processClaimedWebhookEvent(claimB!);
    expect(workerBResult.status).toBe("processed");

    workerAStaleActive.resolve(
      buildAuthoritativeStripeSubscription({
        id: subId,
        customer: customerId,
        status: "active",
        tenantId: tenantDelayedPastDueId,
      }),
    );

    const workerAResult = await workerAPromise;
    expect(workerAResult.status).toBe("processed");
    expect(retrieveSpy).toHaveBeenCalledTimes(3);

    // Subscription must remain past_due and block POST /generate with 402.
    const blockedGen = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer wh-delayed-pastdue-owner")
      .set("Idempotency-Key", `gen-delayed-pd-blocked-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(blockedGen.status).toBe(402);
    expect(blockedGen.body.error.code).toBe("PAYMENT_REQUIRED");
    expect(blockedGen.body.error.details).toEqual({
      subscriptionStatus: "past_due",
    });

    // Fresh recovery event confirms active status on Stripe and restores access.
    const recoverySigned = signPayload(
      buildSubscriptionEventPayload({
        eventId: recoveryEventId,
        type: "customer.subscription.updated",
        subscriptionId: subId,
        customerId,
        status: "active",
        tenantId: tenantDelayedPastDueId,
      }),
    );
    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", recoverySigned.signature)
      .send(recoverySigned.rawBody)
      .expect(200);

    const recoveryResult = await processNextEvent();
    expect(recoveryResult?.status).toBe("processed");
    expect(retrieveSpy).toHaveBeenCalledTimes(4);

    const recoveredGen = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer wh-delayed-pastdue-owner")
      .set("Idempotency-Key", `gen-delayed-pd-recovered-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(recoveredGen.status).toBe(200);
  });

  it("keeps tenant Free when a delayed Checkout activation finishes after cancellation even when the cancellation leaves Free unchanged", async () => {
    const sessionId = `cs_delayed_checkout_${runId}`;
    const subId = `sub_delayed_checkout_${runId}`;
    const customerId = customerIdByTenant.get(tenantDelayedCheckoutCancelId)!;

    const reservationInsert = await pool.query<{ id: string }>(
      `INSERT INTO checkout_sessions (
          tenant_id,
          idempotency_key,
          plan_id,
          stripe_session_id,
          checkout_url,
          status,
          expires_at
       )
       VALUES ($1, $2, $3, $4, $5, 'awaiting_activation', now() + interval '30 minutes')
       RETURNING id;`,
      [
        tenantDelayedCheckoutCancelId,
        `delayed-checkout-key-${runId}`,
        proPlanId,
        sessionId,
        `https://checkout.stripe.com/c/pay/${sessionId}`,
      ],
    );
    const checkoutId = reservationInsert.rows[0]!.id;

    const checkoutEventId = `evt_delayed_checkout_act_${runId}`;
    const cancelEventId = `evt_delayed_checkout_del_${runId}`;

    const checkoutSigned = signPayload(
      buildCheckoutCompletedEventPayload({
        eventId: checkoutEventId,
        sessionId,
        customerId,
        subscriptionId: subId,
        tenantId: tenantDelayedCheckoutCancelId,
        checkoutId,
      }),
    );
    const cancelSigned = signPayload(
      buildSubscriptionEventPayload({
        eventId: cancelEventId,
        type: "customer.subscription.deleted",
        subscriptionId: subId,
        customerId,
        status: "canceled",
        tenantId: tenantDelayedCheckoutCancelId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", checkoutSigned.signature)
      .send(checkoutSigned.rawBody)
      .expect(200);
    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", cancelSigned.signature)
      .send(cancelSigned.rawBody)
      .expect(200);

    const claimCheckout = await webhookRepository.claimNextWebhookEvent(pool);
    const claimCancel = await webhookRepository.claimNextWebhookEvent(pool);
    expect(claimCheckout?.stripeEventId).toBe(checkoutEventId);
    expect(claimCancel?.stripeEventId).toBe(cancelEventId);

    const checkoutRetrieveStarted = createDeferred<void>();
    const checkoutStaleActive = createDeferred<Stripe.Subscription>();
    let retrieveCount = 0;

    const retrieveSpy = vi
      .spyOn(stripe.subscriptions, "retrieve")
      .mockImplementation(async () => {
        retrieveCount += 1;
        if (retrieveCount === 1) {
          checkoutRetrieveStarted.resolve();
          return checkoutStaleActive.promise as never;
        }
        return buildAuthoritativeStripeSubscription({
          id: subId,
          customer: customerId,
          status: "canceled",
          tenantId: tenantDelayedCheckoutCancelId,
        }) as never;
      });

    const checkoutPromise = processClaimedWebhookEvent(claimCheckout!);
    await checkoutRetrieveStarted.promise;

    // Cancellation processes while tenant is still Free; sync_version must still increment to 1.
    const cancelResult = await processClaimedWebhookEvent(claimCancel!);
    expect(cancelResult.status).toBe("processed");

    const afterCancel = await pool.query<{
      plan_name: string;
      status: string;
      stripe_sub_id: string | null;
      sync_version: string;
    }>(
      `SELECT p.name AS plan_name, s.status, s.stripe_sub_id, s.sync_version
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = $1;`,
      [tenantDelayedCheckoutCancelId],
    );
    expect(afterCancel.rows[0]).toEqual({
      plan_name: "Free",
      status: "active",
      stripe_sub_id: null,
      sync_version: "1",
    });

    // Release delayed Checkout 'active' response; optimistic check forces fresh Stripe fetch.
    checkoutStaleActive.resolve(
      buildAuthoritativeStripeSubscription({
        id: subId,
        customer: customerId,
        status: "active",
        tenantId: tenantDelayedCheckoutCancelId,
      }),
    );

    const checkoutResult = await checkoutPromise;
    expect(checkoutResult.status).toBe("processed");
    expect(retrieveSpy).toHaveBeenCalledTimes(3);

    const usageAfter = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer wh-delayed-checkout-owner");
    expect(usageAfter.status).toBe(200);
    expect(usageAfter.body.data.plan).toBe("Free");
    expect(usageAfter.body.data.subscriptionStatus).toBe("active");
    expect(usageAfter.body.data.usage.apiCalls.limit).toBe(1000);

    const checkoutRow = await pool.query<{ status: string }>(
      "SELECT status FROM checkout_sessions WHERE id = $1;",
      [checkoutId],
    );
    expect(checkoutRow.rows[0]?.status).toBe("completed");
  });

  it("processes concurrent subscription updates for different tenants independently without conflict", async () => {
    const subAId = `sub_parallel_a_${runId}`;
    const subBId = `sub_parallel_b_${runId}`;
    const customerAId = customerIdByTenant.get(tenantParallelAId)!;
    const customerBId = customerIdByTenant.get(tenantParallelBId)!;
    const eventAId = `evt_parallel_a_${runId}`;
    const eventBId = `evt_parallel_b_${runId}`;

    const signedA = signPayload(
      buildCheckoutCompletedEventPayload({
        eventId: eventAId,
        sessionId: `cs_parallel_a_${runId}`,
        customerId: customerAId,
        subscriptionId: subAId,
        tenantId: tenantParallelAId,
      }),
    );
    const signedB = signPayload(
      buildSubscriptionEventPayload({
        eventId: eventBId,
        type: "customer.subscription.updated",
        subscriptionId: subBId,
        customerId: customerBId,
        status: "active",
        tenantId: tenantParallelBId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signedA.signature)
      .send(signedA.rawBody)
      .expect(200);
    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signedB.signature)
      .send(signedB.rawBody)
      .expect(200);

    const claimA = await webhookRepository.claimNextWebhookEvent(pool);
    const claimB = await webhookRepository.claimNextWebhookEvent(pool);
    expect(claimA?.stripeEventId).toBe(eventAId);
    expect(claimB?.stripeEventId).toBe(eventBId);

    const tenantARetrieveStarted = createDeferred<void>();
    const tenantARetrieveDeferred = createDeferred<Stripe.Subscription>();

    const retrieveSpy = vi
      .spyOn(stripe.subscriptions, "retrieve")
      .mockImplementation(async (requestedSubId) => {
        if (requestedSubId === subAId) {
          tenantARetrieveStarted.resolve();
          return tenantARetrieveDeferred.promise as never;
        }
        return buildAuthoritativeStripeSubscription({
          id: subBId,
          customer: customerBId,
          status: "active",
          tenantId: tenantParallelBId,
        }) as never;
      });

    const workerAPromise = processClaimedWebhookEvent(claimA!);
    await tenantARetrieveStarted.promise;

    // Tenant B commits completely while Tenant A's Stripe retrieval is still in flight.
    const workerBResult = await processClaimedWebhookEvent(claimB!);
    expect(workerBResult.status).toBe("processed");

    tenantARetrieveDeferred.resolve(
      buildAuthoritativeStripeSubscription({
        id: subAId,
        customer: customerAId,
        status: "active",
        tenantId: tenantParallelAId,
      }),
    );

    const workerAResult = await workerAPromise;
    expect(workerAResult.status).toBe("processed");

    // Strictly one Stripe retrieval per tenant (no cross-tenant retries).
    expect(retrieveSpy).toHaveBeenCalledTimes(2);

    const rows = await pool.query<{
      tenant_id: string;
      plan_name: string;
      status: string;
      stripe_sub_id: string | null;
      sync_version: string;
    }>(
      `SELECT s.tenant_id, p.name AS plan_name, s.status, s.stripe_sub_id, s.sync_version
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = ANY($1::uuid[]);`,
      [[tenantParallelAId, tenantParallelBId]],
    );

    const rowA = rows.rows.find((row) => row.tenant_id === tenantParallelAId);
    const rowB = rows.rows.find((row) => row.tenant_id === tenantParallelBId);
    expect(rowA).toEqual({
      tenant_id: tenantParallelAId,
      plan_name: "Pro",
      status: "active",
      stripe_sub_id: subAId,
      sync_version: "1",
    });
    expect(rowB).toEqual({
      tenant_id: tenantParallelBId,
      plan_name: "Pro",
      status: "active",
      stripe_sub_id: subBId,
      sync_version: "1",
    });
  });

  it("blocks paid access when the currently linked Pro subscription becomes paused while still protecting unrelated newer subscriptions", async () => {
    const linkedSubId = `sub_paused_pro_${runId}`;
    const linkedCustomerId = customerIdByTenant.get(tenantPausedProId)!;
    const pausedEventId = `evt_paused_linked_${runId}`;

    const pausedSigned = signPayload(
      buildSubscriptionEventPayload({
        eventId: pausedEventId,
        type: "customer.subscription.updated",
        subscriptionId: linkedSubId,
        customerId: linkedCustomerId,
        status: "paused",
        tenantId: tenantPausedProId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", pausedSigned.signature)
      .send(pausedSigned.rawBody)
      .expect(200);

    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: linkedSubId,
        customer: linkedCustomerId,
        status: "paused",
        tenantId: tenantPausedProId,
      }) as never,
    );

    const pausedResult = await processNextEvent();
    expect(pausedResult?.status).toBe("processed");

    // Linked Pro subscription must transition to unpaid so paid access is blocked.
    const blockedGen = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer wh-paused-pro-owner")
      .set("Idempotency-Key", `gen-paused-blocked-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(blockedGen.status).toBe(402);
    expect(blockedGen.body.error.code).toBe("PAYMENT_REQUIRED");
    expect(blockedGen.body.error.details).toEqual({
      subscriptionStatus: "unpaid",
    });

    const usageWhilePaused = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer wh-paused-pro-owner");
    expect(usageWhilePaused.status).toBe(200);
    expect(usageWhilePaused.body.data.plan).toBe("Pro");
    expect(usageWhilePaused.body.data.subscriptionStatus).toBe("unpaid");

    // Duplicate Checkout creation remains blocked while the linked Pro sub is paused/unpaid.
    const blockedCheckout = await request(app)
      .post("/checkout")
      .set("Authorization", "Bearer wh-paused-pro-owner")
      .set("Idempotency-Key", `checkout-while-paused-${runId}`)
      .send({ plan: "Pro" });
    expect(blockedCheckout.status).toBe(409);
    expect(blockedCheckout.body.error.code).toBe("ALREADY_SUBSCRIBED");

    // Meanwhile, an unrelated older subscription becoming paused must NOT block a newer active Pro subscription.
    const olderPausedSubId = `sub_paused_older_${runId}`;
    const unrelatedCustomerId = customerIdByTenant.get(tenantPausedUnrelatedId)!;
    const unrelatedPausedEventId = `evt_paused_unrelated_${runId}`;

    const unrelatedSigned = signPayload(
      buildSubscriptionEventPayload({
        eventId: unrelatedPausedEventId,
        type: "customer.subscription.updated",
        subscriptionId: olderPausedSubId,
        customerId: unrelatedCustomerId,
        status: "paused",
        tenantId: tenantPausedUnrelatedId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", unrelatedSigned.signature)
      .send(unrelatedSigned.rawBody)
      .expect(200);

    vi.spyOn(stripe.subscriptions, "retrieve").mockResolvedValueOnce(
      buildAuthoritativeStripeSubscription({
        id: olderPausedSubId,
        customer: unrelatedCustomerId,
        status: "paused",
        tenantId: tenantPausedUnrelatedId,
      }) as never,
    );

    const unrelatedResult = await processNextEvent();
    expect(unrelatedResult?.status).toBe("processed");

    const allowedGen = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer wh-paused-unrelated-owner")
      .set("Idempotency-Key", `gen-paused-unrelated-${runId}`)
      .send({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      });
    expect(allowedGen.status).toBe(200);
  });

  it("performs a fresh Stripe retrieval when sync_version changes during retrieval before applying changes", async () => {
    const subId = `sub_sync_ver_${runId}`;
    const customerId = customerIdByTenant.get(tenantSyncVersionChangeId)!;
    const eventId = `evt_sync_ver_change_${runId}`;

    const signed = signPayload(
      buildSubscriptionEventPayload({
        eventId,
        type: "customer.subscription.updated",
        subscriptionId: subId,
        customerId,
        status: "active",
        tenantId: tenantSyncVersionChangeId,
      }),
    );

    await request(app)
      .post("/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", signed.signature)
      .send(signed.rawBody)
      .expect(200);

    let retrieveCalls = 0;
    const retrieveSpy = vi
      .spyOn(stripe.subscriptions, "retrieve")
      .mockImplementation(async () => {
        retrieveCalls += 1;
        if (retrieveCalls === 1) {
          // Simulate another reconciliation advancing sync_version while Stripe retrieval is in flight.
          await pool.query(
            "UPDATE subscriptions SET sync_version = sync_version + 1 WHERE tenant_id = $1;",
            [tenantSyncVersionChangeId],
          );
          // Return stale 'active' state on first call.
          return buildAuthoritativeStripeSubscription({
            id: subId,
            customer: customerId,
            status: "active",
            tenantId: tenantSyncVersionChangeId,
          }) as never;
        }
        // Fresh second retrieval returns the authoritative 'past_due' state.
        return buildAuthoritativeStripeSubscription({
          id: subId,
          customer: customerId,
          status: "past_due",
          tenantId: tenantSyncVersionChangeId,
        }) as never;
      });

    const result = await processNextEvent();
    expect(result).toMatchObject({
      stripeEventId: eventId,
      attempts: 1,
      status: "processed",
    });

    // Must have retrieved freshly from Stripe a second time after detecting sync_version mismatch.
    expect(retrieveSpy).toHaveBeenCalledTimes(2);

    const subRow = await pool.query<{
      plan_name: string;
      status: string;
      stripe_sub_id: string | null;
      sync_version: string;
    }>(
      `SELECT p.name AS plan_name, s.status, s.stripe_sub_id, s.sync_version
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = $1;`,
      [tenantSyncVersionChangeId],
    );
    expect(subRow.rows[0]).toEqual({
      plan_name: "Pro",
      status: "past_due",
      stripe_sub_id: subId,
      sync_version: "2",
    });
  });
});
