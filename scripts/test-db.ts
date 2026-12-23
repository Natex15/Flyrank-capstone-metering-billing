import { pool } from "../src/config/database.js";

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
      throw new Error("Database test query returned no rows.");
    }

    console.log("Database connection successful");
    console.log(`Database: ${row.database_name}`);
    console.log(`Current time: ${row.current_time.toISOString()}`);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown database error";
    console.error("Database connection failed:", message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

await testDatabaseConnection();
