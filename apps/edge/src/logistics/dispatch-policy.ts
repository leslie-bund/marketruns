export type RunnerLeg = "first-mile" | "second-mile" | "last-mile";
export type RunnerChannel = "internal" | "gig";

export interface RunnerDispatchPolicy {
  marketId: string;
  leg: RunnerLeg;
  preferredChannel: RunnerChannel;
  gigEnabled: boolean;
  advantageWindowMs: number;
  openWindowMs: number;
}

export const DEFAULT_ADVANTAGE_WINDOW_MS = 2 * 60 * 1000;
export const DEFAULT_OPEN_WINDOW_MS = 8 * 60 * 1000;

export function runnerDispatchPolicy(input: Pick<RunnerDispatchPolicy, "marketId" | "leg"> & Partial<RunnerDispatchPolicy>): RunnerDispatchPolicy {
  const advantageWindowMs = input.advantageWindowMs ?? DEFAULT_ADVANTAGE_WINDOW_MS;
  const openWindowMs = input.openWindowMs ?? DEFAULT_OPEN_WINDOW_MS;
  if (!Number.isSafeInteger(advantageWindowMs) || advantageWindowMs <= 0 || !Number.isSafeInteger(openWindowMs) || openWindowMs <= 0) {
    throw new RangeError("Dispatch windows must be positive integer milliseconds");
  }
  return {
    marketId: input.marketId,
    leg: input.leg,
    preferredChannel: input.preferredChannel ?? "internal",
    gigEnabled: input.gigEnabled ?? false,
    advantageWindowMs,
    openWindowMs,
  };
}

export function dispatchPhaseAt(policy: RunnerDispatchPolicy, broadcastAt: number, now: number): "preferred" | "all-enabled" | "expired" {
  if (now < broadcastAt) throw new RangeError("Dispatch cannot begin before its broadcast timestamp");
  if (now < broadcastAt + policy.advantageWindowMs) return "preferred";
  if (now < broadcastAt + policy.advantageWindowMs + policy.openWindowMs) return "all-enabled";
  return "expired";
}

export function channelMayAccept(policy: RunnerDispatchPolicy, channel: RunnerChannel, broadcastAt: number, now: number): boolean {
  if (channel === "gig" && !policy.gigEnabled) return false;
  const phase = dispatchPhaseAt(policy, broadcastAt, now);
  return phase !== "expired" && (phase === "all-enabled" || channel === policy.preferredChannel);
}
