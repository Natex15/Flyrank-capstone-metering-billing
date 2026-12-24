import type { NextFunction, Request, Response } from "express";
import { AppError } from "../utils/app-error.js";
import { logDatabaseError, logServerError } from "../utils/safe-logger.js";

const UNAVAILABLE_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "08000",
  "08001",
  "08003",
  "08004",
  "08006",
  "53300",
  "57P01",
  "57P02",
  "57P03",
]);

interface BodyParserError {
  status?: unknown;
  statusCode?: unknown;
  type?: unknown;
}

interface BodyParserErrorResponse {
  statusCode: number;
  code: string;
  message: string;
}

interface CodedError {
  code?: unknown;
  message?: unknown;
}

function getBodyParserErrorResponse(
  err: unknown,
): BodyParserErrorResponse | null {
  if (typeof err !== "object" || err === null) {
    return null;
  }

  const candidate = err as BodyParserError;

  if (candidate.type === "entity.too.large") {
    return {
      statusCode: 413,
      code: "PAYLOAD_TOO_LARGE",
      message: "Request body exceeds the allowed size.",
    };
  }

  if (candidate.type === "charset.unsupported") {
    return {
      statusCode: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Request character encoding is not supported.",
    };
  }

  if (candidate.type === "encoding.unsupported") {
    return {
      statusCode: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Request content encoding is not supported.",
    };
  }

  if (
    candidate.type === "entity.parse.failed" ||
    (err instanceof SyntaxError &&
      (candidate.status === 400 || candidate.statusCode === 400))
  ) {
    return {
      statusCode: 400,
      code: "VALIDATION_ERROR",
      message: "Request body contains malformed JSON.",
    };
  }

  return null;
}

function isDatabaseUnavailableError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }

  const candidate = err as CodedError;
  if (
    typeof candidate.code === "string" &&
    UNAVAILABLE_ERROR_CODES.has(candidate.code)
  ) {
    return true;
  }

  if (typeof candidate.message === "string") {
    const msg = candidate.message.toLowerCase();
    return (
      msg.includes("connection terminated") ||
      msg.includes("connection timeout") ||
      msg.includes("timeout expired") ||
      msg.includes("timeout exceeded") ||
      msg.includes("connect etimedout") ||
      msg.includes("cannot connect") ||
      msg.includes("database unavailable")
    );
  }

  return false;
}

export function errorMiddleware(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof AppError) {
    if (err.headers) {
      for (const [headerName, headerValue] of Object.entries(err.headers)) {
        res.setHeader(headerName, headerValue);
      }
    }

    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    });
    return;
  }

  const bodyParserError = getBodyParserErrorResponse(err);
  if (bodyParserError) {
    res.status(bodyParserError.statusCode).json({
      error: {
        code: bodyParserError.code,
        message: bodyParserError.message,
      },
    });
    return;
  }

  if (isDatabaseUnavailableError(err)) {
    logDatabaseError("http_request", err, {
      method: req.method,
      path: req.path,
      status: 503,
    });
    res.status(503).json({
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "Required infrastructure is temporarily unavailable.",
      },
    });
    return;
  }

  logServerError("unhandled_request_error", err, {
    method: req.method,
    path: req.path,
    status: 500,
  });

  res.status(500).json({
    error: {
      code: "INTERNAL_SERVER_ERROR",
      message: "An unexpected error occurred.",
    },
  });
}
