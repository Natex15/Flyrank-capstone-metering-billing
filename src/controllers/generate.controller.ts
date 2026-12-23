import type { Request, Response } from "express";
import {
  emptyQuerySchema,
  formatZodValidationDetails,
  generateSchema,
  idempotencyKeySchema,
} from "../schemas/generate.schema.js";
import { recordUsage } from "../services/meter.service.js";
import { AppError } from "../utils/app-error.js";

export async function postGenerate(req: Request, res: Response): Promise<void> {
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

  const parsedBody = generateSchema.safeParse(req.body);
  if (!parsedBody.success) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Request validation failed.",
      formatZodValidationDetails(parsedBody.error, "body"),
    );
  }

  const result = await recordUsage(
    req.auth.tenantId,
    parsedIdempotencyKey.data,
    parsedBody.data,
  );

  res.status(200).json(result);
}
