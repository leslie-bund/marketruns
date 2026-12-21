import { describe, expect, it, vi } from "vitest";
import type { SlidingWindowPolicy, SlidingWindowResult } from "@market-runs/redis";
import { enforceIdentityRateLimit, type IdentityRateLimitEnvironment } from "../src/participant-auth/rate-limit.js";

const env: IdentityRateLimitEnvironment = { RATE_LIMIT_HMAC_SECRET: "identity-rate-limit-test-secret" };

function allowed(): SlidingWindowResult {
  return { status: "allowed", limit: 10, remaining: 9, resetAt: 300_000, retryAfterMs: 0, degraded: false };
}

function limited(retryAfterMs: number): SlidingWindowResult {
  return { status: "limited", limit: 10, remaining: 0, resetAt: 300_000, retryAfterMs };
}

function request(path: string, body: unknown, ip = "203.0.113.20"): Request {
  return new Request(`http://identity${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify(body),
  });
}

describe("identity endpoint rate limits", () => {
  it("uses normalized HMAC email keys without logging raw addresses or consuming the downstream body", async () => {
    const limit = vi.fn(async (_identifier: string, _policy: SlidingWindowPolicy): Promise<SlidingWindowResult> => allowed());
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const first = request("/participant-auth/sign-in/email", { email: " Person@Example.COM ", password: "not-authorization" });
      expect(await enforceIdentityRateLimit(first, env, { limit })).toBeNull();
      expect(await first.json()).toEqual({ email: " Person@Example.COM ", password: "not-authorization" });
      expect(await enforceIdentityRateLimit(
        request("/participant-auth/sign-in/email", { email: "person@example.com", password: "different" }),
        env,
        { limit },
      )).toBeNull();

      const emailKeys = limit.mock.calls.map(([identifier]) => identifier).filter((identifier) => identifier.startsWith("email:"));
      expect(emailKeys).toHaveLength(2);
      expect(emailKeys[0]).toBe(emailKeys[1]);
      expect(emailKeys[0]).toMatch(/^email:[a-f0-9]{64}$/);
      expect(limit.mock.calls[0]?.[1]).toMatchObject({
        policy: "identity.credential.ip", limit: 10, window: "5 m", outage: "fail-closed",
      });
      expect(limit.mock.calls[1]?.[1]).toMatchObject({
        policy: "identity.credential.email", limit: 5, window: "5 m", outage: "fail-closed",
      });
      expect(limit.mock.calls[0]?.[0]).toBe("ip:203.0.113.20");
      for (const call of [...log.mock.calls, ...error.mock.calls]) {
        expect(String(call[0])).not.toContain("Person@Example.COM");
        expect(String(call[0])).not.toContain("person@example.com");
      }
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("evaluates IP and email windows concurrently and maps limited results to Retry-After", async () => {
    let resolveEmail: ((result: SlidingWindowResult) => void) | undefined;
    const limit = vi.fn(async (identifier: string, _policy: SlidingWindowPolicy): Promise<SlidingWindowResult> => {
      if (identifier.startsWith("email:")) return new Promise((resolve) => { resolveEmail = resolve; });
      return allowed();
    });
    const pending = enforceIdentityRateLimit(
      request("/participant-auth/sign-in/email", { email: "person@example.com" }),
      env,
      { limit },
    );
    await vi.waitFor(() => expect(limit).toHaveBeenCalledTimes(2));
    resolveEmail!(limited(61_100));
    const response = await pending;

    expect(response?.status).toBe(429);
    expect(response?.headers.get("retry-after")).toBe("62");
    expect(await response?.json()).toEqual({ error: "rate-limited", message: "Too many authentication attempts; retry later" });
  });

  it("fails closed with a retryable 503 on either limiter outage", async () => {
    const limit = vi.fn(async (identifier: string, _policy: SlidingWindowPolicy): Promise<SlidingWindowResult> => identifier.startsWith("ip:")
      ? { status: "unavailable", retryAfterMs: 4_200, error: new Error("Redis unavailable") }
      : allowed());
    const response = await enforceIdentityRateLimit(
      request("/participant-auth/sign-in/magic-link", { email: "person@example.com" }),
      env,
      { limit },
    );

    expect(response?.status).toBe(503);
    expect(response?.headers.get("retry-after")).toBe("5");
    expect(await response?.json()).toEqual({
      error: "identity-unavailable",
      message: "Authentication rate limiting is temporarily unavailable; retry shortly",
    });
    expect(limit).toHaveBeenCalledTimes(2);
  });

  it("applies independent IP and normalized-email magic-link policies", async () => {
    const limit = vi.fn(async (_identifier: string, _policy: SlidingWindowPolicy): Promise<SlidingWindowResult> => allowed());
    expect(await enforceIdentityRateLimit(
      request("/participant-auth/sign-in/magic-link", { email: "person@example.com" }),
      env,
      { limit },
    )).toBeNull();
    expect(limit.mock.calls.map(([, policy]) => [policy.policy, policy.limit, policy.window])).toEqual([
      ["identity.magic-link.ip", 20, "1 h"],
      ["identity.magic-link.email", 5, "15 m"],
    ]);
  });

  it("shares Participant and IP biometric policies across face verification and recovery", async () => {
    const limit = vi.fn(async (_identifier: string, _policy: SlidingWindowPolicy): Promise<SlidingWindowResult> => allowed());
    for (const path of ["/auth/face/verify", "/auth/recovery"]) {
      expect(await enforceIdentityRateLimit(request(path, { participantId: "participant:one" }), env, { limit })).toBeNull();
    }

    expect(limit.mock.calls.map(([identifier, policy]) => [identifier, policy.policy, policy.limit, policy.window, policy.outage])).toEqual([
      ["ip:203.0.113.20", "identity.biometric.ip", 10, "5 m", "fail-closed"],
      ["participant:participant:one", "identity.biometric.participant", 5, "5 m", "fail-closed"],
      ["ip:203.0.113.20", "identity.biometric.ip", 10, "5 m", "fail-closed"],
      ["participant:participant:one", "identity.biometric.participant", 5, "5 m", "fail-closed"],
    ]);
  });

  it("honors configured policy thresholds", async () => {
    const limit = vi.fn(async (_identifier: string, _policy: SlidingWindowPolicy): Promise<SlidingWindowResult> => allowed());
    await enforceIdentityRateLimit(request("/auth/face/verify", { participantId: "participant:one" }), {
      ...env,
      RATE_LIMIT_BIOMETRIC_IP: "12",
      RATE_LIMIT_BIOMETRIC_PARTICIPANT: "6",
    }, { limit });

    expect(limit.mock.calls.map(([, policy]) => policy.limit)).toEqual([12, 6]);
  });

  it("leaves health, callbacks, internal paths, and native authorization requests outside these policies", async () => {
    const limit = vi.fn(async (_identifier: string, _policy: SlidingWindowPolicy): Promise<SlidingWindowResult> => allowed());
    for (const req of [
      request("/healthz", {}),
      request("/callbacks/smileid", {}),
      request("/participant-auth/internal/link", { email: "person@example.com" }),
      request("/participant-auth/native/requests", { provider: "google" }),
      request("/participant-auth/native/requests", { email: "person@example.com" }),
    ]) {
      expect(await enforceIdentityRateLimit(req, env, { limit })).toBeNull();
    }
    expect(limit).not.toHaveBeenCalled();
  });

  it("retains direct local behavior when Redis is not configured", async () => {
    const req = request("/auth/recovery", { participantId: "participant:one" });
    expect(await enforceIdentityRateLimit(req, {}, null)).toBeNull();
    expect(await req.json()).toEqual({ participantId: "participant:one" });
  });
});
