import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { pool } from "../config/database.js";
import { env } from "../config/env.js";
import { stripe } from "../config/stripe.js";
import {
  claimCheckoutForProcessing,
  completeCheckoutCreation,
  findActiveCheckout,
  findCheckoutById,
  findCheckoutByKey,
  findProPlan,
  findTenantById,
  markCheckoutActivationFailed,
  markCheckoutAwaitingActivation,
  markCheckoutExpired,
  markCheckoutFailed,
  markUnclaimedCreatingCheckoutFailed,
  reconcileLostClaimCreationToOpen,
  releaseCheckoutClaim,
  renewCheckoutClaim,
  reserveCheckout,
  saveStripeCustomerId,
  type CheckoutPlan,
  type CheckoutSessionRecord,
  type CheckoutTenant,
} from "../repositories/checkout.repository.js";
import { findSubscriptionByTenantId } from "../repositories/subscription.repository.js";
import type { CheckoutInput } from "../schemas/checkout.schema.js";
import type { TenantSubscription } from "../types/usage.types.js";
import { AppError } from "../utils/app-error.js";

export interface CheckoutResponseBody {
  data: {
    checkoutSessionId: string;
    checkoutUrl: string;
  };
}

export interface CreateCheckoutOptions {
  abandonedCreatingTimeoutMs?: number;
  abandonedActivationTimeoutMs?: number;
  processingClaimLeaseMs?: number;
  stripeIdempotencyWindowMs?: number;
}

export const DEFAULT_ABANDONED_CREATING_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_ABANDONED_ACTIVATION_TIMEOUT_MS = 15 * 60 * 1000;
export const DEFAULT_PROCESSING_CLAIM_LEASE_MS = 2 * 60 * 1000;
export const DEFAULT_STRIPE_IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60 * 1000;

const MAX_STRIPE_LIST_PAGES = 5;
const ACTIVATION_PENDING_MESSAGE =
  "Payment was completed and subscription activation is pending.";

const inFlightCheckouts = new Map<string, Promise<CheckoutResponseBody>>();

type ReservationOutcome =
  | { kind: "return_existing"; response: CheckoutResponseBody }
  | { kind: "join_or_conflict"; checkout: CheckoutSessionRecord }
  | {
      kind: "create_with_stripe";
      tenant: CheckoutTenant;
      plan: CheckoutPlan & { stripePriceId: string };
      checkout: CheckoutSessionRecord;
      claimId: string;
      isNewReservation: boolean;
    }
  | {
      kind: "verify_expired_same_key";
      checkout: CheckoutSessionRecord;
      claimId: string;
    }
  | {
      kind: "reconcile_expired_active";
      checkout: CheckoutSessionRecord;
      claimId: string;
    }
  | {
      kind: "reconcile_abandoned_creating";
      tenant: CheckoutTenant;
      checkout: CheckoutSessionRecord;
      claimId: string;
    }
  | {
      kind: "reconcile_expired_window_same_key";
      tenant: CheckoutTenant;
      checkout: CheckoutSessionRecord;
      claimId: string;
    }
  | {
      kind: "reconcile_abandoned_activation";
      checkout: CheckoutSessionRecord;
      claimId: string;
      isSameKey: boolean;
    };

type StripeSessionMatch =
  | { kind: "exact"; session: Stripe.Checkout.Session }
  | { kind: "other_open_session"; session: Stripe.Checkout.Session };

interface PgConstraintError {
  code?: unknown;
  constraint?: unknown;
}

interface ReservationTimings {
  abandonedCreatingTimeoutMs: number;
  abandonedActivationTimeoutMs: number;
  processingClaimLeaseMs: number;
  stripeIdempotencyWindowMs: number;
}

function assertUpgradeEligible(subscription: TenantSubscription | null): void {
  if (!subscription) {
    throw new AppError(404, "NOT_FOUND", "Subscription not found for tenant.");
  }

  if (subscription.planName === "Pro") {
    if (subscription.status === "active") {
      throw new AppError(
        409,
        "ALREADY_SUBSCRIBED",
        "Your tenant already has an active Pro subscription.",
        {
          plan: subscription.planName,
          subscriptionStatus: subscription.status,
        },
      );
    }

    if (
      subscription.status === "past_due" ||
      subscription.status === "unpaid"
    ) {
      throw new AppError(
        409,
        "ALREADY_SUBSCRIBED",
        "Your tenant already has an unresolved Pro subscription requiring payment recovery.",
        {
          plan: subscription.planName,
          subscriptionStatus: subscription.status,
        },
      );
    }
  }
}

function isLocallyExpired(checkout: CheckoutSessionRecord): boolean {
  return (
    checkout.expiresAt !== null &&
    checkout.expiresAt.getTime() <= checkout.currentTimestamp.getTime()
  );
}

function isClaimActive(checkout: CheckoutSessionRecord): boolean {
  return (
    checkout.processingClaimId !== null &&
    checkout.processingClaimedUntil !== null &&
    checkout.processingClaimedUntil.getTime() >
      checkout.currentTimestamp.getTime()
  );
}

