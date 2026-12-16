import { describe, expect, it } from "vitest";
import {
  aggregateLogisticsPointPerformance,
  optimizedLastMileRouteSavings,
  planCartLogisticsRoute,
  planDeliveryGroupLogisticsRoutes,
  type LogisticsCartRouteInput,
  type LogisticsNetworkEdge,
  type LogisticsNetworkEdgeKind,
  type LogisticsRoutingPoint,
  type LogisticsPointKind,
  type LogisticsPointPerformanceInput,
} from "../src/index.js";

const NOW = 1_000_000;

function point(
  id: string,
  kind: LogisticsPointKind,
  overrides: Partial<LogisticsRoutingPoint> = {},
): LogisticsRoutingPoint {
  return {
    id,
    kind,
    operational: true,
    verified: true,
    verificationDueAt: null,
    capacityBags: 100,
    occupiedBags: 0,
    cutoffAt: null,
    receivingHours: [],
    ...overrides,
  };
}

function cart(id: string, marketId: string, sortationPointId: string): LogisticsCartRouteInput {
  return {
    cartId: id,
    buyerId: "buyer:1",
    paymentStatus: "paid",
    originMarketId: marketId,
    sortationPointId,
    bagCount: 2,
    bagVolumeCm3: 2_000,
    referenceWeightKg: 10,
  };
}

function edge(
  id: string,
  kind: LogisticsNetworkEdgeKind,
  originPointId: string,
  destinationPointId: string,
  overrides: Partial<LogisticsNetworkEdge> = {},
): LogisticsNetworkEdge {
  return {
    id,
    version: 1,
    kind,
    originPointId,
    destinationPointId,
    osrmDistanceMeters: 1_000,
    osrmDurationMs: 100,
    transportEstimateKobo: 100,
    rateSnapshot: { id: `rate:${id}`, version: 1, handlingPerBagKobo: 10 },
    active: true,
    ...overrides,
  };
}

function directNetwork() {
  return {
    points: [
      point("market:a", "market"),
      point("sort:a", "sortation"),
      point("consolidation:final", "consolidation"),
    ],
    edges: [
      edge("first:a", "first-mile", "market:a", "sort:a"),
      edge("route:a", "consolidation-route", "sort:a", "consolidation:final", {
        transportEstimateKobo: 200,
        osrmDurationMs: 200,
      }),
    ],
  };
}

