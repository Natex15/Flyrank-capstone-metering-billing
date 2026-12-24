import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import app from "../src/app.js";
import { pool } from "../src/config/database.js";
import { checkDatabaseReadiness } from "../src/controllers/health.controller.js";

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await pool.end();
});

describe("GET /health", () => {
  it("returns 200 with service health payload", async () => {
    const response = await request(app).get("/health");

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toMatch(/application\/json/);
    expect(response.body.data).toBeDefined();
    expect(response.body.data.status).toBe("ok");
    expect(response.body.data.service).toBe("usage-metering-billing-engine");
    expect(typeof response.body.data.timestamp).toBe("string");
    expect(Number.isNaN(Date.parse(response.body.data.timestamp))).toBe(false);
    expect(new Date(response.body.data.timestamp).toISOString()).toBe(
      response.body.data.timestamp,
    );
  });
});

describe("GET /ready", () => {
  it("returns 200 when PostgreSQL is reachable without authentication or creating usage events", async () => {
    const beforeCountResult = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM usage_events;",
    );
    const beforeCount = Number(beforeCountResult.rows[0]?.count ?? "0");

    const response = await request(app).get("/ready");

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toMatch(/application\/json/);
    expect(response.body).toEqual({
      data: {
        status: "ready",
        database: "connected",
      },
    });

    const afterCountResult = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM usage_events;",
    );
    const afterCount = Number(afterCountResult.rows[0]?.count ?? "0");
    expect(afterCount).toBe(beforeCount);
  });

  it("returns 503 without leaking sensitive database details when PostgreSQL is unavailable", async () => {
    const errorLogSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    vi.spyOn(pool, "query").mockRejectedValueOnce(
      Object.assign(
        new Error(
          "FATAL: password authentication failed for postgresql://secret_user:topsecret@db.example.supabase.co:5432/postgres",
        ),
        { code: "28P01" },
      ),
    );

    const response = await request(app).get("/ready");

    expect(response.status).toBe(503);
    expect(response.headers["content-type"]).toMatch(/application\/json/);
    expect(response.body).toEqual({
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "Database is temporarily unavailable.",
      },
    });

    const serializedBody = JSON.stringify(response.body);
    expect(serializedBody).not.toContain("postgresql://");
    expect(serializedBody).not.toContain("topsecret");
    expect(serializedBody).not.toContain("28P01");

    expect(errorLogSpy).toHaveBeenCalledTimes(1);
    const loggedLine = String(errorLogSpy.mock.calls[0]?.[0] ?? "");
    expect(loggedLine).toBe(
      "[DATABASE_ERROR] operation=readiness_check code=28P01",
    );
    expect(loggedLine).not.toContain("topsecret");
    expect(loggedLine).not.toContain("postgresql://");
  });

  it("fails with bounded timeout when PostgreSQL stalls", async () => {
    vi.spyOn(pool, "query").mockImplementationOnce(
      (() => new Promise(() => {})) as never,
    );

    const start = Date.now();
    await expect(checkDatabaseReadiness(50)).rejects.toThrow(
      "Database readiness check timed out.",
    );
    const elapsedMs = Date.now() - start;
    expect(elapsedMs).toBeLessThan(1_000);
  });
});
