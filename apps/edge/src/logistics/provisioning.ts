import { sql, type SQL } from "drizzle-orm";
import {
  planCartLogisticsRoute,
  type LogisticsNetwork,
  type LogisticsPlanningReason,
} from "@market-runs/domain";
import type { LogisticsDatabase } from "./db.js";

export interface RehearsalProvisioningRequest {
  marketIds: readonly [string, string];
  sortationPointIds?: readonly [string, string];
  expectedSharedSortationPointId?: string;
  now: number;
}

export interface RehearsalMarketState {
  id: string;
  active: boolean;
}

export interface RehearsalPointState {
  id: string;
  kind: "sortation" | "consolidation";
  operationalState: "active" | "paused" | "closed";
  verification: "pending" | "verified" | "suspended";
  verificationDueAt: number | null;
  bagCapacity: number;
  usableVolumeCm3: number;
  marketIds: readonly string[];
}

export interface RehearsalRouteState {
  id: string;
  version: number;
  leg: "first-mile" | "second-mile" | "last-mile";
  originPointId: string;
  destinationPointId: string | null;
  active: boolean;
  distanceMeters?: number;
  durationMs?: number;
  transportEstimateKobo?: number;
  handlingPerBagKobo?: number;
}

export interface RehearsalProvisioningSnapshot {
  markets: readonly RehearsalMarketState[];
  points: readonly RehearsalPointState[];
  routes: readonly RehearsalRouteState[];
}

export type RehearsalProvisioningFailureCode =
  | "invalid-market-pair"
  | "markets-not-active"
  | "missing-sortation"
  | "sortation-not-operational"
  | "sortation-market-mapping-missing"
  | "missing-consolidation"
  | "missing-route"
  | "no-feasible-path";

export interface RehearsalProvisioningCheck {
  code: "market-pair" | "markets-active" | "shared-sortation" | "sortation-operational" | "sortation-mappings" | "consolidation" | "second-mile-route" | "market-paths";
  status: "pass" | "fail";
  message: string;
  failureCode?: RehearsalProvisioningFailureCode;
}

export interface RehearsalMarketPathPlan {
  marketId: string;
  sortationPointId: string;
  status: "planned" | "no-path";
  consolidationPointId: string | null;
  pointIds: string[];
  edgeIds: string[];
  routeVersions: Array<{ routeId: string; version: number }>;
  totalEstimatedCostKobo: number | null;
  reasons: LogisticsPlanningReason[];
}

export interface RehearsalProvisioningChecklist {
  ready: boolean;
  marketIds: readonly [string, string];
  sortationPointIds: readonly [string, string];
  expectedSharedSortationPointId: string | null;
  checkedAt: number;
  checks: RehearsalProvisioningCheck[];
  failureCodes: RehearsalProvisioningFailureCode[];
  consolidationPointIds: string[];
  routeVersions: Array<{ routeId: string; version: number; consolidationPointId: string }>;
  pathPlans: RehearsalMarketPathPlan[];
}

function requestedSortationIds(request: RehearsalProvisioningRequest): readonly [string, string] {
  if (request.sortationPointIds) return request.sortationPointIds;
  const shared = request.expectedSharedSortationPointId ?? "";
  return [shared, shared];
}

function validRequest(request: RehearsalProvisioningRequest): boolean {
  const sortationPointIds = requestedSortationIds(request);
  const sharedConsistent = request.expectedSharedSortationPointId === undefined ||
    (sortationPointIds[0] === request.expectedSharedSortationPointId && sortationPointIds[1] === request.expectedSharedSortationPointId);
  return Array.isArray(request.marketIds) && request.marketIds.length === 2 &&
    request.marketIds.every((marketId) => typeof marketId === "string" && marketId.trim().length > 0) &&
    request.marketIds[0] !== request.marketIds[1] && sharedConsistent &&
    sortationPointIds.every((pointId) => typeof pointId === "string" && pointId.trim().length > 0) && Number.isSafeInteger(request.now);
}

function operational(point: RehearsalPointState, now: number): boolean {
  return point.operationalState === "active" && point.verification === "verified" &&
    (point.verificationDueAt === null || point.verificationDueAt > now);
}

