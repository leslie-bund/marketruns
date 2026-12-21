export interface Clock {
  now(): number;
}

export type RedisMetricName =
  | "cache.hit"
  | "cache.miss"
  | "cache.stale"
  | "cache.coalesced"
  | "cache.lease_takeover"
  | "cache.origin_fill"
  | "cache.origin_budget_rejected"
  | "cache.invalidation_failed"
  | "cache.postgres_statement_avoided"
  | "redis.latency"
  | "redis.outage"
  | "ratelimit.allowed"
  | "ratelimit.limited"
  | "ratelimit.outage";

export interface RedisMetric {
  name: RedisMetricName;
  endpoint?: string;
  operation?: string;
  latencyMs?: number;
  error?: unknown;
}

export type MetricsHook = (metric: RedisMetric) => void;

export interface EpochSelection {
  runnerId?: string;
  groupId?: string;
  config?: boolean;
}

export interface EpochValues {
  runner: number;
  group: number;
  config: number;
}

export interface CacheEnvelope<T> {
  value: T;
  storedAt: number;
  fence: number;
}

export interface Lease {
  token: string;
  fence: number;
}

export interface TokenBudget {
  capacity: number;
  refillTokens: number;
  intervalMs: number;
}

export interface RedisCacheStore {
  readEpochs(selection: EpochSelection): Promise<EpochValues>;
  readEntry<T>(key: string): Promise<CacheEnvelope<T> | null>;
  incrementEpochs(keys: readonly string[]): Promise<number[]>;
  acquireLease(cacheKey: string, leaseKey: string, token: string, leaseMs: number): Promise<number | null>;
  releaseLease(key: string, token: string): Promise<boolean>;
  writeEntry<T>(
    key: string,
    leaseKey: string,
    lease: Lease,
    envelope: CacheEnvelope<T>,
    ttlMs: number,
  ): Promise<boolean>;
  takeOriginToken(key: string, budget: TokenBudget, now: number): Promise<boolean>;
}

export interface CacheEndpointConfig {
  freshTtlMs: number;
  staleTtlMs: number;
  leaseMs: number;
  followerWaitMs: number;
  followerPollMs: number;
  retryAfterMs: number;
  originFillBudget: TokenBudget;
  jitterRatio?: number;
  redisOutage?: {
    policy: "origin" | "retry";
    originBudget?: TokenBudget;
  };
}

export interface CacheReadInput<T> {
  endpoint: string;
  key: string;
  epochs?: EpochSelection;
  load: () => Promise<T>;
  waitUntil?: (promise: Promise<unknown>) => void;
}

export type CacheReadResult<T> =
  | {
      status: "ok";
      value: T;
      source: "fresh" | "stale" | "origin" | "redis-outage-fallback";
    }
  | {
      status: "retry";
      reason: "follower-timeout" | "origin-fill-budget" | "redis-unavailable" | "fill-fenced";
      retryAfterMs: number;
    };

export interface EpochInvalidation {
  runnerIds?: readonly string[];
  groupIds?: readonly string[];
  config?: boolean;
}

export type PostCommitResult<T> = {
  value: T;
  invalidation:
    | { status: "ok" }
    | { status: "failed"; error: unknown };
};
