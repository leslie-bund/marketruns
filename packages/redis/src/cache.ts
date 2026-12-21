import { RedisKeys } from "./keys.js";
import type {
  CacheEndpointConfig,
  CacheEnvelope,
  CacheReadInput,
  CacheReadResult,
  Clock,
  EpochSelection,
  EpochValues,
  MetricsHook,
  RedisCacheStore,
  RedisMetricName,
  TokenBudget,
} from "./types.js";

type FillOutcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "not-acquired" }
  | { kind: "budget" }
  | { kind: "fenced" }
  | { kind: "origin-error"; error: unknown }
  | { kind: "redis-error"; error: unknown };

type Flight<T = unknown> = {
  promise: Promise<FillOutcome<T>>;
};

const flights = new Map<string, Flight>();

const systemClock: Clock = { now: () => Date.now() };

export interface VersionedCacheOptions {
  store: RedisCacheStore;
  namespace: string;
  endpoints: Readonly<Record<string, CacheEndpointConfig>>;
  metrics?: MetricsHook;
  clock?: Clock;
  random?: () => number;
  token?: () => string;
}

interface LocalBudget extends TokenBudget {
  tokens: number;
  updatedAt: number;
}

export class VersionedCache {
  private readonly store: RedisCacheStore;
  private readonly keys: RedisKeys;
  private readonly endpoints: Readonly<Record<string, CacheEndpointConfig>>;
  private readonly metrics: MetricsHook | undefined;
  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly token: () => string;
  private readonly outageBudgets = new Map<string, LocalBudget>();

  constructor(options: VersionedCacheOptions) {
    this.store = options.store;
    this.keys = new RedisKeys(options.namespace);
    this.endpoints = options.endpoints;
    this.metrics = options.metrics;
    this.clock = options.clock ?? systemClock;
    this.random = options.random ?? Math.random;
    this.token = options.token ?? (() => globalThis.crypto.randomUUID());
    for (const [endpoint, config] of Object.entries(options.endpoints)) validateConfig(endpoint, config);
  }

  async read<T>(input: CacheReadInput<T>): Promise<CacheReadResult<T>> {
    const config = this.endpoints[input.endpoint];
    if (!config) throw new Error(`Unknown cache endpoint: ${input.endpoint}`);
    const selection = input.epochs ?? {};
    let values: EpochValues;
    let cacheKey: string;
    try {
      values = await this.redisCall("read_epochs", input.endpoint, () => this.store.readEpochs(selection));
      cacheKey = this.keys.cache(input.endpoint, input.key, selection, values);
      const entry = await this.redisCall("read_entry", input.endpoint, () => this.store.readEntry<T>(cacheKey));
      const fresh = this.freshEntry(entry, config);
      if (fresh) {
        this.emit("cache.hit", input.endpoint);
        this.emit("cache.postgres_statement_avoided", input.endpoint);
        return { status: "ok", value: fresh.value, source: "fresh" };
      }
      if (this.validEntry(entry, cacheKey, config)) {
        this.emit("cache.stale", input.endpoint);
        this.emit("cache.postgres_statement_avoided", input.endpoint);
        this.revalidate(cacheKey, input.endpoint, config, input.load, input.waitUntil);
        return { status: "ok", value: entry.value, source: "stale" };
      }
      this.emit("cache.miss", input.endpoint);
      return await this.coldFill(cacheKey, input.endpoint, config, input.load);
    } catch (error) {
      if (isOriginError(error)) throw error.error;
      return this.redisOutage(input.endpoint, config, input.load, error);
    }
  }

  private freshEntry<T>(
    entry: CacheEnvelope<T> | null,
    config: CacheEndpointConfig,
  ): CacheEnvelope<T> | null {
    if (!entry || !Number.isFinite(entry.storedAt)) return null;
    return this.clock.now() < entry.storedAt + config.freshTtlMs ? entry : null;
  }

  private validEntry<T>(
    entry: CacheEnvelope<T> | null,
    cacheKey: string,
    config: CacheEndpointConfig,
  ): entry is CacheEnvelope<T> {
    if (!entry || !Number.isFinite(entry.storedAt)) return false;
    const ttl = config.freshTtlMs + config.staleTtlMs + this.jitter(cacheKey, config);
    return this.clock.now() < entry.storedAt + ttl;
  }

  private jitter(cacheKey: string, config: CacheEndpointConfig): number {
    const maximum = Math.floor(config.freshTtlMs * (config.jitterRatio ?? 0));
    if (maximum <= 0) return 0;
    let hash = 2166136261;
    for (let index = 0; index < cacheKey.length; index += 1) {
      hash ^= cacheKey.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0) % (maximum + 1);
  }