function check(
  code: RehearsalProvisioningCheck["code"],
  passed: boolean,
  failureCode: RehearsalProvisioningFailureCode,
  passMessage: string,
  failMessage: string,
): RehearsalProvisioningCheck {
  return {
    code,
    status: passed ? "pass" : "fail",
    message: passed ? passMessage : failMessage,
    ...(passed ? {} : { failureCode }),
  };
}

function marketNetwork(
  marketId: string,
  sortationPointId: string,
  snapshot: RehearsalProvisioningSnapshot,
): LogisticsNetwork {
  const points: LogisticsNetwork["points"] = [{
    id: marketId,
    kind: "market",
    operational: true,
    verified: true,
    verificationDueAt: null,
    capacityBags: Number.MAX_SAFE_INTEGER,
    occupiedBags: 0,
    cutoffAt: null,
    receivingHours: [],
  }, ...snapshot.points.map((point) => ({
    id: point.id,
    kind: point.kind,
    operational: operational(point, 0),
    verified: point.verification === "verified",
    verificationDueAt: point.verificationDueAt,
    capacityBags: point.bagCapacity,
    occupiedBags: 0,
    cutoffAt: null,
    receivingHours: [],
  }))];
  const firstMile: LogisticsNetwork["edges"] = snapshot.points.some((point) => point.id === sortationPointId && point.kind === "sortation") ? [{
    id: `first-mile:${marketId}:${sortationPointId}`,
    version: 1,
    kind: "first-mile",
    originPointId: marketId,
    destinationPointId: sortationPointId,
    osrmDistanceMeters: 0,
    osrmDurationMs: 0,
    transportEstimateKobo: 0,
    rateSnapshot: { id: "rehearsal:first-mile", version: 1, handlingPerBagKobo: 0 },
    active: true,
  }] : [];
  const directed = snapshot.routes.flatMap((route): LogisticsNetwork["edges"] => {
    if (route.destinationPointId === null || route.leg !== "second-mile" || !Number.isSafeInteger(route.version) || route.version <= 0 ||
        !Number.isSafeInteger(route.distanceMeters ?? 1) || !Number.isSafeInteger(route.durationMs ?? 0) ||
        !Number.isSafeInteger(route.transportEstimateKobo ?? 0) || !Number.isSafeInteger(route.handlingPerBagKobo ?? 0)) return [];
    const destination = snapshot.points.find((point) => point.id === route.destinationPointId);
    if (!destination) return [];
    return [{
      id: route.id,
      version: route.version,
      kind: destination.kind === "consolidation" ? "consolidation-route" : "sortation-transfer",
      originPointId: route.originPointId,
      destinationPointId: route.destinationPointId,
      osrmDistanceMeters: route.distanceMeters ?? 1,
      osrmDurationMs: route.durationMs ?? 0,
      transportEstimateKobo: route.transportEstimateKobo ?? 0,
      rateSnapshot: {
        id: `rehearsal:${route.id}`,
        version: route.version,
        handlingPerBagKobo: route.handlingPerBagKobo ?? 0,
      },
      active: route.active,
    }];
  });
  return { points, edges: [...firstMile, ...directed] };
}

function pathPlans(
  request: RehearsalProvisioningRequest,
  snapshot: RehearsalProvisioningSnapshot,
  consolidationPointIds: string[],
): RehearsalMarketPathPlan[] {
  return request.marketIds.map((marketId, index) => {
    const sortationPointId = requestedSortationIds(request)[index]!;
    const candidates = consolidationPointIds.map((consolidationPointId) => planCartLogisticsRoute({
      ...marketNetwork(marketId, sortationPointId, snapshot),
      cart: {
        cartId: `rehearsal:${marketId}`,
        buyerId: "rehearsal:buyer",
        paymentStatus: "paid",
        originMarketId: marketId,
        sortationPointId,
        bagCount: 1,
        bagVolumeCm3: 1,
        referenceWeightKg: 1,
      },
      finalConsolidationPointId: consolidationPointId,
      now: request.now,
    })).map((plan, consolidationIndex) => ({ plan, consolidationPointId: consolidationPointIds[consolidationIndex]! }));
    const planned = candidates.filter((candidate) => candidate.plan.status === "planned").sort((left, right) => {
      if (left.plan.status !== "planned" || right.plan.status !== "planned") return 0;
      return left.plan.totalEstimatedCostKobo - right.plan.totalEstimatedCostKobo ||
        left.plan.totalEstimatedDurationMs - right.plan.totalEstimatedDurationMs ||
        left.plan.edgeIds.join(",").localeCompare(right.plan.edgeIds.join(","));
    })[0];
    if (planned?.plan.status === "planned") {
      return {
        marketId,
        sortationPointId,
        status: "planned",
        consolidationPointId: planned.consolidationPointId,
        pointIds: planned.plan.pointIds,
        edgeIds: planned.plan.edgeIds,
        routeVersions: planned.plan.transportLegs.map((leg) => ({ routeId: leg.edgeId, version: leg.edgeVersion })),
        totalEstimatedCostKobo: planned.plan.totalEstimatedCostKobo,
        reasons: [],
      };
    }
    const reasons = candidates.flatMap((candidate) => candidate.plan.reasons);
    return {
      marketId,
      sortationPointId,
      status: "no-path",
      consolidationPointId: null,
      pointIds: [],
      edgeIds: [],
      routeVersions: [],
      totalEstimatedCostKobo: null,
      reasons: [...new Map(reasons.map((reason) => [`${reason.code}:${reason.pointId ?? ""}:${reason.edgeId ?? ""}`, reason])).values()],
    };
  });
}

