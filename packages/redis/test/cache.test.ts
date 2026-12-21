import { describe, expect, it, vi } from "vitest";
import { EpochInvalidator, RedisKeys, VersionedCache } from "../src/index.js";
import type { CacheEndpointConfig, RedisMetric } from "../src/index.js";
import { LocalRedis, ManualClock } from "../src/testing.js";

const endpoint = "runner-trips";

const config = (overrides: Partial<CacheEndpointConfig> = {}): CacheEndpointConfig => ({
  freshTtlMs: 100,
  staleTtlMs: 100,
  leaseMs: 1_000,
  followerWaitMs: 30,
  followerPollMs: 1,
  retryAfterMs: 25,
  originFillBudget: { capacity: 20, refillTokens: 20, intervalMs: 1_000 },
  ...overrides,
});

const setup = (endpointConfig = config()) => {
  const clock = new ManualClock();
  const store = new LocalRedis(clock);
  const metrics: RedisMetric[] = [];
  let token = 0;
  const cache = new VersionedCache({
    store,
    namespace: "test:v1",
    endpoints: { [endpoint]: endpointConfig },
    clock,
    random: () => 0.5,
    token: () => `token-${++token}`,
    metrics: (metric) => metrics.push(metric),
  });
  const invalidator = new EpochInvalidator({
    store,
    namespace: "test:v1",
    clock,
    metrics: (metric) => metrics.push(metric),
  });
  return { clock, store, metrics, cache, invalidator };
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe("VersionedCache", () => {
  it("fills a cold miss and serves a fresh hit without another origin read", async () => {
    const { cache } = setup();
    const load = vi.fn().mockResolvedValueOnce("first").mockResolvedValueOnce("second");
    const input = { endpoint, key: "runner-1", epochs: { runnerId: "runner-1", config: true }, load };

    expect(await cache.read(input)).toEqual({ status: "ok", value: "first", source: "origin" });
    expect(await cache.read(input)).toEqual({ status: "ok", value: "first", source: "fresh" });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it.each([null, [], false, 0])("caches the legitimate empty value %j", async (value) => {
    const { cache } = setup();
    const load = vi.fn().mockResolvedValue(value);
    const input = { endpoint, key: "empty", load };

    expect(await cache.read(input)).toMatchObject({ status: "ok", value });
    expect(await cache.read(input)).toMatchObject({ status: "ok", value, source: "fresh" });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("serves stale while one background revalidation fills the fresh entry", async () => {
    const { cache, clock } = setup();
    let value = "old";
    const load = vi.fn(async () => value);
    const background: Promise<unknown>[] = [];
    const input = {
      endpoint,
      key: "stale",
      load,
      waitUntil: (promise: Promise<unknown>) => background.push(promise),
    };
    await cache.read(input);
    clock.advance(101);
    value = "new";

    const readers = Array.from({ length: 8 }, () => cache.read(input));
    expect(await Promise.all(readers)).toEqual(Array.from({ length: 8 }, () => ({
      status: "ok",
      value: "old",
      source: "stale",
    })));
    expect(background).toHaveLength(8);
    await Promise.all(background);
    expect(await cache.read(input)).toEqual({ status: "ok", value: "new", source: "fresh" });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps a slow old-epoch fill away from reads after post-commit invalidation", async () => {
    const { cache, clock, invalidator } = setup();
    const oldFill = deferred<string>();
    const oldRead = cache.read({
      endpoint,
      key: "runner-1",
      epochs: { runnerId: "runner-1" },
      load: () => oldFill.promise,
    });
    await vi.waitFor(() => expect(invalidator).toBeDefined());
    await Promise.resolve();
    await Promise.resolve();

    const committed = await invalidator.afterCommit(
      async () => {
        clock.advance(1);
        return "committed";
      },
      { runnerIds: ["runner-1"] },
    );
    expect(committed).toEqual({ value: "committed", invalidation: { status: "ok" } });
    expect(await cache.read({
      endpoint,
      key: "runner-1",
      epochs: { runnerId: "runner-1" },
      load: async () => "new",
    })).toEqual({ status: "ok", value: "new", source: "origin" });

    oldFill.resolve("old");
    expect(await oldRead).toEqual({ status: "ok", value: "old", source: "origin" });
    expect(await cache.read({
      endpoint,
      key: "runner-1",
      epochs: { runnerId: "runner-1" },
      load: async () => "unexpected",
    })).toEqual({ status: "ok", value: "new", source: "fresh" });
  });

  it("coalesces concurrent cold fills into one origin read", async () => {
    const { cache } = setup();
    const fill = deferred<string>();
    const load = vi.fn(() => fill.promise);
    const reads = Array.from({ length: 20 }, () => cache.read({ endpoint, key: "cold", load }));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    fill.resolve("value");

    expect(await Promise.all(reads)).toEqual(Array.from({ length: 20 }, () => ({
      status: "ok",
      value: "value",
      source: "origin",
    })));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("lets one follower succeed after a leader origin failure without caching the error", async () => {
    const { cache } = setup();
    const first = deferred<string>();
    const load = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce("recovered");
    const leader = cache.read({ endpoint, key: "failure", load });
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    const follower = cache.read({ endpoint, key: "failure", load });
    first.reject(new Error("origin failed"));

    const results = await Promise.allSettled([leader, follower]);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(results).toContainEqual({
      status: "fulfilled",
      value: { status: "ok", value: "recovered", source: "origin" },
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(await cache.read({ endpoint, key: "failure", load: async () => "unexpected" })).toEqual({
      status: "ok",
      value: "recovered",
      source: "fresh",
    });
  });

  it("returns a bounded retryable result to a cold follower whose leader is stalled", async () => {
    const { cache, clock } = setup(config({ followerWaitMs: 10, followerPollMs: 2 }));
    const fill = deferred<string>();
    const load = vi.fn(() => fill.promise);
    const leader = cache.read({ endpoint, key: "stalled", load });
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));

    const follower = cache.read({ endpoint, key: "stalled", load });
    await new Promise((resolve) => setTimeout(resolve, 15));
    clock.advance(11);
    expect(await follower).toEqual({
      status: "retry",
      reason: "follower-timeout",
      retryAfterMs: 25,
    });
    expect(load).toHaveBeenCalledTimes(1);
    fill.resolve("finished");
    await leader;
  });

  it("applies one per-endpoint origin budget across concurrent keys", async () => {
    const { cache } = setup(config({
      originFillBudget: { capacity: 1, refillTokens: 0.001, intervalMs: 60_000 },
    }));
    const fill = deferred<string>();
    const firstLoad = vi.fn(() => fill.promise);
    const secondLoad = vi.fn(async () => "second");
    const first = cache.read({ endpoint, key: "one", load: firstLoad });
    await vi.waitFor(() => expect(firstLoad).toHaveBeenCalledTimes(1));

    expect(await cache.read({ endpoint, key: "two", load: secondLoad })).toEqual({
      status: "retry",
      reason: "origin-fill-budget",
      retryAfterMs: 25,
    });
    expect(secondLoad).not.toHaveBeenCalled();
    fill.resolve("first");
    expect(await first).toEqual({ status: "ok", value: "first", source: "origin" });
  });

  it("uses a budgeted origin fallback during Redis outages", async () => {
    const { cache, store, metrics } = setup(config({
      redisOutage: {
        policy: "origin",
        originBudget: { capacity: 1, refillTokens: 0.001, intervalMs: 60_000 },
      },
    }));
    const load = vi.fn(async () => "database");
    store.failNext("readEpochs", new Error("Redis offline"));
    expect(await cache.read({ endpoint, key: "outage", load })).toEqual({
      status: "ok",
      value: "database",
      source: "redis-outage-fallback",
    });
    store.failNext("readEpochs", new Error("Redis offline"));
    expect(await cache.read({ endpoint, key: "outage", load })).toEqual({
      status: "retry",
      reason: "origin-fill-budget",
      retryAfterMs: 25,
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(metrics.some((metric) => metric.name === "redis.outage")).toBe(true);
  });

  it("can fail closed to a retryable response without calling origin during an outage", async () => {
    const { cache, store } = setup(config({ redisOutage: { policy: "retry" } }));
    const load = vi.fn(async () => "unexpected");
    store.failNext("readEpochs", new Error("Redis offline"));

    expect(await cache.read({ endpoint, key: "outage", load })).toEqual({
      status: "retry",
      reason: "redis-unavailable",
      retryAfterMs: 25,
    });
    expect(load).not.toHaveBeenCalled();
  });

  it("isolates private responses by Participant and version", async () => {
    const { cache } = setup();
    const first = await cache.read({
      endpoint,
      key: "private",
      epochs: { runnerId: "one" },
      load: async () => "runner-one",
    });
    const second = await cache.read({
      endpoint,
      key: "private",
      epochs: { runnerId: "two" },
      load: async () => "runner-two",
    });

    expect(first).toMatchObject({ value: "runner-one" });
    expect(second).toMatchObject({ value: "runner-two" });
  });

  it("reports invalidation failure after preserving the committed result", async () => {
    const { invalidator, store } = setup();
    store.failNext("incrementEpochs", new Error("invalidation unavailable"));

    const result = await invalidator.afterCommit(async () => 42, { groupIds: ["group-1"], config: true });
    expect(result.value).toBe(42);
    expect(result.invalidation).toEqual({
      status: "failed",
      error: new Error("invalidation unavailable"),
    });
  });
});

describe("atomic local Redis lease and fill fencing", () => {
  it("rejects an expired leader and accepts only the newer fenced fill", async () => {
    const clock = new ManualClock();
    const store = new LocalRedis(clock);
    const keys = new RedisKeys("test:v1");
    const cacheKey = keys.cache(endpoint, "fenced", {}, { runner: 0, group: 0, config: 0 });
    const leaseKey = keys.lease(cacheKey);
    const firstFence = await store.acquireLease(cacheKey, leaseKey, "expired-leader", 10);
    clock.advance(11);
    const secondFence = await store.acquireLease(cacheKey, leaseKey, "new-leader", 10);

    expect(firstFence).toBe(1);
    expect(secondFence).toBe(2);
    expect(await store.writeEntry(
      cacheKey,
      leaseKey,
      { token: "expired-leader", fence: firstFence! },
      { value: "old", storedAt: clock.now(), fence: firstFence! },
      100,
    )).toBe(false);
    expect(await store.writeEntry(
      cacheKey,
      leaseKey,
      { token: "new-leader", fence: secondFence! },
      { value: "new", storedAt: clock.now(), fence: secondFence! },
      100,
    )).toBe(true);
    expect(await store.releaseLease(leaseKey, "expired-leader")).toBe(false);
    expect(await store.readEntry(cacheKey)).toEqual({
      value: "new",
      storedAt: clock.now(),
      fence: secondFence,
    });
  });
});
