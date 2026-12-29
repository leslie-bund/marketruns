import { describe, expect, it } from "vitest";
import {
  buildMultiStopExecutionPlan,
  palletReadiness,
  planReadyPalletTrip,
  type ExecutionPallet,
} from "../src/logistics-execution.js";

const limits = { maxWeightKg: 500, maxVolumeCm3: 100_000, maxCartCount: 10, maxBagCount: 20 };
const load = (weightKg: number, volumeCm3 = 1_000, cartCount = 1, bagCount = 1) => ({ weightKg, volumeCm3, cartCount, bagCount });
const pallet = (id: string, originPointId: string, destinationPointId: string, weightKg: number, marketId = "market:a"): ExecutionPallet => ({
  id,
  marketId,
  originPointId,
  destinationPointId,
  cartIds: [`cart:${id}`],
  bagCount: 1,
  weightKg,
  volumeCm3: 100_000,
});

describe("Pallet readiness", () => {
  it("marks nonempty limits and next-Cart overflow ready", () => {
    expect(palletReadiness(load(500), limits)).toEqual({ status: "ready", reason: "limit-reached" });
    expect(palletReadiness(load(400), limits, load(200))).toEqual({ status: "ready", reason: "next-cart-exceeds-limit" });
    expect(palletReadiness(load(100), limits)).toEqual({ status: "waiting", reason: "below-limits" });
  });

  it("triages an oversized Cart without marking an empty Pallet ready", () => {
    expect(palletReadiness(load(0, 0, 0, 0), limits, load(501))).toEqual({ status: "triage", reason: "cart-exceeds-empty-limit" });
  });
});

describe("multi-stop Execution Plans", () => {
  it("drops C, loads D, and keeps E onboard without exceeding segment capacity", () => {
    const plan = buildMultiStopExecutionPlan({
      id: "execution:1",
      version: 1,
      originPointId: "sort:a",
      pallets: [
        pallet("p:c", "sort:a", "consol:c", 400),
        pallet("p:e", "sort:a", "consol:e", 300),
        pallet("p:d", "sort:b", "consol:d", 400),
      ],
      stops: [
        { pointId: "sort:b", kind: "sortation", unloadPalletIds: ["p:c"], loadPalletIds: ["p:d"] },
        { pointId: "consol:d", kind: "consolidation", unloadPalletIds: ["p:d"] },
        { pointId: "consol:e", kind: "consolidation", unloadPalletIds: ["p:e"] },
      ],
      vehicle: { runnerId: "runner:1", marketIds: ["market:a"], weightCapacityKg: 1_500, volumeCapacityCm3: 1_000_000 },
      singleMarketSortationPointIds: ["sort:a", "sort:b"],
    });
    expect(plan.stops[0]).toMatchObject({
      unloadPalletIds: ["p:c"],
      loadPalletIds: ["p:d"],
      throughPalletIds: ["p:e"],
      segmentWeightKg: 700,
    });
    expect(plan.stops[1]?.throughPalletIds).toEqual(["p:e"]);
    expect(plan.stops[2]?.throughPalletIds).toEqual([]);
  });

  it("rejects capacity overflow after an exchange and multi-Market fourth stops", () => {
    expect(() => buildMultiStopExecutionPlan({
      id: "execution:capacity",
      version: 1,
      originPointId: "sort:a",
      pallets: [pallet("p:1", "sort:a", "consol:1", 400), pallet("p:2", "sort:b", "consol:2", 800)],
      stops: [
        { pointId: "sort:b", kind: "sortation", loadPalletIds: ["p:2"] },
        { pointId: "consol:1", kind: "consolidation", unloadPalletIds: ["p:1"] },
        { pointId: "consol:2", kind: "consolidation", unloadPalletIds: ["p:2"] },
      ],
      vehicle: { runnerId: "runner:1", marketIds: ["market:a"], weightCapacityKg: 1_000, volumeCapacityCm3: 1_000_000 },
    })).toThrow("capacity");

    expect(() => buildMultiStopExecutionPlan({
      id: "execution:multi",
      version: 1,
      originPointId: "sort:a",
      pallets: [1, 2, 3, 4].map((index) => pallet(`p:${index}`, "sort:a", `consol:${index}`, 100, index % 2 === 0 ? "market:b" : "market:a")),
      stops: [1, 2, 3, 4].map((index) => ({ pointId: `consol:${index}`, kind: "consolidation" as const, unloadPalletIds: [`p:${index}`] })),
      vehicle: { runnerId: "runner:1", marketIds: ["market:a", "market:b"], weightCapacityKg: 1_000, volumeCapacityCm3: 1_000_000 },
    })).toThrow("three destination stops");
  });
});

describe("sitewide automatic planning", () => {
  it("fills a suitable Runner with nearby ready Pallets", () => {
    const plan = planReadyPalletTrip({
      id: "execution:auto",
      version: 1,
      originPointId: "sort:a",
      anchorPalletId: "p:ikorodu",
      pallets: [
        { ...pallet("p:ikorodu", "sort:a", "consol:ikorodu", 500), ready: true, detourMs: 0 },
        { ...pallet("p:near", "sort:a", "consol:near", 400), ready: true, detourMs: 60_000 },
        { ...pallet("p:heavy", "sort:a", "consol:heavy", 600), ready: true, detourMs: 30_000 },
        { ...pallet("p:waiting", "sort:a", "consol:waiting", 100), ready: false, detourMs: 10_000 },
      ],
      vehicles: [{ runnerId: "runner:1.5t", marketIds: ["market:a"], weightCapacityKg: 1_500, volumeCapacityCm3: 1_000_000 }],
    });
    expect(plan.palletIds).toEqual(["p:ikorodu", "p:heavy", "p:near"]);
    expect(plan.initialWeightKg).toBe(1_500);
  });

});
