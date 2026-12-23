import { describe, it, expect } from "vitest";
import request from "supertest";
import app from "../src/app.js";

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
      response.body.data.timestamp
    );
  });
});
