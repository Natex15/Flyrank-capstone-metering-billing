import { pool } from "../config/database.js";
import {
  claimNextWebhookEvent,
  markWebhookFailed,
  recoverAbandonedEvents,
  scheduleWebhookRetry,
  type RecoveredWebhookEvent,
  type WebhookEventRecord,
} from "../repositories/webhook.repository.js";
import {
  processWebhookEvent,
  sanitizeWebhookErrorMessage,
  StaleWebhookClaimError,
} from "../services/webhook.service.js";
import {
  extractSafeErrorCode,
  formatSafeLogLine,
  redactSensitiveText,
} from "../utils/safe-logger.js";

export const DEFAULT_POLL_INTERVAL_MS = 2_000;
export const DEFAULT_FIRST_RETRY_DELAY_MS = 10_000;
export const DEFAULT_SECOND_RETRY_DELAY_MS = 30_000;
export const DEFAULT_ABANDONED_TIMEOUT_MS = 5 * 60 * 1000;
export const MAX_WEBHOOK_ATTEMPTS = 3;

export interface WebhookWorkerOptions {
  pollIntervalMs?: number;
  firstRetryDelayMs?: number;
  secondRetryDelayMs?: number;
  abandonedTimeoutMs?: number;
}

export interface WebhookProcessResult {
  eventId: string;
  stripeEventId: string;
  type: string;
  attempts: number;
  status: "processed" | "retry_scheduled" | "failed" | "stale_claim";
  alerted?: boolean;
}

export interface WebhookWorkerHandle {
  stop: () => Promise<void>;
  isRunning: () => boolean;
}

export function emitWebhookExhaustedAlert(
  stripeEventId: string,
  attempts: number,
): void {
  console.error(
    `[WEBHOOK_ALERT] Processing exhausted\nevent=${stripeEventId} attempts=${attempts}`,
  );
}

export async function recoverAndAlertAbandonedEvents(
  options?: Pick<WebhookWorkerOptions, "abandonedTimeoutMs">,
): Promise<RecoveredWebhookEvent[]> {
  const timeoutMs =
    options?.abandonedTimeoutMs ?? DEFAULT_ABANDONED_TIMEOUT_MS;
  const recovered = await recoverAbandonedEvents(pool, timeoutMs);

  for (const event of recovered) {
    if (event.attempts >= MAX_WEBHOOK_ATTEMPTS) {
      emitWebhookExhaustedAlert(event.stripeEventId, event.attempts);
    }
  }

  return recovered;
}

export async function processClaimedWebhookEvent(
  event: WebhookEventRecord,
  options?: Pick<
    WebhookWorkerOptions,
    "firstRetryDelayMs" | "secondRetryDelayMs"
  >,
): Promise<WebhookProcessResult> {
  const firstRetryDelayMs =
    options?.firstRetryDelayMs ?? DEFAULT_FIRST_RETRY_DELAY_MS;
  const secondRetryDelayMs =
    options?.secondRetryDelayMs ?? DEFAULT_SECOND_RETRY_DELAY_MS;

  try {
    await processWebhookEvent(event);
    return {
      eventId: event.id,
      stripeEventId: event.stripeEventId,
      type: event.type,
      attempts: event.attempts,
      status: "processed",
    };
  } catch (error) {
    if (error instanceof StaleWebhookClaimError) {
      return {
        eventId: event.id,
        stripeEventId: event.stripeEventId,
        type: event.type,
        attempts: event.attempts,
        status: "stale_claim",
      };
    }

    const safeMessage = sanitizeWebhookErrorMessage(error);

    if (event.attempts < MAX_WEBHOOK_ATTEMPTS) {
      const retryDelayMs =
        event.attempts === 1 ? firstRetryDelayMs : secondRetryDelayMs;
      const scheduled = await scheduleWebhookRetry(pool, {
        id: event.id,
        attempts: event.attempts,
        errorMessage: safeMessage,
        retryDelayMs,
      });

      if (scheduled) {
        console.warn(
          formatSafeLogLine("WEBHOOK_WORKER", {
            operation: "retry_scheduled",
            event: event.stripeEventId,
            attempts: event.attempts,
            delayMs: retryDelayMs,
            code: extractSafeErrorCode(error),
            reason: redactSensitiveText(safeMessage),
          }),
        );
      }

      return {
        eventId: event.id,
        stripeEventId: event.stripeEventId,
        type: event.type,
        attempts: event.attempts,
        status: scheduled ? "retry_scheduled" : "stale_claim",
      };
    }

    const markedFailed = await markWebhookFailed(pool, {
      id: event.id,
      attempts: event.attempts,
      errorMessage: safeMessage,
    });

    if (markedFailed) {
      emitWebhookExhaustedAlert(event.stripeEventId, event.attempts);
    }

    return {
      eventId: event.id,
      stripeEventId: event.stripeEventId,
      type: event.type,
      attempts: event.attempts,
      status: markedFailed ? "failed" : "stale_claim",
      alerted: markedFailed,
    };
  }
}

export async function processNextEvent(
  options?: Pick<
    WebhookWorkerOptions,
    "firstRetryDelayMs" | "secondRetryDelayMs"
  >,
): Promise<WebhookProcessResult | null> {
  const claimed = await claimNextWebhookEvent(pool);
  if (!claimed) {
    return null;
  }

  return processClaimedWebhookEvent(claimed, options);
}

export async function runWorkerIteration(
  options?: WebhookWorkerOptions,
): Promise<WebhookProcessResult | null> {
  await recoverAndAlertAbandonedEvents(options);
  return processNextEvent(options);
}

export function startWebhookWorker(
  options?: WebhookWorkerOptions,
): WebhookWorkerHandle {
  const pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  let running = true;
  let sleepTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeSleep: (() => void) | null = null;

  const waitForNextPoll = (delayMs: number): Promise<void> =>
    new Promise((resolve) => {
      if (!running) {
        resolve();
        return;
      }
      wakeSleep = () => {
        if (sleepTimer) {
          clearTimeout(sleepTimer);
          sleepTimer = null;
        }
        wakeSleep = null;
        resolve();
      };
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        wakeSleep = null;
        resolve();
      }, delayMs);
    });

  const loopPromise = (async () => {
    while (running) {
      try {
        await runWorkerIteration(options);
      } catch (error) {
        console.error(
          formatSafeLogLine("WEBHOOK_WORKER", {
            operation: "poll",
            code: extractSafeErrorCode(error),
            reason: redactSensitiveText(sanitizeWebhookErrorMessage(error)),
          }),
        );
      }

      if (!running) {
        break;
      }

      await waitForNextPoll(pollIntervalMs);
    }
  })();

  return {
    stop: async () => {
      running = false;
      if (wakeSleep) {
        wakeSleep();
      }
      await loopPromise;
    },
    isRunning: () => running,
  };
}
