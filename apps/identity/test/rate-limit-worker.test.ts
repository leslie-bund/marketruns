import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SlidingWindowResult } from "@market-runs/redis";
import worker from "../src/index.js";
import type { Env } from "../src/env.js";

const seams = vi.hoisted(() => ({
  createDatabase: vi.fn(),
  identityRedis: vi.fn(),
}));
vi.mock("../src/db.js", () => ({ createDatabase: seams.createDatabase }));
vi.mock("../src/redis.js", () => ({ identityRedis: seams.identityRedis }));

function request(path: string, body: unknown): Request {
  return new Request(`http://identity${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.30" },
    body: JSON.stringify(body),
  });
}

describe("identity worker pre-database rate limiting", () => {
  beforeEach(() => {
    seams.createDatabase.mockReset();
    seams.identityRedis.mockReset();
  });

  it("returns 429 without invoking the database factory or logging the raw email", async () => {
    const limit = vi.fn(async (): Promise<SlidingWindowResult> => ({
      status: "limited", limit: 5, remaining: 0, resetAt: 300_000, retryAfterMs: 9_100,
    }));
    seams.identityRedis.mockReturnValue({ limit });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const response = await worker.fetch(
        request("/participant-auth/sign-in/email", { email: "private@example.com", password: "secret" }),
        { RATE_LIMIT_HMAC_SECRET: "test-secret" } as Env,
      );

      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("10");
      expect(seams.createDatabase).not.toHaveBeenCalled();
      expect(limit).toHaveBeenCalledTimes(2);
      expect(log).toHaveBeenCalledOnce();
      expect(String(log.mock.calls[0]?.[0])).not.toContain("private@example.com");
    } finally {
      log.mockRestore();
    }
  });

  it("returns retryable 503 without invoking the database factory on a biometric limiter outage", async () => {
    const limit = vi.fn(async (): Promise<SlidingWindowResult> => ({
      status: "unavailable", retryAfterMs: 2_100, error: new Error("Redis unavailable"),
    }));
    seams.identityRedis.mockReturnValue({ limit });
    const response = await worker.fetch(
      request("/auth/recovery", { participantId: "participant:one" }),
      {} as Env,
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("3");
    expect(seams.createDatabase).not.toHaveBeenCalled();
    expect(limit).toHaveBeenCalledTimes(2);
  });

  it("does not resolve a limiter for health checks", async () => {
    const response = await worker.fetch(new Request("http://identity/healthz"), {} as Env);

    expect(response.status).toBe(200);
    expect(seams.identityRedis).not.toHaveBeenCalled();
    expect(seams.createDatabase).not.toHaveBeenCalled();
  });
});