function isDefinitiveStripeRejection(error: unknown): boolean {
  if (
    error instanceof Stripe.errors.StripeInvalidRequestError ||
    error instanceof Stripe.errors.StripeAuthenticationError ||
    error instanceof Stripe.errors.StripePermissionError
  ) {
    return true;
  }

  if (typeof error === "object" && error !== null) {
    const candidate = error as { type?: unknown };
    return (
      candidate.type === "StripeInvalidRequestError" ||
      candidate.type === "StripeAuthenticationError" ||
      candidate.type === "StripePermissionError"
    );
  }

  return false;
}

function toStripeUnavailableError(): AppError {
  return new AppError(
    503,
    "SERVICE_UNAVAILABLE",
    "Stripe Checkout is temporarily unavailable. Please try again later.",
  );
}

function toExpiresAtDate(
  expiresAtUnixSeconds: number | null | undefined,
): Date | null {
  if (
    typeof expiresAtUnixSeconds !== "number" ||
    !Number.isFinite(expiresAtUnixSeconds)
  ) {
    return null;
  }
  return new Date(expiresAtUnixSeconds * 1000);
}

async function safeReleaseClaim(
  checkoutId: string,
  claimId: string,
): Promise<void> {
  try {
    await releaseCheckoutClaim(pool, checkoutId, claimId);
  } catch {
    // Ignore cleanup errors so the primary error or result is preserved.
  }
}

