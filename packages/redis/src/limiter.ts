import { Ratelimit, type Duration } from "@upstash/ratelimit";
import type { Redis } from "@upstash/redis";
import { RedisKeys } from "./keys.js";
import type { Clock, MetricsHook } from "./types.js";

export type LimiterRedis = Pick<Redis, "eval" | "evalsha" | "get" | "set">;

export interface SlidingWindowPolicy {
  policy: string;
  limit: number;
  window: Duration;
  outage: "fail-open" | "fail-closed";
}

export type SlidingWindowResult =
  | {
      status: "allowed";
      limit: number;
      remaining: number;
      resetAt: number;
      retryAfterMs: 0;
      degraded: boolean;
    }
  | {
      status: "limited";
      limit: number;
      remaining: number;
      resetAt: number;
      retryAfterMs: number;
    }
  | {
      status: "unavailable";
      retryAfterMs: number;
      error: unknown;
    };

export interface SlidingWindowLimiterOptions {
  redis: LimiterRedis;
  namespace: string;
  metrics?: MetricsHook;
  clock?: Clock;
  timeoutMs?: number;
  outageRetryAfterMs?: number;
}

export class SlidingWindowLimiter {
  private readonly redis: LimiterRedis;
  private readonly keys: RedisKeys;
  private readonly metrics: MetricsHook | undefined;
  private readonly clock: Clock;
  private readonly timeoutMs: number;
  private readonly outageRetryAfterMs: number;
  private readonly limiters = new Map<string, Ratelimit>();

  constructor(options: SlidingWindowLimiterOptions) {
    this.redis = options.redis;
    this.keys = new RedisKeys(options.namespace);
    this.metrics = options.metrics;
    this.clock = options.clock ?? { now: () => Date.now() };
    this.timeoutMs = options.timeoutMs ?? 1_000;
    this.outageRetryAfterMs = options.outageRetryAfterMs ?? 1_000;
  }

  async limit(identifier: string, policy: SlidingWindowPolicy): Promise<SlidingWindowResult> {
    if (!identifier) throw new Error("Rate-limit identifier must be non-empty");
    if (!Number.isInteger(policy.limit) || policy.limit <= 0 || !policy.policy) {
      throw new Error("Rate-limit policy and positive integer limit are required");
    }
    const limiter = this.getLimiter(policy);
    try {
      const result = await limiter.limit(identifier);
      await result.pending;
      if (result.reason === "timeout") return this.outage(policy, new Error("Rate-limit Redis timeout"));
      const retryAfterMs = result.success ? 0 : Math.max(0, result.reset - this.clock.now());
      if (result.success) {
        this.record({ name: "ratelimit.allowed", endpoint: policy.policy });
        return {
          status: "allowed",
          limit: result.limit,
          remaining: result.remaining,
          resetAt: result.reset,
          retryAfterMs: 0,
          degraded: false,
        };
      }
      this.record({ name: "ratelimit.limited", endpoint: policy.policy });
      return {
        status: "limited",
        limit: result.limit,
        remaining: result.remaining,
        resetAt: result.reset,
        retryAfterMs,
      };
    } catch (error) {
      return this.outage(policy, error);
    }
  }

  private getLimiter(policy: SlidingWindowPolicy): Ratelimit {
    const id = `${policy.policy}:${policy.limit}:${policy.window}`;
    const existing = this.limiters.get(id);
    if (existing) return existing;
    const limiter = new Ratelimit({
      redis: this.redis,
      prefix: this.keys.rateLimit("sliding", policy.policy),
      limiter: Ratelimit.slidingWindow(policy.limit, policy.window),
      timeout: this.timeoutMs,
      ephemeralCache: false,
      enableTelemetry: false,
    });
    this.limiters.set(id, limiter);
    return limiter;
  }

  private outage(policy: SlidingWindowPolicy, error: unknown): SlidingWindowResult {
    this.record({ name: "ratelimit.outage", endpoint: policy.policy, error });
    if (policy.outage === "fail-open") {
      return {
        status: "allowed",
        limit: policy.limit,
        remaining: 0,
        resetAt: this.clock.now(),
        retryAfterMs: 0,
        degraded: true,
      };
    }
    return { status: "unavailable", retryAfterMs: this.outageRetryAfterMs, error };
  }

  private record(metric: Parameters<MetricsHook>[0]): void {
    try {
      this.metrics?.(metric);
    } catch {
      return;
    }
  }
}
