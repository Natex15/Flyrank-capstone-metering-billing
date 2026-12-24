import { pool } from "../src/config/database.js";
import { logScriptError, SafeScriptError } from "../src/utils/safe-logger.js";

interface DbTestRow {
  current_time: Date;
  database_name: string;
}

async function testDatabaseConnection(): Promise<void> {
  try {
    const result = await pool.query<DbTestRow>(
      `SELECT
          NOW() AS current_time,
          current_database() AS database_name;`,
    );

    const row = result.rows[0];
    if (!row) {
      throw new SafeScriptError(
        "EMPTY_RESULT",
        "Database test query returned no rows.",
      );
    }

    console.log("Database connection successful");
    console.log(`Database: ${row.database_name}`);
    console.log(`Current time: ${row.current_time.toISOString()}`);
  } catch (error) {
    logScriptError("db_test", "connect", error);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

await testDatabaseConnection();
