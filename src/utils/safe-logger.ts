import { AppError } from "./app-error.js";

export type SafeLogFieldValue = string | number | boolean | null | undefined;
export type SafeLogFields = Record<string, SafeLogFieldValue>;

const SAFE_CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_UNQUOTED_VALUE_PATTERN = /^[A-Za-z0-9_.:/-]{1,128}$/;

export class SafeScriptError extends Error {
  public readonly code: string;

  constructor(code: string, safeMessage: string) {
    super(safeMessage);
    this.name = "SafeScriptError";
    this.code = SAFE_CODE_PATTERN.test(code) ? code : "SCRIPT_ERROR";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function redactSensitiveText(input: string, maxLength = 256): string {
  const collapsed = input
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  const redacted = collapsed
    .replace(/Bearer\s+[^\s,;'"`]+/gi, "Bearer [REDACTED]")
    .replace(
      /(authorization\s*[:=]\s*)(?:Bearer\s+)?[^\s,;'"`]+/gi,
      "$1[REDACTED]",
    )
    .replace(/postgres(?:ql)?:\/\/[^\s'"`]+/gi, "postgresql://[REDACTED]")
    .replace(/\b(?:sk|rk|pk)_(?:test|live)_[A-Za-z0-9]+\b/g, "[REDACTED]")
    .replace(/\bwhsec_[A-Za-z0-9]+\b/g, "[REDACTED]")
    .replace(
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*\b/g,
      "[REDACTED]",
    )
    .replace(
      /\b(password|passwd|secret|token|apikey|api_key)\s*[:=]\s*[^\s,;'"`]+/gi,
      "$1=[REDACTED]",
    );

  if (redacted.length <= maxLength) {
    return redacted;
  }

  return `${redacted.slice(0, Math.max(0, maxLength - 3))}...`;
}

export function extractSafeErrorCode(error: unknown): string {
  if (error instanceof AppError) {
    return SAFE_CODE_PATTERN.test(error.code) ? error.code : "APP_ERROR";
  }

  if (error instanceof SafeScriptError) {
    return error.code;
  }

  if (typeof error === "object" && error !== null) {
    const candidate = error as {
      code?: unknown;
      type?: unknown;
      name?: unknown;
      statusCode?: unknown;
    };

    if (
      typeof candidate.code === "string" &&
      SAFE_CODE_PATTERN.test(candidate.code)
    ) {
      return candidate.code;
    }

    if (
      typeof candidate.type === "string" &&
      candidate.type.startsWith("Stripe") &&
      SAFE_CODE_PATTERN.test(candidate.type)
    ) {
      return candidate.type;
    }

    if (
      typeof candidate.name === "string" &&
      SAFE_CODE_PATTERN.test(candidate.name)
    ) {
      return candidate.name;
    }
  }

  return "UNKNOWN_ERROR";
}

function formatSafeFieldValue(value: string | number | boolean | null): string {
  if (value === null) {
    return "null";
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  const sanitized = redactSensitiveText(value);
  if (SAFE_UNQUOTED_VALUE_PATTERN.test(sanitized)) {
    return sanitized;
  }

  return JSON.stringify(sanitized);
}

export function formatSafeLogLine(tag: string, fields: SafeLogFields): string {
  const safeTag = SAFE_CODE_PATTERN.test(tag) ? tag : "LOG";
  const parts: string[] = [];

  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) {
      continue;
    }
    if (!SAFE_CODE_PATTERN.test(key)) {
      continue;
    }
    parts.push(`${key}=${formatSafeFieldValue(value)}`);
  }

  return parts.length > 0 ? `[${safeTag}] ${parts.join(" ")}` : `[${safeTag}]`;
}

export function logDatabaseError(
  operation: string,
  error: unknown,
  extra?: SafeLogFields,
): void {
  console.error(
    formatSafeLogLine("DATABASE_ERROR", {
      operation,
      code: extractSafeErrorCode(error),
      ...extra,
    }),
  );
}

export function logServerError(
  operation: string,
  error: unknown,
  extra?: SafeLogFields,
): void {
  console.error(
    formatSafeLogLine("SERVER_ERROR", {
      operation,
      code: extractSafeErrorCode(error),
      ...extra,
    }),
  );
}

export function logScriptError(
  scope: string,
  operation: string,
  error: unknown,
  extra?: SafeLogFields,
): void {
  if (error instanceof SafeScriptError) {
    console.error(
      formatSafeLogLine("SCRIPT_ERROR", {
        scope,
        operation,
        code: error.code,
        reason: error.message,
        ...extra,
      }),
    );
    return;
  }

  console.error(
    formatSafeLogLine("SCRIPT_ERROR", {
      scope,
      operation,
      code: extractSafeErrorCode(error),
      ...extra,
    }),
  );
}
