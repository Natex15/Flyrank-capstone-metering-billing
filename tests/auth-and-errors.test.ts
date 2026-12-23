import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { supabase } from "../src/config/supabase.js";
import * as membershipRepository from "../src/repositories/membership.repository.js";
import { requireAuth } from "../src/middleware/auth.middleware.js";
import { requireRole } from "../src/middleware/role.middleware.js";
import { errorMiddleware } from "../src/middleware/error.middleware.js";
import { getUtcMonthPeriod } from "../src/utils/utc-period.js";
import app from "../src/app.js";

vi.mock("../src/repositories/membership.repository.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../src/repositories/membership.repository.js")
    >();
  return {
    ...actual,
    findMembershipByUserId: vi.fn(actual.findMembershipByUserId),
  };
});

const mockedFindMembership = vi.mocked(
  membershipRepository.findMembershipByUserId,
);

afterEach(() => {
  vi.restoreAllMocks();
  mockedFindMembership.mockReset();
});

describe("UTC month boundary calculation", () => {
  it("computes [start, end) for standard months and year rollovers", () => {
    const dec = getUtcMonthPeriod(new Date("2026-12-31T23:59:59.999Z"));
    expect(dec.start.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(dec.end.toISOString()).toBe("2027-01-01T00:00:00.000Z");

    const febLeap = getUtcMonthPeriod(new Date("2028-02-29T12:00:00.000Z"));
    expect(febLeap.start.toISOString()).toBe("2028-02-01T00:00:00.000Z");
    expect(febLeap.end.toISOString()).toBe("2028-03-01T00:00:00.000Z");
  });
});

describe("Role authorization and error middleware", () => {
  it("allows owner and rejects member on owner-only routes", async () => {
    const testApp = express();
    testApp.post(
      "/owner-only",
      (req, _res, next) => {
        const roleHeader = req.headers["x-test-role"];
        req.auth = {
          userId: "00000000-0000-4000-8000-000000000001",
          tenantId: "11111111-1111-4111-8111-111111111111",
          role: roleHeader === "member" ? "member" : "owner",
        };
        next();
      },
      requireRole("owner"),
      (_req, res) => {
        res.status(200).json({ data: { allowed: true } });
      },
    );
    testApp.use(errorMiddleware);

    const ownerResponse = await request(testApp)
      .post("/owner-only")
      .set("x-test-role", "owner");
    expect(ownerResponse.status).toBe(200);
    expect(ownerResponse.body).toEqual({ data: { allowed: true } });

    const memberResponse = await request(testApp)
      .post("/owner-only")
      .set("x-test-role", "member");
    expect(memberResponse.status).toBe(403);
    expect(memberResponse.body.error.code).toBe("FORBIDDEN");
  });

  it("returns 404 in standard error format for unknown routes", async () => {
    const response = await request(app).get("/does-not-exist");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "The requested route does not exist.",
      },
    });
  });

  it("keeps Supabase auth infrastructure errors separate from invalid credentials (503 vs 401)", async () => {
    vi.spyOn(supabase.auth, "getClaims").mockResolvedValueOnce({
      data: null,
      error: Object.assign(new Error("fetch failed"), {
        name: "AuthRetryableFetchError",
        status: 0,
      }) as never,
    });

    const response = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer some-token");

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("SERVICE_UNAVAILABLE");
  });

  it("rejects forged JWT with unsupported alg claim as 401 instead of 503", async () => {
    vi.spyOn(supabase.auth, "getClaims").mockRejectedValueOnce(
      new Error("Invalid alg claim"),
    );

    const response = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer forged-alg-token");

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("returns 503 instead of 401/403 when membership DB lookup encounters a connection error", async () => {
    vi.spyOn(supabase.auth, "getClaims").mockResolvedValueOnce({
      data: {
        claims: { sub: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
        header: { alg: "ES256", typ: "JWT" },
        signature: new Uint8Array(),
      } as never,
      error: null,
    });

    mockedFindMembership.mockRejectedValueOnce(
      Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), {
        code: "ECONNREFUSED",
      }),
    );

    const response = await request(app)
      .get("/usage")
      .set("Authorization", "Bearer valid-token");

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("SERVICE_UNAVAILABLE");
    expect(JSON.stringify(response.body)).not.toContain("ECONNREFUSED");
    expect(JSON.stringify(response.body)).not.toContain("5432");
  });

  it("returns generic 500 without leaking internal SQL errors or stack traces", async () => {
    const testApp = express();
    testApp.get("/boom", () => {
      throw new Error(
        "FATAL: password authentication failed for postgresql://secret@host:5432/db",
      );
    });
    testApp.use(errorMiddleware);

    const response = await request(testApp).get("/boom");

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred.",
      },
    });
    expect(JSON.stringify(response.body)).not.toContain("postgresql://");
    expect(JSON.stringify(response.body)).not.toContain("password");
  });

  it("returns 400 VALIDATION_ERROR for malformed JSON bodies on authenticated requests", async () => {
    const testApp = express();
    testApp.post(
      "/json-test",
      requireAuth,
      express.json(),
      (_req, res) => {
        res.status(200).json({ data: { ok: true } });
      },
    );
    testApp.use(errorMiddleware);

    vi.spyOn(supabase.auth, "getClaims").mockResolvedValueOnce({
      data: {
        claims: { sub: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
        header: { alg: "ES256", typ: "JWT" },
        signature: new Uint8Array(),
      } as never,
      error: null,
    });
    mockedFindMembership.mockResolvedValueOnce({
      userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      tenantId: "11111111-1111-4111-8111-111111111111",
      role: "owner",
    });

    const response = await request(testApp)
      .post("/json-test")
      .set("Authorization", "Bearer valid-token")
      .set("Content-Type", "application/json")
      .send('{"inputTokens": 100,');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("returns 413 PAYLOAD_TOO_LARGE for oversized JSON request bodies", async () => {
    vi.spyOn(supabase.auth, "getClaims").mockResolvedValueOnce({
      data: {
        claims: { sub: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
        header: { alg: "ES256", typ: "JWT" },
        signature: new Uint8Array(),
      } as never,
      error: null,
    });
    mockedFindMembership.mockResolvedValueOnce({
      userId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      tenantId: "11111111-1111-4111-8111-111111111111",
      role: "owner",
    });

    const oversizedBody = JSON.stringify({
      inputTokens: 100,
      cachedInputTokens: 0,
      outputTokens: 50,
      reasoningTokens: 0,
      padding: "x".repeat(150_000),
    });

    const response = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer valid-token")
      .set("Idempotency-Key", "oversized-body-test")
      .set("Content-Type", "application/json")
      .send(oversizedBody);

    expect(response.status).toBe(413);
    expect(response.body).toEqual({
      error: {
        code: "PAYLOAD_TOO_LARGE",
        message: "Request body exceeds the allowed size.",
      },
    });
  });

  it("returns 415 UNSUPPORTED_MEDIA_TYPE for unsupported request charset and content encoding", async () => {
    const validPayload = JSON.stringify({
      inputTokens: 100,
      cachedInputTokens: 0,
      outputTokens: 50,
      reasoningTokens: 0,
    });

    vi.spyOn(supabase.auth, "getClaims").mockResolvedValueOnce({
      data: {
        claims: { sub: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" },
        header: { alg: "ES256", typ: "JWT" },
        signature: new Uint8Array(),
      } as never,
      error: null,
    });
    mockedFindMembership.mockResolvedValueOnce({
      userId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      tenantId: "11111111-1111-4111-8111-111111111111",
      role: "owner",
    });

    const charsetResponse = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer valid-token")
      .set("Idempotency-Key", "unsupported-charset-test")
      .set("Content-Type", "application/json; charset=iso-8859-1")
      .send(validPayload);

    expect(charsetResponse.status).toBe(415);
    expect(charsetResponse.body).toEqual({
      error: {
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: "Request character encoding is not supported.",
      },
    });

    vi.spyOn(supabase.auth, "getClaims").mockResolvedValueOnce({
      data: {
        claims: { sub: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" },
        header: { alg: "ES256", typ: "JWT" },
        signature: new Uint8Array(),
      } as never,
      error: null,
    });
    mockedFindMembership.mockResolvedValueOnce({
      userId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      tenantId: "11111111-1111-4111-8111-111111111111",
      role: "owner",
    });

    const encodingResponse = await request(app)
      .post("/generate")
      .set("Authorization", "Bearer valid-token")
      .set("Idempotency-Key", "unsupported-encoding-test")
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "unsupported-encoding")
      .send(validPayload);

    expect(encodingResponse.status).toBe(415);
    expect(encodingResponse.body).toEqual({
      error: {
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: "Request content encoding is not supported.",
      },
    });
  });
});