async function runReservationTransaction(
  tenantId: string,
  idempotencyKey: string,
  _input: CheckoutInput,
  timings: ReservationTimings,
): Promise<ReservationOutcome> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const tenant = await findTenantById(client, tenantId, { forUpdate: true });
    if (!tenant) {
      throw new AppError(404, "NOT_FOUND", "Tenant not found.");
    }

    const proPlan = await findProPlan(client);
    if (!proPlan || !proPlan.stripePriceId) {
      throw new AppError(
        500,
        "INTERNAL_SERVER_ERROR",
        "Pro plan pricing is not configured.",
      );
    }
    const configuredPlan: CheckoutPlan & { stripePriceId: string } = {
      ...proPlan,
      stripePriceId: proPlan.stripePriceId,
    };

    const existingByKey = await findCheckoutByKey(
      client,
      tenantId,
      idempotencyKey,
    );
    if (existingByKey) {
      if (existingByKey.planId !== configuredPlan.id) {
        throw new AppError(
          409,
          "IDEMPOTENCY_KEY_CONFLICT",
          "This idempotency key was already used with different request data.",
        );
      }

      if (existingByKey.status === "open") {
        if (
          !isLocallyExpired(existingByKey) &&
          existingByKey.stripeSessionId &&
          existingByKey.checkoutUrl
        ) {
          await client.query("COMMIT");
          return {
            kind: "return_existing",
            response: {
              data: {
                checkoutSessionId: existingByKey.stripeSessionId,
                checkoutUrl: existingByKey.checkoutUrl,
              },
            },
          };
        }

        if (isClaimActive(existingByKey)) {
          throw new AppError(
            409,
            "CHECKOUT_IN_PROGRESS",
            "A Checkout session is already in progress for this tenant.",
          );
        }

        const claimId = randomUUID();
        const claimed = await claimCheckoutForProcessing(client, {
          id: existingByKey.id,
          claimId,
          claimLeaseMs: timings.processingClaimLeaseMs,
          allowedStatuses: ["open"],
        });
        if (!claimed) {
          throw new AppError(
            409,
            "CHECKOUT_IN_PROGRESS",
            "A Checkout session is already in progress for this tenant.",
          );
        }

        await client.query("COMMIT");
        return {
          kind: "verify_expired_same_key",
          checkout: claimed,
          claimId,
        };
      }

      if (existingByKey.status === "creating") {
        const subscription = await findSubscriptionByTenantId(client, tenantId);
        assertUpgradeEligible(subscription);

        if (isClaimActive(existingByKey)) {
          await client.query("COMMIT");
          return {
            kind: "join_or_conflict",
            checkout: existingByKey,
          };
        }

        const claimId = randomUUID();
        const claimed = await claimCheckoutForProcessing(client, {
          id: existingByKey.id,
          claimId,
          claimLeaseMs: timings.processingClaimLeaseMs,
          allowedStatuses: ["creating"],
        });
        if (!claimed) {
          throw new AppError(
            409,
            "CHECKOUT_IN_PROGRESS",
            "A Checkout session is already in progress for this tenant.",
          );
        }

        const createdAgeMs =
          claimed.currentTimestamp.getTime() - claimed.createdAt.getTime();
        if (
          tenant.stripeCustomerId &&
          createdAgeMs >= timings.stripeIdempotencyWindowMs
        ) {
          await client.query("COMMIT");
          return {
            kind: "reconcile_expired_window_same_key",
            tenant,
            checkout: claimed,
            claimId,
          };
        }

        await client.query("COMMIT");
        return {
          kind: "create_with_stripe",
          tenant,
          plan: configuredPlan,
          checkout: claimed,
          claimId,
          isNewReservation: false,
        };
      }

      if (existingByKey.status === "awaiting_activation") {
        const subscription = await findSubscriptionByTenantId(client, tenantId);
        assertUpgradeEligible(subscription);

        const ageMs =
          existingByKey.currentTimestamp.getTime() -
          existingByKey.updatedAt.getTime();
        if (
          !isClaimActive(existingByKey) &&
          ageMs >= timings.abandonedActivationTimeoutMs &&
          existingByKey.stripeSessionId
        ) {
          const claimId = randomUUID();
          const claimed = await claimCheckoutForProcessing(client, {
            id: existingByKey.id,
            claimId,
            claimLeaseMs: timings.processingClaimLeaseMs,
            allowedStatuses: ["awaiting_activation"],
          });
          if (claimed) {
            await client.query("COMMIT");
            return {
              kind: "reconcile_abandoned_activation",
              checkout: claimed,
              claimId,
              isSameKey: true,
            };
          }
        }

        throw new AppError(
          409,
          "CHECKOUT_IN_PROGRESS",
          ACTIVATION_PENDING_MESSAGE,
        );
      }

      if (existingByKey.status === "completed") {
        throw new AppError(
          409,
          "ALREADY_SUBSCRIBED",
          "This Checkout session has already been completed.",
        );
      }

      if (existingByKey.status === "expired") {
        throw new AppError(
          409,
          "IDEMPOTENCY_KEY_CONFLICT",
          "This idempotency key belongs to an expired Checkout session. Please retry with a new Idempotency-Key.",
        );
      }

      throw new AppError(
        409,
        "IDEMPOTENCY_KEY_CONFLICT",
        "This idempotency key belongs to a failed Checkout attempt. Please retry with a new Idempotency-Key.",
      );
    }

    const subscription = await findSubscriptionByTenantId(client, tenantId);
    assertUpgradeEligible(subscription);

    const activeCheckout = await findActiveCheckout(client, tenantId);
    if (activeCheckout) {
      if (activeCheckout.status === "open") {
        if (isLocallyExpired(activeCheckout) && !isClaimActive(activeCheckout)) {
          const claimId = randomUUID();
          const claimed = await claimCheckoutForProcessing(client, {
            id: activeCheckout.id,
            claimId,
            claimLeaseMs: timings.processingClaimLeaseMs,
            allowedStatuses: ["open"],
          });
          if (claimed) {
            await client.query("COMMIT");
            return {
              kind: "reconcile_expired_active",
              checkout: claimed,
              claimId,
            };
          }
        }

        throw new AppError(
          409,
          "CHECKOUT_IN_PROGRESS",
          "A Checkout session is already in progress for this tenant.",
        );
      }

      if (activeCheckout.status === "awaiting_activation") {
        const ageMs =
          activeCheckout.currentTimestamp.getTime() -
          activeCheckout.updatedAt.getTime();
        if (
          !isClaimActive(activeCheckout) &&
          ageMs >= timings.abandonedActivationTimeoutMs &&
          activeCheckout.stripeSessionId
        ) {
          const claimId = randomUUID();
          const claimed = await claimCheckoutForProcessing(client, {
            id: activeCheckout.id,
            claimId,
            claimLeaseMs: timings.processingClaimLeaseMs,
            allowedStatuses: ["awaiting_activation"],
          });
          if (claimed) {
            await client.query("COMMIT");
            return {
              kind: "reconcile_abandoned_activation",
              checkout: claimed,
              claimId,
              isSameKey: false,
            };
          }
        }

        throw new AppError(
          409,
          "CHECKOUT_IN_PROGRESS",
          ACTIVATION_PENDING_MESSAGE,
        );
      }

      if (activeCheckout.status === "creating") {
        const ageMs =
          activeCheckout.currentTimestamp.getTime() -
          activeCheckout.updatedAt.getTime();
        const isStaleAndUnclaimed =
          !isClaimActive(activeCheckout) &&
          ageMs >= timings.abandonedCreatingTimeoutMs;

        if (!isStaleAndUnclaimed) {
          throw new AppError(
            409,
            "CHECKOUT_IN_PROGRESS",
            "A Checkout session is already in progress for this tenant.",
          );
        }

        // Without a saved stripe_customer_id while holding the tenant row lock and
        // observing no active claim, stripe.checkout.sessions.create was definitively
        // never reached (in-flight callers verify their claim after saving the customer ID).
        if (!tenant.stripeCustomerId) {
          const released = await markUnclaimedCreatingCheckoutFailed(
            client,
            activeCheckout.id,
          );
          if (!released) {
            throw new AppError(
              409,
              "CHECKOUT_IN_PROGRESS",
              "A Checkout session is already in progress for this tenant.",
            );
          }
        } else {
          const claimId = randomUUID();
          const claimed = await claimCheckoutForProcessing(client, {
            id: activeCheckout.id,
            claimId,
            claimLeaseMs: timings.processingClaimLeaseMs,
            allowedStatuses: ["creating"],
          });
          if (!claimed) {
            throw new AppError(
              409,
              "CHECKOUT_IN_PROGRESS",
              "A Checkout session is already in progress for this tenant.",
            );
          }

          await client.query("COMMIT");
          return {
            kind: "reconcile_abandoned_creating",
            tenant,
            checkout: claimed,
            claimId,
          };
        }
      } else {
        throw new AppError(
          409,
          "CHECKOUT_IN_PROGRESS",
          "A Checkout session is already in progress for this tenant.",
        );
      }
    }

    const claimId = randomUUID();
    const reserved = await reserveCheckout(client, {
      tenantId,
      idempotencyKey,
      planId: configuredPlan.id,
      claimId,
      claimLeaseMs: timings.processingClaimLeaseMs,
    });

    await client.query("COMMIT");
    return {
      kind: "create_with_stripe",
      tenant,
      plan: configuredPlan,
      checkout: reserved,
      claimId,
      isNewReservation: true,
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore rollback errors if the connection was already terminated.
    }

    const pgError = error as PgConstraintError;
    if (pgError?.code === "23505") {
      if (pgError.constraint === "uq_checkout_sessions_active_tenant") {
        throw new AppError(
          409,
          "CHECKOUT_IN_PROGRESS",
          "A Checkout session is already in progress for this tenant.",
        );
      }
      if (
        pgError.constraint === "uq_checkout_sessions_tenant_idempotency_key"
      ) {
        throw new AppError(
          409,
          "IDEMPOTENCY_KEY_CONFLICT",
          "This idempotency key is already associated with another Checkout attempt.",
        );
      }
    }

    throw error;
  } finally {
    client.release();
  }
}

