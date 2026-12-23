import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { env } from "./env.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultSupabaseCaPath = path.resolve(
  __dirname,
  "../../database/certs/prod-ca-2021.crt",
);

function buildConnectionString(rawUrl: string): string {
  const url = new URL(rawUrl);
  // Manage TLS explicitly via the Pool ssl option so URL SSL params cannot override it.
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

function buildSslConfig(): { rejectUnauthorized: true; ca?: string } {
  const caPath =
    env.DATABASE_SSL_CA_PATH ??
    (existsSync(defaultSupabaseCaPath) ? defaultSupabaseCaPath : undefined);

  return {
    rejectUnauthorized: true,
    ...(caPath ? { ca: readFileSync(caPath, "utf8") } : {}),
  };
}

export const pool = new Pool({
  connectionString: buildConnectionString(env.DATABASE_URL),
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 20000,
  ssl: buildSslConfig(),
});

pool.on("error", (err) => {
  console.error("Unexpected idle PostgreSQL client error:", err.message);
});