describe("per-Cart directed logistics planning", () => {
  it("uses each Market's selected local Sortation Point and its direct route", () => {
    const points = [
      point("market:a", "market"),
      point("market:b", "market"),
      point("sort:a", "sortation"),
      point("sort:b", "sortation"),
      point("consolidation:final", "consolidation"),
    ];
    const edges = [
      edge("first:a", "first-mile", "market:a", "sort:a"),
      edge("first:b", "first-mile", "market:b", "sort:b"),
      edge("route:a", "consolidation-route", "sort:a", "consolidation:final"),
      edge("route:b", "consolidation-route", "sort:b", "consolidation:final"),
    ];
    const planA = planCartLogisticsRoute({
      points,
      edges,
      cart: cart("cart:a", "market:a", "sort:a"),
      finalConsolidationPointId: "consolidation:final",
      now: NOW,
    });
    const planB = planCartLogisticsRoute({
      points,
      edges,
      cart: cart("cart:b", "market:b", "sort:b"),
      finalConsolidationPointId: "consolidation:final",
      now: NOW,
    });
    expect(planA).toMatchObject({
      status: "planned",
      pointIds: ["market:a", "sort:a", "consolidation:final"],
      edgeIds: ["first:a", "route:a"],
      firstMileSortationPointId: "sort:a",
      totalEstimatedCostKobo: 240,
      totalEstimatedDurationMs: 200,
      reasons: [],
    });
    expect(planB).toMatchObject({
      status: "planned",
      pointIds: ["market:b", "sort:b", "consolidation:final"],
      firstMileSortationPointId: "sort:b",
    });
    expect(planA.transportLegs).toEqual([
      expect.objectContaining({
        edgeId: "route:a",
        fulfillment: "second-mile",
        transportEstimateKobo: 100,
        handlingKobo: 20,
        costKobo: 120,
      }),
    ]);
  });

  it("routes Market B through Market A sortation when that multi-hop path is cheapest", () => {
    const plan = planCartLogisticsRoute({
      points: [
        point("market:b", "market"),
        point("sort:b", "sortation"),
        point("sort:a", "sortation"),
        point("consolidation:final", "consolidation"),
      ],
      edges: [
        edge("first:b", "first-mile", "market:b", "sort:b", { transportEstimateKobo: 50 }),
        edge("route:direct", "consolidation-route", "sort:b", "consolidation:final", {
          transportEstimateKobo: 1_000,
        }),
        edge("transfer:b:a", "sortation-transfer", "sort:b", "sort:a", {
          transportEstimateKobo: 100,
          osrmDurationMs: 150,
        }),
        edge("route:a", "consolidation-route", "sort:a", "consolidation:final", {
          transportEstimateKobo: 200,
          osrmDurationMs: 250,
        }),
      ],
      cart: cart("cart:b", "market:b", "sort:b"),
      finalConsolidationPointId: "consolidation:final",
      now: NOW,
      policy: { maxHops: 3, dwellPenaltyKobo: 5, riskPenaltyKobo: 7 },
    });
    expect(plan).toMatchObject({
      status: "planned",
      pointIds: ["market:b", "sort:b", "sort:a", "consolidation:final"],
      edgeIds: ["first:b", "transfer:b:a", "route:a"],
      firstMileSortationPointId: "sort:b",
      totalEstimatedCostKobo: 50 + 100 + 200 + 3 * (20 + 5 + 7),
      totalEstimatedDurationMs: 500,
    });
    expect(plan.transportLegs.map((leg) => leg.edgeId)).toEqual(["transfer:b:a", "route:a"]);
  });

  it("uses a shared site only when the Cart explicitly selects it", () => {
    const points = [
      point("market:a", "market"),
      point("market:b", "market"),
      point("sort:a", "sortation"),
      point("sort:shared", "sortation"),
      point("consolidation:final", "consolidation"),
    ];
    const edges = [
      edge("first:a", "first-mile", "market:a", "sort:a", { transportEstimateKobo: 500 }),
      edge("first:shared:a", "first-mile", "market:a", "sort:shared", { transportEstimateKobo: 1 }),
      edge("first:shared:b", "first-mile", "market:b", "sort:shared", { transportEstimateKobo: 1 }),
      edge("route:a", "consolidation-route", "sort:a", "consolidation:final"),
      edge("route:shared", "consolidation-route", "sort:shared", "consolidation:final", {
        transportEstimateKobo: 1,
      }),
    ];
    const local = planCartLogisticsRoute({
      points,
      edges,
      cart: cart("cart:a", "market:a", "sort:a"),
      finalConsolidationPointId: "consolidation:final",
      now: NOW,
    });
    const shared = planCartLogisticsRoute({
      points,
      edges,
      cart: cart("cart:b", "market:b", "sort:shared"),
      finalConsolidationPointId: "consolidation:final",
      now: NOW,
    });
    expect(local).toMatchObject({ status: "planned", edgeIds: ["first:a", "route:a"] });
    expect(shared).toMatchObject({
      status: "planned",
      edgeIds: ["first:shared:b", "route:shared"],
      firstMileSortationPointId: "sort:shared",
    });
  });

  it("never traverses a cycle or exceeds the configured hop bound", () => {
    const cycleInput = {
      points: [
        point("market:a", "market"),
        point("sort:a", "sortation"),
        point("sort:b", "sortation"),
        point("consolidation:final", "consolidation"),
      ],
      edges: [
        edge("first:a", "first-mile", "market:a", "sort:a"),
        edge("transfer:a:b", "sortation-transfer", "sort:a", "sort:b"),
        edge("transfer:b:a", "sortation-transfer", "sort:b", "sort:a"),
        edge("transfer:a:a", "sortation-transfer", "sort:a", "sort:a"),
      ],
      cart: cart("cart:a", "market:a", "sort:a"),
      finalConsolidationPointId: "consolidation:final",
      now: NOW,
      policy: { maxHops: 8, dwellPenaltyKobo: 0, riskPenaltyKobo: 0 },
    };
    expect(planCartLogisticsRoute(cycleInput)).toMatchObject({ status: "no-path" });

    const direct = directNetwork();
    const limited = planCartLogisticsRoute({
      ...direct,
      cart: cart("cart:a", "market:a", "sort:a"),
      finalConsolidationPointId: "consolidation:final",
      now: NOW,
      policy: { maxHops: 1, dwellPenaltyKobo: 0, riskPenaltyKobo: 0 },
    });
    expect(limited).toMatchObject({ status: "no-path" });
    expect(limited.reasons).toContainEqual({ code: "hop-limit-exceeded", pointId: "sort:a" });
  });

  it("rejects over-capacity and cutoff-ineligible destinations", () => {
    const direct = directNetwork();
    const overCapacity = planCartLogisticsRoute({
      ...direct,
      points: direct.points.map((entry) => entry.id === "sort:a"
        ? { ...entry, capacityBags: 5, occupiedBags: 4 }
        : entry),
      cart: cart("cart:a", "market:a", "sort:a"),
      finalConsolidationPointId: "consolidation:final",
      now: NOW,
    });
    expect(overCapacity).toMatchObject({ status: "no-path", totalEstimatedCostKobo: null });
    expect(overCapacity.reasons).toContainEqual({ code: "point-over-capacity", pointId: "sort:a" });

    const cutoff = planCartLogisticsRoute({
      ...direct,
      points: direct.points.map((entry) => entry.id === "sort:a"
        ? { ...entry, cutoffAt: NOW + 100 }
        : entry),
      cart: cart("cart:a", "market:a", "sort:a"),
      finalConsolidationPointId: "consolidation:final",
      now: NOW,
    });
    expect(cutoff.reasons).toContainEqual({ code: "point-cutoff-ineligible", pointId: "sort:a" });
  });

  it("rejects nonoperational, unverified, overdue, and receiving-ineligible points", () => {
    const direct = directNetwork();
    const cases: Array<{
      overrides: Partial<LogisticsRoutingPoint>;
      code: string;
    }> = [
      { overrides: { operational: false }, code: "point-not-operational" },
      { overrides: { verified: false }, code: "point-unverified" },
      { overrides: { verificationDueAt: NOW + 99 }, code: "point-verification-overdue" },
      { overrides: { receivingHours: [{ opensAt: NOW + 101, closesAt: NOW + 500 }] }, code: "point-outside-receiving-hours" },
    ];
    for (const testCase of cases) {
      const plan = planCartLogisticsRoute({
        ...direct,
        points: direct.points.map((entry) => entry.id === "sort:a"
          ? { ...entry, ...testCase.overrides }
          : entry),
        cart: cart("cart:a", "market:a", "sort:a"),
        finalConsolidationPointId: "consolidation:final",
        now: NOW,
      });
      expect(plan.status).toBe("no-path");
      expect(plan.reasons).toContainEqual({ code: testCase.code, pointId: "sort:a" });
    }
  });

  it("returns no-path rather than a fallback when the only OSRM route is inactive", () => {
    const direct = directNetwork();
    const plan = planCartLogisticsRoute({
      ...direct,
      edges: direct.edges.map((entry) => entry.id === "route:a" ? { ...entry, active: false } : entry),
      cart: cart("cart:a", "market:a", "sort:a"),
      finalConsolidationPointId: "consolidation:final",
      now: NOW,
    });
    expect(plan).toMatchObject({
      status: "no-path",
      pointIds: [],
      edgeIds: [],
      transportLegs: [],
      totalEstimatedCostKobo: null,
      totalEstimatedDurationMs: null,
    });
    expect(plan.reasons).toContainEqual({ code: "edge-inactive", edgeId: "route:a" });
    expect(plan.reasons).toContainEqual({ code: "no-path" });
  });

  it("breaks equal-cost and equal-duration ties by edge ids regardless of input order", () => {
    const direct = directNetwork();
    const routeB = edge("route:z", "consolidation-route", "sort:a", "consolidation:final");
    const routeA = edge("route:a", "consolidation-route", "sort:a", "consolidation:final");
    const base = {
      points: direct.points,
      edges: [direct.edges[0]!, routeB, routeA],
      cart: cart("cart:a", "market:a", "sort:a"),
      finalConsolidationPointId: "consolidation:final",
      now: NOW,
    };
    const first = planCartLogisticsRoute(base);
    const second = planCartLogisticsRoute({ ...base, edges: [...base.edges].reverse() });
    expect(first).toMatchObject({ status: "planned", edgeIds: ["first:a", "route:a"] });
    expect(second).toEqual(first);
  });
});