async function retrieveStripeSessionOrThrowUnavailable(
  stripeSessionId: string,
): Promise<Stripe.Checkout.Session> {
  try {
    return await stripe.checkout.sessions.retrieve(stripeSessionId);
  } catch {
    throw toStripeUnavailableError();
  }
}

async function findMatchingStripeSession(
  stripeCustomerId: string,
  tenantId: string,
  checkoutId: string,
): Promise<StripeSessionMatch | null> {
  let startingAfter: string | undefined;
  let fallbackOpenSession: Stripe.Checkout.Session | null = null;

  for (let page = 0; page < MAX_STRIPE_LIST_PAGES; page += 1) {
    let listedSessions: Stripe.ApiList<Stripe.Checkout.Session>;
    try {
      const listParams: Stripe.Checkout.SessionListParams = {
        customer: stripeCustomerId,
        limit: 100,
      };
      if (startingAfter) {
        listParams.starting_after = startingAfter;
      }
      listedSessions = await stripe.checkout.sessions.list(listParams);
    } catch {
      throw toStripeUnavailableError();
    }

    const exactMatch = listedSessions.data.find(
      (session) => session.metadata?.checkoutId === checkoutId,
    );
    if (exactMatch) {
      return { kind: "exact", session: exactMatch };
    }

    if (!fallbackOpenSession) {
      fallbackOpenSession =
        listedSessions.data.find(
          (session) =>
            session.status === "open" &&
            (session.client_reference_id === tenantId ||
              session.metadata?.tenantId === tenantId),
        ) ?? null;
    }

    if (!listedSessions.has_more || listedSessions.data.length === 0) {
      break;
    }

    startingAfter = listedSessions.data[listedSessions.data.length - 1]?.id;
    if (!startingAfter) {
      break;
    }
  }

  if (fallbackOpenSession) {
    if (!fallbackOpenSession.metadata?.checkoutId) {
      return { kind: "exact", session: fallbackOpenSession };
    }
    return { kind: "other_open_session", session: fallbackOpenSession };
  }

  return null;
}

