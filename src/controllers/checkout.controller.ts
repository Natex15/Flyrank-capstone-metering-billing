import type { Request, Response } from "express";
import {
  checkoutSchema,
  emptyQuerySchema,
  formatZodValidationDetails,
  idempotencyKeySchema,
} from "../schemas/checkout.schema.js";
import { createCheckoutSession } from "../services/checkout.service.js";
import { AppError } from "../utils/app-error.js";

function prefersHtml(req: Request): boolean {
  const accept = req.headers.accept;
  return typeof accept === "string" && accept.includes("text/html");
}

export async function postCheckout(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication is required.");
  }

  const parsedQuery = emptyQuerySchema.safeParse(req.query);
  if (!parsedQuery.success) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Request validation failed.",
      formatZodValidationDetails(parsedQuery.error, "query"),
    );
  }

  const parsedIdempotencyKey = idempotencyKeySchema.safeParse(
    req.headers["idempotency-key"],
  );
  if (!parsedIdempotencyKey.success) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Request validation failed.",
      formatZodValidationDetails(parsedIdempotencyKey.error, "Idempotency-Key"),
    );
  }

  const parsedBody = checkoutSchema.safeParse(req.body);
  if (!parsedBody.success) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Request validation failed.",
      formatZodValidationDetails(parsedBody.error, "body"),
    );
  }

  const result = await createCheckoutSession(
    req.auth.tenantId,
    parsedIdempotencyKey.data,
    parsedBody.data,
  );

  res.status(200).json(result);
}

export function getCheckoutSuccess(req: Request, res: Response): void {
  const message =
    "Checkout completed. Your subscription will activate once Stripe confirms the payment via webhook.";

  if (prefersHtml(req)) {
    res
      .status(200)
      .type("html")
      .send(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Checkout Complete</title></head><body><h1>Checkout Submitted</h1><p>${message}</p></body></html>`,
      );
    return;
  }

  res.status(200).json({
    data: {
      status: "success",
      message,
    },
  });
}

export function getCheckoutCancel(req: Request, res: Response): void {
  const message =
    "Checkout was canceled. Your current subscription has not been changed.";

  if (prefersHtml(req)) {
    res
      .status(200)
      .type("html")
      .send(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Checkout Canceled</title></head><body><h1>Checkout Canceled</h1><p>${message}</p></body></html>`,
      );
    return;
  }

  res.status(200).json({
    data: {
      status: "canceled",
      message,
    },
  });
}
