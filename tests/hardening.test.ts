import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { stripe } from "../src/config/stripe.js";
import { errorMiddleware } from "../src/middleware/error.middleware.js";
import {
  extractSafeErrorCode,
  logDatabaseError,
  logScriptError,
  redactSensitiveText,
  SafeScriptError,
} from "../src/utils/safe-logger.js";
import { resolveAndValidateTestDatabaseUrl } from "../src/utils/test-database.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Test database isolation guard", () => {
  it("rejects missing or blank TEST_DATABASE_URL", () => {
    expect(() =>
      resolveAndValidateTestDatabaseUrl({
        DATABASE_URL: "postgresql://user:pass@localhost:5432/app",
      }),
    ).toThrow(/TEST_DATABASE_URL is required/);

    expect(() =>
      resolveAndValidateTestDatabaseUrl({
        TEST_DATABASE_URL: "   ",
        DATABASE_URL: "postgresql://user:pass@localhost:5432/app",
      }),
    ).toThrow(/TEST_DATABASE_URL is required/);
  });

  it("rejects malformed TEST_DATABASE_URL without echoing credentials", () => {
    expect(() =>
      resolveAndValidateTestDatabaseUrl({
        TEST_DATABASE_URL: "http://secretuser:secretpass@localhost:5432/test",
      }),
    ).toThrow(/valid PostgreSQL connection URL/);

    try {
      resolveAndValidateTestDatabaseUrl({
        TEST_DATABASE_URL: "http://secretuser:secretpass@localhost:5432/test",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).not.toContain("secretpass");
      expect(message).not.toContain("secretuser");
    }
  });

  it("rejects identical databases even when URL formatting, protocol, port, loopback alias, or credentials differ", () => {
    const appUrl = "postgresql://app_user:app_pass@127.0.0.1:5432/app_db";

    // Identical string
    expect(() =>
      resolveAndValidateTestDatabaseUrl({
        DATABASE_URL: appUrl,
        TEST_DATABASE_URL: appUrl,
      }),
    ).toThrow(/isolated test database/);

    // Different protocol, implicit port, localhost alias, query params, different credentials
    expect(() =>
      resolveAndValidateTestDatabaseUrl({
        DATABASE_URL: appUrl,
        TEST_DATABASE_URL:
          "postgres://other_user:other_pass@LOCALHOST/app_db?sslmode=disable",
      }),
    ).toThrow(/isolated test database/);

    // IPv6 loopback vs IPv4 loopback
    expect(() =>
      resolveAndValidateTestDatabaseUrl({
        DATABASE_URL: appUrl,
        TEST_DATABASE_URL: "postgresql://postgres:postgres@[::1]:5432/app_db/",
      }),
    ).toThrow(/isolated test database/);
  });

  it("rejects Supabase direct vs pooler URLs targeting the same Supabase project", () => {
    expect(() =>
      resolveAndValidateTestDatabaseUrl({
        DATABASE_URL:
          "postgresql://postgres.projref123:pass@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
        TEST_DATABASE_URL:
          "postgresql://postgres:pass@db.projref123.supabase.co:5432/postgres",
      }),
    ).toThrow(/isolated test database/);

    // Also blocks matching SUPABASE_URL even if DATABASE_URL is absent
    expect(() =>
      resolveAndValidateTestDatabaseUrl({
        SUPABASE_URL: "https://projref123.supabase.co",
        TEST_DATABASE_URL:
          "postgresql://postgres.projref123:pass@aws-0-us-east-1.pooler.supabase.com:5432/postgres",
      }),
    ).toThrow(/SUPABASE_URL/);
  });

  it("allows a dedicated isolated test database on another port, database name, or Supabase project", () => {
    expect(
      resolveAndValidateTestDatabaseUrl({
        DATABASE_URL:
          "postgresql://postgres.appref:pass@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
        SUPABASE_URL: "https://appref.supabase.co",
        TEST_DATABASE_URL:
          "postgresql://postgres:postgres@127.0.0.1:5433/metering_billing_test",
      }),
    ).toBe("postgresql://postgres:postgres@127.0.0.1:5433/metering_billing_test");

    expect(
      resolveAndValidateTestDatabaseUrl({
        DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/app_db",
        TEST_DATABASE_URL:
          "postgresql://postgres:postgres@localhost:5432/app_db_test",
      }),
    ).toBe("postgresql://postgres:postgres@localhost:5432/app_db_test");

    expect(
      resolveAndValidateTestDatabaseUrl({
        DATABASE_URL:
          "postgresql://postgres.appref:pass@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
        SUPABASE_URL: "https://appref.supabase.co",
        TEST_DATABASE_URL:
          "postgresql://postgres.testref:pass@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      }),
    ).toBe(
      "postgresql://postgres.testref:pass@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
    );
  });
});

describe("Test-mode Stripe network guard", () => {
  it("blocks unmocked live Stripe network requests during automated tests", async () => {
    let caughtError: unknown;
    try {
      await stripe.prices.retrieve("price_123");
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeDefined();
    const detailMessage = (caughtError as { detail?: { message?: string } })
      ?.detail?.message;
    expect(detailMessage).toMatch(
      /Live Stripe API requests are blocked during automated tests/,
    );
  });
});

describe("Sanitized production error logging", () => {
  it("logs only safe operation and error code for database errors", () => {
    const errorLogSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const rawDbError = Object.assign(
      new Error(
        "Connection failed for postgresql://admin:supersecret@db.host:5432/postgres with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig",
      ),
      { code: "ECONNRESET" },
    );

    logDatabaseError("idle_client", rawDbError);

    expect(errorLogSpy).toHaveBeenCalledWith(
      "[DATABASE_ERROR] operation=idle_client code=ECONNRESET",
    );
  });

  it("redacts bearer tokens, authorization headers, database URLs, Stripe keys, and webhook secrets", () => {
    const raw = [
      "Authorization: Bearer eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJhYmMifQ.signature123",
      "db=postgresql://user:pass@db.example.com:5432/postgres",
      "key=sk_test_51SecretKeyValue12345",
      "webhook=whsec_1234567890abcdef",
    ].join(" ");

    const redacted = redactSensitiveText(raw);

    expect(redacted).not.toContain("eyJhbGci");
    expect(redacted).not.toContain("signature123");
    expect(redacted).not.toContain("user:pass");
    expect(redacted).not.toContain("sk_test_51SecretKeyValue12345");
    expect(redacted).not.toContain("whsec_1234567890abcdef");
  });

  it("logs sanitized metadata without leaking secrets on unhandled 500 errors in errorMiddleware", async () => {
    const errorLogSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const testApp = express();
    testApp.get("/secret-boom", () => {
      throw new Error(
        "Failed with Authorization: Bearer secret-jwt and sk_test_1234567890 and postgresql://u:p@host:5432/db",
      );
    });
    testApp.use(errorMiddleware);

    const response = await request(testApp)
      .get("/secret-boom?token=sensitive-query-value")
      .set("Authorization", "Bearer top-secret-bearer");

    expect(response.status).toBe(500);
    expect(errorLogSpy).toHaveBeenCalledTimes(1);

    const loggedLine = String(errorLogSpy.mock.calls[0]?.[0] ?? "");
    expect(loggedLine).toContain("[SERVER_ERROR]");
    expect(loggedLine).toContain("operation=unhandled_request_error");
    expect(loggedLine).toContain("code=Error");
    expect(loggedLine).toContain("path=/secret-boom");
    expect(loggedLine).not.toContain("top-secret-bearer");
    expect(loggedLine).not.toContain("sensitive-query-value");
    expect(loggedLine).not.toContain("sk_test_1234567890");
    expect(loggedLine).not.toContain("postgresql://");
  });

  it("extracts Stripe error types without leaking raw messages and logs safe script errors cleanly", () => {
    const errorLogSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const stripeLikeError = Object.assign(
      new Error("Invalid API Key provided: sk_test_secret12345"),
      { type: "StripeAuthenticationError" },
    );

    expect(extractSafeErrorCode(stripeLikeError)).toBe(
      "StripeAuthenticationError",
    );

    logScriptError("db_stripe_price", "configure_stripe_price", stripeLikeError);
    expect(errorLogSpy).toHaveBeenCalledWith(
      "[SCRIPT_ERROR] scope=db_stripe_price operation=configure_stripe_price code=StripeAuthenticationError",
    );

    errorLogSpy.mockClear();
    logScriptError(
      "db_stripe_price",
      "configure_stripe_price",
      new SafeScriptError(
        "INACTIVE_STRIPE_PRICE",
        "Configured Stripe Pro price is not active.",
      ),
    );
    expect(errorLogSpy).toHaveBeenCalledWith(
      '[SCRIPT_ERROR] scope=db_stripe_price operation=configure_stripe_price code=INACTIVE_STRIPE_PRICE reason="Configured Stripe Pro price is not active."',
    );
  });
});
