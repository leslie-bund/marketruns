import { describe, expect, it } from "vitest";
import { buyerCollectionCandidates, planOperationalNetworkRoute, type LogisticsNetworkPoint } from "../src/logistics/network-planner.js";

const point = (id: string, kind: LogisticsNetworkPoint["kind"], operational = true, verificationDueAt: number | null = null): LogisticsNetworkPoint => ({
  id, kind, operational, verificationDueAt, marketId: "market", location: { latitude: 6.5, longitude: 3.3 },
});

describe("logistics network planning", () => {
  it("shows only operational collection points with current verification", () => {
    const points = [
      point("sort", "sortation"), point("open", "consolidation"), point("closed", "consolidation", false),
      point("overdue", "consolidation", true, 999),
    ];
    expect(buyerCollectionCandidates(points, 1_000).map((entry) => entry.id)).toEqual(["open"]);
  });

  it("never sends a non-operational point to OSRM", async () => {
    let called = false;
    await expect(planOperationalNetworkRoute({
      baseUrl: "https://osrm.test", origin: point("sort", "sortation"), destination: point("closed", "consolidation", false),
      cache: { read: async () => null, write: async () => undefined },
      fetchImpl: async () => { called = true; return new Response(); },
    })).rejects.toThrow("not operational");
    expect(called).toBe(false);
  });
});
