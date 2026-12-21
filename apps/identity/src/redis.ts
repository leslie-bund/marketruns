import { Redis } from "@upstash/redis";
import { SlidingWindowLimiter, type MetricsHook, type RedisMetric } from "@market-runs/redis";

export interface IdentityRedisEnvironment {
  IDENTITY_ENV?: string;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
}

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

const limiters = new Map<string, SlidingWindowLimiter>();

export function identityRedis(env: IdentityRedisEnvironment): SlidingWindowLimiter | null {
  const url = env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!url && !token) return null;
  if (!url || !token) throw new Error("UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be configured together");
  const environment = env.IDENTITY_ENV ?? "development";
  const runtimeKey = `${environment}|${url}|${token}`;
  const existing = limiters.get(runtimeKey);
  if (existing) return existing;
  const limiter = new SlidingWindowLimiter({
    redis: new Redis({ url, token }),
    namespace: `market-runs:${environment}:v1`,
    metrics,
  });
  limiters.set(runtimeKey, limiter);
  return limiter;
}
