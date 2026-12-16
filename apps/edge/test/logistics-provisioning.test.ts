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
  type RehearsalRouteState,
} from "../src/logistics/provisioning.js";
import {
  PostgresLogisticsRepository,
  type LogisticsRepository,
  type PointWrite,
  type RouteWrite,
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

function route(overrides: Partial<RehearsalRouteState> = {}): RehearsalRouteState {
  return {
    id: "route:second-mile",
    version: 3,
    leg: "second-mile",
    originPointId: SORTATION,
    destinationPointId: CONSOLIDATION,
    active: true,
    ...overrides,
  };
}

function snapshot(): RehearsalProvisioningSnapshot {
  return {
    markets: MARKETS.map((id) => ({ id, active: true })),
    points: [point(SORTATION, "sortation"), point(CONSOLIDATION, "consolidation")],
    routes: [route()],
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

function routeWrite(): RouteWrite {
  return {
    id: "route:second-mile",
    version: 3,
    leg: "second-mile",
    originPointId: SORTATION,
    destinationPointId: CONSOLIDATION,
    geometry: { type: "LineString", coordinates: [[3.39, 6.45], [3.4, 6.46]] },
    distanceMeters: 10_000,
    durationMs: 600_000,
    stops: [
      { id: "stop:sortation", sequence: 1, kind: "sortation", pointId: SORTATION, location: { latitude: 6.45, longitude: 3.39 } },
      { id: "stop:consolidation", sequence: 2, kind: "consolidation", pointId: CONSOLIDATION, location: { latitude: 6.46, longitude: 3.4 } },
    ],
    active: true,
    marketIds: [...MARKETS],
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

function routeRow(): Record<string, unknown> {
  const value = routeWrite();
  return {
    id: value.id,
    version: value.version,
    leg: value.leg,
    origin_point_id: SORTATION,
    destination_point_id: CONSOLIDATION,
    origin_name: SORTATION,
    origin_latitude: 6.45,
    origin_longitude: 3.39,
    destination_name: CONSOLIDATION,
    destination_latitude: 6.46,
    destination_longitude: 3.4,
    geometry: value.geometry,
    distance_meters: value.distanceMeters,
    duration_ms: value.durationMs,
    stops: value.stops,
    active: true,
    market_ids: [...MARKETS],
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
    expect(result.routeVersions).toEqual([{ routeId: "route:second-mile", version: 3, consolidationPointId: CONSOLIDATION }]);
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
    state.routes = [];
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

  it("fails explicitly when the required active Second-Mile Route version is absent", () => {
    const state = snapshot();
    state.routes = [];
    expectFailure(evaluateRehearsalProvisioning(request(), state), "missing-route");
    state.routes = [route({ active: false })];
    expectFailure(evaluateRehearsalProvisioning(request(), state), "missing-route");
    state.routes = [route({ version: 0 })];
    expectFailure(evaluateRehearsalProvisioning(request(), state), "missing-route");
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
        if (text.includes("FROM logistics_routes")) return [{
          id: "route:second-mile",
          version: 3,
          leg: "second-mile",
          origin_point_id: SORTATION,
          destination_point_id: CONSOLIDATION,
          active: true,
        }];
        throw new Error(`Unexpected query: ${text}`);
      },
    } as unknown as LogisticsDatabase;

    const result = await readRehearsalProvisioningChecklist(db, request());
    expect(result.ready).toBe(true);
    expect(queries).toHaveLength(3);
    expect(queries.every((query) => query.startsWith("SELECT"))).toBe(true);
    expect(queries[1]).toContain("LEFT JOIN logistics_market_points");
  });
});

describe("per-Market graph path readiness", () => {
  const SORT_A = "point:sort-a";
  const SORT_B = "point:sort-b";

  function separateSnapshot(): RehearsalProvisioningSnapshot {
    return {
      markets: MARKETS.map((id) => ({ id, active: true })),
      points: [
        point(SORT_A, "sortation", ["market:a"]),
        point(SORT_B, "sortation", ["market:b"]),
        point(CONSOLIDATION, "consolidation"),
      ],
      routes: [
        route({ id: "route:a:final", originPointId: SORT_A, destinationPointId: CONSOLIDATION }),
        route({ id: "route:b:a", originPointId: SORT_B, destinationPointId: SORT_A }),
      ],
    };
  }

  it("accepts direct A and multi-hop B without requiring shared sortation", () => {
    const result = evaluateRehearsalProvisioning({ marketIds: MARKETS, sortationPointIds: [SORT_A, SORT_B], now: NOW }, separateSnapshot());
    expect(result.ready).toBe(true);
    expect(result.expectedSharedSortationPointId).toBeNull();
    expect(result.pathPlans).toEqual([
      expect.objectContaining({ marketId: "market:a", sortationPointId: SORT_A, edgeIds: [`first-mile:market:a:${SORT_A}`, "route:a:final"] }),
      expect.objectContaining({
        marketId: "market:b",
        sortationPointId: SORT_B,
        pointIds: ["market:b", SORT_B, SORT_A, CONSOLIDATION],
        edgeIds: [`first-mile:market:b:${SORT_B}`, "route:b:a", "route:a:final"],
        routeVersions: [{ routeId: "route:b:a", version: 3 }, { routeId: "route:a:final", version: 3 }],
      }),
    ]);
  });

  it("rejects nonoperational, over-capacity, cyclic, and hop-limited paths with reasons", () => {
    const nonoperational = separateSnapshot();
    nonoperational.points[0] = { ...nonoperational.points[0]!, operationalState: "paused" };
    const nonoperationalResult = evaluateRehearsalProvisioning({ marketIds: MARKETS, sortationPointIds: [SORT_A, SORT_B], now: NOW }, nonoperational);
    expectFailure(nonoperationalResult, "no-feasible-path");
    expect(nonoperationalResult.pathPlans[1]?.reasons).toContainEqual({ code: "point-not-operational", pointId: SORT_A });

    const capacity = separateSnapshot();
    capacity.points[0] = { ...capacity.points[0]!, bagCapacity: 0 };
    const capacityResult = evaluateRehearsalProvisioning({ marketIds: MARKETS, sortationPointIds: [SORT_A, SORT_B], now: NOW }, capacity);
    expect(capacityResult.pathPlans[1]?.reasons).toContainEqual({ code: "point-over-capacity", pointId: SORT_A });

    const cycle = separateSnapshot();
    cycle.routes = [route({ originPointId: SORT_A, destinationPointId: SORT_B }), route({ id: "route:b:a", originPointId: SORT_B, destinationPointId: SORT_A })];
    expectFailure(evaluateRehearsalProvisioning({ marketIds: MARKETS, sortationPointIds: [SORT_A, SORT_B], now: NOW }, cycle), "no-feasible-path");

    const hops = separateSnapshot();
    hops.points.push(...[1, 2, 3, 4].map((sequence) => point(`point:hop-${sequence}`, "sortation", [])));
    hops.routes = [
      route({ id: "route:b:1", originPointId: SORT_B, destinationPointId: "point:hop-1" }),
      ...[1, 2, 3].map((sequence) => route({ id: `route:${sequence}:${sequence + 1}`, originPointId: `point:hop-${sequence}`, destinationPointId: `point:hop-${sequence + 1}` })),
      route({ id: "route:4:a", originPointId: "point:hop-4", destinationPointId: SORT_A }),
      route({ id: "route:a:final", originPointId: SORT_A, destinationPointId: CONSOLIDATION }),
    ];
    const hopResult = evaluateRehearsalProvisioning({ marketIds: MARKETS, sortationPointIds: [SORT_A, SORT_B], now: NOW }, hops);
    expect(hopResult.pathPlans[1]?.status).toBe("no-path");
    expect(hopResult.pathPlans[1]?.reasons).toContainEqual(expect.objectContaining({ code: "hop-limit-exceeded" }));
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

  it("persists and lists a Second-Mile Route serving both endpoint mappings", async () => {
    const queries: string[] = [];
    const tx = {
      execute: async (query: SQL) => {
        const text = sqlText(query);
        queries.push(text);
        if (text.includes("SELECT p.id, COALESCE")) return [
          { id: SORTATION, market_ids: [...MARKETS] },
          { id: CONSOLIDATION, market_ids: [...MARKETS] },
        ];
        if (text.includes("SELECT id, operational_state, verification, verification_due_at")) return [
          { id: SORTATION, operational_state: "active", verification: "verified", verification_due_at: new Date(NOW + 60_000) },
          { id: CONSOLIDATION, operational_state: "active", verification: "verified", verification_due_at: new Date(NOW + 60_000) },
        ];
        if (text.includes("SELECT r.*")) return [routeRow()];
        return [];
      },
    };
    const db = {
      transaction: async <T>(callback: (executor: typeof tx) => Promise<T>) => callback(tx),
      execute: async (query: SQL) => {
        const text = sqlText(query);
        queries.push(text);
        if (text.includes("FROM fulfillment_plans")) return [];
        if (text.includes("FROM logistics_routes")) return [routeRow()];
        return [];
      },
    } as unknown as LogisticsDatabase;
    const repository = new PostgresLogisticsRepository(db);

    const saved = await repository.saveRoute({ kind: "ops", id: "ops:admin" }, routeWrite(), NOW);
    expect(saved).toMatchObject({ routeId: "route:second-mile", version: 3, marketIds: MARKETS });
    expect(queries.some((query) => query.includes("INSERT INTO logistics_routes"))).toBe(true);
    const listed = await repository.listRoutes(NOW);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ routeId: "route:second-mile", marketIds: MARKETS });
    expect(queries.some((query) => query.includes("FROM logistics_market_points mapping WHERE mapping.point_id = origin.id"))).toBe(true);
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
  it("uses only the authorized savePoint/saveRoute methods and then evaluates the gate", async () => {
    const savePoint = vi.fn(async (_actor: unknown, value: PointWrite) => ({ id: value.id, marketIds: value.marketIds }));
    const saveRoute = vi.fn(async (_actor: unknown, value: RouteWrite) => ({ id: value.id, marketIds: value.marketIds }));
    const rehearsalProvisioning = vi.fn(async (_input: RehearsalProvisioningRequest) => evaluateRehearsalProvisioning(request(), snapshot()));
    const repository = { savePoint, saveRoute, rehearsalProvisioning } as unknown as LogisticsRepository;
    const service = new LogisticsService({ repository, now: () => NOW });
    const command = RehearsalFixtureCommandSchema.parse({
      marketIds: MARKETS,
      expectedSharedSortationPointId: SORTATION,
      sharedSortationPoint: pointWrite(SORTATION, "sortation"),
      consolidationPoint: pointWrite(CONSOLIDATION, "consolidation"),
      secondMileRoute: routeWrite(),
    });

    const result = await service.provisionRehearsalFixture("ops:admin", command);
    expect(savePoint).toHaveBeenCalledTimes(2);
    expect(savePoint.mock.calls.map((call) => call[0])).toEqual([
      { kind: "ops", id: "ops:admin" },
      { kind: "ops", id: "ops:admin" },
    ]);
    expect(saveRoute).toHaveBeenCalledOnce();
    expect(saveRoute.mock.calls[0]?.[0]).toEqual({ kind: "ops", id: "ops:admin" });
    expect(rehearsalProvisioning).toHaveBeenCalledWith(request());
    expect(result.provisioning.ready).toBe(true);
  });

  it("supports explicit separate Sortation Points and a transfer Route without hidden defaults", async () => {
    const sortA = pointWrite("point:separate-a", "sortation", ["market:a"]);
    const sortB = pointWrite("point:separate-b", "sortation", ["market:b"]);
    const consolidation = pointWrite(CONSOLIDATION, "consolidation");
    const transfer = { ...routeWrite(), id: "route:transfer", originPointId: sortB.id, destinationPointId: sortA.id };
    const direct = { ...routeWrite(), id: "route:direct", originPointId: sortA.id, destinationPointId: consolidation.id };
    const savePoint = vi.fn(async (_actor: unknown, value: PointWrite) => value);
    const saveRoute = vi.fn(async (_actor: unknown, value: RouteWrite) => value);
    const state: RehearsalProvisioningSnapshot = {
      markets: MARKETS.map((id) => ({ id, active: true })),
      points: [
        point(sortA.id, "sortation", ["market:a"]),
        point(sortB.id, "sortation", ["market:b"]),
        point(consolidation.id, "consolidation"),
      ],
      routes: [transfer, direct].map((value) => route({
        id: value.id,
        originPointId: value.originPointId,
        destinationPointId: value.destinationPointId,
      })),
    };
    const rehearsalProvisioning = vi.fn(async (input: RehearsalProvisioningRequest) => evaluateRehearsalProvisioning(input, state));
    const service = new LogisticsService({
      repository: { savePoint, saveRoute, rehearsalProvisioning } as unknown as LogisticsRepository,
      now: () => NOW,
    });

    const result = await service.provisionRehearsalFixture("ops:admin", {
      marketIds: MARKETS,
      sortationPointIds: [sortA.id, sortB.id],
      sortationPoints: [sortA, sortB],
      consolidationPoint: consolidation,
      secondMileRoutes: [transfer, direct],
    });
    expect(savePoint).toHaveBeenCalledTimes(3);
    expect(saveRoute).toHaveBeenCalledTimes(2);
    expect(result.sortationPoints.map((point) => point.id)).toEqual([sortA.id, sortB.id]);
    expect(result.secondMileRoutes.map((route) => route.id)).toEqual([transfer.id, direct.id]);
    expect(result.provisioning.pathPlans[1]).toMatchObject({
      marketId: "market:b",
      pointIds: ["market:b", sortB.id, sortA.id, consolidation.id],
    });
    expect(result.provisioning.ready).toBe(true);
  });

  it("rejects a fixture route that does not join the explicit shared Points before writing", async () => {
    const savePoint = vi.fn();
    const saveRoute = vi.fn();
    const repository = { savePoint, saveRoute } as unknown as LogisticsRepository;
    const service = new LogisticsService({ repository, now: () => NOW });
    await expect(service.provisionRehearsalFixture("ops:admin", {
      marketIds: MARKETS,
      expectedSharedSortationPointId: SORTATION,
      sharedSortationPoint: pointWrite(SORTATION, "sortation"),
      consolidationPoint: pointWrite(CONSOLIDATION, "consolidation"),
      secondMileRoute: { ...routeWrite(), destinationPointId: "point:other" },
    })).rejects.toThrow();
    expect(savePoint).not.toHaveBeenCalled();
    expect(saveRoute).not.toHaveBeenCalled();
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