  private revalidate<T>(
    cacheKey: string,
    endpoint: string,
    config: CacheEndpointConfig,
    load: () => Promise<T>,
    waitUntil?: (promise: Promise<unknown>) => void,
  ): void {
    const flight = this.startFlight(cacheKey, endpoint, config, load);
    if (flight.existing) this.emit("cache.coalesced", endpoint);
    const completion = flight.flight.promise.then((outcome) => {
      if (outcome.kind === "redis-error") this.emit("redis.outage", endpoint, outcome.error);
    });
    if (waitUntil) waitUntil(completion);
    else void completion;
  }

  private async coldFill<T>(
    cacheKey: string,
    endpoint: string,
    config: CacheEndpointConfig,
    load: () => Promise<T>,
  ): Promise<CacheReadResult<T>> {
    const startedAt = this.clock.now();
    let follower = false;
    while (this.clock.now() - startedAt <= config.followerWaitMs) {
      const existing = flights.has(cacheKey);
      if (existing) {
        follower = true;
        this.emit("cache.coalesced", endpoint);
      }
      const flight = this.startFlight(cacheKey, endpoint, config, load);
      follower = follower || flight.existing;
      let outcome: FillOutcome<T> | null;
      if (flight.existing) {
        const remaining = config.followerWaitMs - (this.clock.now() - startedAt);
        const waitMs = Math.max(1, Math.min(remaining, this.pollDelay(config)));
        outcome = await Promise.race([
          flight.flight.promise,
          sleep(waitMs).then((): null => null),
        ]);
        if (outcome === null) {
          const current = await this.currentEntry<T>(cacheKey, endpoint);
          if (current) {
            this.emit("cache.postgres_statement_avoided", endpoint);
            return { status: "ok", value: current.value, source: "fresh" };
          }
          if (this.clock.now() - startedAt >= config.followerWaitMs) break;
          continue;
        }
      } else {
        outcome = await flight.flight.promise;
      }
      if (outcome.kind === "ok") return { status: "ok", value: outcome.value, source: "origin" };
      if (outcome.kind === "budget") {
        return { status: "retry", reason: "origin-fill-budget", retryAfterMs: config.retryAfterMs };
      }
      if (outcome.kind === "fenced") {
        const current = await this.currentEntry<T>(cacheKey, endpoint);
        if (current) return { status: "ok", value: current.value, source: "fresh" };
        return { status: "retry", reason: "fill-fenced", retryAfterMs: config.retryAfterMs };
      }
      if (outcome.kind === "redis-error") {
        return this.redisOutage(endpoint, config, load, outcome.error);
      }
      if (outcome.kind === "origin-error" && !follower && !flight.existing) {
        throw new OriginLoadError(outcome.error);
      }
      follower = true;
      const remaining = config.followerWaitMs - (this.clock.now() - startedAt);
      if (remaining <= 0) break;
      await sleep(Math.min(remaining, this.pollDelay(config)));
      const current = await this.currentEntry<T>(cacheKey, endpoint);
      if (current) {
        this.emit("cache.postgres_statement_avoided", endpoint);
        return { status: "ok", value: current.value, source: "fresh" };
      }
    }
    return { status: "retry", reason: "follower-timeout", retryAfterMs: config.retryAfterMs };
  }

  private async currentEntry<T>(cacheKey: string, endpoint: string): Promise<CacheEnvelope<T> | null> {
    const entry = await this.redisCall("read_entry", endpoint, () => this.store.readEntry<T>(cacheKey));
    return this.validEntry(entry, cacheKey, this.endpoints[endpoint]!) ? entry : null;
  }

  private startFlight<T>(
    cacheKey: string,
    endpoint: string,
    config: CacheEndpointConfig,
    load: () => Promise<T>,
  ): { flight: Flight<T>; existing: boolean } {
    const current = flights.get(cacheKey) as Flight<T> | undefined;
    if (current) return { flight: current, existing: true };
    const flight: Flight<T> = {
      promise: this.fill(cacheKey, endpoint, config, load),
    };
    flights.set(cacheKey, flight);
    void flight.promise.finally(() => {
      if (flights.get(cacheKey) === flight) flights.delete(cacheKey);
    });
    return { flight, existing: false };
  }

