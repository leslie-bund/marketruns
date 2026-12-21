import { RedisKeys } from "./keys.js";
import type {
  CacheEnvelope,
  Clock,
  EpochSelection,
  EpochValues,
  Lease,
  RedisCacheStore,
  TokenBudget,
} from "./types.js";

export class ManualClock implements Clock {
  private current: number;

  constructor(now = 1_700_000_000_000) {
    this.current = now;
  }

  now(): number {
    return this.current;
  }

  advance(ms: number): void {
    this.current += ms;
  }

  set(now: number): void {
    this.current = now;
  }
}

type LocalEntry = { value: unknown; expiresAt: number };
type LocalLease = { token: string; expiresAt: number };
type LocalTokenBucket = TokenBudget & { tokens: number; updatedAt: number };

export class LocalRedis implements RedisCacheStore {
  private readonly clock: ManualClock;
  private readonly keys: RedisKeys;
  private readonly entries = new Map<string, LocalEntry>();
  private readonly epochs = new Map<string, number>();
  private readonly leases = new Map<string, LocalLease>();
  private readonly fences = new Map<string, number>();
  private readonly originBudgets = new Map<string, LocalTokenBucket>();
  private readonly rateLimitCounters = new Map<string, number>();
  private readonly failures = new Map<string, unknown>();

  constructor(clock = new ManualClock(), namespace = "test:v1") {
    this.clock = clock;
    this.keys = new RedisKeys(namespace);
  }

  failNext(operation: string, error: unknown): void {
    this.failures.set(operation, error);
  }

  private check(operation: string): void {
    if (!this.failures.has(operation)) return;
    const error = this.failures.get(operation);
    this.failures.delete(operation);
    throw error;
  }

  private entry(key: string): LocalEntry | undefined {
    const entry = this.entries.get(key);
    if (entry && entry.expiresAt <= this.clock.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  async readEpochs(selection: EpochSelection): Promise<EpochValues> {
    this.check("readEpochs");
    return {
      runner: selection.runnerId === undefined ? 0 : this.epochs.get(this.keys.epoch({ runnerId: selection.runnerId })) ?? 0,
      group: selection.groupId === undefined ? 0 : this.epochs.get(this.keys.epoch({ groupId: selection.groupId })) ?? 0,
      config: selection.config ? this.epochs.get(this.keys.epoch({ config: true })) ?? 0 : 0,
    };
  }

  async readEntry<T>(key: string): Promise<CacheEnvelope<T> | null> {
    this.check("readEntry");
    const entry = this.entry(key);
    return entry ? structuredClone(entry.value as CacheEnvelope<T>) : null;
  }

  async incrementEpochs(keys: readonly string[]): Promise<number[]> {
    this.check("incrementEpochs");
    return keys.map((key) => {
      const value = (this.epochs.get(key) ?? 0) + 1;
      this.epochs.set(key, value);
      return value;
    });
  }

  async acquireLease(cacheKey: string, leaseKey: string, token: string, leaseMs: number): Promise<number | null> {
    this.check("acquireLease");
    const current = this.leases.get(leaseKey);
    if (current && current.expiresAt > this.clock.now()) return null;
    this.leases.set(leaseKey, { token, expiresAt: this.clock.now() + leaseMs });
    const fence = (this.fences.get(this.keys.fence(cacheKey)) ?? 0) + 1;
    this.fences.set(this.keys.fence(cacheKey), fence);
    return fence;
  }

  async releaseLease(key: string, token: string): Promise<boolean> {
    this.check("releaseLease");
    if (this.leases.get(key)?.token !== token) return false;
    this.leases.delete(key);
    return true;
  }

  async writeEntry<T>(
    key: string,
    leaseKey: string,
    lease: Lease,
    envelope: CacheEnvelope<T>,
    ttlMs: number,
  ): Promise<boolean> {
    this.check("writeEntry");
    const current = this.leases.get(leaseKey);
    if (!current || current.expiresAt <= this.clock.now() || current.token !== lease.token) return false;
    if (this.fences.get(this.keys.fence(key)) !== lease.fence) return false;
    this.entries.set(key, {
      value: structuredClone(envelope),
      expiresAt: this.clock.now() + ttlMs,
    });
    return true;
  }

  async takeOriginToken(key: string, budget: TokenBudget, now: number): Promise<boolean> {
    this.check("takeOriginToken");
    let state = this.originBudgets.get(key);
    if (!state) {
      state = { ...budget, tokens: budget.capacity, updatedAt: now };
      this.originBudgets.set(key, state);
    }
    state.tokens = Math.min(
      state.capacity,
      state.tokens + Math.max(0, now - state.updatedAt) * state.refillTokens / state.intervalMs,
    );
    state.updatedAt = now;
    if (state.tokens < 1) return false;
    state.tokens -= 1;
    return true;
  }

  async eval<TArgs extends unknown[], TData = unknown>(
    _script: string,
    keys: string[],
    args: TArgs,
  ): Promise<TData> {
    this.check("eval");
    const [tokens, now, window, incrementBy] = args as unknown as [number, number, number, number];
    const currentKey = keys[0]!;
    const previousKey = keys[1]!;
    const current = this.rateLimitCounters.get(currentKey) ?? 0;
    const previous = this.rateLimitCounters.get(previousKey) ?? 0;
    const weightedPrevious = Math.floor((1 - (now % window) / window) * previous);
    if (incrementBy > 0 && current + weightedPrevious >= tokens) {
      return [-1, tokens] as TData;
    }
    const updated = current + incrementBy;
    this.rateLimitCounters.set(currentKey, updated);
    return [tokens - updated - weightedPrevious, tokens] as TData;
  }

  async evalsha<TArgs extends unknown[], TData = unknown>(
    script: string,
    keys: string[],
    args: TArgs,
  ): Promise<TData> {
    return this.eval<TArgs, TData>(script, keys, args);
  }

  async get<TData>(key: string): Promise<TData | null> {
    this.check("get");
    const entry = this.entry(key);
    return entry ? structuredClone(entry.value as TData) : null;
  }

  async set<TData>(key: string, value: TData): Promise<"OK"> {
    this.check("set");
    this.entries.set(key, { value: structuredClone(value), expiresAt: Number.POSITIVE_INFINITY });
    return "OK";
  }
}
