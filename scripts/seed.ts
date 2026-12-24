import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PoolClient } from "pg";
import { pool } from "../src/config/database.js";
import { logScriptError } from "../src/utils/safe-logger.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const seedFilePath = path.resolve(
  __dirname,
  "../database/seeds/001_seed_demo_data.sql",
);

async function runSeed(): Promise<void> {
  let client: PoolClient | undefined;

  try {
    const sql = await readFile(seedFilePath, "utf8");
    client = await pool.connect();

    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("COMMIT");
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback error if connection dropped.
      }
      throw error;
    }

    console.log("Seed data applied successfully.");
  } catch (error) {
    logScriptError("db_seed", "run_seed", error);
    process.exitCode = 1;
  } finally {
    client?.release();
    await pool.end();
  }
}

await runSeed();