  private async fill<T>(
    cacheKey: string,
    endpoint: string,
    config: CacheEndpointConfig,
    load: () => Promise<T>,
  ): Promise<FillOutcome<T>> {
    const leaseKey = this.keys.lease(cacheKey);
    const token = this.token();
    let fence: number | null;
    try {
      fence = await this.redisCall("acquire_lease", endpoint, () =>
        this.store.acquireLease(cacheKey, leaseKey, token, config.leaseMs));
    } catch (error) {
      return { kind: "redis-error", error };
    }
    if (fence === null) return { kind: "not-acquired" };
    if (fence > 1) this.emit("cache.lease_takeover", endpoint);
    const lease = { token, fence };
    try {
      const allowed = await this.redisCall("origin_budget", endpoint, () =>
        this.store.takeOriginToken(this.keys.originBudget(endpoint), config.originFillBudget, this.clock.now()));
      if (!allowed) {
        this.emit("cache.origin_budget_rejected", endpoint);
        return { kind: "budget" };
      }
    } catch (error) {
      await this.release(leaseKey, token, endpoint);
      return { kind: "redis-error", error };
    }

    let value: T;
    try {
      value = await load();
      this.emit("cache.origin_fill", endpoint);
    } catch (error) {
      await this.release(leaseKey, token, endpoint);
      return { kind: "origin-error", error };
    }

    try {
      const envelope: CacheEnvelope<T> = { value, storedAt: this.clock.now(), fence };
      const ttl = config.freshTtlMs + config.staleTtlMs + this.jitter(cacheKey, config);
      const written = await this.redisCall("write_entry", endpoint, () =>
        this.store.writeEntry(cacheKey, leaseKey, lease, envelope, ttl));
      if (!written) return { kind: "fenced" };
      return { kind: "ok", value };
    } catch (error) {
      return { kind: "redis-error", error };
    } finally {
      await this.release(leaseKey, token, endpoint);
    }
  }

  private async release(key: string, token: string, endpoint: string): Promise<void> {
    try {
      await this.redisCall("release_lease", endpoint, () => this.store.releaseLease(key, token));
    } catch (error) {
      this.emit("redis.outage", endpoint, error);
    }
  }

  private async redisOutage<T>(
    endpoint: string,
    config: CacheEndpointConfig,
    load: () => Promise<T>,
    error: unknown,
  ): Promise<CacheReadResult<T>> {
    this.emit("redis.outage", endpoint, error);
    if (config.redisOutage?.policy !== "origin") {
      return { status: "retry", reason: "redis-unavailable", retryAfterMs: config.retryAfterMs };
    }
    if (!this.takeLocalBudget(endpoint, config.redisOutage.originBudget ?? config.originFillBudget)) {
      this.emit("cache.origin_budget_rejected", endpoint);
      return { status: "retry", reason: "origin-fill-budget", retryAfterMs: config.retryAfterMs };
    }
    return { status: "ok", value: await load(), source: "redis-outage-fallback" };
  }

  private takeLocalBudget(endpoint: string, budget: TokenBudget): boolean {
    const now = this.clock.now();
    let state = this.outageBudgets.get(endpoint);
    if (!state) {
      state = { ...budget, tokens: budget.capacity, updatedAt: now };
      this.outageBudgets.set(endpoint, state);
    }
    const elapsed = Math.max(0, now - state.updatedAt);
    state.tokens = Math.min(state.capacity, state.tokens + elapsed * state.refillTokens / state.intervalMs);
    state.updatedAt = now;
    if (state.tokens < 1) return false;
    state.tokens -= 1;
    return true;
  }

  private pollDelay(config: CacheEndpointConfig): number {
    return Math.max(1, Math.floor(config.followerPollMs * (0.5 + this.random() * 0.5)));
  }

  private async redisCall<T>(operation: string, endpoint: string, call: () => Promise<T>): Promise<T> {
    const startedAt = this.clock.now();
    try {
      return await call();
    } finally {
      const metric: Parameters<MetricsHook>[0] = {
        name: "redis.latency",
        endpoint,
        operation,
        latencyMs: this.clock.now() - startedAt,
      };
      this.record(metric);
    }
  }

  private emit(name: RedisMetricName, endpoint: string, error?: unknown): void {
    this.record(error === undefined ? { name, endpoint } : { name, endpoint, error });
  }

  private record(metric: Parameters<MetricsHook>[0]): void {
    try {
      this.metrics?.(metric);
    } catch {
      return;
    }
  }
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
};

class OriginLoadError {
  constructor(readonly error: unknown) {}
}

const isOriginError = (error: unknown): error is OriginLoadError => error instanceof OriginLoadError;

const validateConfig = (endpoint: string, config: CacheEndpointConfig): void => {
  const positive = [
    config.freshTtlMs,
    config.leaseMs,
    config.followerPollMs,
    config.retryAfterMs,
    config.originFillBudget.capacity,
    config.originFillBudget.refillTokens,
    config.originFillBudget.intervalMs,
  ];
  if (positive.some((value) => !Number.isFinite(value) || value <= 0)) {
    throw new Error(`Invalid Redis timing or origin budget for ${endpoint}`);
  }
  if (!Number.isFinite(config.staleTtlMs) || config.staleTtlMs < 0 || !Number.isFinite(config.followerWaitMs) || config.followerWaitMs < 0) {
    throw new Error(`Invalid cache TTL or follower wait for ${endpoint}`);
  }
};
