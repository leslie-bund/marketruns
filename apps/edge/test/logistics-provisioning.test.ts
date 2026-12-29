import { describe, expect, it, vi } from "vitest";
import { getTableConfig, PgDialect, type SQL } from "drizzle-orm/pg-core";
import { logisticsMarketPoints } from "../../../infra/drizzle/logistics-market-points.js";
import type { LogisticsDatabase } from "../src/logistics/db.js";
import { PostgresCheckoutRepository } from "../src/logistics/checkout-repository.js";
import {
  evaluateRehearsalProvisioning,
  readRehearsalProvisioningChecklist,
  type RehearsalPointState,
  type RehearsalProvisioningRequest,
  type RehearsalProvisioningSnapshot,
} from "../src/logistics/provisioning.js";
import {
  PostgresLogisticsRepository,
  type LogisticsRepository,
  type PointWrite,
} from "../src/logistics/repository.js";
import {
  LogisticsPointWriteSchema,
  LogisticsService,
  RehearsalFixtureCommandSchema,
} from "../src/logistics/service.js";

const NOW = Date.UTC(2027, 0, 15, 12);
const MARKETS = ["market:a", "market:b"] as const;
const SORTATION = "point:shared-sortation";
const CONSOLIDATION = "point:shared-consolidation";
const dialect = new PgDialect();

function sqlText(query: SQL): string {
  return dialect.sqlToQuery(query).sql.replace(/\s+/g, " ").trim();
}

function request(): RehearsalProvisioningRequest {
  return { marketIds: MARKETS, expectedSharedSortationPointId: SORTATION, now: NOW };
}

function point(id: string, kind: RehearsalPointState["kind"], marketIds: readonly string[] = MARKETS): RehearsalPointState {
  return {
    id,
    kind,
    operationalState: "active",
    verification: "verified",
    verificationDueAt: NOW + 60 * 60_000,
    bagCapacity: 100,
    usableVolumeCm3: 100_000,
    marketIds,
  };
}

function snapshot(): RehearsalProvisioningSnapshot {
  return {
    markets: MARKETS.map((id) => ({ id, active: true })),
    points: [point(SORTATION, "sortation"), point(CONSOLIDATION, "consolidation")],
    routeRestrictions: [],
    palletPolicies: MARKETS.map((marketId) => ({
      marketId,
      maxWeightKg: 500,
      maxVolumeCm3: 100_000,
      maxCartCount: null,
      maxBagCount: null,
    })),
  };
}

function pointWrite(id: string, kind: PointWrite["kind"], marketIds: string[] = [...MARKETS]): PointWrite {
  return {
    id,
    kind,
    name: id,
    location: { latitude: 6.45, longitude: 3.39 },
    operationalState: "active",
    bagCapacity: 100,
    usableVolumeCm3: 100_000,
    verification: "verified",
    verifiedBy: "ops:property-review",
    verifiedAt: NOW - 60_000,
    verificationDueAt: NOW + 60 * 60_000,
    marketIds,
  };
}

function pointRow(id: string, kind: string, marketIds: string[]) {
  return {
    id,
    kind,
    name: id,
    market_id: marketIds[0],
    market_ids: marketIds,
    operational_state: "active",
    verification: "verified",
    verification_due_at: new Date(NOW + 60 * 60_000),
    verified_by: "ops:property-review",
    verified_at: new Date(NOW - 60_000),
    latitude: 6.45,
    longitude: 3.39,
    bag_capacity: 100,
    usable_volume_cm3: 100_000,
    organization_id: null,
  };
}

function expectFailure(result: ReturnType<typeof evaluateRehearsalProvisioning>, code: string) {
  expect(result.ready).toBe(false);
  expect(result.failureCodes).toContain(code);
  expect(result.checks.some((candidate) => candidate.status === "fail" && candidate.failureCode === code)).toBe(true);
}

