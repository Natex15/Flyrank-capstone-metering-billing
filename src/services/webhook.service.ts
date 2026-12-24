import Stripe from "stripe";
import { pool } from "../config/database.js";
import { stripe } from "../config/stripe.js";
import {
  findCheckoutById,
  findCheckoutByStripeSessionId,
  findTenantById,
  markCheckoutActivationFailed,
  markCheckoutCompleted,
  saveStripeCustomerId,
  type CheckoutSessionRecord,
  type CheckoutTenant,
} from "../repositories/checkout.repository.js";
import {
  downgradeSubscriptionToFree,
  findPlanByName,
  findSubscriptionDetailsByTenantId,
  findTenantByStripeCustomerId,
  findTenantIdByStripeSubscriptionId,
  incrementSubscriptionSyncVersion,
  restrictLinkedSubscriptionToUnpaid,
  updateSubscriptionToPro,
} from "../repositories/subscription.repository.js";
import {
  markWebhookProcessed,
  verifyWebhookEventClaim,
  type SanitizedCheckoutWebhookData,
  type SanitizedSubscriptionWebhookData,
  type WebhookEventRecord,
} from "../repositories/webhook.repository.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_SYNC_VERSION_RETRIES = 5;

const SUPPORTED_PAID_STRIPE_STATUSES = new Set<string>([
  "active",
  "past_due",
  "unpaid",
]);

function isSupportedPaidStripeStatus(
  status: string,
): status is "active" | "past_due" | "unpaid" {
  return SUPPORTED_PAID_STRIPE_STATUSES.has(status);
}

function isUnsupportedStripeSubscriptionStatus(status: string): boolean {
  return !isSupportedPaidStripeStatus(status) && status !== "canceled";
}

