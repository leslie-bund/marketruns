export type LogisticsPointKind = "market" | "sortation" | "consolidation";

export interface LogisticsReceivingWindow {
  opensAt: number;
  closesAt: number;
}

export interface LogisticsRoutingPoint {
  id: string;
  kind: LogisticsPointKind;
  operational: boolean;
  verified: boolean;
  /** Null denotes verification without an expiry. */
  verificationDueAt: number | null;
  capacityBags: number;
  occupiedBags: number;
  /** Null denotes no receiving cutoff. */
  cutoffAt: number | null;
  /** Empty windows denote unrestricted receiving hours. */
  receivingHours: LogisticsReceivingWindow[];
}

export type LogisticsNetworkEdgeKind = "first-mile" | "sortation-transfer" | "consolidation-route";

export interface LogisticsTransportRateSnapshot {
  id: string;
  version: number;
  handlingPerBagKobo: number;
}

export interface LogisticsNetworkEdge {
  id: string;
  version: number;
  kind: LogisticsNetworkEdgeKind;
  originPointId: string;
  destinationPointId: string;
  osrmDistanceMeters: number;
  osrmDurationMs: number;
  transportEstimateKobo: number;
  rateSnapshot: LogisticsTransportRateSnapshot;
  active: boolean;
}

export interface LogisticsCartRouteInput {
  cartId: string;
  buyerId: string;
  paymentStatus: "pending" | "paid";
  originMarketId: string;
  sortationPointId: string;
  bagCount: number;
  bagVolumeCm3: number;
  referenceWeightKg: number;
}

export interface LogisticsRoutingPolicy {
  /** Maximum directed edges in a Cart path, including First Mile. */
  maxHops: number;
  /** Added to every traversed edge. */
  dwellPenaltyKobo: number;
  /** Added to every traversed edge. */
  riskPenaltyKobo: number;
}

export const DEFAULT_LOGISTICS_ROUTING_POLICY: LogisticsRoutingPolicy = {
  maxHops: 4,
  dwellPenaltyKobo: 0,
  riskPenaltyKobo: 0,
};

export type LogisticsPlanningReasonCode =
  | "no-path"
  | "origin-market-not-found"
  | "sortation-not-found"
  | "final-consolidation-not-found"
  | "invalid-origin-kind"
  | "invalid-sortation-kind"
  | "invalid-final-consolidation-kind"
  | "point-not-operational"
  | "point-unverified"
  | "point-verification-overdue"
  | "point-over-capacity"
  | "point-cutoff-ineligible"
  | "point-outside-receiving-hours"
  | "edge-inactive"
  | "route-restricted"
  | "first-mile-sortation-not-selected"
  | "hop-limit-exceeded";

export interface LogisticsPlanningReason {
  code: LogisticsPlanningReasonCode;
  pointId?: string;
  edgeId?: string;
}

export interface LogisticsTransportLeg {
  edgeId: string;
  edgeVersion: number;
  kind: "sortation-transfer" | "consolidation-route";
  originPointId: string;
  destinationPointId: string;
  osrmDistanceMeters: number;
  osrmDurationMs: number;
  transportEstimateKobo: number;
  handlingKobo: number;
  dwellPenaltyKobo: number;
  riskPenaltyKobo: number;
  costKobo: number;
  rateSnapshotId: string;
  rateSnapshotVersion: number;
  fulfillment: "second-mile";
}

interface LogisticsCartRoutePlanBase {
  cartId: string;
  pointIds: string[];
  edgeIds: string[];
  transportLegs: LogisticsTransportLeg[];
  reasons: LogisticsPlanningReason[];
}

export type LogisticsCartRoutePlan = LogisticsCartRoutePlanBase & (
  | {
    status: "planned";
    firstMileSortationPointId: string;
    totalEstimatedCostKobo: number;
    totalEstimatedDurationMs: number;
    reasons: [];
  }
  | {
    status: "no-path";
    firstMileSortationPointId: null;
    totalEstimatedCostKobo: null;
    totalEstimatedDurationMs: null;
  }
);