export function evaluateRehearsalProvisioning(
  request: RehearsalProvisioningRequest,
  snapshot: RehearsalProvisioningSnapshot,
): RehearsalProvisioningChecklist {
  const marketPairValid = validRequest(request);
  const sortationPointIds = requestedSortationIds(request);
  const markets = marketPairValid ? request.marketIds.map((marketId) => snapshot.markets.find((market) => market.id === marketId)) : [];
  const marketsActive = markets.length === 2 && markets.every((market) => market?.active === true);
  const sortations = sortationPointIds.map((pointId) => snapshot.points.find((point) => point.id === pointId && point.kind === "sortation"));
  const sortationsExist = sortations.every((point) => point !== undefined);
  const sortationOperational = sortations.every((point) => point !== undefined && operational(point, request.now));
  const sortationMappingsReady = marketPairValid && sortations.every((point, index) =>
    point !== undefined && point.marketIds.includes(request.marketIds[index]!)
  );
  const consolidationPointIds = marketPairValid ? snapshot.points.filter((point) =>
    point.kind === "consolidation" && operational(point, request.now) &&
    point.bagCapacity > 0 && point.usableVolumeCm3 > 0 &&
    request.marketIds.every((marketId) => point.marketIds.includes(marketId))
  ).map((point) => point.id).sort() : [];
  const plans = marketPairValid ? pathPlans(request, snapshot, consolidationPointIds) : request.marketIds.map((marketId, index) => ({
    marketId,
    sortationPointId: sortationPointIds[index]!,
    status: "no-path" as const,
    consolidationPointId: null,
    pointIds: [],
    edgeIds: [],
    routeVersions: [],
    totalEstimatedCostKobo: null,
    reasons: [],
  }));
  const pathsReady = plans.every((plan) => plan.status === "planned");
  const routeVersions = [...new Map(plans.flatMap((plan) => plan.consolidationPointId === null ? [] : plan.routeVersions.map((route) => ({
    ...route,
    consolidationPointId: plan.consolidationPointId!,
  }))).map((route) => [`${route.routeId}:${route.version}:${route.consolidationPointId}`, route])).values()];

  const checks = [
    check("market-pair", marketPairValid, "invalid-market-pair",
      "Exactly two distinct Markets and an explicit ordered Sortation Point for each were supplied.",
      "Supply two distinct Markets and either ordered sortationPointIds or one backwards-compatible shared Sortation Point id."),
    check("markets-active", marketsActive, "markets-not-active",
      "Both ordered Markets exist and are active.",
      "Both ordered Markets must exist and be active."),
    check("shared-sortation", sortationsExist, "missing-sortation",
      "Every ordered Market Sortation Point exists.",
      "Every ordered sortationPointIds entry must identify an existing Sortation Point."),
    check("sortation-operational", sortationOperational, "sortation-not-operational",
      "Every first Sortation Point is active, verified, and unexpired.",
      "Every first Sortation Point must be active, verified, and unexpired."),
    check("sortation-mappings", sortationMappingsReady, "sortation-market-mapping-missing",
      "Each first Sortation Point is explicitly mapped to its ordered Market; sharing one Point is optional.",
      "Each first Sortation Point must have an explicit mapping to its ordered Market."),
    check("consolidation", consolidationPointIds.length > 0, "missing-consolidation",
      "At least one operational Consolidation Point with positive capacity serves both Markets.",
      "No active, verified, unexpired Consolidation Point with positive bag and volume capacity is explicitly mapped to both Markets."),
    check("second-mile-route", pathsReady, "missing-route",
      "Active Second-Mile Route versions connect every Market path to an eligible Consolidation Point.",
      "Each Market requires active direct or bounded multi-hop Second-Mile Route versions to an eligible Consolidation Point."),
    check("market-paths", pathsReady, "no-feasible-path",
      "Every Market has an independent feasible acyclic Cart Path; see pathPlans for the selected points and edges.",
      "At least one Market has no feasible Cart Path; inspect pathPlans reasons for node, capacity, cutoff, hop, and edge failures."),
  ];
  return {
    ready: checks.every((candidate) => candidate.status === "pass"),
    marketIds: request.marketIds,
    sortationPointIds,
    expectedSharedSortationPointId: request.expectedSharedSortationPointId ?? null,
    checkedAt: request.now,
    checks,
    failureCodes: checks.flatMap((candidate) => candidate.failureCode ? [candidate.failureCode] : []),
    consolidationPointIds,
    routeVersions,
    pathPlans: plans,
  };
}