describe("two-Market rehearsal provisioning checklist", () => {
  it("passes one shared Sortation Point explicitly mapped to both ordered Markets", () => {
    const result = evaluateRehearsalProvisioning(request(), snapshot());
    expect(result.ready).toBe(true);
    expect(result.failureCodes).toEqual([]);
    expect(result.marketIds).toEqual(MARKETS);
    expect(result.consolidationPointIds).toEqual([CONSOLIDATION]);
    expect(result.routeVersions).toEqual(MARKETS.map((marketId) => ({
      routeId: `derived:rehearsal:${marketId}:${SORTATION}:${CONSOLIDATION}`,
      version: 1,
      consolidationPointId: CONSOLIDATION,
    })));
    expect(result.checks.every((candidate) => candidate.status === "pass")).toBe(true);
  });

  it("fails explicitly when the shared Sortation mapping is missing for either Market", () => {
    const state = snapshot();
    state.points[0] = point(SORTATION, "sortation", ["market:a"]);
    expectFailure(evaluateRehearsalProvisioning(request(), state), "sortation-market-mapping-missing");
    state.points[0] = point(SORTATION, "sortation", ["market:b"]);
    expectFailure(evaluateRehearsalProvisioning(request(), state), "sortation-market-mapping-missing");
  });

  it("fails explicitly when the expected shared Sortation Point does not exist", () => {
    const state = snapshot();
    state.points = [state.points[1]!];
    expectFailure(evaluateRehearsalProvisioning(request(), state), "missing-sortation");
  });

  it.each([
    [{ operationalState: "paused" as const }],
    [{ verificationDueAt: NOW - 1 }],
    [{ verification: "pending" as const }],
  ])("fails explicitly for an inactive, overdue, or unverified shared Point: %o", (override) => {
    const state = snapshot();
    state.points[0] = { ...point(SORTATION, "sortation"), ...override };
    expectFailure(evaluateRehearsalProvisioning(request(), state), "sortation-not-operational");
  });

  it("fails explicitly when no operational consolidation with capacity serves both Markets", () => {
    const state = snapshot();
    state.points = [state.points[0]!];
    expectFailure(evaluateRehearsalProvisioning(request(), state), "missing-consolidation");
    state.points = [state.points[0]!, { ...point(CONSOLIDATION, "consolidation"), bagCapacity: 0 }];
    expectFailure(evaluateRehearsalProvisioning(request(), state), "missing-consolidation");
  });

  it("fails explicitly for a restricted derived path or missing Pallet policy", () => {
    const state = snapshot();
    state.routeRestrictions.push({ originPointId: SORTATION, destinationPointId: CONSOLIDATION });
    expectFailure(evaluateRehearsalProvisioning(request(), state), "missing-route");
    const missingPolicy = snapshot();
    missingPolicy.palletPolicies.pop();
    expectFailure(evaluateRehearsalProvisioning(request(), missingPolicy), "missing-pallet-policy");
  });

  it("requires both Markets to exist and be active", () => {
    const state = snapshot();
    state.markets = [{ id: "market:a", active: true }, { id: "market:b", active: false }];
    expectFailure(evaluateRehearsalProvisioning(request(), state), "markets-not-active");
  });

  it("reads only database state and never invents a Point or mutates provisioning", async () => {
    const queries: string[] = [];
    const db = {
      execute: async (query: SQL) => {
        const text = sqlText(query);
        queries.push(text);
        if (text.includes("FROM markets")) return MARKETS.map((id) => ({ id, active: true }));
        if (text.includes("FROM logistics_network_points")) return [
          pointRow(SORTATION, "sortation", [...MARKETS]),
          pointRow(CONSOLIDATION, "consolidation", [...MARKETS]),
        ];
        if (text.includes("FROM logistics_route_restrictions")) return [];
        if (text.includes("FROM market_pallet_policies")) return MARKETS.map((marketId) => ({
          market_id: marketId,
          max_weight_kg: 500,
          max_volume_cm3: 100_000,
          max_cart_count: null,
          max_bag_count: null,
        }));
        throw new Error(`Unexpected query: ${text}`);
      },
    } as unknown as LogisticsDatabase;

    const result = await readRehearsalProvisioningChecklist(db, request());
    expect(result.ready).toBe(true);
    expect(queries).toHaveLength(4);
    expect(queries.every((query) => query.startsWith("SELECT"))).toBe(true);
    expect(queries[1]).toContain("LEFT JOIN logistics_market_points");
  });
});

describe("per-Market derived path readiness", () => {
  const SORT_A = "point:sort-a";
  const SORT_B = "point:sort-b";

  function separateSnapshot(): RehearsalProvisioningSnapshot {
    return {
      ...snapshot(),
      points: [
        point(SORT_A, "sortation", ["market:a"]),
        point(SORT_B, "sortation", ["market:b"]),
        point(CONSOLIDATION, "consolidation"),
      ],
    };
  }

  it("derives direct paths without requiring shared sortation or stored routes", () => {
    const result = evaluateRehearsalProvisioning({ marketIds: MARKETS, sortationPointIds: [SORT_A, SORT_B], now: NOW }, separateSnapshot());
    expect(result.ready).toBe(true);
    expect(result.pathPlans).toMatchObject([
      { marketId: "market:a", sortationPointId: SORT_A, pointIds: ["market:a", SORT_A, CONSOLIDATION] },
      { marketId: "market:b", sortationPointId: SORT_B, pointIds: ["market:b", SORT_B, CONSOLIDATION] },
    ]);
  });

  it("rejects a restricted derived path", () => {
    const state = separateSnapshot();
    state.routeRestrictions.push({ originPointId: SORT_B, destinationPointId: CONSOLIDATION });
    const result = evaluateRehearsalProvisioning({ marketIds: MARKETS, sortationPointIds: [SORT_A, SORT_B], now: NOW }, state);
    expectFailure(result, "missing-route");
    expect(result.pathPlans[1]?.reasons).toContainEqual({ code: "route-restricted", pointId: SORT_B });
  });
});