class SubscriptionSyncConflictError extends Error {
  constructor() {
    super(
      "Subscription synchronization version changed during reconciliation.",
    );
    this.name = "SubscriptionSyncConflictError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class StaleWebhookClaimError extends Error {
  constructor() {
    super("Webhook processing claim is no longer owned by this worker.");
    this.name = "StaleWebhookClaimError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class WebhookProcessingError extends Error {
  constructor(safeMessage: string) {
    super(safeMessage);
    this.name = "WebhookProcessingError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function sanitizeWebhookErrorMessage(error: unknown): string {
  if (error instanceof WebhookProcessingError) {
    return error.message.slice(0, 256);
  }

  if (error instanceof Stripe.errors.StripeError) {
    return "Stripe API request failed during webhook reconciliation.";
  }

  if (typeof error === "object" && error !== null) {
    const candidate = error as { type?: unknown; code?: unknown };
    if (
      typeof candidate.type === "string" &&
      candidate.type.startsWith("Stripe")
    ) {
      return "Stripe API request failed during webhook reconciliation.";
    }
    if (typeof candidate.code === "string") {
      return "Database operation failed during webhook reconciliation.";
    }
  }

  return "Unexpected error during webhook processing.";
}

function asUuid(value: string | null | undefined): string | null {
  return typeof value === "string" && UUID_PATTERN.test(value) ? value : null;
}

function extractStripeId(value: unknown): string | null {
  if (typeof value === "string" && value.trim().length > 0) {
    return value;
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof (value as { id: unknown }).id === "string" &&
    (value as { id: string }).id.trim().length > 0
  ) {
    return (value as { id: string }).id;
  }
  return null;
}

function toUnixDate(value: unknown): Date | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return new Date(value * 1000);
}

function findRecognizedProItem(
  subscription: Stripe.Subscription,
  expectedProPriceId: string,
): Stripe.SubscriptionItem | null {
  const items = subscription.items?.data;
  if (!Array.isArray(items) || items.length === 0) {
    return null;
  }

  const allMatchPro = items.every(
    (item) => item?.price?.id === expectedProPriceId,
  );
  if (!allMatchPro) {
    return null;
  }

  return items[0] ?? null;
}

function extractSubscriptionPeriod(
  subscription: Stripe.Subscription,
  matchingItem?: Stripe.SubscriptionItem | null,
): { currentPeriodStart: Date; currentPeriodEnd: Date } | null {
  const legacy = subscription as unknown as {
    current_period_start?: unknown;
    current_period_end?: unknown;
  };

  const start =
    toUnixDate(matchingItem?.current_period_start) ??
    toUnixDate(legacy.current_period_start);
  const end =
    toUnixDate(matchingItem?.current_period_end) ??
    toUnixDate(legacy.current_period_end);

  if (!start || !end || start.getTime() >= end.getTime()) {
    return null;
  }

  return {
    currentPeriodStart: start,
    currentPeriodEnd: end,
  };
}

async function markEventProcessedWithoutTenantChange(
  event: WebhookEventRecord,
  tenantId?: string | null,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    if (tenantId) {
      await findTenantById(client, tenantId, { forUpdate: true });
    }

    const ownsClaim = await verifyWebhookEventClaim(
      client,
      event.id,
      event.attempts,
    );
    if (!ownsClaim) {
      throw new StaleWebhookClaimError();
    }

    const marked = await markWebhookProcessed(client, {
      id: event.id,
      attempts: event.attempts,
      tenantId: tenantId ?? null,
    });
    if (!marked) {
      throw new StaleWebhookClaimError();
    }

    await client.query("COMMIT");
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

async function tryResolveTenantBeforeStripeFetch(
  subscriptionId: string,
  payloadCustomerId: string | null,
  payloadTenantId: string | null,
): Promise<CheckoutTenant | null> {
  const tenantIdBySub = await findTenantIdByStripeSubscriptionId(
    pool,
    subscriptionId,
  );
  if (tenantIdBySub) {
    const bySub = await findTenantById(pool, tenantIdBySub);
    if (bySub) {
      return bySub;
    }
  }

  if (payloadCustomerId) {
    const byCustomer = await findTenantByStripeCustomerId(
      pool,
      payloadCustomerId,
    );
    if (byCustomer) {
      return byCustomer;
    }
  }

  const validMetadataTenantId = asUuid(payloadTenantId);
  if (validMetadataTenantId) {
    const byMetadata = await findTenantById(pool, validMetadataTenantId);
    if (byMetadata) {
      return byMetadata;
    }
  }

  return null;
}

async function validateTenantOwnershipForSubscription(
  tenant: CheckoutTenant,
  stripeSub: Stripe.Subscription,
  subCustomerId: string | null,
): Promise<void> {
  if (
    tenant.stripeCustomerId &&
    subCustomerId &&
    tenant.stripeCustomerId !== subCustomerId
  ) {
    throw new WebhookProcessingError(
      "Stripe customer does not match the expected tenant.",
    );
  }

  if (
    stripeSub.metadata?.tenantId &&
    stripeSub.metadata.tenantId !== tenant.id
  ) {
    throw new WebhookProcessingError(
      "Stripe subscription tenant metadata does not match the expected tenant.",
    );
  }

  if (!tenant.stripeCustomerId && subCustomerId) {
    const existingOwner = await findTenantByStripeCustomerId(
      pool,
      subCustomerId,
    );
    if (existingOwner && existingOwner.id !== tenant.id) {
      throw new WebhookProcessingError(
        "Stripe customer is already associated with another tenant.",
      );
    }
  }
}

async function resolveTenantForSubscription(
  stripeSub: Stripe.Subscription,
  subCustomerId: string | null,
  payloadTenantId: string | null,
): Promise<CheckoutTenant> {
  const tenant = await tryResolveTenantBeforeStripeFetch(
    stripeSub.id,
    subCustomerId,
    stripeSub.metadata?.tenantId ?? payloadTenantId,
  );

  if (!tenant) {
    throw new WebhookProcessingError(
      "Unable to resolve tenant for Stripe subscription.",
    );
  }

  await validateTenantOwnershipForSubscription(
    tenant,
    stripeSub,
    subCustomerId,
  );

  return tenant;
}

async function shouldSkipOverwriteDueToNewerSub(
  currentStripeSubId: string | null,
  stripeSub: Stripe.Subscription,
): Promise<boolean> {
  if (!currentStripeSubId || currentStripeSubId === stripeSub.id) {
    return false;
  }

  if (stripeSub.status !== "active") {
    return true;
  }

  const currentRemoteSub =
    await stripe.subscriptions.retrieve(currentStripeSubId);
  return (
    currentRemoteSub.status !== "canceled" &&
    currentRemoteSub.status !== "incomplete_expired" &&
    currentRemoteSub.created >= stripeSub.created
  );
}

async function handleCheckoutSessionCompleted(
  event: WebhookEventRecord,
): Promise<void> {
  const payloadData = event.payload?.data;
  if (!payloadData || payloadData.objectType !== "checkout.session") {
    throw new WebhookProcessingError(
      "Webhook payload is missing Checkout session details.",
    );
  }

  const checkoutData: SanitizedCheckoutWebhookData = payloadData;
  const sessionId = checkoutData.objectId;
  if (!sessionId) {
    throw new WebhookProcessingError(
      "Webhook payload is missing Checkout session identifier.",
    );
  }

  let mode = checkoutData.mode;
  let customerId = checkoutData.customerId;
  let subscriptionId = checkoutData.subscriptionId;
  let clientReferenceId = checkoutData.clientReferenceId;
  let checkoutIdFromMetadata = asUuid(checkoutData.metadata?.checkoutId);
  let tenantIdFromMetadata = asUuid(checkoutData.metadata?.tenantId);
  let paymentStatus = checkoutData.paymentStatus;
  let expiresAtSeconds = checkoutData.expiresAt;
  let sessionUrl: string | null = null;

  if (mode !== null && mode !== "subscription") {
    await markEventProcessedWithoutTenantChange(event);
    return;
  }

  // Fallback to Stripe Checkout retrieval only when verified event payload lacks
  // required reconciliation references.
  if (
    !customerId ||
    !subscriptionId ||
    (!clientReferenceId && !tenantIdFromMetadata && !checkoutIdFromMetadata)
  ) {
    const remoteSession = await stripe.checkout.sessions.retrieve(sessionId);
    if (remoteSession.livemode) {
      throw new WebhookProcessingError(
        "Live-mode Stripe Checkout session cannot be synchronized.",
      );
    }
    mode = remoteSession.mode ?? mode;
    customerId = extractStripeId(remoteSession.customer) ?? customerId;
    subscriptionId =
      extractStripeId(remoteSession.subscription) ?? subscriptionId;
    clientReferenceId = remoteSession.client_reference_id ?? clientReferenceId;
    checkoutIdFromMetadata =
      asUuid(remoteSession.metadata?.checkoutId) ?? checkoutIdFromMetadata;
    tenantIdFromMetadata =
      asUuid(remoteSession.metadata?.tenantId) ?? tenantIdFromMetadata;
    paymentStatus = remoteSession.payment_status ?? paymentStatus;
    expiresAtSeconds =
      typeof remoteSession.expires_at === "number"
        ? remoteSession.expires_at
        : expiresAtSeconds;
    sessionUrl = remoteSession.url ?? null;
  }

  if (mode !== null && mode !== "subscription") {
    await markEventProcessedWithoutTenantChange(event);
    return;
  }

  if (!subscriptionId) {
    throw new WebhookProcessingError(
      "Checkout session is missing a Stripe subscription reference.",
    );
  }

  // Locate local Checkout reservation and resolve the tenant BEFORE retrieving
  // the Stripe subscription state.
  let reservation: CheckoutSessionRecord | null =
    await findCheckoutByStripeSessionId(pool, sessionId);
  if (!reservation && checkoutIdFromMetadata) {
    const byId = await findCheckoutById(pool, checkoutIdFromMetadata);
    if (byId && (!byId.stripeSessionId || byId.stripeSessionId === sessionId)) {
      reservation = byId;
    }
  }

  const sessionTenantId = asUuid(clientReferenceId) ?? tenantIdFromMetadata;
  let resolvedTenant: CheckoutTenant | null = null;

  if (reservation) {
    if (sessionTenantId && sessionTenantId !== reservation.tenantId) {
      throw new WebhookProcessingError(
        "Checkout session tenant does not match the local reservation.",
      );
    }
    resolvedTenant = await findTenantById(pool, reservation.tenantId);
  } else if (sessionTenantId) {
    resolvedTenant = await findTenantById(pool, sessionTenantId);
  } else if (customerId) {
    resolvedTenant = await findTenantByStripeCustomerId(pool, customerId);
  }

  if (!resolvedTenant) {
    throw new WebhookProcessingError(
      "Unable to resolve tenant for Checkout session.",
    );
  }

  const proPlan = await findPlanByName(pool, "Pro");
  const freePlan = await findPlanByName(pool, "Free");
  if (!proPlan || !proPlan.stripePriceId || !freePlan) {
    throw new WebhookProcessingError(
      "Application subscription plans are not properly configured.",
    );
  }

  for (
    let syncAttempt = 0;
    syncAttempt <= MAX_SYNC_VERSION_RETRIES;
    syncAttempt += 1
  ) {
    const currentTenant = await findTenantById(pool, resolvedTenant.id);
    if (!currentTenant) {
      throw new WebhookProcessingError("Tenant record no longer exists.");
    }

    // Capture the tenant's subscription sync_version BEFORE calling Stripe so
    // any concurrent reconciliation committing while Stripe is in flight is
    // detected under the tenant lock and retried with a fresh Stripe read.
    const preTxSub = await findSubscriptionDetailsByTenantId(
      pool,
      currentTenant.id,
    );
    if (!preTxSub) {
      throw new WebhookProcessingError(
        "Subscription record not found for tenant.",
      );
    }
    const capturedSyncVersion = preTxSub.syncVersion;

    // Retrieve authoritative Stripe subscription outside any DB transaction.
    const stripeSub = await stripe.subscriptions.retrieve(subscriptionId);
    if (stripeSub.livemode) {
      throw new WebhookProcessingError(
        "Live-mode Stripe subscription cannot be synchronized.",
      );
    }

    const subCustomerId = extractStripeId(stripeSub.customer);
    if (!subCustomerId) {
      throw new WebhookProcessingError(
        "Stripe subscription is missing a customer reference.",
      );
    }

    if (customerId && customerId !== subCustomerId) {
      throw new WebhookProcessingError(
        "Checkout session customer does not match Stripe subscription customer.",
      );
    }

    await validateTenantOwnershipForSubscription(
      currentTenant,
      stripeSub,
      subCustomerId,
    );

    const skipOverwriteDueToNewerSub = await shouldSkipOverwriteDueToNewerSub(
      preTxSub.stripeSubId,
      stripeSub,
    );

    const isPaidState = isSupportedPaidStripeStatus(stripeSub.status);
    const qualifiesForProActivation =
      stripeSub.status === "active" && paymentStatus !== "unpaid";

    const proItem = findRecognizedProItem(stripeSub, proPlan.stripePriceId);
    const optionalPeriod = extractSubscriptionPeriod(
      stripeSub,
      proItem ?? stripeSub.items?.data?.[0] ?? null,
    );

    if (isPaidState && !skipOverwriteDueToNewerSub) {
      if (!proItem) {
        throw new WebhookProcessingError(
          "Stripe subscription does not match the configured Pro price.",
        );
      }
      if (!optionalPeriod) {
        throw new WebhookProcessingError(
          "Stripe subscription is missing valid billing period timestamps.",
        );
      }
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const lockedTenant = await findTenantById(client, currentTenant.id, {
        forUpdate: true,
      });
      if (!lockedTenant) {
        throw new WebhookProcessingError("Tenant record no longer exists.");
      }

      const ownsClaim = await verifyWebhookEventClaim(
        client,
        event.id,
        event.attempts,
      );
      if (!ownsClaim) {
        throw new StaleWebhookClaimError();
      }

      const currentSub = await findSubscriptionDetailsByTenantId(
        client,
        lockedTenant.id,
      );
      if (!currentSub) {
        throw new WebhookProcessingError(
          "Subscription record not found for tenant.",
        );
      }

      if (
        currentSub.syncVersion !== capturedSyncVersion ||
        currentSub.stripeSubId !== preTxSub.stripeSubId
      ) {
        throw new SubscriptionSyncConflictError();
      }

      if (
        lockedTenant.stripeCustomerId &&
        lockedTenant.stripeCustomerId !== subCustomerId
      ) {
        throw new WebhookProcessingError(
          "Stripe customer does not match the expected tenant.",
        );
      }

      if (!lockedTenant.stripeCustomerId) {
        await saveStripeCustomerId(client, lockedTenant.id, subCustomerId);
      }

      // Re-resolve matching reservation under the tenant lock.
      let targetReservation = await findCheckoutByStripeSessionId(
        client,
        sessionId,
      );
      if (!targetReservation && checkoutIdFromMetadata) {
        const byId = await findCheckoutById(client, checkoutIdFromMetadata);
        if (
          byId &&
          byId.tenantId === lockedTenant.id &&
          (!byId.stripeSessionId || byId.stripeSessionId === sessionId)
        ) {
          targetReservation = byId;
        }
      }
      if (!targetReservation && reservation) {
        const byId = await findCheckoutById(client, reservation.id);
        if (byId && byId.tenantId === lockedTenant.id) {
          targetReservation = byId;
        }
      }

      const checkoutDetails = {
        stripeSessionId: sessionId,
        checkoutUrl: sessionUrl,
        expiresAt: toUnixDate(expiresAtSeconds),
      };

      let syncVersionIncremented = false;

      if (
        (qualifiesForProActivation ||
          stripeSub.status === "past_due" ||
          stripeSub.status === "unpaid") &&
        optionalPeriod &&
        !skipOverwriteDueToNewerSub
      ) {
        const targetStatus =
          stripeSub.status === "active"
            ? "active"
            : stripeSub.status === "past_due"
              ? "past_due"
              : "unpaid";

        const updated = await updateSubscriptionToPro(client, {
          tenantId: lockedTenant.id,
          proPlanId: proPlan.id,
          status: targetStatus,
          stripeSubId: stripeSub.id,
          currentPeriodStart: optionalPeriod.currentPeriodStart,
          currentPeriodEnd: optionalPeriod.currentPeriodEnd,
          expectedSyncVersion: capturedSyncVersion,
        });
        if (!updated) {
          throw new SubscriptionSyncConflictError();
        }
        syncVersionIncremented = true;

        if (targetReservation) {
          await markCheckoutCompleted(
            client,
            targetReservation.id,
            checkoutDetails,
          );
        }
      } else if (stripeSub.status === "canceled") {
        const downgraded = await downgradeSubscriptionToFree(client, {
          tenantId: lockedTenant.id,
          freePlanId: freePlan.id,
          stripeSubId: stripeSub.id,
          expectedSyncVersion: capturedSyncVersion,
        });
        if (downgraded) {
          syncVersionIncremented = true;
        }

        if (targetReservation) {
          await markCheckoutCompleted(
            client,
            targetReservation.id,
            checkoutDetails,
          );
        }
      } else {
        if (
          isUnsupportedStripeSubscriptionStatus(stripeSub.status) &&
          currentSub.stripeSubId === stripeSub.id
        ) {
          // Unsupported states (such as paused, trialing, or unexpected statuses)
          // affecting the currently linked paid subscription immediately block
          // active Pro access while leaving unrelated newer subscriptions intact.
          const restricted = await restrictLinkedSubscriptionToUnpaid(client, {
            tenantId: lockedTenant.id,
            stripeSubId: stripeSub.id,
            expectedSyncVersion: capturedSyncVersion,
            currentPeriodStart: optionalPeriod?.currentPeriodStart ?? null,
            currentPeriodEnd: optionalPeriod?.currentPeriodEnd ?? null,
          });
          if (restricted) {
            syncVersionIncremented = true;
          }
        }

        if (
          stripeSub.status === "incomplete_expired" &&
          targetReservation?.status === "awaiting_activation"
        ) {
          await markCheckoutActivationFailed(client, targetReservation.id);
        }
      }

      // Always increment sync_version on a successful reconciliation commit,
      // even when the local subscription intentionally remained unchanged.
      if (!syncVersionIncremented) {
        const bumped = await incrementSubscriptionSyncVersion(
          client,
          lockedTenant.id,
          capturedSyncVersion,
        );
        if (!bumped) {
          throw new SubscriptionSyncConflictError();
        }
      }

      const marked = await markWebhookProcessed(client, {
        id: event.id,
        attempts: event.attempts,
        tenantId: lockedTenant.id,
      });
      if (!marked) {
        throw new StaleWebhookClaimError();
      }

      await client.query("COMMIT");
      return;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback errors if the connection was already terminated.
      }

      if (error instanceof SubscriptionSyncConflictError) {
        if (syncAttempt < MAX_SYNC_VERSION_RETRIES) {
          continue;
        }
        throw new WebhookProcessingError(
          "Tenant subscription changed concurrently; retrying reconciliation.",
        );
      }

      throw error;
    } finally {
      client.release();
    }
  }
}

async function handleSubscriptionLifecycleEvent(
  event: WebhookEventRecord,
): Promise<void> {
  const payloadData = event.payload?.data;
  if (!payloadData || payloadData.objectType !== "subscription") {
    throw new WebhookProcessingError(
      "Webhook payload is missing subscription details.",
    );
  }

  const subData: SanitizedSubscriptionWebhookData = payloadData;
  const subscriptionId = subData.objectId;
  if (!subscriptionId) {
    throw new WebhookProcessingError(
      "Webhook payload is missing Stripe subscription identifier.",
    );
  }

  // Resolve the tenant BEFORE retrieving authoritative Stripe subscription state.
  let resolvedTenant = await tryResolveTenantBeforeStripeFetch(
    subscriptionId,
    subData.customerId,
    subData.metadata?.tenantId ?? null,
  );

  if (!resolvedTenant) {
    // Fallback discovery fetch only when neither local database records nor
    // sanitized payload identifiers match a tenant. The authoritative state used
    // for reconciliation is still fetched strictly after reading sync_version.
    const discoverySub = await stripe.subscriptions.retrieve(subscriptionId);
    if (discoverySub.livemode) {
      throw new WebhookProcessingError(
        "Live-mode Stripe subscription cannot be synchronized.",
      );
    }
    resolvedTenant = await resolveTenantForSubscription(
      discoverySub,
      extractStripeId(discoverySub.customer),
      subData.metadata?.tenantId ?? null,
    );
  }

  const proPlan = await findPlanByName(pool, "Pro");
  const freePlan = await findPlanByName(pool, "Free");
  if (!proPlan || !proPlan.stripePriceId || !freePlan) {
    throw new WebhookProcessingError(
      "Application subscription plans are not properly configured.",
    );
  }

  for (
    let syncAttempt = 0;
    syncAttempt <= MAX_SYNC_VERSION_RETRIES;
    syncAttempt += 1
  ) {
    const currentTenant = await findTenantById(pool, resolvedTenant.id);
    if (!currentTenant) {
      throw new WebhookProcessingError("Tenant record no longer exists.");
    }

    // Read the tenant's synchronization version BEFORE retrieving Stripe state.
    const preTxSub = await findSubscriptionDetailsByTenantId(
      pool,
      currentTenant.id,
    );
    if (!preTxSub) {
      throw new WebhookProcessingError(
        "Subscription record not found for tenant.",
      );
    }
    const capturedSyncVersion = preTxSub.syncVersion;

    // Always retrieve authoritative Stripe subscription outside any DB transaction.
    const stripeSub = await stripe.subscriptions.retrieve(subscriptionId);
    if (stripeSub.livemode) {
      throw new WebhookProcessingError(
        "Live-mode Stripe subscription cannot be synchronized.",
      );
    }

    const subCustomerId = extractStripeId(stripeSub.customer);
    await validateTenantOwnershipForSubscription(
      currentTenant,
      stripeSub,
      subCustomerId,
    );

    const skipOverwriteDueToNewerSub = await shouldSkipOverwriteDueToNewerSub(
      preTxSub.stripeSubId,
      stripeSub,
    );

    const isPaidState = isSupportedPaidStripeStatus(stripeSub.status);
    const proItem = findRecognizedProItem(stripeSub, proPlan.stripePriceId);
    const optionalPeriod = extractSubscriptionPeriod(
      stripeSub,
      proItem ?? stripeSub.items?.data?.[0] ?? null,
    );

    if (isPaidState && !skipOverwriteDueToNewerSub) {
      if (!proItem) {
        throw new WebhookProcessingError(
          "Stripe subscription does not match the configured Pro price.",
        );
      }
      if (!optionalPeriod) {
        throw new WebhookProcessingError(
          "Stripe subscription is missing valid billing period timestamps.",
        );
      }
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const lockedTenant = await findTenantById(client, currentTenant.id, {
        forUpdate: true,
      });
      if (!lockedTenant) {
        throw new WebhookProcessingError("Tenant record no longer exists.");
      }

      const ownsClaim = await verifyWebhookEventClaim(
        client,
        event.id,
        event.attempts,
      );
      if (!ownsClaim) {
        throw new StaleWebhookClaimError();
      }

      const currentSub = await findSubscriptionDetailsByTenantId(
        client,
        lockedTenant.id,
      );
      if (!currentSub) {
        throw new WebhookProcessingError(
          "Subscription record not found for tenant.",
        );
      }

      if (
        currentSub.syncVersion !== capturedSyncVersion ||
        currentSub.stripeSubId !== preTxSub.stripeSubId
      ) {
        throw new SubscriptionSyncConflictError();
      }

      if (
        lockedTenant.stripeCustomerId &&
        subCustomerId &&
        lockedTenant.stripeCustomerId !== subCustomerId
      ) {
        throw new WebhookProcessingError(
          "Stripe customer does not match the expected tenant.",
        );
      }

      if (!lockedTenant.stripeCustomerId && subCustomerId) {
        await saveStripeCustomerId(client, lockedTenant.id, subCustomerId);
      }

      let syncVersionIncremented = false;

      if (stripeSub.status === "canceled") {
        // Only downgrade if this cancellation matches the tenant's current paid subscription.
        const downgraded = await downgradeSubscriptionToFree(client, {
          tenantId: lockedTenant.id,
          freePlanId: freePlan.id,
          stripeSubId: stripeSub.id,
          expectedSyncVersion: capturedSyncVersion,
        });
        if (downgraded) {
          syncVersionIncremented = true;
        }
      } else if (isPaidState && optionalPeriod && !skipOverwriteDueToNewerSub) {
        const targetStatus =
          stripeSub.status === "active"
            ? "active"
            : stripeSub.status === "past_due"
              ? "past_due"
              : "unpaid";

        const updated = await updateSubscriptionToPro(client, {
          tenantId: lockedTenant.id,
          proPlanId: proPlan.id,
          status: targetStatus,
          stripeSubId: stripeSub.id,
          currentPeriodStart: optionalPeriod.currentPeriodStart,
          currentPeriodEnd: optionalPeriod.currentPeriodEnd,
          expectedSyncVersion: capturedSyncVersion,
        });
        if (!updated) {
          throw new SubscriptionSyncConflictError();
        }
        syncVersionIncremented = true;
      } else if (
        isUnsupportedStripeSubscriptionStatus(stripeSub.status) &&
        currentSub.stripeSubId === stripeSub.id
      ) {
        // Unsupported states (such as paused, trialing, or unexpected statuses)
        // affecting the currently linked paid subscription block active Pro
        // access by transitioning the local subscription to 'unpaid' while
        // continuing to protect unrelated newer subscriptions.
        const restricted = await restrictLinkedSubscriptionToUnpaid(client, {
          tenantId: lockedTenant.id,
          stripeSubId: stripeSub.id,
          expectedSyncVersion: capturedSyncVersion,
          currentPeriodStart: optionalPeriod?.currentPeriodStart ?? null,
          currentPeriodEnd: optionalPeriod?.currentPeriodEnd ?? null,
        });
        if (restricted) {
          syncVersionIncremented = true;
        }
      }

      // Always increment sync_version on a successful reconciliation commit,
      // even when the local subscription intentionally remained unchanged.
      if (!syncVersionIncremented) {
        const bumped = await incrementSubscriptionSyncVersion(
          client,
          lockedTenant.id,
          capturedSyncVersion,
        );
        if (!bumped) {
          throw new SubscriptionSyncConflictError();
        }
      }

      const marked = await markWebhookProcessed(client, {
        id: event.id,
        attempts: event.attempts,
        tenantId: lockedTenant.id,
      });
      if (!marked) {
        throw new StaleWebhookClaimError();
      }

      await client.query("COMMIT");
      return;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback errors if the connection was already terminated.
      }

      if (error instanceof SubscriptionSyncConflictError) {
        if (syncAttempt < MAX_SYNC_VERSION_RETRIES) {
          continue;
        }
        throw new WebhookProcessingError(
          "Tenant subscription changed concurrently; retrying reconciliation.",
        );
      }

      throw error;
    } finally {
      client.release();
    }
  }
}

export async function processWebhookEvent(
  event: WebhookEventRecord,
): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed":
      await handleCheckoutSessionCompleted(event);
      return;
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      await handleSubscriptionLifecycleEvent(event);
      return;
    default:
      await markEventProcessedWithoutTenantChange(event);
  }
}
