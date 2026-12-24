import type { Request, Response } from "express";
import { pool } from "../config/database.js";
import { logDatabaseError } from "../utils/safe-logger.js";

export const DEFAULT_READINESS_TIMEOUT_MS = 3_000;

export async function checkDatabaseReadiness(
  timeoutMs = DEFAULT_READINESS_TIMEOUT_MS,
): Promise<void> {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const queryPromise = pool.query("SELECT 1;");

  // Avoid unhandled rejections if the underlying query settles after timeout.
  queryPromise.catch(() => {});

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      const timeoutError = new Error("Database readiness check timed out.");
      (timeoutError as Error & { code?: string }).code = "ETIMEDOUT";
      reject(timeoutError);
    }, timeoutMs);
    timeoutId.unref?.();
  });

  try {
    await Promise.race([queryPromise, timeoutPromise]);
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
}

export function getHealth(_req: Request, res: Response): void {
  res.status(200).json({
    data: {
      status: "ok",
      service: "usage-metering-billing-engine",
      timestamp: new Date().toISOString(),
    },
  });
}

export async function getReady(_req: Request, res: Response): Promise<void> {
  try {
    await checkDatabaseReadiness();
    res.status(200).json({
      data: {
        status: "ready",
        database: "connected",
      },
    });
  } catch (error) {
    logDatabaseError("readiness_check", error);
    res.status(503).json({
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "Database is temporarily unavailable.",
      },
    });
  }
}
