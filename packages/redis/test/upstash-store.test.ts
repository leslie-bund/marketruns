import { describe, expect, it, vi } from "vitest";
import type { Redis } from "@upstash/redis";
import { UpstashRedisStore } from "../src/index.js";

describe("UpstashRedisStore", () => {
  it("reads runner, group, and config epochs in one pipeline", async () => {
    const pipeline = {
      get: vi.fn(),
      exec: vi.fn().mockResolvedValue([2, 3, 4]),
    };
    pipeline.get.mockReturnValue(pipeline);
    const redis = { pipeline: () => pipeline } as unknown as Redis;
    const store = new UpstashRedisStore(redis, "staging:v1");

    expect(await store.readEpochs({ runnerId: "runner/1", groupId: "group 1", config: true })).toEqual({
      runner: 2,
      group: 3,
      config: 4,
    });
    expect(pipeline.get.mock.calls.map(([key]) => key)).toEqual([
      "staging:v1:epoch:runner:runner%2F1",
      "staging:v1:epoch:group:group%201",
      "staging:v1:epoch:config",
    ]);
    expect(pipeline.exec).toHaveBeenCalledTimes(1);
  });

  it("uses the cache fence for acquisition and a fenced serialized write", async () => {
    const evaluate = vi.fn().mockResolvedValue(1);
    const redis = { eval: evaluate } as unknown as Redis;
    const store = new UpstashRedisStore(redis, "test:v1");
    const cacheKey = "test:v1:cache:endpoint:key";
    const leaseKey = `${cacheKey}:lease`;

    expect(await store.acquireLease(cacheKey, leaseKey, "random-token", 500)).toBe(1);
    expect(evaluate.mock.calls[0]?.[1]).toEqual([leaseKey, `${cacheKey}:fence`]);
    expect(evaluate.mock.calls[0]?.[2]).toEqual(["random-token", 500]);
    expect(evaluate.mock.calls[0]?.[0]).toContain('"NX", "PX"');

    expect(await store.writeEntry(
      cacheKey,
      leaseKey,
      { token: "random-token", fence: 1 },
      { value: null, storedAt: 123, fence: 1 },
      2_000,
    )).toBe(true);
    expect(evaluate.mock.calls[1]?.[1]).toEqual([cacheKey, leaseKey, `${cacheKey}:fence`]);
    expect(evaluate.mock.calls[1]?.[2]).toEqual([
      "random-token",
      "1",
      JSON.stringify({ value: null, storedAt: 123, fence: 1 }),
      2_000,
    ]);
  });
});
