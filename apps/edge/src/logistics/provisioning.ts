import { sql, type SQL } from "drizzle-orm";
import type { LogisticsPlanningReason } from "@market-runs/domain";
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

export interface RehearsalRouteRestrictionState {
  originPointId: string;
  destinationPointId: string;
}

export interface RehearsalPalletPolicyState {
  marketId: string;
  maxWeightKg: number;
  maxVolumeCm3: number;
  maxCartCount: number | null;
  maxBagCount: number | null;
}

export interface RehearsalProvisioningSnapshot {
  markets: readonly RehearsalMarketState[];
  points: readonly RehearsalPointState[];
  routeRestrictions: readonly RehearsalRouteRestrictionState[];
  palletPolicies: readonly RehearsalPalletPolicyState[];
}

export type RehearsalProvisioningFailureCode =
  | "invalid-market-pair"
  | "markets-not-active"
  | "missing-sortation"
  | "sortation-not-operational"
  | "sortation-market-mapping-missing"
  | "missing-consolidation"
  | "missing-pallet-policy"
  | "missing-route"
  | "no-feasible-path";

export interface RehearsalProvisioningCheck {
  code: "market-pair" | "markets-active" | "shared-sortation" | "sortation-operational" | "sortation-mappings" | "consolidation" | "pallet-policy" | "second-mile-route" | "market-paths";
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

function pathPlans(
  request: RehearsalProvisioningRequest,
  snapshot: RehearsalProvisioningSnapshot,
  consolidationPointIds: string[],
): RehearsalMarketPathPlan[] {
  return request.marketIds.map((marketId, index) => {
    const sortationPointId = requestedSortationIds(request)[index]!;
    const feasible = consolidationPointIds.filter((consolidationPointId) => !snapshot.routeRestrictions.some((restriction) =>
      restriction.originPointId === sortationPointId && restriction.destinationPointId === consolidationPointId
    ));
    const consolidationPointId = feasible[0] ?? null;
    if (!consolidationPointId) {
      return {
        marketId,
        sortationPointId,
        status: "no-path",
        consolidationPointId: null,
        pointIds: [],
        edgeIds: [],
        routeVersions: [],
        totalEstimatedCostKobo: null,
        reasons: [{ code: "route-restricted", pointId: sortationPointId }, { code: "no-path" }],
      };
    }
    const routeId = `derived:rehearsal:${marketId}:${sortationPointId}:${consolidationPointId}`;
    return {
      marketId,
      sortationPointId,
      status: "planned",
      consolidationPointId,
      pointIds: [marketId, sortationPointId, consolidationPointId],
      edgeIds: [routeId],
      routeVersions: [{ routeId, version: 1 }],
      totalEstimatedCostKobo: 0,
      reasons: [],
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
  const palletPoliciesReady = marketPairValid && request.marketIds.every((marketId) => {
    const policy = snapshot.palletPolicies.find((candidate) => candidate.marketId === marketId);
    return Boolean(policy && policy.maxWeightKg > 0 && policy.maxVolumeCm3 > 0);
  });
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
    check("pallet-policy", palletPoliciesReady, "missing-pallet-policy",
      "Every Market has positive Pallet weight and volume limits.",
      "Each Market requires configured positive Pallet weight and volume limits."),
    check("second-mile-route", pathsReady, "missing-route",
      "Derived Second-Mile movements connect every Market to an eligible Consolidation Point without stored route configuration.",
      "A Route Restriction or missing point eligibility leaves at least one Market without a derived path."),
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
  if (!validRequest(request)) return evaluateRehearsalProvisioning(request, { markets: [], points: [], routeRestrictions: [], palletPolicies: [] });
  const [marketRows, pointRows, restrictionRows, palletPolicyRows] = await Promise.all([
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
      SELECT origin_point_id, destination_point_id FROM logistics_route_restrictions
      WHERE active = true AND effective_from <= ${new Date(request.now).toISOString()}
        AND (effective_to IS NULL OR effective_to > ${new Date(request.now).toISOString()})
    `),
    rows(db, sql`
      SELECT * FROM market_pallet_policies WHERE market_id = ANY(${textArray(request.marketIds)}::text[])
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
    routeRestrictions: restrictionRows.map((restriction) => ({
      originPointId: String(restriction.origin_point_id),
      destinationPointId: String(restriction.destination_point_id),
    })),
    palletPolicies: palletPolicyRows.map((policy) => ({
      marketId: String(policy.market_id),
      maxWeightKg: Number(policy.max_weight_kg),
      maxVolumeCm3: Number(policy.max_volume_cm3),
      maxCartCount: policy.max_cart_count === null ? null : Number(policy.max_cart_count),
      maxBagCount: policy.max_bag_count === null ? null : Number(policy.max_bag_count),
    })),
  });
}
