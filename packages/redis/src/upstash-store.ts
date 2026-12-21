import type { Redis } from "@upstash/redis";
import { RedisKeys } from "./keys.js";
import {
  ACQUIRE_LEASE_SCRIPT,
  ORIGIN_TOKEN_SCRIPT,
  RELEASE_LEASE_SCRIPT,
  WRITE_ENTRY_SCRIPT,
} from "./scripts.js";
import type {
  CacheEnvelope,
  EpochSelection,
  EpochValues,
  Lease,
  RedisCacheStore,
  TokenBudget,
} from "./types.js";

export class UpstashRedisStore implements RedisCacheStore {
  private readonly redis: Redis;
  private readonly keys: RedisKeys;

  constructor(redis: Redis, namespace: string) {
    this.redis = redis;
    this.keys = new RedisKeys(namespace);
  }

  async readEpochs(selection: EpochSelection): Promise<EpochValues> {
    if (selection.runnerId === undefined && selection.groupId === undefined && !selection.config) {
      return { runner: 0, group: 0, config: 0 };
    }
    const pipeline = this.redis.pipeline();
    if (selection.runnerId !== undefined) pipeline.get<number>(this.keys.epoch({ runnerId: selection.runnerId }));
    if (selection.groupId !== undefined) pipeline.get<number>(this.keys.epoch({ groupId: selection.groupId }));
    if (selection.config) pipeline.get<number>(this.keys.epoch({ config: true }));
    const values = await pipeline.exec();
    let index = 0;
    const next = (): number => {
      const value = values[index++] as number | string | null | undefined;
      return Number(value ?? 0);
    };
    return {
      runner: selection.runnerId === undefined ? 0 : next(),
      group: selection.groupId === undefined ? 0 : next(),
      config: selection.config ? next() : 0,
    };
  }

  async readEntry<T>(key: string): Promise<CacheEnvelope<T> | null> {
    const pipeline = this.redis.pipeline();
    pipeline.get<CacheEnvelope<T>>(key);
    const [entry] = await pipeline.exec();
    return (entry as CacheEnvelope<T> | null | undefined) ?? null;
  }

  async incrementEpochs(keys: readonly string[]): Promise<number[]> {
    if (keys.length === 0) return [];
    const pipeline = this.redis.pipeline();
    for (const key of keys) pipeline.incr(key);
    const values = await pipeline.exec();
    return values.map((value) => Number(value));
  }

  async acquireLease(cacheKey: string, leaseKey: string, token: string, leaseMs: number): Promise<number | null> {
    const fence = await this.redis.eval<[string, number], number>(
      ACQUIRE_LEASE_SCRIPT,
      [leaseKey, this.keys.fence(cacheKey)],
      [token, leaseMs],
    );
    return Number(fence) > 0 ? Number(fence) : null;
  }

  async releaseLease(key: string, token: string): Promise<boolean> {
    const released = await this.redis.eval<[string], number>(RELEASE_LEASE_SCRIPT, [key], [token]);
    return Number(released) === 1;
  }

  async writeEntry<T>(
    key: string,
    leaseKey: string,
    lease: Lease,
    envelope: CacheEnvelope<T>,
    ttlMs: number,
  ): Promise<boolean> {
    const written = await this.redis.eval<[string, string, string, number], number>(
      WRITE_ENTRY_SCRIPT,
      [key, leaseKey, this.keys.fence(key)],
      [lease.token, String(lease.fence), JSON.stringify(envelope), ttlMs],
    );
    return Number(written) === 1;
  }

  async takeOriginToken(key: string, budget: TokenBudget, now: number): Promise<boolean> {
    const allowed = await this.redis.eval<[number, number, number, number], number>(
      ORIGIN_TOKEN_SCRIPT,
      [key],
      [budget.capacity, budget.refillTokens, budget.intervalMs, now],
    );
    return Number(allowed) === 1;
  }
}
