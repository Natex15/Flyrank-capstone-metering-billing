import dotenv from "dotenv";
import { resolveAndValidateTestDatabaseUrl } from "../src/utils/test-database.js";

const CONFIGURED_TEST_DB_SYMBOL = Symbol.for(
  "flyrank.metering_billing.configured_test_db",
);

interface ConfiguredTestDbState {
  originalDatabaseUrl?: string;
  testDatabaseUrl: string;
}

const processWithState = process as unknown as Record<
  symbol,
  ConfiguredTestDbState | undefined
>;

dotenv.config({ quiet: true });

const existingState = processWithState[CONFIGURED_TEST_DB_SYMBOL];
const comparisonDatabaseUrl = existingState
  ? existingState.originalDatabaseUrl
  : process.env.DATABASE_URL;

const validatedTestDatabaseUrl = resolveAndValidateTestDatabaseUrl({
  TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
  DATABASE_URL: comparisonDatabaseUrl,
  SUPABASE_URL: process.env.SUPABASE_URL,
});

if (!existingState) {
  processWithState[CONFIGURED_TEST_DB_SYMBOL] = {
    originalDatabaseUrl: comparisonDatabaseUrl,
    testDatabaseUrl: validatedTestDatabaseUrl,
  };
}

process.env.DATABASE_URL = validatedTestDatabaseUrl;
process.env.NODE_ENV = "test";