async function reconcileAbandonedCreatingCheckout(
  tenant: CheckoutTenant,
  checkout: CheckoutSessionRecord,
  claimId: string,
): Promise<void> {
  let claimResolved = false;

  try {
    if (!tenant.stripeCustomerId) {
      const failed = await markCheckoutFailed(pool, checkout.id, claimId);
      claimResolved = true;
      if (!failed) {
        throw new AppError(
          409,
          "CHECKOUT_IN_PROGRESS",
          "Checkout state changed during processing.",
        );
      }
      return;
    }

    const match = await findMatchingStripeSession(
      tenant.stripeCustomerId,
      tenant.id,
      checkout.id,
    );

    if (!match || match.kind === "other_open_session") {
      // Absence from sessions.list does not prove creation failed; preserve the
      // reservation and prevent duplicate payable sessions.
      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        "A Checkout session is already in progress for this tenant.",
      );
    }

    const matchingSession = match.session;
    const expiresAt = toExpiresAtDate(matchingSession.expires_at);

    if (matchingSession.status === "open" && matchingSession.url && expiresAt) {
      const persisted = await completeCheckoutCreation(pool, {
        id: checkout.id,
        stripeSessionId: matchingSession.id,
        checkoutUrl: matchingSession.url,
        expiresAt,
        claimId,
      });
      if (persisted) {
        claimResolved = true;
      }
      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        "A Checkout session is already in progress for this tenant.",
      );
    }

    if (matchingSession.status === "complete") {
      await markCheckoutAwaitingActivation(pool, checkout.id, {
        stripeSessionId: matchingSession.id,
        checkoutUrl: matchingSession.url,
        expiresAt,
      });
      claimResolved = true;
      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        ACTIVATION_PENDING_MESSAGE,
      );
    }

    if (matchingSession.status === "expired") {
      const expired = await markCheckoutExpired(
        pool,
        checkout.id,
        {
          stripeSessionId: matchingSession.id,
          checkoutUrl: matchingSession.url,
          expiresAt,
        },
        claimId,
      );
      claimResolved = true;
      if (!expired) {
        throw new AppError(
          409,
          "CHECKOUT_IN_PROGRESS",
          "Checkout state changed during processing.",
        );
      }
      return;
    }

    throw new AppError(
      409,
      "CHECKOUT_IN_PROGRESS",
      "A Checkout session is already in progress for this tenant.",
    );
  } finally {
    if (!claimResolved) {
      await safeReleaseClaim(checkout.id, claimId);
    }
  }
}

async function reconcileExpiredWindowSameKey(
  tenant: CheckoutTenant,
  checkout: CheckoutSessionRecord,
  claimId: string,
): Promise<CheckoutResponseBody> {
  let claimResolved = false;

  try {
    if (!tenant.stripeCustomerId) {
      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        "A Checkout session is already in progress for this tenant.",
      );
    }

    const match = await findMatchingStripeSession(
      tenant.stripeCustomerId,
      tenant.id,
      checkout.id,
    );

    if (!match || match.kind === "other_open_session") {
      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        "A Checkout session is already in progress for this tenant.",
      );
    }

    const matchingSession = match.session;
    const expiresAt = toExpiresAtDate(matchingSession.expires_at);

    if (matchingSession.status === "open" && matchingSession.url && expiresAt) {
      const persisted = await completeCheckoutCreation(pool, {
        id: checkout.id,
        stripeSessionId: matchingSession.id,
        checkoutUrl: matchingSession.url,
        expiresAt,
        claimId,
      });
      claimResolved = true;
      if (persisted?.stripeSessionId && persisted.checkoutUrl) {
        return {
          data: {
            checkoutSessionId: persisted.stripeSessionId,
            checkoutUrl: persisted.checkoutUrl,
          },
        };
      }

      const existing = await findCheckoutById(pool, checkout.id);
      if (
        existing?.status === "open" &&
        existing.stripeSessionId === matchingSession.id &&
        existing.checkoutUrl
      ) {
        return {
          data: {
            checkoutSessionId: existing.stripeSessionId,
            checkoutUrl: existing.checkoutUrl,
          },
        };
      }

      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        "Checkout state changed during processing.",
      );
    }

    if (matchingSession.status === "complete") {
      await markCheckoutAwaitingActivation(pool, checkout.id, {
        stripeSessionId: matchingSession.id,
        checkoutUrl: matchingSession.url,
        expiresAt,
      });
      claimResolved = true;
      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        ACTIVATION_PENDING_MESSAGE,
      );
    }

    if (matchingSession.status === "expired") {
      await markCheckoutExpired(
        pool,
        checkout.id,
        {
          stripeSessionId: matchingSession.id,
          checkoutUrl: matchingSession.url,
          expiresAt,
        },
        claimId,
      );
      claimResolved = true;
      throw new AppError(
        409,
        "IDEMPOTENCY_KEY_CONFLICT",
        "This idempotency key belongs to an expired Checkout session. Please retry with a new Idempotency-Key.",
      );
    }

    throw new AppError(
      409,
      "CHECKOUT_IN_PROGRESS",
      "A Checkout session is already in progress for this tenant.",
    );
  } finally {
    if (!claimResolved) {
      await safeReleaseClaim(checkout.id, claimId);
    }
  }
}