type Row = Record<string, unknown>;

async function rows(db: LogisticsDatabase, query: SQL): Promise<Row[]> {
  const result = await db.execute(query);
  return Array.isArray(result) ? result as Row[] : Array.from(result as unknown as Iterable<Row>);
}

function parseJson<T>(value: T): T {
  if (typeof value !== "string") return value;
  return JSON.parse(value) as T;
}

function millis(value: unknown): number {
  return value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
}

function textArray(values: readonly string[]): string {
  return `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
}

export async function readRehearsalProvisioningChecklist(
  db: LogisticsDatabase,
  request: RehearsalProvisioningRequest,
): Promise<RehearsalProvisioningChecklist> {
  if (!validRequest(request)) return evaluateRehearsalProvisioning(request, { markets: [], points: [], routes: [] });
  const [marketRows, pointRows, routeRows] = await Promise.all([
    rows(db, sql`
      SELECT id, active FROM markets WHERE id = ANY(${textArray(request.marketIds)}::text[])
    `),
    rows(db, sql`
      SELECT p.id, p.kind, p.operational_state, p.verification, p.verification_due_at,
        p.bag_capacity, p.usable_volume_cm3,
        COALESCE(jsonb_agg(mapping.market_id) FILTER (WHERE mapping.market_id IS NOT NULL), '[]'::jsonb) AS market_ids
      FROM logistics_network_points p
      LEFT JOIN logistics_market_points mapping ON mapping.point_id = p.id
      WHERE p.kind IN ('sortation', 'consolidation')
      GROUP BY p.id
    `),
    rows(db, sql`
      SELECT id, version, leg, origin_point_id, destination_point_id, active, distance_meters, duration_ms
      FROM logistics_routes WHERE leg = 'second-mile'
    `),
  ]);
  return evaluateRehearsalProvisioning(request, {
    markets: marketRows.map((market) => ({ id: String(market.id), active: Boolean(market.active) })),
    points: pointRows.map((point) => ({
      id: String(point.id),
      kind: String(point.kind) as RehearsalPointState["kind"],
      operationalState: String(point.operational_state) as RehearsalPointState["operationalState"],
      verification: String(point.verification) as RehearsalPointState["verification"],
      verificationDueAt: point.verification_due_at === null ? null : millis(point.verification_due_at),
      bagCapacity: Number(point.bag_capacity),
      usableVolumeCm3: Number(point.usable_volume_cm3),
      marketIds: parseJson(point.market_ids as string[]),
    })),
    routes: routeRows.map((route) => ({
      id: String(route.id),
      version: Number(route.version),
      leg: String(route.leg) as RehearsalRouteState["leg"],
      originPointId: String(route.origin_point_id),
      destinationPointId: route.destination_point_id === null ? null : String(route.destination_point_id),
      active: Boolean(route.active),
      ...(Number.isFinite(Number(route.distance_meters)) ? { distanceMeters: Number(route.distance_meters) } : {}),
      ...(Number.isFinite(Number(route.duration_ms)) ? { durationMs: Number(route.duration_ms) } : {}),
    })),
  });
}
