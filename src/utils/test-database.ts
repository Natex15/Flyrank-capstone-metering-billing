export interface DatabaseTargetIdentity {
  host: string;
  port: string;
  database: string;
  supabaseProjectRef: string | null;
}

const LOOPBACK_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
  "0.0.0.0",
  "localhost.localdomain",
]);

const SUPABASE_DIRECT_DB_HOST_PATTERN = /^db\.([a-z0-9-]+)\.supabase\.co$/i;
const SUPABASE_HTTP_HOST_PATTERN = /^([a-z0-9-]+)\.supabase\.co$/i;

export function normalizeDatabaseHost(rawHostname: string): string {
  const cleaned = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");

  if (LOOPBACK_HOSTS.has(cleaned)) {
    return "localhost";
  }

  return cleaned;
}

export function isLoopbackDatabaseUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return normalizeDatabaseHost(parsed.hostname) === "localhost";
  } catch {
    return false;
  }
}

function extractSupabaseProjectRefFromDbUrl(
  parsed: URL,
  normalizedHost: string,
): string | null {
  const directMatch = SUPABASE_DIRECT_DB_HOST_PATTERN.exec(normalizedHost);
  if (directMatch?.[1]) {
    return directMatch[1].toLowerCase();
  }

  if (normalizedHost.endsWith(".pooler.supabase.com")) {
    const decodedUser = decodeURIComponent(parsed.username);
    const dotIndex = decodedUser.lastIndexOf(".");
    if (dotIndex > 0 && dotIndex < decodedUser.length - 1) {
      return decodedUser.slice(dotIndex + 1).trim().toLowerCase();
    }
  }

  const optionsParam = parsed.searchParams.get("options");
  if (optionsParam) {
    const projectMatch = /project=([a-z0-9-]+)/i.exec(optionsParam);
    if (projectMatch?.[1]) {
      return projectMatch[1].toLowerCase();
    }
  }

  return null;
}

export function extractSupabaseProjectRefFromHttpUrl(
  rawUrl: string,
): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const cleanedHost = parsed.hostname.trim().toLowerCase().replace(/\.+$/, "");
    const match = SUPABASE_HTTP_HOST_PATTERN.exec(cleanedHost);
    return match?.[1] ? match[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

export function parseDatabaseTarget(
  rawUrl: string,
  variableName: string,
): DatabaseTargetIdentity {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new Error(`${variableName} must be a non-empty PostgreSQL URL.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${variableName} must be a valid PostgreSQL connection URL.`);
  }

  if (
    (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") ||
    !parsed.hostname
  ) {
    throw new Error(`${variableName} must be a valid PostgreSQL connection URL.`);
  }

  const host = normalizeDatabaseHost(parsed.hostname);
  const port = parsed.port || "5432";

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(parsed.pathname);
  } catch {
    decodedPathname = parsed.pathname;
  }

  const database = decodedPathname.replace(/^\/+|\/+$/g, "") || "postgres";
  const supabaseProjectRef = extractSupabaseProjectRefFromDbUrl(parsed, host);

  return {
    host,
    port,
    database,
    supabaseProjectRef,
  };
}

export function areSameDatabaseTarget(
  left: DatabaseTargetIdentity,
  right: DatabaseTargetIdentity,
): boolean {
  // Supabase pooler URLs in the same region share a host/port/database and are
  // isolated by project ref (username suffix). Compare project refs directly when
  // both URLs identify a Supabase project.
  if (left.supabaseProjectRef !== null && right.supabaseProjectRef !== null) {
    return (
      left.supabaseProjectRef === right.supabaseProjectRef &&
      left.database === right.database
    );
  }

  return (
    left.host === right.host &&
    left.port === right.port &&
    left.database === right.database
  );
}

export interface TestDatabaseValidationInput {
  TEST_DATABASE_URL?: string;
  DATABASE_URL?: string;
  SUPABASE_URL?: string;
}

export function resolveAndValidateTestDatabaseUrl(
  envSource: TestDatabaseValidationInput,
): string {
  const rawTestUrl = envSource.TEST_DATABASE_URL?.trim();
  if (!rawTestUrl) {
    throw new Error(
      "TEST_DATABASE_URL is required to run automated tests. Configure a dedicated PostgreSQL test database isolated from DATABASE_URL.",
    );
  }

  const testTarget = parseDatabaseTarget(rawTestUrl, "TEST_DATABASE_URL");

  const rawAppUrl = envSource.DATABASE_URL?.trim();
  if (rawAppUrl) {
    const appTarget = parseDatabaseTarget(rawAppUrl, "DATABASE_URL");
    if (areSameDatabaseTarget(testTarget, appTarget)) {
      throw new Error(
        "TEST_DATABASE_URL must point to an isolated test database and must not target the same database as DATABASE_URL.",
      );
    }
  }

  const rawSupabaseUrl = envSource.SUPABASE_URL?.trim();
  if (rawSupabaseUrl && testTarget.supabaseProjectRef) {
    const appSupabaseRef = extractSupabaseProjectRefFromHttpUrl(rawSupabaseUrl);
    if (
      appSupabaseRef &&
      appSupabaseRef === testTarget.supabaseProjectRef &&
      testTarget.database === "postgres"
    ) {
      throw new Error(
        "TEST_DATABASE_URL must not target the application Supabase project configured in SUPABASE_URL.",
      );
    }
  }

  return rawTestUrl;
}