async function handleVerifyExpiredSameKey(
  checkout: CheckoutSessionRecord,
  claimId: string,
): Promise<CheckoutResponseBody> {
  let claimResolved = false;

  try {
    if (!checkout.stripeSessionId) {
      throw toStripeUnavailableError();
    }

    const remoteSession = await retrieveStripeSessionOrThrowUnavailable(
      checkout.stripeSessionId,
    );

    if (remoteSession.status === "open" && remoteSession.url) {
      return {
        data: {
          checkoutSessionId: remoteSession.id,
          checkoutUrl: remoteSession.url,
        },
      };
    }

    if (remoteSession.status === "complete") {
      await markCheckoutAwaitingActivation(pool, checkout.id, {
        stripeSessionId: remoteSession.id,
        checkoutUrl: remoteSession.url,
        expiresAt: toExpiresAtDate(remoteSession.expires_at),
      });
      claimResolved = true;
      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        ACTIVATION_PENDING_MESSAGE,
      );
    }

    if (remoteSession.status === "expired") {
      await markCheckoutExpired(
        pool,
        checkout.id,
        {
          stripeSessionId: remoteSession.id,
          checkoutUrl: remoteSession.url,
          expiresAt: toExpiresAtDate(remoteSession.expires_at),
        },
        claimId,
      );
      claimResolved = true;
      throw new AppError(
        409,
        "IDEMPOTENCY_KEY_CONFLICT",
        "This idempotency key belongs to an expired Checkout session. Please retry with a new Idempotency-Key.",
      );
    }

    throw toStripeUnavailableError();
  } finally {
    if (!claimResolved) {
      await safeReleaseClaim(checkout.id, claimId);
    }
  }
}

async function handleReconcileExpiredActive(
  checkout: CheckoutSessionRecord,
  claimId: string,
): Promise<void> {
  let claimResolved = false;

  try {
    if (!checkout.stripeSessionId) {
      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        "A Checkout session is already in progress for this tenant.",
      );
    }

    const remoteSession = await retrieveStripeSessionOrThrowUnavailable(
      checkout.stripeSessionId,
    );

    if (remoteSession.status === "expired") {
      const expired = await markCheckoutExpired(
        pool,
        checkout.id,
        {
          stripeSessionId: remoteSession.id,
          checkoutUrl: remoteSession.url,
          expiresAt: toExpiresAtDate(remoteSession.expires_at),
        },
        claimId,
      );
      claimResolved = true;
      if (!expired) {
        throw new AppError(
          409,
          "CHECKOUT_IN_PROGRESS",
          "Checkout state changed during processing.",
        );
      }
      return;
    }

    if (remoteSession.status === "complete") {
      await markCheckoutAwaitingActivation(pool, checkout.id, {
        stripeSessionId: remoteSession.id,
        checkoutUrl: remoteSession.url,
        expiresAt: toExpiresAtDate(remoteSession.expires_at),
      });
      claimResolved = true;
      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        ACTIVATION_PENDING_MESSAGE,
      );
    }

    throw new AppError(
      409,
      "CHECKOUT_IN_PROGRESS",
      "A Checkout session is already in progress for this tenant.",
    );
  } finally {
    if (!claimResolved) {
      await safeReleaseClaim(checkout.id, claimId);
    }
  }
}

async function reconcileAbandonedActivationCheckout(
  checkout: CheckoutSessionRecord,
  claimId: string,
  isSameKey: boolean,
): Promise<void> {
  let claimResolved = false;

  try {
    if (!checkout.stripeSessionId) {
      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        ACTIVATION_PENDING_MESSAGE,
      );
    }

    const remoteSession = await retrieveStripeSessionOrThrowUnavailable(
      checkout.stripeSessionId,
    );

    if (remoteSession.status === "expired") {
      const expired = await markCheckoutExpired(
        pool,
        checkout.id,
        {
          stripeSessionId: remoteSession.id,
          checkoutUrl: remoteSession.url,
          expiresAt: toExpiresAtDate(remoteSession.expires_at),
        },
        claimId,
      );
      claimResolved = true;
      if (!expired) {
        throw new AppError(
          409,
          "CHECKOUT_IN_PROGRESS",
          "Checkout state changed during processing.",
        );
      }
      if (isSameKey) {
        throw new AppError(
          409,
          "IDEMPOTENCY_KEY_CONFLICT",
          "This idempotency key belongs to an expired Checkout session. Please retry with a new Idempotency-Key.",
        );
      }
      return;
    }

    if (remoteSession.status === "complete") {
      let subscriptionStatus: string | null = null;
      if (typeof remoteSession.subscription === "string") {
        try {
          const stripeSub = await stripe.subscriptions.retrieve(
            remoteSession.subscription,
          );
          subscriptionStatus = stripeSub.status;
        } catch {
          throw toStripeUnavailableError();
        }
      } else if (
        remoteSession.subscription &&
        typeof remoteSession.subscription === "object"
      ) {
        subscriptionStatus = remoteSession.subscription.status;
      }

      const definitivelyNotActivated =
        subscriptionStatus === "canceled" ||
        subscriptionStatus === "incomplete_expired" ||
        (remoteSession.subscription === null &&
          remoteSession.payment_status === "unpaid");

      if (definitivelyNotActivated) {
        const failed = await markCheckoutActivationFailed(
          pool,
          checkout.id,
          claimId,
        );
        claimResolved = true;
        if (!failed) {
          throw new AppError(
            409,
            "CHECKOUT_IN_PROGRESS",
            "Checkout state changed during processing.",
          );
        }
        if (isSameKey) {
          throw new AppError(
            409,
            "IDEMPOTENCY_KEY_CONFLICT",
            "This idempotency key belongs to a failed Checkout attempt. Please retry with a new Idempotency-Key.",
          );
        }
        return;
      }
    }

    // Preserve awaiting_activation whenever Stripe still shows a paid/active/pending
    // subscription or cannot definitively rule out activation.
    throw new AppError(
      409,
      "CHECKOUT_IN_PROGRESS",
      ACTIVATION_PENDING_MESSAGE,
    );
  } finally {
    if (!claimResolved) {
      await safeReleaseClaim(checkout.id, claimId);
    }
  }
}

