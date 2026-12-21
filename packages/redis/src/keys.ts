import type { EpochSelection, EpochValues } from "./types.js";

const segment = (value: string): string => encodeURIComponent(value);

export class RedisKeys {
  readonly namespace: string;

  constructor(namespace: string) {
    if (!namespace || namespace.endsWith(":")) {
      throw new Error("Redis namespace must be non-empty and must not end with a colon");
    }
    this.namespace = namespace;
  }

  epoch(selection: Required<Pick<EpochSelection, "runnerId">> | { groupId: string } | { config: true }): string {
    if ("runnerId" in selection) return `${this.namespace}:epoch:runner:${segment(selection.runnerId)}`;
    if ("groupId" in selection) return `${this.namespace}:epoch:group:${segment(selection.groupId)}`;
    return `${this.namespace}:epoch:config`;
  }

  epochSet(selection: EpochSelection): string[] {
    const keys: string[] = [];
    if (selection.runnerId !== undefined) keys.push(this.epoch({ runnerId: selection.runnerId }));
    if (selection.groupId !== undefined) keys.push(this.epoch({ groupId: selection.groupId }));
    if (selection.config) keys.push(this.epoch({ config: true }));
    return keys;
  }

  cache(endpoint: string, key: string, selection: EpochSelection, values: EpochValues): string {
    const versions = [
      selection.runnerId === undefined ? undefined : `r${segment(selection.runnerId)}-${values.runner}`,
      selection.groupId === undefined ? undefined : `g${segment(selection.groupId)}-${values.group}`,
      selection.config ? `c${values.config}` : undefined,
    ].filter((value): value is string => value !== undefined);
    const suffix = versions.length > 0 ? `:${versions.join(":")}` : "";
    return `${this.namespace}:cache:${segment(endpoint)}:${segment(key)}${suffix}`;
  }

  lease(cacheKey: string): string {
    return `${cacheKey}:lease`;
  }

  fence(cacheKey: string): string {
    return `${cacheKey}:fence`;
  }

  originBudget(endpoint: string): string {
    return `${this.namespace}:origin-budget:${segment(endpoint)}`;
  }

  rateLimit(namespace: string, policy: string): string {
    return `${this.namespace}:ratelimit:${segment(namespace)}:${segment(policy)}:`;
  }
}