describe("Buyer Delivery Group routing", () => {
  it("plans every Cart independently to only the same final Consolidation Point", () => {
    const group = planDeliveryGroupLogisticsRoutes({
      points: [
        point("market:a", "market"),
        point("market:b", "market"),
        point("sort:a", "sortation"),
        point("sort:b", "sortation"),
        point("consolidation:final", "consolidation"),
      ],
      edges: [
        edge("first:a", "first-mile", "market:a", "sort:a"),
        edge("first:b", "first-mile", "market:b", "sort:b"),
        edge("route:a", "consolidation-route", "sort:a", "consolidation:final"),
        edge("route:b", "consolidation-route", "sort:b", "consolidation:final"),
        edge("transfer:a:b", "sortation-transfer", "sort:a", "sort:b", { transportEstimateKobo: 1 }),
      ],
      group: {
        deliveryGroupId: "group:1",
        buyerId: "buyer:1",
        destinationId: "destination:1",
        finalConsolidationPointId: "consolidation:final",
        carts: [cart("cart:a", "market:a", "sort:a"), cart("cart:b", "market:b", "sort:b")],
      },
      now: NOW,
    });
    expect(group.status).toBe("planned");
    expect(group.totalEstimatedCostKobo).toBe(480);
    expect(group.cartPlans.map((plan) => plan.edgeIds)).toEqual([
      ["first:a", "route:a"],
      ["first:b", "route:b"],
    ]);
    expect(group.cartPlans.map((plan) => plan.firstMileSortationPointId)).toEqual(["sort:a", "sort:b"]);
    expect(group.finalConsolidationPointId).toBe("consolidation:final");
  });
});