async function executeStripeCheckoutCreation(
  tenant: CheckoutTenant,
  plan: CheckoutPlan & { stripePriceId: string },
  checkout: CheckoutSessionRecord,
  claimId: string,
  processingClaimLeaseMs: number,
  isNewReservation: boolean,
): Promise<CheckoutResponseBody> {
  let claimResolved = false;

  try {
    let stripeCustomerId = tenant.stripeCustomerId;

    if (!stripeCustomerId) {
      let customer: Stripe.Customer;
      try {
        customer = await stripe.customers.create(
          {
            name: tenant.name,
            metadata: {
              tenantId: tenant.id,
            },
          },
          {
            idempotencyKey: `customer:${tenant.id}`,
          },
        );
      } catch (error) {
        if (isDefinitiveStripeRejection(error)) {
          if (isNewReservation) {
            try {
              await markCheckoutFailed(pool, checkout.id, claimId);
              claimResolved = true;
            } catch {
              // Ignore secondary cleanup errors so the original failure is reported safely.
            }
          }
          throw new AppError(
            500,
            "INTERNAL_SERVER_ERROR",
            "Unable to initialize Checkout session.",
          );
        }

        throw toStripeUnavailableError();
      }

      stripeCustomerId = customer.id;
      await saveStripeCustomerId(pool, tenant.id, stripeCustomerId);

      // Confirm this operation still owns the PostgreSQL claim before calling
      // stripe.checkout.sessions.create so a stale worker cannot race a release.
      const stillOwned = await renewCheckoutClaim(pool, {
        id: checkout.id,
        claimId,
        claimLeaseMs: processingClaimLeaseMs,
        allowedStatuses: ["creating"],
      });
      if (!stillOwned) {
        claimResolved = true;
        throw new AppError(
          409,
          "CHECKOUT_IN_PROGRESS",
          "Checkout state changed during processing.",
        );
      }
    }

    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.create(
        {
          mode: "subscription",
          customer: stripeCustomerId,
          line_items: [
            {
              price: plan.stripePriceId,
              quantity: 1,
            },
          ],
          client_reference_id: tenant.id,
          metadata: {
            tenantId: tenant.id,
            checkoutId: checkout.id,
          },
          subscription_data: {
            metadata: {
              tenantId: tenant.id,
            },
          },
          success_url: env.CHECKOUT_SUCCESS_URL,
          cancel_url: env.CHECKOUT_CANCEL_URL,
        },
        {
          idempotencyKey: `checkout:${checkout.id}`,
        },
      );
    } catch (error) {
      if (isDefinitiveStripeRejection(error)) {
        // Only mark the reservation failed on a definitive rejection of the initial
        // creation attempt. If an earlier attempt had an uncertain outcome, preserve
        // the reservation so a later rejection (e.g. auth error) cannot unlock a
        // duplicate payable Checkout session.
        if (isNewReservation) {
          try {
            await markCheckoutFailed(pool, checkout.id, claimId);
            claimResolved = true;
          } catch {
            // Ignore secondary cleanup errors so the original failure is reported safely.
          }
        }
        throw new AppError(
          500,
          "INTERNAL_SERVER_ERROR",
          "Unable to initialize Checkout session.",
        );
      }

      // Preserve the 'creating' reservation on uncertain/transient errors so retries reuse checkout.id.
      throw toStripeUnavailableError();
    }

    const expiresAt = toExpiresAtDate(session.expires_at);

    if (session.status === "expired") {
      await markCheckoutExpired(
        pool,
        checkout.id,
        {
          stripeSessionId: session.id,
          checkoutUrl: session.url,
          expiresAt,
        },
        claimId,
      );
      claimResolved = true;
      throw new AppError(
        409,
        "IDEMPOTENCY_KEY_CONFLICT",
        "This idempotency key belongs to an expired Checkout session. Please retry with a new Idempotency-Key.",
      );
    }

    if (session.status === "complete") {
      await markCheckoutAwaitingActivation(pool, checkout.id, {
        stripeSessionId: session.id,
        checkoutUrl: session.url,
        expiresAt,
      });
      claimResolved = true;
      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        ACTIVATION_PENDING_MESSAGE,
      );
    }

    if (!session.url || !expiresAt) {
      throw toStripeUnavailableError();
    }

    const persisted = await completeCheckoutCreation(pool, {
      id: checkout.id,
      stripeSessionId: session.id,
      checkoutUrl: session.url,
      expiresAt,
      claimId,
    });

    if (persisted?.stripeSessionId && persisted.checkoutUrl) {
      claimResolved = true;
      return {
        data: {
          checkoutSessionId: persisted.stripeSessionId,
          checkoutUrl: persisted.checkoutUrl,
        },
      };
    }

    // Persistence failed because the reservation changed state or this claim expired.
    // Never fall through and return an unpersisted Stripe Checkout session.
    claimResolved = true;
    const existing = await findCheckoutById(pool, checkout.id);

    if (
      existing?.status === "open" &&
      existing.stripeSessionId === session.id &&
      existing.checkoutUrl
    ) {
      return {
        data: {
          checkoutSessionId: existing.stripeSessionId,
          checkoutUrl: existing.checkoutUrl,
        },
      };
    }

    if (existing?.status === "awaiting_activation") {
      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        ACTIVATION_PENDING_MESSAGE,
      );
    }

    if (existing?.status === "completed") {
      throw new AppError(
        409,
        "ALREADY_SUBSCRIBED",
        "This Checkout session has already been completed.",
      );
    }

    if (existing?.status === "expired") {
      throw new AppError(
        409,
        "IDEMPOTENCY_KEY_CONFLICT",
        "This idempotency key belongs to an expired Checkout session. Please retry with a new Idempotency-Key.",
      );
    }

    // If our claim expired while the reservation is still 'creating', reconcile the
    // created Stripe session onto this reservation before any replacement can occur.
    if (existing?.status === "creating") {
      await reconcileLostClaimCreationToOpen(pool, {
        id: checkout.id,
        stripeSessionId: session.id,
        checkoutUrl: session.url,
        expiresAt,
      });
    }

    throw new AppError(
      409,
      "CHECKOUT_IN_PROGRESS",
      "Checkout state changed during processing.",
    );
  } finally {
    if (!claimResolved) {
      await safeReleaseClaim(checkout.id, claimId);
    }
  }
}

