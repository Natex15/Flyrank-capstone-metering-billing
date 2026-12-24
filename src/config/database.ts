import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, type PoolConfig } from "pg";
import { logDatabaseError } from "../utils/safe-logger.js";
import { isLoopbackDatabaseUrl } from "../utils/test-database.js";
import { env } from "./env.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultSupabaseCaPath = path.resolve(
  __dirname,
  "../../database/certs/prod-ca-2021.crt",
);

const EXPLICIT_TLS_MODES = new Set(["require", "verify-ca", "verify-full"]);

export function buildConnectionString(rawUrl: string): string {
  const url = new URL(rawUrl);
  // Manage TLS explicitly via the Pool ssl option so URL SSL params cannot weaken remote TLS.
  for (const parameter of [
    "sslmode",
    "sslcert",
    "sslkey",
    "sslrootcert",
    "ssl",
  ]) {
    url.searchParams.delete(parameter);
  }
  return url.toString();
}

export function buildSslConfig(
  rawUrl: string,
  caPathOverride?: string,
): false | { rejectUnauthorized: true; ca?: string } {
  const parsed = new URL(rawUrl);

  if (isLoopbackDatabaseUrl(rawUrl)) {
    const sslMode = parsed.searchParams.get("sslmode")?.trim().toLowerCase();
    if (!sslMode || !EXPLICIT_TLS_MODES.has(sslMode)) {
      return false;
    }

    return {
      rejectUnauthorized: true,
      ...(caPathOverride ? { ca: readFileSync(caPathOverride, "utf8") } : {}),
    };
  }

  const caPath =
    caPathOverride ??
    (existsSync(defaultSupabaseCaPath) ? defaultSupabaseCaPath : undefined);

  return {
    rejectUnauthorized: true,
    ...(caPath ? { ca: readFileSync(caPath, "utf8") } : {}),
  };
}

export function buildDatabasePoolConfig(
  rawUrl: string,
  caPathOverride?: string,
): PoolConfig {
  return {
    connectionString: buildConnectionString(rawUrl),
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 20000,
    ssl: buildSslConfig(rawUrl, caPathOverride),
  };
}

export const pool = new Pool(
  buildDatabasePoolConfig(env.DATABASE_URL, env.DATABASE_SSL_CA_PATH),
);

pool.on("error", (err) => {
  logDatabaseError("idle_client", err);
});
