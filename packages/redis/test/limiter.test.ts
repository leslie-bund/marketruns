import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SlidingWindowLimiter } from "../src/index.js";
import { LocalRedis, ManualClock } from "../src/testing.js";

const now = 1_700_000_000_000;

describe("SlidingWindowLimiter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns allowed and limited results with reset and retry-after metadata", async () => {
    const clock = new ManualClock(now);
    const limiter = new SlidingWindowLimiter({
      redis: new LocalRedis(clock),
      namespace: "test:v1",
      clock,
    });
    const policy = { policy: "participant-read", limit: 2, window: "1 m", outage: "fail-closed" } as const;

    expect(await limiter.limit("participant:one", policy)).toEqual({
      status: "allowed",
      limit: 2,
      remaining: 1,
      resetAt: now + 60_000 - now % 60_000,
      retryAfterMs: 0,
      degraded: false,
    });
    expect(await limiter.limit("participant:one", policy)).toMatchObject({
      status: "allowed",
      remaining: 0,
    });
    expect(await limiter.limit("participant:one", policy)).toEqual({
      status: "limited",
      limit: 2,
      remaining: 0,
      resetAt: now + 60_000 - now % 60_000,
      retryAfterMs: 60_000 - now % 60_000,
    });
    expect(await limiter.limit("participant:two", policy)).toMatchObject({ status: "allowed" });
    expect(await limiter.limit("participant:one", {
      ...policy,
      policy: "ip-read",
      limit: 10,
    })).toMatchObject({ status: "allowed", limit: 10 });
  });

  it("admits only the available tokens across concurrent checks", async () => {
    const clock = new ManualClock(now);
    const limiter = new SlidingWindowLimiter({
      redis: new LocalRedis(clock),
      namespace: "test:v1",
      clock,
    });
    const policy = { policy: "concurrent", limit: 1, window: "1 m", outage: "fail-closed" } as const;

    const results = await Promise.all(Array.from({ length: 12 }, () => limiter.limit("same-ip", policy)));
    expect(results.filter((result) => result.status === "allowed")).toHaveLength(1);
    expect(results.filter((result) => result.status === "limited")).toHaveLength(11);
  });

  it("fails open with an explicit degraded result when configured", async () => {
    const clock = new ManualClock(now);
    const redis = new LocalRedis(clock);
    const limiter = new SlidingWindowLimiter({ redis, namespace: "test:v1", clock });
    redis.failNext("eval", new Error("Redis offline"));

    expect(await limiter.limit("participant:one", {
      policy: "ordinary-read",
      limit: 30,
      window: "1 m",
      outage: "fail-open",
    })).toEqual({
      status: "allowed",
      limit: 30,
      remaining: 0,
      resetAt: now,
      retryAfterMs: 0,
      degraded: true,
    });
  });

  it("fails closed with a retryable unavailable result for sensitive policies", async () => {
    const clock = new ManualClock(now);
    const redis = new LocalRedis(clock);
    const limiter = new SlidingWindowLimiter({
      redis,
      namespace: "test:v1",
      clock,
      outageRetryAfterMs: 2_500,
    });
    redis.failNext("eval", new Error("Redis offline"));

    expect(await limiter.limit("email-hash", {
      policy: "credential-sign-in",
      limit: 5,
      window: "5 m",
      outage: "fail-closed",
    })).toEqual({
      status: "unavailable",
      retryAfterMs: 2_500,
      error: new Error("Redis offline"),
    });
  });
});