function emptyPerformanceInput(): LogisticsPointPerformanceInput {
  return {
    pointId: "sort:a",
    capacityBags: null,
    occupiedBags: null,
    inbound: [],
    outbound: [],
    dwellMs: [],
    dispatches: [],
    custody: [],
    storage: [],
    costs: [],
  };
}

describe("logistics point performance", () => {
  it("returns null rather than fabricated zeroes when samples are insufficient", () => {
    expect(aggregateLogisticsPointPerformance(emptyPerformanceInput())).toEqual({
      pointId: "sort:a",
      inboundCartCount: 0,
      inboundBagCount: 0,
      outboundCartCount: 0,
      outboundBagCount: 0,
      capacityUtilization: null,
      averageDwellMs: null,
      p95DwellMs: null,
      onTimeDispatchRateBps: null,
      discrepancyRateBps: null,
      damageRateBps: null,
      evidenceComplianceRateBps: null,
      volumeDays: null,
      demurrageKobo: null,
      costPerCartKobo: null,
      costPerBagKobo: null,
      totalActualCostKobo: null,
      totalCustomerAllocationKobo: null,
      platformVarianceKobo: null,
    });
  });

  it("aggregates flow, dwell, dispatch, custody, storage, cost, and platform variance", () => {
    const performance = aggregateLogisticsPointPerformance({
      ...emptyPerformanceInput(),
      capacityBags: 20,
      occupiedBags: 5,
      inbound: [{ cartId: "cart:1", bagCount: 2 }, { cartId: "cart:2", bagCount: 3 }],
      outbound: [{ cartId: "cart:1", bagCount: 2 }],
      dwellMs: [400, 100, 300, 200],
      dispatches: [{ onTime: true }, { onTime: true }, { onTime: false }],
      custody: [
        { discrepancy: true, damage: true, evidenceCompliant: false },
        { discrepancy: false, damage: false, evidenceCompliant: true },
        { discrepancy: false, damage: false, evidenceCompliant: true },
        { discrepancy: false, damage: false, evidenceCompliant: true },
      ],
      storage: [{ volumeDays: 1.5, demurrageKobo: 100 }, { volumeDays: 2.5, demurrageKobo: 200 }],
      costs: [
        { cartId: "cart:1", bagCount: 2, actualCostKobo: 1_000, customerAllocationKobo: 1_500 },
        { cartId: "cart:2", bagCount: 3, actualCostKobo: 2_000, customerAllocationKobo: 2_500 },
      ],
    });
    expect(performance).toEqual({
      pointId: "sort:a",
      inboundCartCount: 2,
      inboundBagCount: 5,
      outboundCartCount: 1,
      outboundBagCount: 2,
      capacityUtilization: 0.25,
      averageDwellMs: 250,
      p95DwellMs: 400,
      onTimeDispatchRateBps: 6_667,
      discrepancyRateBps: 2_500,
      damageRateBps: 2_500,
      evidenceComplianceRateBps: 7_500,
      volumeDays: 4,
      demurrageKobo: 300,
      costPerCartKobo: 1_500,
      costPerBagKobo: 600,
      totalActualCostKobo: 3_000,
      totalCustomerAllocationKobo: 4_000,
      platformVarianceKobo: 1_000,
    });
  });
});

