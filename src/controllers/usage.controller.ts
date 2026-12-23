import type { Request, Response } from "express";
import {
  emptyQuerySchema,
  formatZodValidationDetails,
} from "../schemas/generate.schema.js";
import { getTenantMonthlyUsage } from "../services/usage.service.js";
import { AppError } from "../utils/app-error.js";

export async function getUsage(req: Request, res: Response): Promise<void> {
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

  const result = await getTenantMonthlyUsage(req.auth.tenantId);
  res.status(200).json(result);
}
