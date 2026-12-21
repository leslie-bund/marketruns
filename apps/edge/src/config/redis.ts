import { Redis } from "@upstash/redis";
import {
  EpochInvalidator,
  SlidingWindowLimiter,
  UpstashRedisStore,
  VersionedCache,
  type CacheEndpointConfig,
  type MetricsHook,
  type RedisMetric,
} from "@market-runs/redis";
import type { Env } from "./env.js";

export interface EdgeRedisRuntime {
  cache: VersionedCache;
  epochs: EpochInvalidator;
  limiter: SlidingWindowLimiter;
}

type RedisEnvironment = Pick<Env, "EDGE_ENV" | "UPSTASH_REDIS_REST_URL" | "UPSTASH_REDIS_REST_TOKEN">;

const originBudget = { capacity: 4, refillTokens: 4, intervalMs: 1_000 };
const retryableOrigin = { policy: "origin" as const, originBudget };

function projectionConfig(freshTtlMs: number, staleTtlMs: number): CacheEndpointConfig {
  return {
    freshTtlMs,
    staleTtlMs,
    leaseMs: 30_000,
    followerWaitMs: 15_000,
    followerPollMs: 50,
    retryAfterMs: 500,
    originFillBudget: originBudget,
    jitterRatio: 0.1,
    redisOutage: retryableOrigin,
  };
}

const cacheEndpoints = {
  "runner-trips": projectionConfig(15_000, 15_000),
  "buyer-group": projectionConfig(15_000, 15_000),
  "ops-performance": projectionConfig(60_000, 120_000),
};

function record(metric: RedisMetric): void {
  console.log(JSON.stringify({
    type: "redis",
    name: metric.name,
    ...(metric.endpoint ? { endpoint: metric.endpoint } : {}),
    ...(metric.operation ? { operation: metric.operation } : {}),
    ...(metric.latencyMs !== undefined ? { latencyMs: metric.latencyMs } : {}),
    ...(metric.error !== undefined ? { errorType: metric.error instanceof Error ? metric.error.name : "Error" } : {}),
  }));
}

const metrics: MetricsHook = (metric) => {
  try {
    record(metric);
  } catch {
    return;
  }
};

const runtimes = new Map<string, EdgeRedisRuntime>();

export function edgeRedis(env: RedisEnvironment): EdgeRedisRuntime | null {
  const url = env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!url && !token) return null;
  if (!url || !token) throw new Error("UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be configured together");
  const environment = env.EDGE_ENV ?? "development";
  const runtimeKey = `${environment}|${url}|${token}`;
  const existing = runtimes.get(runtimeKey);
  if (existing) return existing;
  const namespace = `market-runs:${environment}:v1`;
  const redis = new Redis({ url, token });
  const store = new UpstashRedisStore(redis, namespace);
  const runtime = {
    cache: new VersionedCache({ store, namespace, endpoints: cacheEndpoints, metrics }),
    epochs: new EpochInvalidator({ store, namespace, metrics }),
    limiter: new SlidingWindowLimiter({ redis, namespace, metrics }),
  };
  runtimes.set(runtimeKey, runtime);
  return runtime;
}
