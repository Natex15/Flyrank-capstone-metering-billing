import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PoolClient } from "pg";
import { pool } from "../src/config/database.js";
import { logScriptError } from "../src/utils/safe-logger.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.resolve(__dirname, "../database/migrations");

interface MigrationRow {
  filename: string;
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

async function runMigrations(): Promise<void> {
  let client: PoolClient | undefined;

  try {
    client = await pool.connect();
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
        logScriptError("db_migrate", "apply_migration", error, { filename });
        process.exitCode = 1;
        return;
      }

      console.log(`Applied ${filename}`);
      appliedCount += 1;
    }

    if (appliedCount > 0) {
      console.log("");
    }
    const label = appliedCount === 1 ? "migration" : "migrations";
    console.log(`${appliedCount} ${label} applied.`);
  } catch (error) {
    logScriptError("db_migrate", "run_migrations", error);
    process.exitCode = 1;
  } finally {
    client?.release();
    await pool.end();
  }
}

await runMigrations();