describe("explicit Market mapping persistence", () => {
  it("declares a composite key, Market lookup index, and cascade only for Point deletion", () => {
    const config = getTableConfig(logisticsMarketPoints);
    expect(config.name).toBe("logistics_market_points");
    expect(config.primaryKeys.flatMap((key) => key.columns.map((column) => column.name))).toEqual(["point_id", "market_id"]);
    expect(config.indexes.some((index) => index.config.name === "logistics_market_points_market_point_idx")).toBe(true);
    const pointForeignKey = config.foreignKeys.find((key) => key.reference().columns[0]?.name === "point_id");
    const marketForeignKey = config.foreignKeys.find((key) => key.reference().columns[0]?.name === "market_id");
    expect(pointForeignKey?.onDelete).toBe("cascade");
    expect(marketForeignKey?.onDelete).not.toBe("cascade");
  });

  it("verifies Markets and replaces both mappings in the savePoint transaction", async () => {
    const transactionQueries: string[] = [];
    const input = pointWrite(SORTATION, "sortation");
    const tx = {
      execute: async (query: SQL) => {
        const text = sqlText(query);
        transactionQueries.push(text);
        if (text.includes("SELECT id FROM markets")) return MARKETS.map((id) => ({ id }));
        if (text.includes("SELECT * FROM logistics_network_points WHERE id")) return [{ id: SORTATION }];
        return [];
      },
    };
    const db = {
      transaction: async <T>(callback: (executor: typeof tx) => Promise<T>) => callback(tx),
      execute: async () => [
        pointRow("point:other", "sortation", ["market:a"]),
        pointRow(SORTATION, "sortation", [...MARKETS]),
      ],
    } as unknown as LogisticsDatabase;
    const repository = new PostgresLogisticsRepository(db);

    const saved = await repository.savePoint({ kind: "ops", id: "ops:admin" }, input, NOW);
    expect(saved).toMatchObject({ id: SORTATION, marketIds: MARKETS });
    expect(transactionQueries[0]).toContain("SELECT id FROM markets");
    expect(transactionQueries.some((query) => query.includes("DELETE FROM logistics_market_points WHERE point_id"))).toBe(true);
    expect(transactionQueries.some((query) => query.includes("INSERT INTO logistics_market_points (point_id, market_id)"))).toBe(true);
    expect(transactionQueries.findIndex((query) => query.includes("SELECT id FROM markets"))).toBeLessThan(
      transactionQueries.findIndex((query) => query.includes("INSERT INTO logistics_network_points")),
    );
  });

  it("keeps single-Market legacy writes and primary-market read fallback valid", async () => {
    const parsed = LogisticsPointWriteSchema.parse(pointWrite("point:legacy", "sortation", ["market:a"]));
    expect(parsed.marketIds).toEqual(["market:a"]);
    expect(LogisticsPointWriteSchema.safeParse(pointWrite("point:invalid", "sortation", [])).success).toBe(false);
    expect(LogisticsPointWriteSchema.safeParse(pointWrite("point:duplicate", "sortation", ["market:a", "market:a"])).success).toBe(false);

    const queries: string[] = [];
    const db = {
      execute: async (query: SQL) => {
        queries.push(sqlText(query));
        return [pointRow("point:legacy", "sortation", ["market:a"])];
      },
    } as unknown as LogisticsDatabase;
    const points = await new PostgresLogisticsRepository(db).listPoints(NOW);
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ id: "point:legacy", marketIds: ["market:a"] });
    expect(queries[0]).toContain("FROM logistics_market_points");
    expect(queries[0]).toContain("jsonb_build_array(p.market_id)");
  });
});

