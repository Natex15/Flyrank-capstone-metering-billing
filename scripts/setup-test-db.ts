import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { Pool, type PoolClient } from "pg";
import { logScriptError, SafeScriptError } from "../src/utils/safe-logger.js";
import {
  isLoopbackDatabaseUrl,
  resolveAndValidateTestDatabaseUrl,
} from "../src/utils/test-database.js";
import { existsSync, readFileSync } from "node:fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.resolve(__dirname, "../database/migrations");
const seedFilePath = path.resolve(
  __dirname,
  "../database/seeds/001_seed_demo_data.sql",
);
const defaultSupabaseCaPath = path.resolve(
  __dirname,
  "../database/certs/prod-ca-2021.crt",
);

const EXPLICIT_TLS_MODES = new Set(["require", "verify-ca", "verify-full"]);

interface MigrationRow {
  filename: string;
}

function buildTestPool(testDatabaseUrl: string): Pool {
  const parsed = new URL(testDatabaseUrl);
  const sslMode = parsed.searchParams.get("sslmode")?.trim().toLowerCase();

  for (const parameter of [
    "sslmode",
    "sslcert",
    "sslkey",
    "sslrootcert",
    "ssl",
  ]) {
    parsed.searchParams.delete(parameter);
  }

  const caPathOverride = process.env.DATABASE_SSL_CA_PATH?.trim() || undefined;
  let ssl: false | { rejectUnauthorized: true; ca?: string };

  if (isLoopbackDatabaseUrl(testDatabaseUrl)) {
    ssl =
      sslMode && EXPLICIT_TLS_MODES.has(sslMode)
        ? {
            rejectUnauthorized: true,
            ...(caPathOverride
              ? { ca: readFileSync(caPathOverride, "utf8") }
              : {}),
          }
        : false;
  } else {
    const caPath =
      caPathOverride ??
      (existsSync(defaultSupabaseCaPath) ? defaultSupabaseCaPath : undefined);
    ssl = {
      rejectUnauthorized: true,
      ...(caPath ? { ca: readFileSync(caPath, "utf8") } : {}),
    };
  }

  return new Pool({
    connectionString: parsed.toString(),
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 20000,
    ssl,
  });
}

async function ensureSupabaseCompatibleTestPrerequisites(
  client: PoolClient,
): Promise<void> {
  await client.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;

      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
    END
    $$;
  `);

  const authUsersCheck = await client.query<{ exists: string | null }>(
    "SELECT to_regclass('auth.users')::text AS exists;",
  );

  if (!authUsersCheck.rows[0]?.exists) {
    await client.query(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid()
      );
    `);
  }
}

async function ensureMigrationsTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY;

    REVOKE ALL ON TABLE schema_migrations
    FROM anon, authenticated;
  `);
}

async function setupTestDatabase(): Promise<void> {
  dotenv.config({ quiet: true });

  let pool: Pool | undefined;
  let client: PoolClient | undefined;

  try {
    let testDatabaseUrl: string;
    try {
      testDatabaseUrl = resolveAndValidateTestDatabaseUrl(process.env);
    } catch (error) {
      throw new SafeScriptError(
        "INVALID_TEST_DATABASE_CONFIG",
        error instanceof Error
          ? error.message
          : "TEST_DATABASE_URL validation failed.",
      );
    }

    pool = buildTestPool(testDatabaseUrl);
    client = await pool.connect();

    await ensureSupabaseCompatibleTestPrerequisites(client);
    await ensureMigrationsTable(client);

    const entries = await readdir(migrationsDir);
    const migrationFiles = entries
      .filter((entry) => entry.endsWith(".sql"))
      .sort((a, b) => a.localeCompare(b));

    const appliedResult = await client.query<MigrationRow>(
      "SELECT filename FROM schema_migrations;",
    );
    const appliedSet = new Set(appliedResult.rows.map((row) => row.filename));

    let appliedCount = 0;

    for (const filename of migrationFiles) {
      if (appliedSet.has(filename)) {
        continue;
      }

      const filePath = path.join(migrationsDir, filename);
      const sql = await readFile(filePath, "utf8");

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (filename) VALUES ($1);",
          [filename],
        );
        await client.query("COMMIT");
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Ignore rollback error if connection dropped.
        }
        logScriptError("db_test_setup", "apply_migration", error, { filename });
        process.exitCode = 1;
        return;
      }

      console.log(`Applied ${filename}`);
      appliedCount += 1;
    }

    const label = appliedCount === 1 ? "migration" : "migrations";
    console.log(`Test database: ${appliedCount} ${label} applied.`);

    const seedSql = await readFile(seedFilePath, "utf8");
    await client.query("BEGIN");
    try {
      await client.query(seedSql);
      await client.query("COMMIT");
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback error if connection dropped.
      }
      logScriptError("db_test_setup", "run_seed", error);
      process.exitCode = 1;
      return;
    }

    console.log("Test database seed data applied successfully.");
  } catch (error) {
    logScriptError("db_test_setup", "setup", error);
    process.exitCode = 1;
  } finally {
    client?.release();
    if (pool) {
      await pool.end();
    }
  }
}

await setupTestDatabase();
