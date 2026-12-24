import type { Request, Response } from "express";
import type Stripe from "stripe";
import { pool } from "../config/database.js";
import { env } from "../config/env.js";
import { stripe } from "../config/stripe.js";
import {
  insertWebhookEvent,
  type SanitizedWebhookPayload,
  type SupportedStripeWebhookEventType,
} from "../repositories/webhook.repository.js";
import { AppError } from "../utils/app-error.js";

const SUPPORTED_WEBHOOK_EVENT_TYPES = new Set<SupportedStripeWebhookEventType>([
  "checkout.session.completed",
  "customer.subscription.updated",
  "customer.subscription.deleted",
]);

function isSupportedWebhookEventType(
  value: string,
): value is SupportedStripeWebhookEventType {
  return SUPPORTED_WEBHOOK_EVENT_TYPES.has(
    value as SupportedStripeWebhookEventType,
  );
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

function extractOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value
    : undefined;
}

function sanitizeEventPayload(
  event: Stripe.Event,
  type: SupportedStripeWebhookEventType,
): SanitizedWebhookPayload {
  if (type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session;
    const tenantId = extractOptionalString(session.metadata?.tenantId);
    const checkoutId = extractOptionalString(session.metadata?.checkoutId);

    return {
      id: event.id,
      type,
      created: event.created,
      livemode: event.livemode,
      apiVersion: event.api_version ?? null,
      data: {
        objectType: "checkout.session",
        objectId: session.id,
        mode: session.mode ?? null,
        status: session.status ?? null,
        paymentStatus: session.payment_status ?? null,
        customerId: extractStripeId(session.customer),
        subscriptionId: extractStripeId(session.subscription),
        clientReferenceId: session.client_reference_id ?? null,
        metadata: {
          ...(tenantId ? { tenantId } : {}),
          ...(checkoutId ? { checkoutId } : {}),
        },
        expiresAt:
          typeof session.expires_at === "number" ? session.expires_at : null,
        livemode: Boolean(session.livemode),
      },
    };
  }

  const subscription = event.data.object as Stripe.Subscription;
  const tenantId = extractOptionalString(subscription.metadata?.tenantId);
  const priceIds = Array.isArray(subscription.items?.data)
    ? subscription.items.data
        .map((item) => item?.price?.id)
        .filter((priceId): priceId is string => typeof priceId === "string")
    : [];

  return {
    id: event.id,
    type,
    created: event.created,
    livemode: event.livemode,
    apiVersion: event.api_version ?? null,
    data: {
      objectType: "subscription",
      objectId: subscription.id,
      customerId: extractStripeId(subscription.customer),
      status: subscription.status ?? null,
      metadata: {
        ...(tenantId ? { tenantId } : {}),
      },
      priceIds,
      cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
      canceledAt:
        typeof subscription.canceled_at === "number"
          ? subscription.canceled_at
          : null,
      endedAt:
        typeof subscription.ended_at === "number"
          ? subscription.ended_at
          : null,
      livemode: Boolean(subscription.livemode),
    },
  };
}

export async function handleStripeWebhook(
  req: Request,
  res: Response,
): Promise<void> {
  const signature = req.headers["stripe-signature"];

  if (
    typeof signature !== "string" ||
    signature.trim().length === 0 ||
    !Buffer.isBuffer(req.body)
  ) {
    throw new AppError(
      400,
      "INVALID_WEBHOOK_SIGNATURE",
      "Stripe webhook signature verification failed.",
    );
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      signature,
      env.STRIPE_WEBHOOK_SECRET,
    );
  } catch {
    throw new AppError(
      400,
      "INVALID_WEBHOOK_SIGNATURE",
      "Stripe webhook signature verification failed.",
    );
  }

  if (event.livemode) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Live-mode Stripe webhook events are not accepted.",
    );
  }

  if (!isSupportedWebhookEventType(event.type)) {
    res.status(200).json({ received: true });
    return;
  }

  const sanitizedPayload = sanitizeEventPayload(event, event.type);

  await insertWebhookEvent(pool, {
    stripeEventId: event.id,
    type: event.type,
    payload: sanitizedPayload,
  });

  res.status(200).json({ received: true });
}