export interface LogisticsNetwork {
  points: LogisticsRoutingPoint[];
  edges: LogisticsNetworkEdge[];
}

export interface PlanCartLogisticsRouteInput extends LogisticsNetwork {
  cart: LogisticsCartRouteInput;
  finalConsolidationPointId: string;
  now: number;
  policy?: LogisticsRoutingPolicy;
}

export interface LogisticsDeliveryGroupRouteInput {
  deliveryGroupId: string;
  buyerId: string;
  destinationId: string;
  finalConsolidationPointId: string;
  carts: LogisticsCartRouteInput[];
}

export interface PlanDeliveryGroupLogisticsRoutesInput extends LogisticsNetwork {
  group: LogisticsDeliveryGroupRouteInput;
  now: number;
  policy?: LogisticsRoutingPolicy;
}

export interface LogisticsDeliveryGroupRoutePlan {
  deliveryGroupId: string;
  buyerId: string;
  destinationId: string;
  finalConsolidationPointId: string;
  status: "planned" | "no-path";
  cartPlans: LogisticsCartRoutePlan[];
  totalEstimatedCostKobo: number | null;
}

export interface LogisticsCartFlowSample {
  cartId: string;
  bagCount: number;
}

export interface LogisticsDispatchSample {
  onTime: boolean;
}

export interface LogisticsCustodyPerformanceSample {
  discrepancy: boolean;
  damage: boolean;
  evidenceCompliant: boolean;
}

export interface LogisticsStoragePerformanceSample {
  volumeDays: number;
  demurrageKobo: number;
}

export interface LogisticsCartCostSample {
  cartId: string;
  bagCount: number;
  actualCostKobo: number;
  customerAllocationKobo: number;
}

export interface LogisticsPointPerformanceInput {
  pointId: string;
  capacityBags: number | null;
  occupiedBags: number | null;
  inbound: LogisticsCartFlowSample[];
  outbound: LogisticsCartFlowSample[];
  dwellMs: number[];
  dispatches: LogisticsDispatchSample[];
  custody: LogisticsCustodyPerformanceSample[];
  storage: LogisticsStoragePerformanceSample[];
  costs: LogisticsCartCostSample[];
}

export interface LogisticsPointPerformance {
  pointId: string;
  inboundCartCount: number;
  inboundBagCount: number;
  outboundCartCount: number;
  outboundBagCount: number;
  capacityUtilization: number | null;
  averageDwellMs: number | null;
  p95DwellMs: number | null;
  onTimeDispatchRateBps: number | null;
  discrepancyRateBps: number | null;
  damageRateBps: number | null;
  evidenceComplianceRateBps: number | null;
  volumeDays: number | null;
  demurrageKobo: number | null;
  costPerCartKobo: number | null;
  costPerBagKobo: number | null;
  totalActualCostKobo: number | null;
  totalCustomerAllocationKobo: number | null;
  platformVarianceKobo: number | null;
}

export interface OptimizedLastMileGroupInput {
  deliveryGroupId: string;
  standaloneRunnerPayableKobo: number;
  customerChargeKobo: number;
}

export interface OptimizedLastMileRouteInput {
  optimizedTripRunnerPayableKobo: number;
  groups: OptimizedLastMileGroupInput[];
}

export interface OptimizedLastMileRouteSavings {
  standaloneRunnerPayableKobo: number;
  optimizedTripRunnerPayableKobo: number;
  /** Standalone payable minus optimized payable; negative means the optimized trip costs more. */
  runnerSavingsKobo: number;
  customerChargesKobo: number;
  platformVarianceKobo: number;
  groups: OptimizedLastMileGroupInput[];
}

const maxSafeInteger = BigInt(Number.MAX_SAFE_INTEGER);
const minSafeInteger = -maxSafeInteger;

function requireId(value: string, label: string): void {
  if (value.length === 0) throw new Error(`${label} is required`);
}

function requireNonnegativeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`);
  }
}

function requirePositiveInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive safe integer`);
  }
}

function requirePositiveFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${label} must be positive and finite`);
}

function requireNonnegativeFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`${label} must be non-negative and finite`);
}

function requireKobo(value: number, label: string): void {
  requireNonnegativeInteger(value, `${label} (kobo)`);
}

function toSafeInteger(value: bigint, label: string): number {
  if (value < 0n || value > maxSafeInteger) throw new RangeError(`${label} exceeds a non-negative safe integer`);
  return Number(value);
}

function toKobo(value: bigint, label: string): number {
  return toSafeInteger(value, `${label} (kobo)`);
}

function toSignedKobo(value: bigint, label: string): number {
  if (value < minSafeInteger || value > maxSafeInteger) throw new RangeError(`${label} exceeds safe integer kobo`);
  return Number(value);
}

function validateCart(cart: LogisticsCartRouteInput): void {
  requireId(cart.cartId, "Cart id");
  requireId(cart.buyerId, "Buyer id");
  requireId(cart.originMarketId, "origin Market id");
  requireId(cart.sortationPointId, "Sortation Point id");
  if (cart.paymentStatus !== "paid") throw new Error("logistics routing requires a paid Cart");
  requirePositiveInteger(cart.bagCount, "Cart Bag count");
  requirePositiveFinite(cart.bagVolumeCm3, "Cart Bag volume");
  requirePositiveFinite(cart.referenceWeightKg, "Cart reference weight");
}

function validatePolicy(policy: LogisticsRoutingPolicy): void {
  requirePositiveInteger(policy.maxHops, "maximum route hops");
  requireKobo(policy.dwellPenaltyKobo, "dwell penalty");
  requireKobo(policy.riskPenaltyKobo, "risk penalty");
}

function validatePoint(point: LogisticsRoutingPoint): void {
  requireId(point.id, "Logistics Point id");
  requireNonnegativeInteger(point.capacityBags, `${point.id} capacity`);
  requireNonnegativeInteger(point.occupiedBags, `${point.id} occupied capacity`);
  for (const [field, value] of [["verificationDueAt", point.verificationDueAt], ["cutoffAt", point.cutoffAt]] as const) {
    if (value !== null) requireNonnegativeInteger(value, `${point.id} ${field}`);
  }
  for (const window of point.receivingHours) {
    requireNonnegativeInteger(window.opensAt, `${point.id} receiving opening`);
    requireNonnegativeInteger(window.closesAt, `${point.id} receiving closing`);
    if (window.opensAt >= window.closesAt) throw new RangeError(`${point.id} receiving windows must open before they close`);
  }
}

function validateEdge(edge: LogisticsNetworkEdge, points: Map<string, LogisticsRoutingPoint>): void {
  requireId(edge.id, "Logistics Edge id");
  requirePositiveInteger(edge.version, `${edge.id} version`);
  const origin = points.get(edge.originPointId);
  const destination = points.get(edge.destinationPointId);
  if (!origin || !destination) throw new Error(`${edge.id} requires existing origin and destination points`);
  const validTopology =
    (edge.kind === "first-mile" && origin.kind === "market" && destination.kind === "sortation") ||
    (edge.kind === "sortation-transfer" && origin.kind === "sortation" && destination.kind === "sortation") ||
    (edge.kind === "consolidation-route" && origin.kind === "sortation" && destination.kind === "consolidation");
  if (!validTopology) throw new Error(`${edge.id} has an invalid origin/destination kind for ${edge.kind}`);
  requireNonnegativeInteger(edge.osrmDistanceMeters, `${edge.id} OSRM distance`);
  requireNonnegativeInteger(edge.osrmDurationMs, `${edge.id} OSRM duration`);
  requireKobo(edge.transportEstimateKobo, `${edge.id} transport estimate`);
  requireId(edge.rateSnapshot.id, `${edge.id} rate snapshot id`);
  requirePositiveInteger(edge.rateSnapshot.version, `${edge.id} rate snapshot version`);
  requireKobo(edge.rateSnapshot.handlingPerBagKobo, `${edge.id} per-Bag handling`);
}

function validatedNetwork(network: LogisticsNetwork): {
  points: Map<string, LogisticsRoutingPoint>;
  edgesByOrigin: Map<string, LogisticsNetworkEdge[]>;
} {
  const points = new Map<string, LogisticsRoutingPoint>();
  for (const point of network.points) {
    validatePoint(point);
    if (points.has(point.id)) throw new Error(`duplicate Logistics Point id ${point.id}`);
    points.set(point.id, point);
  }
  const edgeIds = new Set<string>();
  const edgesByOrigin = new Map<string, LogisticsNetworkEdge[]>();
  for (const edge of network.edges) {
    validateEdge(edge, points);
    if (edgeIds.has(edge.id)) throw new Error(`duplicate Logistics Edge id ${edge.id}`);
    edgeIds.add(edge.id);
    const outgoing = edgesByOrigin.get(edge.originPointId) ?? [];
    outgoing.push(edge);
    edgesByOrigin.set(edge.originPointId, outgoing);
  }
  for (const outgoing of edgesByOrigin.values()) outgoing.sort((left, right) => left.id.localeCompare(right.id));
  return { points, edgesByOrigin };
}

function reason(code: LogisticsPlanningReasonCode, ids: { pointId?: string; edgeId?: string } = {}): LogisticsPlanningReason {
  return {
    code,
    ...(ids.pointId !== undefined ? { pointId: ids.pointId } : {}),
    ...(ids.edgeId !== undefined ? { edgeId: ids.edgeId } : {}),
  };
}

function pointEligibilityReasons(
  point: LogisticsRoutingPoint,
  cart: LogisticsCartRouteInput,
  arrivalAt: number,
): LogisticsPlanningReason[] {
  const reasons: LogisticsPlanningReason[] = [];
  if (!point.operational) reasons.push(reason("point-not-operational", { pointId: point.id }));
  if (!point.verified) reasons.push(reason("point-unverified", { pointId: point.id }));
  if (point.verificationDueAt !== null && point.verificationDueAt <= arrivalAt) {
    reasons.push(reason("point-verification-overdue", { pointId: point.id }));
  }
  if (BigInt(point.occupiedBags) + BigInt(cart.bagCount) > BigInt(point.capacityBags)) {
    reasons.push(reason("point-over-capacity", { pointId: point.id }));
  }
  if (point.cutoffAt !== null && arrivalAt >= point.cutoffAt) {
    reasons.push(reason("point-cutoff-ineligible", { pointId: point.id }));
  }
  if (
    point.receivingHours.length > 0 &&
    !point.receivingHours.some((window) => window.opensAt <= arrivalAt && arrivalAt < window.closesAt)
  ) {
    reasons.push(reason("point-outside-receiving-hours", { pointId: point.id }));
  }
  return reasons;
}

function compareStringArrays(left: string[], right: string[]): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const comparison = left[index]!.localeCompare(right[index]!);
    if (comparison !== 0) return comparison;
  }
  return left.length - right.length;
}

interface SearchState {
  pointId: string;
  costKobo: bigint;
  durationMs: bigint;
  pointIds: string[];
  edgeIds: string[];
  transportLegs: LogisticsTransportLeg[];
}

function compareStates(left: SearchState, right: SearchState): number {
  if (left.costKobo !== right.costKobo) return left.costKobo < right.costKobo ? -1 : 1;
  if (left.durationMs !== right.durationMs) return left.durationMs < right.durationMs ? -1 : 1;
  return compareStringArrays(left.edgeIds, right.edgeIds) || compareStringArrays(left.pointIds, right.pointIds);
}

function sortedReasons(reasons: LogisticsPlanningReason[]): LogisticsPlanningReason[] {
  const unique = new Map<string, LogisticsPlanningReason>();
  for (const item of [...reasons, reason("no-path")]) {
    const key = `${item.code}\u0000${item.pointId ?? ""}\u0000${item.edgeId ?? ""}`;
    unique.set(key, item);
  }
  return [...unique.values()].sort((left, right) =>
    `${left.code}\u0000${left.pointId ?? ""}\u0000${left.edgeId ?? ""}`
      .localeCompare(`${right.code}\u0000${right.pointId ?? ""}\u0000${right.edgeId ?? ""}`),
  );
}

function noPath(cartId: string, reasons: LogisticsPlanningReason[]): LogisticsCartRoutePlan {
  return {
    cartId,
    status: "no-path",
    pointIds: [],
    edgeIds: [],
    firstMileSortationPointId: null,
    transportLegs: [],
    totalEstimatedCostKobo: null,
    totalEstimatedDurationMs: null,
    reasons: sortedReasons(reasons),
  };
}

function edgeCostKobo(
  edge: LogisticsNetworkEdge,
  cart: LogisticsCartRouteInput,
  policy: LogisticsRoutingPolicy,
): { total: bigint; handling: bigint } {
  const handling = BigInt(cart.bagCount) * BigInt(edge.rateSnapshot.handlingPerBagKobo);
  return {
    handling,
    total: BigInt(edge.transportEstimateKobo) + handling + BigInt(policy.dwellPenaltyKobo) + BigInt(policy.riskPenaltyKobo),
  };
}

export function planCartLogisticsRoute(input: PlanCartLogisticsRouteInput): LogisticsCartRoutePlan {
  requireNonnegativeInteger(input.now, "planning time");
  validateCart(input.cart);
  const policy = input.policy ?? DEFAULT_LOGISTICS_ROUTING_POLICY;
  validatePolicy(policy);
  const { points, edgesByOrigin } = validatedNetwork(input);
  const origin = points.get(input.cart.originMarketId);
  if (!origin) return noPath(input.cart.cartId, [reason("origin-market-not-found", { pointId: input.cart.originMarketId })]);
  if (origin.kind !== "market") return noPath(input.cart.cartId, [reason("invalid-origin-kind", { pointId: origin.id })]);
  const selectedSortation = points.get(input.cart.sortationPointId);
  if (!selectedSortation) return noPath(input.cart.cartId, [reason("sortation-not-found", { pointId: input.cart.sortationPointId })]);
  if (selectedSortation.kind !== "sortation") {
    return noPath(input.cart.cartId, [reason("invalid-sortation-kind", { pointId: selectedSortation.id })]);
  }
  const finalConsolidation = points.get(input.finalConsolidationPointId);
  if (!finalConsolidation) {
    return noPath(input.cart.cartId, [reason("final-consolidation-not-found", { pointId: input.finalConsolidationPointId })]);
  }
  if (finalConsolidation.kind !== "consolidation") {
    return noPath(input.cart.cartId, [reason("invalid-final-consolidation-kind", { pointId: finalConsolidation.id })]);
  }
  const originReasons = pointEligibilityReasons(origin, input.cart, input.now);
  if (originReasons.length > 0) return noPath(input.cart.cartId, originReasons);

  const initial: SearchState = {
    pointId: origin.id,
    costKobo: 0n,
    durationMs: 0n,
    pointIds: [origin.id],
    edgeIds: [],
    transportLegs: [],
  };
  const queue: SearchState[] = [initial];
  const rejectionReasons: LogisticsPlanningReason[] = [];

  while (queue.length > 0) {
    let bestIndex = 0;
    for (let index = 1; index < queue.length; index += 1) {
      if (compareStates(queue[index]!, queue[bestIndex]!) < 0) bestIndex = index;
    }
    const [current] = queue.splice(bestIndex, 1);
    if (!current) break;
    if (current.pointId === finalConsolidation.id) {
      return {
        cartId: input.cart.cartId,
        status: "planned",
        pointIds: current.pointIds,
        edgeIds: current.edgeIds,
        firstMileSortationPointId: input.cart.sortationPointId,
        transportLegs: current.transportLegs,
        totalEstimatedCostKobo: toKobo(current.costKobo, "Cart route estimate"),
        totalEstimatedDurationMs: toSafeInteger(current.durationMs, "Cart route duration"),
        reasons: [],
      };
    }

    const outgoing = edgesByOrigin.get(current.pointId) ?? [];
    if (current.edgeIds.length >= policy.maxHops) {
      if (outgoing.length > 0) rejectionReasons.push(reason("hop-limit-exceeded", { pointId: current.pointId }));
      continue;
    }

    for (const edge of outgoing) {
      if (!edge.active) {
        rejectionReasons.push(reason("edge-inactive", { edgeId: edge.id }));
        continue;
      }
      if (current.edgeIds.length === 0 && edge.destinationPointId !== input.cart.sortationPointId) {
        rejectionReasons.push(reason("first-mile-sortation-not-selected", { edgeId: edge.id }));
        continue;
      }
      if (current.pointIds.includes(edge.destinationPointId)) continue;
      const durationMs = current.durationMs + BigInt(edge.osrmDurationMs);
      const arrivalAt = toSafeInteger(BigInt(input.now) + durationMs, "route arrival timestamp");
      const destination = points.get(edge.destinationPointId)!;
      const eligibilityReasons = pointEligibilityReasons(destination, input.cart, arrivalAt);
      if (eligibilityReasons.length > 0) {
        rejectionReasons.push(...eligibilityReasons);
        continue;
      }
      const cost = edgeCostKobo(edge, input.cart, policy);
      const transportLegs = [...current.transportLegs];
      if (edge.kind !== "first-mile") {
        transportLegs.push({
          edgeId: edge.id,
          edgeVersion: edge.version,
          kind: edge.kind,
          originPointId: edge.originPointId,
          destinationPointId: edge.destinationPointId,
          osrmDistanceMeters: edge.osrmDistanceMeters,
          osrmDurationMs: edge.osrmDurationMs,
          transportEstimateKobo: edge.transportEstimateKobo,
          handlingKobo: toKobo(cost.handling, `${edge.id} handling`),
          dwellPenaltyKobo: policy.dwellPenaltyKobo,
          riskPenaltyKobo: policy.riskPenaltyKobo,
          costKobo: toKobo(cost.total, `${edge.id} route cost`),
          rateSnapshotId: edge.rateSnapshot.id,
          rateSnapshotVersion: edge.rateSnapshot.version,
          fulfillment: "second-mile",
        });
      }
      queue.push({
        pointId: destination.id,
        costKobo: current.costKobo + cost.total,
        durationMs,
        pointIds: [...current.pointIds, destination.id],
        edgeIds: [...current.edgeIds, edge.id],
        transportLegs,
      });
    }
  }

  return noPath(input.cart.cartId, rejectionReasons);
}

export function planDeliveryGroupLogisticsRoutes(
  input: PlanDeliveryGroupLogisticsRoutesInput,
): LogisticsDeliveryGroupRoutePlan {
  requireId(input.group.deliveryGroupId, "Delivery Group id");
  requireId(input.group.buyerId, "Buyer id");
  requireId(input.group.destinationId, "destination id");
  requireId(input.group.finalConsolidationPointId, "final Consolidation Point id");
  if (input.group.carts.length === 0) throw new Error("Delivery Group requires at least one Cart");
  const cartIds = new Set<string>();
  for (const cart of input.group.carts) {
    if (cartIds.has(cart.cartId)) throw new Error("Delivery Group cannot contain duplicate Carts");
    cartIds.add(cart.cartId);
    if (cart.buyerId !== input.group.buyerId) throw new Error("Delivery Group requires exactly one Buyer");
  }
  const cartPlans = input.group.carts.map((cart) => planCartLogisticsRoute({
    points: input.points,
    edges: input.edges,
    cart,
    finalConsolidationPointId: input.group.finalConsolidationPointId,
    now: input.now,
    ...(input.policy !== undefined ? { policy: input.policy } : {}),
  }));
  let totalEstimatedCostKobo: bigint | null = 0n;
  for (const plan of cartPlans) {
    if (plan.status === "no-path") {
      totalEstimatedCostKobo = null;
      break;
    }
    totalEstimatedCostKobo += BigInt(plan.totalEstimatedCostKobo);
  }
  return {
    deliveryGroupId: input.group.deliveryGroupId,
    buyerId: input.group.buyerId,
    destinationId: input.group.destinationId,
    finalConsolidationPointId: input.group.finalConsolidationPointId,
    status: cartPlans.every((plan) => plan.status === "planned") ? "planned" : "no-path",
    cartPlans,
    totalEstimatedCostKobo: totalEstimatedCostKobo === null ? null : toKobo(totalEstimatedCostKobo, "Delivery Group route estimate"),
  };
}

function flowTotals(samples: LogisticsCartFlowSample[], label: string): { bags: number } {
  const cartIds = new Set<string>();
  let bags = 0n;
  for (const sample of samples) {
    requireId(sample.cartId, `${label} Cart id`);
    if (cartIds.has(sample.cartId)) throw new Error(`${label} cannot contain duplicate Carts`);
    cartIds.add(sample.cartId);
    requirePositiveInteger(sample.bagCount, `${label} Bag count`);
    bags += BigInt(sample.bagCount);
  }
  return { bags: toSafeInteger(bags, `${label} Bag total`) };
}

function roundedRateBps(part: number, whole: number): number {
  if (whole === 0) throw new RangeError("rate denominator must be positive");
  const numerator = BigInt(part) * 10_000n;
  const denominator = BigInt(whole);
  return Number((numerator + denominator / 2n) / denominator);
}

export function aggregateLogisticsPointPerformance(
  input: LogisticsPointPerformanceInput,
): LogisticsPointPerformance {
  requireId(input.pointId, "Logistics Point id");
  if (input.capacityBags !== null) requireNonnegativeInteger(input.capacityBags, "point capacity");
  if (input.occupiedBags !== null) requireNonnegativeInteger(input.occupiedBags, "point occupied capacity");
  const inbound = flowTotals(input.inbound, "inbound");
  const outbound = flowTotals(input.outbound, "outbound");

  let dwellTotalMs = 0n;
  const sortedDwell = [...input.dwellMs];
  for (const dwell of sortedDwell) requireNonnegativeInteger(dwell, "dwell sample");
  sortedDwell.sort((left, right) => left - right);
  for (const dwell of sortedDwell) dwellTotalMs += BigInt(dwell);
  const averageDwellMs = sortedDwell.length === 0 ? null : Number(dwellTotalMs) / sortedDwell.length;
  const p95DwellMs = sortedDwell.length === 0 ? null : sortedDwell[Math.ceil(sortedDwell.length * 0.95) - 1]!;

  for (const sample of input.dispatches) {
    if (typeof sample.onTime !== "boolean") throw new TypeError("dispatch onTime must be boolean");
  }
  const onTimeDispatches = input.dispatches.filter((sample) => sample.onTime).length;

  for (const sample of input.custody) {
    if (
      typeof sample.discrepancy !== "boolean" ||
      typeof sample.damage !== "boolean" ||
      typeof sample.evidenceCompliant !== "boolean"
    ) {
      throw new TypeError("custody performance samples must contain boolean outcomes");
    }
  }
  const discrepancies = input.custody.filter((sample) => sample.discrepancy).length;
  const damage = input.custody.filter((sample) => sample.damage).length;
  const compliantEvidence = input.custody.filter((sample) => sample.evidenceCompliant).length;

  let volumeDays: number | null = input.storage.length === 0 ? null : 0;
  let demurrageKobo = 0n;
  for (const sample of input.storage) {
    requireNonnegativeFinite(sample.volumeDays, "storage volume-days");
    requireKobo(sample.demurrageKobo, "storage demurrage");
    volumeDays! += sample.volumeDays;
    demurrageKobo += BigInt(sample.demurrageKobo);
  }
  if (volumeDays !== null && !Number.isFinite(volumeDays)) throw new RangeError("volume-days total must be finite");

  const costCartIds = new Set<string>();
  let actualCostKobo = 0n;
  let customerAllocationKobo = 0n;
  let costBagCount = 0n;
  for (const sample of input.costs) {
    requireId(sample.cartId, "cost Cart id");
    if (costCartIds.has(sample.cartId)) throw new Error("cost samples cannot contain duplicate Carts");
    costCartIds.add(sample.cartId);
    requirePositiveInteger(sample.bagCount, "cost Bag count");
    requireKobo(sample.actualCostKobo, "actual Cart cost");
    requireKobo(sample.customerAllocationKobo, "customer Cart allocation");
    actualCostKobo += BigInt(sample.actualCostKobo);
    customerAllocationKobo += BigInt(sample.customerAllocationKobo);
    costBagCount += BigInt(sample.bagCount);
  }
  const hasCosts = input.costs.length > 0;
  const safeActualCost = hasCosts ? toKobo(actualCostKobo, "actual point cost") : null;
  const safeCustomerAllocation = hasCosts ? toKobo(customerAllocationKobo, "customer point allocation") : null;

  return {
    pointId: input.pointId,
    inboundCartCount: input.inbound.length,
    inboundBagCount: inbound.bags,
    outboundCartCount: input.outbound.length,
    outboundBagCount: outbound.bags,
    capacityUtilization: input.capacityBags === null || input.capacityBags === 0 || input.occupiedBags === null
      ? null
      : input.occupiedBags / input.capacityBags,
    averageDwellMs,
    p95DwellMs,
    onTimeDispatchRateBps: input.dispatches.length === 0 ? null : roundedRateBps(onTimeDispatches, input.dispatches.length),
    discrepancyRateBps: input.custody.length === 0 ? null : roundedRateBps(discrepancies, input.custody.length),
    damageRateBps: input.custody.length === 0 ? null : roundedRateBps(damage, input.custody.length),
    evidenceComplianceRateBps: input.custody.length === 0 ? null : roundedRateBps(compliantEvidence, input.custody.length),
    volumeDays,
    demurrageKobo: input.storage.length === 0 ? null : toKobo(demurrageKobo, "point demurrage"),
    costPerCartKobo: safeActualCost === null ? null : safeActualCost / input.costs.length,
    costPerBagKobo: safeActualCost === null ? null : safeActualCost / Number(costBagCount),
    totalActualCostKobo: safeActualCost,
    totalCustomerAllocationKobo: safeCustomerAllocation,
    platformVarianceKobo: safeActualCost === null || safeCustomerAllocation === null
      ? null
      : toSignedKobo(customerAllocationKobo - actualCostKobo, "point platform variance"),
  };
}

export function optimizedLastMileRouteSavings(
  input: OptimizedLastMileRouteInput,
): OptimizedLastMileRouteSavings {
  if (input.groups.length === 0) throw new RangeError("optimized Last Mile requires at least one Delivery Group");
  requireKobo(input.optimizedTripRunnerPayableKobo, "optimized Runner Trip payable");
  const groupIds = new Set<string>();
  let standaloneRunnerPayableKobo = 0n;
  let customerChargesKobo = 0n;
  const groups = input.groups.map((group) => {
    requireId(group.deliveryGroupId, "Delivery Group id");
    if (groupIds.has(group.deliveryGroupId)) throw new Error("optimized Last Mile cannot contain a duplicate Delivery Group");
    groupIds.add(group.deliveryGroupId);
    requireKobo(group.standaloneRunnerPayableKobo, "standalone Runner payable");
    requireKobo(group.customerChargeKobo, "customer Last-Mile charge");
    standaloneRunnerPayableKobo += BigInt(group.standaloneRunnerPayableKobo);
    customerChargesKobo += BigInt(group.customerChargeKobo);
    return { ...group };
  });
  const standalone = toKobo(standaloneRunnerPayableKobo, "standalone Runner payable total");
  const customerCharges = toKobo(customerChargesKobo, "customer Last-Mile charge total");
  return {
    standaloneRunnerPayableKobo: standalone,
    optimizedTripRunnerPayableKobo: input.optimizedTripRunnerPayableKobo,
    runnerSavingsKobo: toSignedKobo(
      standaloneRunnerPayableKobo - BigInt(input.optimizedTripRunnerPayableKobo),
      "optimized Runner Trip savings",
    ),
    customerChargesKobo: customerCharges,
    platformVarianceKobo: toSignedKobo(
      customerChargesKobo - BigInt(input.optimizedTripRunnerPayableKobo),
      "optimized Last-Mile platform variance",
    ),
    groups,
  };
}
