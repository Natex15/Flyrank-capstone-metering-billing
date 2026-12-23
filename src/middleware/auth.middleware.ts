import type { NextFunction, Request, Response } from "express";
import { supabase } from "../config/supabase.js";
import { findMembershipByUserId } from "../repositories/membership.repository.js";
import { AppError } from "../utils/app-error.js";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (typeof authorizationHeader !== "string") {
    return null;
  }

  const trimmed = authorizationHeader.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const parts = trimmed.split(/\s+/);
  if (parts.length !== 2) {
    return null;
  }

  const [scheme, token] = parts;
  if (!scheme || scheme.toLowerCase() !== "bearer" || !token) {
    return null;
  }

  return token;
}

function isAuthInfrastructureError(error: {
  name?: string;
  status?: number;
}): boolean {
  if (
    error.name === "AuthRetryableFetchError" ||
    error.name === "AuthUnknownError"
  ) {
    return true;
  }

  return typeof error.status === "number" && error.status >= 500;
}

export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      next(
        new AppError(
          401,
          "UNAUTHORIZED",
          "Missing or malformed Authorization Bearer token.",
        ),
      );
      return;
    }

    let claimsResult: Awaited<ReturnType<typeof supabase.auth.getClaims>>;
    try {
      claimsResult = await supabase.auth.getClaims(token);
    } catch (error) {
      if (error instanceof Error && error.message === "Invalid alg claim") {
        next(
          new AppError(401, "UNAUTHORIZED", "Invalid or expired access token."),
        );
        return;
      }

      next(
        new AppError(
          503,
          "SERVICE_UNAVAILABLE",
          "Authentication service is temporarily unavailable.",
        ),
      );
      return;
    }

    const { data, error } = claimsResult;

    if (error) {
      if (isAuthInfrastructureError(error)) {
        next(
          new AppError(
            503,
            "SERVICE_UNAVAILABLE",
            "Authentication service is temporarily unavailable.",
          ),
        );
        return;
      }

      next(
        new AppError(401, "UNAUTHORIZED", "Invalid or expired access token."),
      );
      return;
    }

    const sub = data?.claims?.sub;
    if (typeof sub !== "string" || !UUID_REGEX.test(sub)) {
      next(
        new AppError(401, "UNAUTHORIZED", "Invalid or expired access token."),
      );
      return;
    }

    const membership = await findMembershipByUserId(sub);
    if (!membership) {
      next(
        new AppError(
          403,
          "FORBIDDEN",
          "Authenticated user does not have a tenant membership.",
        ),
      );
      return;
    }

    req.auth = {
      userId: membership.userId,
      tenantId: membership.tenantId,
      role: membership.role,
    };

    next();
  } catch (error) {
    next(error);
  }
}