describe("admin rehearsal fixture service", () => {
  const policies = () => MARKETS.map((marketId) => ({
    marketId,
    maxWeightKg: 500,
    maxVolumeCm3: 100_000,
    maxCartCount: null,
    maxBagCount: null,
  })) as [{ marketId: string; maxWeightKg: number; maxVolumeCm3: number; maxCartCount: null; maxBagCount: null }, { marketId: string; maxWeightKg: number; maxVolumeCm3: number; maxCartCount: null; maxBagCount: null }];

  it("saves Points and Pallet policies without route configuration", async () => {
    const savePoint = vi.fn(async (_actor: unknown, value: PointWrite) => ({ id: value.id, marketIds: value.marketIds }));
    const saveMarketPalletPolicy = vi.fn(async (_actor: unknown, value: { marketId: string }) => value);
    const rehearsalProvisioning = vi.fn(async (_input: RehearsalProvisioningRequest) => evaluateRehearsalProvisioning(request(), snapshot()));
    const repository = { savePoint, saveMarketPalletPolicy, rehearsalProvisioning } as unknown as LogisticsRepository;
    const service = new LogisticsService({ repository, now: () => NOW });
    const result = await service.provisionRehearsalFixture("ops:admin", {
      marketIds: MARKETS,
      expectedSharedSortationPointId: SORTATION,
      sharedSortationPoint: pointWrite(SORTATION, "sortation"),
      consolidationPoint: pointWrite(CONSOLIDATION, "consolidation"),
      palletPolicies: policies(),
    });
    expect(savePoint).toHaveBeenCalledTimes(2);
    expect(saveMarketPalletPolicy).toHaveBeenCalledTimes(2);
    expect(result.provisioning.ready).toBe(true);
  });

  it("supports separate Sortation Points without route writes", async () => {
    const sortA = pointWrite("point:sort-a", "sortation", ["market:a"]);
    const sortB = pointWrite("point:sort-b", "sortation", ["market:b"]);
    const savePoint = vi.fn(async (_actor: unknown, value: PointWrite) => value);
    const saveMarketPalletPolicy = vi.fn(async (_actor: unknown, value: { marketId: string }) => value);
    const rehearsalProvisioning = vi.fn(async () => evaluateRehearsalProvisioning(
      { marketIds: MARKETS, sortationPointIds: [sortA.id, sortB.id], now: NOW },
      {
        ...snapshot(),
        points: [sortA, sortB, pointWrite(CONSOLIDATION, "consolidation")],
      },
    ));
    const service = new LogisticsService({
      repository: { savePoint, saveMarketPalletPolicy, rehearsalProvisioning } as unknown as LogisticsRepository,
      now: () => NOW,
    });
    const result = await service.provisionRehearsalFixture("ops:admin", {
      marketIds: MARKETS,
      sortationPointIds: [sortA.id, sortB.id],
      sortationPoints: [sortA, sortB],
      consolidationPoint: pointWrite(CONSOLIDATION, "consolidation"),
      palletPolicies: policies(),
    });
    expect(savePoint).toHaveBeenCalledTimes(3);
    expect(saveMarketPalletPolicy).toHaveBeenCalledTimes(2);
    expect(result.sortationPoints.map((point) => point.id)).toEqual([sortA.id, sortB.id]);
  });

  it("rejects mismatched Pallet policies before writes", async () => {
    const savePoint = vi.fn();
    const saveMarketPalletPolicy = vi.fn();
    const repository = { savePoint, saveMarketPalletPolicy } as unknown as LogisticsRepository;
    const service = new LogisticsService({ repository, now: () => NOW });
    const invalid = policies();
    invalid[1].marketId = "market:other";
    await expect(service.provisionRehearsalFixture("ops:admin", {
      marketIds: MARKETS,
      expectedSharedSortationPointId: SORTATION,
      sharedSortationPoint: pointWrite(SORTATION, "sortation"),
      consolidationPoint: pointWrite(CONSOLIDATION, "consolidation"),
      palletPolicies: invalid,
    })).rejects.toThrow();
    expect(savePoint).not.toHaveBeenCalled();
    expect(saveMarketPalletPolicy).not.toHaveBeenCalled();
  });
});

describe("checkout planning mapping-table contract", () => {
  it("reads actual multi-Market mappings through logistics_market_points", async () => {
    const queries: string[] = [];
    const db = {
      execute: async (query: SQL) => {
        const text = sqlText(query);
        queries.push(text);
        if (text.includes("FROM markets")) return [{
          id: "market:a",
          config: {
            closeAt: NOW + 60 * 60_000,
            fulfillmentPricing: { sortationPerBagKobo: 100, deliveryMargin: { fixedKobo: 50, bps: 100 } },
          },
        }];
        if (text.includes("LEFT JOIN logistics_market_points")) return [{
          ...pointRow(SORTATION, "sortation", [...MARKETS]),
          daily_rent_kobo: 0,
          minimum_storage_kobo: 0,
          storage_margin_snapshot: { fixedKobo: 0, bps: 0 },
          collection_hours: {},
          collection_instructions: null,
        }];
        if (text.includes("AS used_bags")) return [{ id: SORTATION, used_bags: 0 }];
        return [];
      },
    } as unknown as LogisticsDatabase;

    const context = await new PostgresCheckoutRepository(db).planningContext("market:a", NOW);
    expect(context.points).toHaveLength(1);
    expect(context.points[0]).toMatchObject({ id: SORTATION, marketIds: MARKETS });
    const pointQuery = queries.find((query) => query.includes("LEFT JOIN logistics_market_points"))!;
    expect(pointQuery).toContain("mapping.market_id");
    expect(pointQuery).toContain("mapping.point_id = p.id");
  });
});