export async function createCheckoutSession(
  tenantId: string,
  idempotencyKey: string,
  input: CheckoutInput,
  options?: CreateCheckoutOptions,
): Promise<CheckoutResponseBody> {
  const timings: ReservationTimings = {
    abandonedCreatingTimeoutMs:
      options?.abandonedCreatingTimeoutMs ??
      DEFAULT_ABANDONED_CREATING_TIMEOUT_MS,
    abandonedActivationTimeoutMs:
      options?.abandonedActivationTimeoutMs ??
      DEFAULT_ABANDONED_ACTIVATION_TIMEOUT_MS,
    processingClaimLeaseMs:
      options?.processingClaimLeaseMs ?? DEFAULT_PROCESSING_CLAIM_LEASE_MS,
    stripeIdempotencyWindowMs:
      options?.stripeIdempotencyWindowMs ??
      DEFAULT_STRIPE_IDEMPOTENCY_WINDOW_MS,
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const outcome = await runReservationTransaction(
      tenantId,
      idempotencyKey,
      input,
      timings,
    );

    if (outcome.kind === "return_existing") {
      return outcome.response;
    }

    if (outcome.kind === "join_or_conflict") {
      const existingPromise = inFlightCheckouts.get(outcome.checkout.id);
      if (existingPromise) {
        return existingPromise;
      }

      throw new AppError(
        409,
        "CHECKOUT_IN_PROGRESS",
        "A Checkout session is already in progress for this tenant.",
      );
    }

    if (outcome.kind === "verify_expired_same_key") {
      return handleVerifyExpiredSameKey(outcome.checkout, outcome.claimId);
    }

    if (outcome.kind === "reconcile_expired_active") {
      await handleReconcileExpiredActive(outcome.checkout, outcome.claimId);
      continue;
    }

    if (outcome.kind === "reconcile_abandoned_creating") {
      await reconcileAbandonedCreatingCheckout(
        outcome.tenant,
        outcome.checkout,
        outcome.claimId,
      );
      continue;
    }

    if (outcome.kind === "reconcile_expired_window_same_key") {
      return reconcileExpiredWindowSameKey(
        outcome.tenant,
        outcome.checkout,
        outcome.claimId,
      );
    }

    if (outcome.kind === "reconcile_abandoned_activation") {
      await reconcileAbandonedActivationCheckout(
        outcome.checkout,
        outcome.claimId,
        outcome.isSameKey,
      );
      continue;
    }

    const creationPromise = executeStripeCheckoutCreation(
      outcome.tenant,
      outcome.plan,
      outcome.checkout,
      outcome.claimId,
      timings.processingClaimLeaseMs,
      outcome.isNewReservation,
    );
    inFlightCheckouts.set(outcome.checkout.id, creationPromise);

    try {
      return await creationPromise;
    } finally {
      if (inFlightCheckouts.get(outcome.checkout.id) === creationPromise) {
        inFlightCheckouts.delete(outcome.checkout.id);
      }
    }
  }

  throw new AppError(
    409,
    "CHECKOUT_IN_PROGRESS",
    "A Checkout session is already in progress for this tenant.",
  );
}