describe("optimized multi-group Last-Mile savings", () => {
  it("pays one Runner Trip and compares it with standalone payable without changing customer charges", () => {
    const groups = [
      { deliveryGroupId: "group:1", standaloneRunnerPayableKobo: 5_000, customerChargeKobo: 6_000 },
      { deliveryGroupId: "group:2", standaloneRunnerPayableKobo: 7_000, customerChargeKobo: 8_000 },
    ];
    const savings = optimizedLastMileRouteSavings({ optimizedTripRunnerPayableKobo: 9_000, groups });
    expect(savings).toEqual({
      standaloneRunnerPayableKobo: 12_000,
      optimizedTripRunnerPayableKobo: 9_000,
      runnerSavingsKobo: 3_000,
      customerChargesKobo: 14_000,
      platformVarianceKobo: 5_000,
      groups,
    });
    expect(groups).toEqual([
      { deliveryGroupId: "group:1", standaloneRunnerPayableKobo: 5_000, customerChargeKobo: 6_000 },
      { deliveryGroupId: "group:2", standaloneRunnerPayableKobo: 7_000, customerChargeKobo: 8_000 },
    ]);
  });

  it("reports negative savings and platform variance without repricing a group", () => {
    const savings = optimizedLastMileRouteSavings({
      optimizedTripRunnerPayableKobo: 13_000,
      groups: [
        { deliveryGroupId: "group:1", standaloneRunnerPayableKobo: 5_000, customerChargeKobo: 6_000 },
        { deliveryGroupId: "group:2", standaloneRunnerPayableKobo: 7_000, customerChargeKobo: 6_000 },
      ],
    });
    expect(savings).toMatchObject({ runnerSavingsKobo: -1_000, customerChargesKobo: 12_000, platformVarianceKobo: -1_000 });
  });
});
