import type { NextFunction, Request, Response } from "express";
import type { TenantRole } from "../types/express.d.js";
import { AppError } from "../utils/app-error.js";

export function requireRole(...allowedRoles: TenantRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new AppError(401, "UNAUTHORIZED", "Authentication is required."));
      return;
    }

    if (!allowedRoles.includes(req.auth.role)) {
      next(
        new AppError(
          403,
          "FORBIDDEN",
          "You do not have permission to perform this action.",
        ),
      );
      return;
    }

    next();
  };
}
