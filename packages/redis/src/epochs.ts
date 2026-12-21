import { RedisKeys } from "./keys.js";
import type {
  Clock,
  EpochInvalidation,
  MetricsHook,
  PostCommitResult,
  RedisCacheStore,
} from "./types.js";

export interface EpochInvalidatorOptions {
  store: RedisCacheStore;
  namespace: string;
  metrics?: MetricsHook;
  clock?: Clock;
}

export class EpochInvalidator {
  private readonly store: RedisCacheStore;
  private readonly keys: RedisKeys;
  private readonly metrics: MetricsHook | undefined;
  private readonly clock: Clock;

  constructor(options: EpochInvalidatorOptions) {
    this.store = options.store;
    this.keys = new RedisKeys(options.namespace);
    this.metrics = options.metrics;
    this.clock = options.clock ?? { now: () => Date.now() };
  }

  async invalidate(plan: EpochInvalidation): Promise<number[]> {
    const keys = [
      ...new Set(plan.runnerIds ?? []),
    ].map((runnerId) => this.keys.epoch({ runnerId }));
    keys.push(...[...new Set(plan.groupIds ?? [])].map((groupId) => this.keys.epoch({ groupId })));
    if (plan.config) keys.push(this.keys.epoch({ config: true }));
    const startedAt = this.clock.now();
    try {
      return await this.store.incrementEpochs(keys);
    } catch (error) {
      this.record({ name: "cache.invalidation_failed", error });
      throw error;
    } finally {
      this.record({
        name: "redis.latency",
        operation: "increment_epochs",
        latencyMs: this.clock.now() - startedAt,
      });
    }
  }

  async afterCommit<T>(commit: () => Promise<T>, plan: EpochInvalidation): Promise<PostCommitResult<T>> {
    const value = await commit();
    try {
      await this.invalidate(plan);
      return { value, invalidation: { status: "ok" } };
    } catch (error) {
      return { value, invalidation: { status: "failed", error } };
    }
  }

  private record(metric: Parameters<MetricsHook>[0]): void {
    try {
      this.metrics?.(metric);
    } catch {
      return;
    }
  }
}
