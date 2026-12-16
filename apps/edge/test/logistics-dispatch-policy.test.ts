import { describe, expect, it } from "vitest";
import { channelMayAccept, dispatchPhaseAt, runnerDispatchPolicy } from "../src/logistics/dispatch-policy.js";

const policy = runnerDispatchPolicy({ marketId: "market", leg: "last-mile", gigEnabled: true });

describe("runner dispatch policy", () => {
  it("gives the preferred channel its advantage before opening enabled supply", () => {
    expect(dispatchPhaseAt(policy, 1_000, 1_000)).toBe("preferred");
    expect(channelMayAccept(policy, "internal", 1_000, 119_000)).toBe(true);
    expect(channelMayAccept(policy, "gig", 1_000, 119_000)).toBe(false);
    expect(dispatchPhaseAt(policy, 1_000, 121_000)).toBe("all-enabled");
    expect(channelMayAccept(policy, "gig", 1_000, 121_000)).toBe(true);
    expect(dispatchPhaseAt(policy, 1_000, 601_000)).toBe("expired");
    expect(channelMayAccept(policy, "internal", 1_000, 601_000)).toBe(false);
  });

  it("keeps gig supply disabled until Ops enables it", () => {
    const internalOnly = runnerDispatchPolicy({ marketId: "market", leg: "second-mile" });
    expect(internalOnly.preferredChannel).toBe("internal");
    expect(channelMayAccept(internalOnly, "gig", 0, 500_000)).toBe(false);
  });
});
