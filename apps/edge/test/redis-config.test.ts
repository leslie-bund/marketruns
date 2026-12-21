import { describe, expect, it } from "vitest";
import { edgeRedis } from "../src/config/redis.js";

describe("edgeRedis", () => {
  it("is disabled only when both Upstash settings are absent", () => {
    expect(edgeRedis({})).toBeNull();
    expect(() => edgeRedis({ UPSTASH_REDIS_REST_URL: "https://redis.example.test" })).toThrow(/configured together/);
    expect(() => edgeRedis({ UPSTASH_REDIS_REST_TOKEN: "token" })).toThrow(/configured together/);
  });

  it("reuses one runtime per environment and credential set", () => {
    const env = {
      EDGE_ENV: "test",
      UPSTASH_REDIS_REST_URL: "https://redis.example.test",
      UPSTASH_REDIS_REST_TOKEN: "token",
    };
    expect(edgeRedis(env)).toBe(edgeRedis(env));
  });
});
