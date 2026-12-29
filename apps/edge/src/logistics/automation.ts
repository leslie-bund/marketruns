import {
  lastMileRouteEconomics,
  routeBatchingEligibility,
  type DeliveryGroup,
  type FloorRateInputs,
  type RunnerLeg,
} from "@market-runs/domain";
import { LogisticsRouteSchema, type LogisticsRoute } from "@market-runs/proto";
import { dispatchPhaseAt, type RunnerChannel, type RunnerDispatchPolicy } from "./dispatch-policy.js";
import type { LogisticsDatabase } from "./db.js";
import type { LogisticsRouteCache, LogisticsWaypoint, ProposedLogisticsRoute } from "./route-planner.js";
import { planProposedRunnerRoute } from "./route-planner.js";
import { PostgresLogisticsAutomationRepository } from "./automation-repository.js";
import { PostgresLogisticsRouteCache } from "./postgres-route-cache.js";
import { planPendingSecondMileLoads } from "./second-mile-planner.js";
import { planSitewideSecondMileTrips } from "./sitewide-execution.js";
import type { RunnerPresenceReader } from "./runner-presence.js";
import type { LogisticsInvalidationRuntime } from "./repository.js";

export type AutomationLeg = RunnerLeg;
export type AutomationSaveResult = "created" | "already-exists" | "no-longer-eligible";

export interface PlanningCart {
  cartId: string;
  marketId: string;
  buyerId: string;
  paymentStatus: "pending" | "paid";
  preparationStatus: "being-prepared" | "ready-for-collection";
  bagCount: number;
  declaredBagVolumeCm3: number;
}

export interface PlanningGroup {
  id: string;
  buyerId: string;
  planId: string;
  consolidationPoint: {
    id: string;
    marketId: string;
    location: { latitude: number; longitude: number };
    operationalState: "active" | "paused" | "closed";
    verification: "pending" | "verified" | "suspended";
    verificationDueAt: number | null;
  };
  destination: {
    mode: "home";
    address: string;
    plusCode?: string;
    instructions?: string;
    location: { latitude: number; longitude: number };
  } | {
    mode: "collection";
    address: string;
    collectionPointId: string;
    instructions?: string;
  };
  serviceDay: string;
  lockedAt?: number;
  cutoffAt: number | null;
  standaloneLastMile: FloorRateInputs | null;
  blockingDiscrepancyIds: string[];
  carts: PlanningCart[];
}

export interface DispatchContract {
  id: string;
  runnerId: string;
  leg: AutomationLeg;
  channel: RunnerChannel;
  fixedConsignmentFeeKobo?: number;
  rate?: {
    amountKobo: number;
    weightAmount: number;
    weightUnitKg: number;
    distanceKm: number;
  };
  floorRate?: {
    baseKobo: number;
    perKilometerKobo: number;
    perMinuteKobo: number;
  };
  bagCapacity?: number;
  weightCapacityKg?: number;
  volumeCapacityCm3?: number;
}

export interface CapacitySnapshot {
  used: number;
  limit: number;
  unit: "bags" | "consignments" | "kg";
}

export interface LastMileEarningSnapshot {
  optimizedTrip: true;
  runnerPayableKobo: number;
  amountKobo: number;
  customerChargesKobo: number;
  platformGainLossKobo: number;
  groupCharges: Array<{ deliveryGroupId: string; standaloneFloorRateKobo: number }>;
  calculation: {
    optimizedTrip: true;
    groupCount: number;
    distanceMeters: number;
    durationMs: number;
    floorRate: Omit<FloorRateInputs, "distanceMeters" | "estimatedDurationMs">;
  };
}

export interface LastMileTripWrite {
  tripId: string;
  groupIds: string[];
  sourcePlanIds: string[];
  route: LogisticsRoute;
  capacity: CapacitySnapshot;
  load: Record<string, unknown>;
  earningSnapshot: LastMileEarningSnapshot;
  cutoffAt: number;
  now: number;
}

export interface LastMileRouteRevisionWrite extends LastMileTripWrite {
  revision: number;
  addedDeliveryGroupId: string;
  oldRoute: LogisticsRoute;
  oldEarningSnapshot: LastMileEarningSnapshot;
  oldCapacity: CapacitySnapshot;
  oldLoad: Record<string, unknown>;
  actorId: string;
  reason: string;
}

export interface AutomationOutboxWrite {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
  now: number;
}

export interface DispatchOfferHistory {
  id: string;
  runnerId: string;
  status: "open" | "accepted" | "expired" | "rejected";
  offeredAt: number;
  routeVersion?: number;
}

export interface DispatchTripSnapshot {
  id: string;
  planId: string;
  leg: AutomationLeg;
  status: "proposed" | "dispatching" | "assigned" | "in-progress" | "completed" | "cancelled";
  marketId: string | null;
  preferredRunnerId: string | null;
  fixedRunnerPayableKobo: number | null;
  payableSnapshot: Record<string, unknown> | null;
  route: LogisticsRoute | null;
  policy: RunnerDispatchPolicy | null;
  contracts: DispatchContract[];
  offers: DispatchOfferHistory[];
  broadcastAt: number | null;
  manifestLockedAt?: number;
  groups: PlanningGroup[];
  secondMileLoad: {
    id: string;
    palletId: string;
    palletIds: string[];
    cartIds: string[];
    bagCount: number;
    weightCapacityKg: number | null;
    volumeCapacityCm3: number | null;
    declaredVolumeCm3: number;
    actualWeightKg: number | null;
    actualVolumeCm3: number | null;
    referenceWeightKg: number;
  } | null;
  lastMilePlan: {
    groupIds: string[];
    capacity: CapacitySnapshot;
    load: Record<string, unknown>;
    earningSnapshot: LastMileEarningSnapshot;
  } | null;
}

export interface DispatchOfferWrite {
  id: string;
  tripId: string;
  runnerId: string;
  runnerChannel: RunnerChannel;
  channelPreference: RunnerChannel | "any";
  offeredAt: number;
  expiresAt: number;
  routeSnapshot: Record<string, unknown>;
}

export interface DispatchBroadcastWrite {
  tripId: string;
  now: number;
  broadcastAt: number;
  offers: DispatchOfferWrite[];
  expireUnassigned: boolean;
}

export interface LogisticsAutomationRepository {
  planningGroups(now: number): Promise<PlanningGroup[]>;
  lastMileContracts(consolidationPointId: string, now: number): Promise<DispatchContract[]>;
  saveLastMileTrip(write: LastMileTripWrite): Promise<AutomationSaveResult>;
  replanningTrips(now: number): Promise<DispatchTripSnapshot[]>;
  saveLastMileRouteRevision(write: LastMileRouteRevisionWrite): Promise<AutomationSaveResult>;
  appendOutbox(write: AutomationOutboxWrite): Promise<void>;
  dispatchTrips(now: number): Promise<DispatchTripSnapshot[]>;
  saveDispatchBroadcast(write: DispatchBroadcastWrite): Promise<{
    offersCreated: number;
    offersExpired: number;
    exceptionCreated: boolean;
  }>;
}

export interface LogisticsAutomationSummary {
  plannedTrips: number;
  revisedTrips: number;
  planningTriages: number;
  offersCreated: number;
  offersExpired: number;
  dispatchTriages: number;
  dispatchExceptions: number;
  assignmentsCreated: 0;
}

export interface ScheduledLogisticsAutomationOptions {
  repository: LogisticsAutomationRepository;
  osrmBaseUrl: string;
  routeCache: LogisticsRouteCache;
  now?: number;
  fetchImpl?: typeof fetch;
}

export interface PostgresScheduledLogisticsAutomationOptions extends Omit<ScheduledLogisticsAutomationOptions, "repository" | "routeCache"> {
  db: LogisticsDatabase;
  routeCache?: LogisticsRouteCache;
  redis?: LogisticsInvalidationRuntime | null;
  presence?: RunnerPresenceReader;
}

type RoutePlanner = typeof planProposedRunnerRoute;

function bagCount(group: PlanningGroup): number {
  return group.carts.reduce((sum, cart) => sum + cart.bagCount, 0);
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function groupReadinessProblem(group: PlanningGroup, now: number): string | null {
  if (group.destination.mode !== "home" || group.lockedAt === undefined || group.carts.length === 0 || group.carts.some((cart) =>
    cart.buyerId !== group.buyerId || cart.paymentStatus !== "paid" || cart.preparationStatus !== "ready-for-collection")) {
    return "group-not-ready";
  }
  if (group.blockingDiscrepancyIds.length > 0) return "blocking-discrepancy";
  if (group.consolidationPoint.operationalState !== "active" || group.consolidationPoint.verification !== "verified" ||
      (group.consolidationPoint.verificationDueAt !== null && group.consolidationPoint.verificationDueAt <= now)) {
    return "point-not-operational";
  }
  if (!group.standaloneLastMile || group.cutoffAt === null) return "standalone-quote-unavailable";
  if (group.cutoffAt <= now) return "route-cutoff-exceeded";
  return null;
}

function domainGroup(group: PlanningGroup): DeliveryGroup {
  return {
    id: group.id,
    buyerId: group.buyerId,
    consolidationPointId: group.consolidationPoint.id,
    destination: group.destination.mode === "home" ? {
      mode: "home",
      address: group.destination.address,
      ...(group.destination.plusCode ? { plusCode: group.destination.plusCode } : {}),
      ...(group.destination.instructions ? { instructions: group.destination.instructions } : {}),
    } : {
      mode: "collection",
      address: group.destination.address,
      collectionPointId: group.destination.collectionPointId,
      ...(group.destination.instructions ? { instructions: group.destination.instructions } : {}),
    },
    carts: group.carts.map((cart) => ({
      cartId: cart.cartId,
      marketId: cart.marketId,
      buyerId: cart.buyerId,
      paymentStatus: cart.paymentStatus,
      preparationStatus: cart.preparationStatus,
      bagCount: cart.bagCount,
      declaredBagVolumeCm3: cart.declaredBagVolumeCm3,
    })),
    ...(group.lockedAt !== undefined ? { lockedAt: group.lockedAt } : {}),
  };
}

function routeSnapshot(
  tripId: string,
  origin: LogisticsWaypoint,
  groups: PlanningGroup[],
  proposed: ProposedLogisticsRoute,
): LogisticsRoute {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const stops: LogisticsRoute["stops"] = [{
    id: `stop:${tripId}:1`,
    sequence: 1,
    kind: "consolidation",
    pointId: origin.id,
    location: origin.location,
  }];
  proposed.orderedStopIds.forEach((groupId, index) => {
    const group = byId.get(groupId);
    if (!group || group.destination.mode !== "home") throw new Error("OSRM returned an unknown home Delivery Group stop");
    stops.push({
      id: `stop:${tripId}:${index + 2}`,
      sequence: index + 2,
      kind: "delivery",
      deliveryGroupId: group.id,
      location: group.destination.location,
      ...(group.destination.instructions ? { instructions: group.destination.instructions } : {}),
    });
  });
  return LogisticsRouteSchema.parse({
    id: `route:${tripId}`,
    version: 1,
    leg: "last-mile",
    originPointId: origin.id,
    geometry: {
      type: "LineString",
      coordinates: proposed.geometry.map((point) => [point.longitude, point.latitude] as [number, number]),
    },
    distanceMeters: proposed.distanceMeters,
    durationMs: proposed.durationMs,
    stops,
    active: true,
  });
}

async function appendPlanningTriage(
  repository: LogisticsAutomationRepository,
  groups: PlanningGroup[],
  reason: string,
  now: number,
  details: Record<string, unknown> = {},
): Promise<number> {
  for (const group of groups) {
    await repository.appendOutbox({
      id: `outbox:last-mile-triage:${group.id}:${reason}`,
      aggregateType: "delivery-group",
      aggregateId: group.id,
      eventType: "logistics.last-mile-planning.triage",
      dedupeKey: `logistics.last-mile-planning.triage:${group.id}:${reason}`,
      payload: {
        deliveryGroupId: group.id,
        consolidationPointId: group.consolidationPoint.id,
        reason,
        blockingDiscrepancyIds: group.blockingDiscrepancyIds,
        ...details,
      },
      now,
    });
  }
  return groups.length;
}

function tripIdFor(groups: PlanningGroup[]): string {
  return `trip:last-mile:${groups.map((group) => group.id).sort().map((id) => `${id.length}:${id}`).join("|")}`;
}

async function planBatch(input: {
  repository: LogisticsAutomationRepository;
  groups: PlanningGroup[];
  allGroups: PlanningGroup[];
  floorRate: Omit<FloorRateInputs, "distanceMeters" | "estimatedDurationMs">;
  capacity: number;
  osrmBaseUrl: string;
  routeCache: LogisticsRouteCache;
  fetchImpl?: typeof fetch;
  routePlanner: RoutePlanner;
  now: number;
}): Promise<{ saved: boolean; triaged: number; deferred: PlanningGroup[] }> {
  const { groups, now } = input;
  const origin: LogisticsWaypoint = { id: groups[0]!.consolidationPoint.id, location: groups[0]!.consolidationPoint.location };
  const stops = groups.map((group) => {
    if (group.destination.mode !== "home") throw new Error("Last-Mile planning requires home Delivery Groups");
    return { id: group.id, location: group.destination.location };
  });
  let proposed: ProposedLogisticsRoute;
  try {
    proposed = await input.routePlanner({
      baseUrl: input.osrmBaseUrl,
      origin,
      stops,
      cache: input.routeCache,
      now,
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });
  } catch {
    return {
      saved: false,
      triaged: await appendPlanningTriage(input.repository, groups, "route-unavailable", now),
      deferred: [],
    };
  }

  const cutoffAt = Math.min(...groups.map((group) => group.cutoffAt!));
  if (now + proposed.durationMs >= cutoffAt) {
    if (groups.length > 1) return { saved: false, triaged: 0, deferred: [groups.at(-1)!] };
    return {
      saved: false,
      triaged: await appendPlanningTriage(input.repository, groups, "route-cutoff-exceeded", now, {
        cutoffAt,
        routeDurationMs: proposed.durationMs,
      }),
      deferred: [],
    };
  }

  const eligibility = routeBatchingEligibility(
    groups.map((group) => group.id),
    input.allGroups.map(domainGroup),
    origin.id,
    groups.length,
  );
  const used = groups.reduce((sum, group) => sum + bagCount(group), 0);
  if (!eligibility.eligible || used > input.capacity) {
    return {
      saved: false,
      triaged: await appendPlanningTriage(input.repository, groups, "capacity-exceeded", now, {
        eligibilityReasons: eligibility.reasons,
        used,
        limit: input.capacity,
      }),
      deferred: [],
    };
  }

  const tripId = tripIdFor(groups);
  const route = routeSnapshot(tripId, origin, groups, proposed);
  const economics = lastMileRouteEconomics({
    optimizedRoute: {
      ...input.floorRate,
      distanceMeters: proposed.distanceMeters,
      estimatedDurationMs: proposed.durationMs,
    },
    groups: groups.map((group) => ({ deliveryGroupId: group.id, standaloneRoute: group.standaloneLastMile! })),
  });
  const earningSnapshot: LastMileEarningSnapshot = {
    optimizedTrip: true,
    runnerPayableKobo: economics.runnerPayableKobo,
    amountKobo: economics.runnerPayableKobo,
    customerChargesKobo: economics.customerChargesKobo,
    platformGainLossKobo: economics.platformGainLossKobo,
    groupCharges: economics.groupCharges,
    calculation: {
      optimizedTrip: true,
      groupCount: groups.length,
      distanceMeters: proposed.distanceMeters,
      durationMs: proposed.durationMs,
      floorRate: input.floorRate,
    },
  };
  const result = await input.repository.saveLastMileTrip({
    tripId,
    groupIds: groups.map((group) => group.id),
    sourcePlanIds: unique(groups.map((group) => group.planId)).sort(),
    route,
    capacity: { used, limit: input.capacity, unit: "bags" },
    load: {
      deliveryGroupIds: groups.map((group) => group.id),
      cartIds: groups.flatMap((group) => group.carts.map((cart) => cart.cartId)),
      bagCount: used,
      declaredVolumeCm3: groups.reduce((sum, group) => sum + group.carts.reduce((inner, cart) => inner + cart.declaredBagVolumeCm3, 0), 0),
    },
    earningSnapshot,
    cutoffAt,
    now,
  });
  if (result === "no-longer-eligible") {
    return {
      saved: false,
      triaged: await appendPlanningTriage(input.repository, groups, "group-changed", now),
      deferred: [],
    };
  }
  return { saved: result === "created", triaged: 0, deferred: [] };
}

function routeRevisionSnapshot(
  tripId: string,
  version: number,
  origin: LogisticsWaypoint,
  groups: PlanningGroup[],
  proposed: ProposedLogisticsRoute,
): LogisticsRoute {
  const base = routeSnapshot(tripId, origin, groups, proposed);
  return {
    ...base,
    version,
    stops: base.stops.map((stop) => ({ ...stop, id: `stop:${tripId}:v${version}:${stop.sequence}` })),
  };
}

async function planRouteRevision(input: {
  repository: LogisticsAutomationRepository;
  target: DispatchTripSnapshot;
  addedGroup: PlanningGroup;
  allGroups: PlanningGroup[];
  floorRate: Omit<FloorRateInputs, "distanceMeters" | "estimatedDurationMs">;
  capacity: number;
  osrmBaseUrl: string;
  routeCache: LogisticsRouteCache;
  fetchImpl?: typeof fetch;
  routePlanner: RoutePlanner;
  now: number;
}): Promise<{ revised: boolean; triaged: number }> {
  const { target, addedGroup, now } = input;
  if (!target.route || !target.lastMilePlan) {
    return { revised: false, triaged: await appendPlanningTriage(input.repository, [addedGroup], "route-revision-unavailable", now, { tripId: target.id }) };
  }
  const groups = [...target.groups, addedGroup];
  const origin: LogisticsWaypoint = { id: target.route.originPointId, location: addedGroup.consolidationPoint.location };
  const stops = groups.map((group) => {
    if (group.destination.mode !== "home") throw new Error("Last-Mile planning requires home Delivery Groups");
    return { id: group.id, location: group.destination.location };
  });
  let proposed: ProposedLogisticsRoute;
  try {
    proposed = await input.routePlanner({
      baseUrl: input.osrmBaseUrl,
      origin,
      stops,
      cache: input.routeCache,
      now,
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });
  } catch {
    return { revised: false, triaged: await appendPlanningTriage(input.repository, [addedGroup], "route-unavailable", now, { tripId: target.id }) };
  }
  const cutoffAt = Math.min(...groups.map((group) => group.cutoffAt!));
  if (now + proposed.durationMs >= cutoffAt) {
    return {
      revised: false,
      triaged: await appendPlanningTriage(input.repository, [addedGroup], "route-cutoff-exceeded", now, {
        tripId: target.id, cutoffAt, routeDurationMs: proposed.durationMs,
      }),
    };
  }
  const used = groups.reduce((sum, group) => sum + bagCount(group), 0);
  const eligibility = routeBatchingEligibility(groups.map((group) => group.id), input.allGroups.map(domainGroup), origin.id, groups.length);
  if (!eligibility.eligible || used > input.capacity) {
    return {
      revised: false,
      triaged: await appendPlanningTriage(input.repository, [addedGroup], "capacity-exceeded", now, {
        tripId: target.id, eligibilityReasons: eligibility.reasons, used, limit: input.capacity,
      }),
    };
  }
  const route = routeRevisionSnapshot(target.id, target.route.version + 1, origin, groups, proposed);
  const economics = lastMileRouteEconomics({
    optimizedRoute: { ...input.floorRate, distanceMeters: proposed.distanceMeters, estimatedDurationMs: proposed.durationMs },
    groups: groups.map((group) => ({ deliveryGroupId: group.id, standaloneRoute: group.standaloneLastMile! })),
  });
  const earningSnapshot: LastMileEarningSnapshot = {
    optimizedTrip: true,
    runnerPayableKobo: economics.runnerPayableKobo,
    amountKobo: economics.runnerPayableKobo,
    customerChargesKobo: economics.customerChargesKobo,
    platformGainLossKobo: economics.platformGainLossKobo,
    groupCharges: economics.groupCharges,
    calculation: {
      optimizedTrip: true,
      groupCount: groups.length,
      distanceMeters: proposed.distanceMeters,
      durationMs: proposed.durationMs,
      floorRate: input.floorRate,
    },
  };
  const result = await input.repository.saveLastMileRouteRevision({
    tripId: target.id,
    revision: route.version,
    addedDeliveryGroupId: addedGroup.id,
    groupIds: groups.map((group) => group.id),
    sourcePlanIds: unique(groups.map((group) => group.planId)).sort(),
    oldRoute: target.route,
    route,
    oldEarningSnapshot: target.lastMilePlan.earningSnapshot,
    earningSnapshot,
    oldCapacity: target.lastMilePlan.capacity,
    capacity: { used, limit: input.capacity, unit: "bags" },
    oldLoad: target.lastMilePlan.load,
    load: {
      deliveryGroupIds: groups.map((group) => group.id),
      cartIds: groups.flatMap((group) => group.carts.map((cart) => cart.cartId)),
      bagCount: used,
      declaredVolumeCm3: groups.reduce((sum, group) => sum + group.carts.reduce((inner, cart) => inner + cart.declaredBagVolumeCm3, 0), 0),
    },
    cutoffAt,
    actorId: "logistics-automation",
    reason: "delivery-group-added-before-pickup",
    now,
  });
  if (result === "no-longer-eligible") {
    return { revised: false, triaged: await appendPlanningTriage(input.repository, [addedGroup], "group-changed", now, { tripId: target.id }) };
  }
  return { revised: result === "created", triaged: 0 };
}

async function planLastMile(
  options: ScheduledLogisticsAutomationOptions,
  now: number,
  routePlanner: RoutePlanner,
  summary: LogisticsAutomationSummary,
): Promise<void> {
  const candidates = await options.repository.planningGroups(now);
  const eligible: PlanningGroup[] = [];
  for (const group of candidates) {
    const problem = groupReadinessProblem(group, now);
    if (problem) summary.planningTriages += await appendPlanningTriage(options.repository, [group], problem, now);
    else eligible.push(group);
  }

  const cohorts = new Map<string, PlanningGroup[]>();
  for (const group of eligible) {
    const key = `${group.consolidationPoint.id}|${group.serviceDay}`;
    const cohort = cohorts.get(key) ?? [];
    cohort.push(group);
    cohorts.set(key, cohort);
  }

  let targets: DispatchTripSnapshot[] | null = null;
  for (const cohort of cohorts.values()) {
    cohort.sort((left, right) => left.cutoffAt! - right.cutoffAt! || left.id.localeCompare(right.id));
    const contracts = await options.repository.lastMileContracts(cohort[0]!.consolidationPoint.id, now);
    const floorRates = unique(contracts.map((contract) => JSON.stringify(contract.floorRate ?? null)));
    const capacities = contracts.map((contract) => contract.bagCapacity);
    if (contracts.length === 0 || floorRates.length !== 1 || floorRates[0] === "null" ||
        capacities.some((capacity) => !Number.isSafeInteger(capacity) || capacity! <= 0)) {
      summary.planningTriages += await appendPlanningTriage(options.repository, cohort, "vehicle-capacity-unavailable", now);
      continue;
    }
    const floorRate = JSON.parse(floorRates[0]!) as Omit<FloorRateInputs, "distanceMeters" | "estimatedDurationMs">;
    const capacity = Math.min(...capacities.map((capacity) => capacity!));
    if (targets === null) targets = await options.repository.replanningTrips(now);
    for (const group of cohort) {
      const compatible = targets.filter((target) => target.leg === "last-mile" && target.route && target.lastMilePlan &&
        target.groups.length > 0 && target.groups.every((candidate) => candidate.consolidationPoint.id === group.consolidationPoint.id &&
          candidate.serviceDay === group.serviceDay) && !target.groups.some((candidate) => candidate.id === group.id));
      const target = compatible.filter((candidate) => {
        if (candidate.manifestLockedAt !== undefined || (candidate.status !== "proposed" && candidate.status !== "dispatching")) return false;
        if (!candidate.broadcastAt || !candidate.policy) return true;
        return dispatchPhaseAt(candidate.policy, candidate.broadcastAt, now) !== "expired";
      }).sort((left, right) => left.id.localeCompare(right.id))[0];
      if (target) {
        const result = await planRouteRevision({
          repository: options.repository,
          target,
          addedGroup: group,
          allGroups: [...target.groups, ...cohort],
          floorRate,
          capacity,
          osrmBaseUrl: options.osrmBaseUrl,
          routeCache: options.routeCache,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          routePlanner,
          now,
        });
        if (result.revised) {
          summary.revisedTrips += 1;
          targets = await options.repository.replanningTrips(now);
        }
        summary.planningTriages += result.triaged;
        continue;
      }
      const assigned = compatible.find((candidate) => candidate.status === "assigned" && candidate.manifestLockedAt === undefined);
      if (assigned) {
        summary.planningTriages += await appendPlanningTriage(options.repository, [group], "assigned-trip-review-required", now, { tripId: assigned.id });
      }
      const result = await planBatch({
        repository: options.repository,
        groups: [group],
        allGroups: cohort,
        floorRate,
        capacity,
        osrmBaseUrl: options.osrmBaseUrl,
        routeCache: options.routeCache,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        routePlanner,
        now,
      });
      if (result.saved) {
        summary.plannedTrips += 1;
        targets = await options.repository.replanningTrips(now);
      }
      summary.planningTriages += result.triaged;
    }
  }
}

function validMapRoute(route: LogisticsRoute | null, leg: AutomationLeg): route is LogisticsRoute {
  if (!route) return false;
  const parsed = LogisticsRouteSchema.safeParse(route);
  if (!parsed.success || parsed.data.leg !== leg) return false;
  if (leg === "first-mile") return parsed.data.stops.length >= 1 && parsed.data.geometry.coordinates.length >= 2;
  return parsed.data.stops.length >= 2 && parsed.data.geometry.coordinates.length >= 2;
}

async function appendDispatchTriage(
  repository: LogisticsAutomationRepository,
  trip: DispatchTripSnapshot,
  reason: string,
  now: number,
): Promise<void> {
  await repository.appendOutbox({
    id: `outbox:dispatch-triage:${trip.id}:${reason}`,
    aggregateType: "fulfillment-trip",
    aggregateId: trip.id,
    eventType: "logistics.dispatch.triage",
    dedupeKey: `logistics.dispatch.triage:${trip.id}:${reason}`,
    payload: { tripId: trip.id, leg: trip.leg, marketId: trip.marketId, reason },
    now,
  });
}

function baseLoad(trip: DispatchTripSnapshot): Record<string, unknown> {
  return {
    deliveryGroupIds: trip.groups.map((group) => group.id),
    cartIds: trip.groups.flatMap((group) => group.carts.map((cart) => cart.cartId)),
    bagCount: trip.groups.reduce((sum, group) => sum + bagCount(group), 0),
    declaredVolumeCm3: trip.groups.reduce((sum, group) => sum + group.carts.reduce((inner, cart) => inner + cart.declaredBagVolumeCm3, 0), 0),
  };
}

function offerEconomics(
  trip: DispatchTripSnapshot,
  contract: DispatchContract,
): { load: Record<string, unknown>; capacity: CapacitySnapshot; earningSnapshot: Record<string, unknown> } | null {
  if (trip.leg === "first-mile") {
    const consignmentCount = trip.route!.stops.filter((stop) => stop.kind === "pickup").length;
    if (consignmentCount <= 0 || !Number.isSafeInteger(contract.fixedConsignmentFeeKobo)) return null;
    const runnerPayableKobo = consignmentCount * contract.fixedConsignmentFeeKobo!;
    if (!Number.isSafeInteger(runnerPayableKobo) || runnerPayableKobo < 0) return null;
    return {
      load: { ...baseLoad(trip), consignmentCount },
      capacity: { used: consignmentCount, limit: consignmentCount, unit: "consignments" },
      earningSnapshot: {
        contractId: contract.id,
        runnerPayableKobo,
        amountKobo: runnerPayableKobo,
        calculation: { fixedConsignmentFeeKobo: contract.fixedConsignmentFeeKobo, consignmentCount },
      },
    };
  }
  if (trip.leg === "second-mile") {
    const load = trip.secondMileLoad;
    const rate = contract.rate;
    const weightCapacityKg = contract.weightCapacityKg;
    const volumeCapacityCm3 = contract.volumeCapacityCm3;
    if (!load || !rate || load.referenceWeightKg <= 0 || load.actualWeightKg === null || load.actualWeightKg <= 0 ||
        load.actualVolumeCm3 === null || load.actualVolumeCm3 <= 0 || load.weightCapacityKg === null || load.volumeCapacityCm3 === null ||
        weightCapacityKg === undefined || weightCapacityKg <= 0 || volumeCapacityCm3 === undefined || volumeCapacityCm3 <= 0 ||
        load.actualWeightKg > weightCapacityKg || load.actualVolumeCm3 > volumeCapacityCm3 ||
        (trip.fixedRunnerPayableKobo === null && (load.actualWeightKg > load.weightCapacityKg || load.actualVolumeCm3 > load.volumeCapacityCm3))) return null;
    const normalizedKoboPerKgKm = rate.amountKobo / (rate.weightAmount * rate.weightUnitKg * rate.distanceKm);
    const runnerPayableKobo = trip.fixedRunnerPayableKobo ?? Math.ceil(load.referenceWeightKg * (trip.route!.distanceMeters / 1_000) * normalizedKoboPerKgKm);
    if (!Number.isSafeInteger(runnerPayableKobo) || runnerPayableKobo < 0) return null;
    return {
      load: {
        secondMileLoadId: load.id,
        palletId: load.palletId,
        palletIds: load.palletIds,
        cartIds: load.cartIds,
        bagCount: load.bagCount,
        declaredVolumeCm3: load.declaredVolumeCm3,
        actualWeightKg: load.actualWeightKg,
        actualVolumeCm3: load.actualVolumeCm3,
        referenceWeightKg: load.referenceWeightKg,
      },
      capacity: { used: load.actualWeightKg, limit: weightCapacityKg, unit: "kg" },
      earningSnapshot: {
        contractId: contract.id,
        runnerPayableKobo,
        amountKobo: runnerPayableKobo,
        calculation: trip.payableSnapshot ?? { referenceWeightKg: load.referenceWeightKg, routeKm: trip.route!.distanceMeters / 1_000, rate },
      },
    };
  }
  const plan = trip.lastMilePlan;
  if (!plan || plan.capacity.used > plan.capacity.limit || !Number.isSafeInteger(contract.bagCapacity) || contract.bagCapacity! < plan.capacity.used) {
    return null;
  }
  const actualCapacity = { used: plan.capacity.used, limit: contract.bagCapacity!, unit: "bags" as const };
  return {
    load: structuredClone(plan.load),
    capacity: actualCapacity,
    earningSnapshot: {
      ...structuredClone(plan.earningSnapshot),
      contractId: contract.id,
      runnerPayableKobo: plan.earningSnapshot.runnerPayableKobo,
      amountKobo: plan.earningSnapshot.runnerPayableKobo,
    },
  };
}

async function broadcastDispatches(
  repository: LogisticsAutomationRepository,
  now: number,
  summary: LogisticsAutomationSummary,
): Promise<void> {
  const trips = await repository.dispatchTrips(now);
  for (const trip of trips) {
    if (!trip.marketId || !trip.policy || !validMapRoute(trip.route, trip.leg) ||
        (trip.leg === "last-mile" && !trip.lastMilePlan)) {
      await appendDispatchTriage(repository, trip, "incomplete-dispatch-context", now);
      summary.dispatchTriages += 1;
      continue;
    }
    if (trip.leg === "last-mile") {
      const plannedGroups = [...trip.lastMilePlan!.groupIds].sort();
      const actualGroups = trip.groups.map((group) => group.id).sort();
      if (JSON.stringify(plannedGroups) !== JSON.stringify(actualGroups)) {
        await appendDispatchTriage(repository, trip, "last-mile-plan-mismatch", now);
        summary.dispatchTriages += 1;
        continue;
      }
    }

    const policy = trip.policy;
    const broadcastAt = trip.broadcastAt ?? Math.min(now, ...trip.offers.map((offer) => offer.offeredAt));
    const phase = dispatchPhaseAt(policy, broadcastAt, now);
    const expiresAt = broadcastAt + policy.advantageWindowMs + policy.openWindowMs;
    const channels: RunnerChannel[] = phase === "preferred" ? [policy.preferredChannel] : ["internal", ...(policy.gigEnabled ? ["gig" as const] : [])];
    const priorOffers = new Set(trip.offers.map((offer) => `${offer.runnerId}:${offer.routeVersion ?? 1}`));
    const offers: DispatchOfferWrite[] = [];
    if (phase !== "expired") {
      for (const contract of trip.contracts) {
        if (contract.leg !== trip.leg || priorOffers.has(`${contract.runnerId}:${trip.route.version}`) || !channels.includes(contract.channel) ||
            (phase === "preferred" && trip.preferredRunnerId && contract.runnerId !== trip.preferredRunnerId) ||
            (contract.channel === "gig" && !policy.gigEnabled)) continue;
        const economics = offerEconomics(trip, contract);
        if (!economics) continue;
        offers.push({
          id: `dispatch-offer:${trip.id}:v${trip.route.version}:${contract.runnerId}`,
          tripId: trip.id,
          runnerId: contract.runnerId,
          runnerChannel: contract.channel,
          channelPreference: phase === "preferred" ? policy.preferredChannel : "any",
          offeredAt: broadcastAt,
          expiresAt,
          routeSnapshot: {
            route: trip.route,
            policySnapshot: {
              preferredChannel: policy.preferredChannel,
              gigEnabled: policy.gigEnabled,
              advantageWindowMs: policy.advantageWindowMs,
              openWindowMs: policy.openWindowMs,
            },
            broadcastAt,
            load: economics.load,
            capacity: economics.capacity,
            earningSnapshot: economics.earningSnapshot,
          },
        });
      }
    }
    const result = await repository.saveDispatchBroadcast({
      tripId: trip.id,
      now,
      broadcastAt,
      offers,
      expireUnassigned: phase === "expired",
    });
    summary.offersCreated += result.offersCreated;
    summary.offersExpired += result.offersExpired;
    if (result.exceptionCreated) summary.dispatchExceptions += 1;
  }
}

export async function runScheduledLogisticsAutomation(
  options: ScheduledLogisticsAutomationOptions,
  routePlanner: RoutePlanner = planProposedRunnerRoute,
): Promise<LogisticsAutomationSummary> {
  const now = options.now ?? Date.now();
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("Logistics automation requires a valid timestamp");
  const summary: LogisticsAutomationSummary = {
    plannedTrips: 0,
    revisedTrips: 0,
    planningTriages: 0,
    offersCreated: 0,
    offersExpired: 0,
    dispatchTriages: 0,
    dispatchExceptions: 0,
    assignmentsCreated: 0,
  };
  await planLastMile(options, now, routePlanner, summary);
  await broadcastDispatches(options.repository, now, summary);
  return summary;
}

export async function runPostgresScheduledLogisticsAutomation(
  options: PostgresScheduledLogisticsAutomationOptions,
): Promise<LogisticsAutomationSummary> {
  const now = options.now ?? Date.now();
  await planPendingSecondMileLoads(options.db, now, options.presence);
  const routeCache = options.routeCache ?? new PostgresLogisticsRouteCache(options.db);
  await planSitewideSecondMileTrips({
    db: options.db,
    now,
    osrmBaseUrl: options.osrmBaseUrl,
    routeCache,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.presence ? { presence: options.presence } : {}),
  });
  return runScheduledLogisticsAutomation({
    repository: new PostgresLogisticsAutomationRepository(options.db, options.redis),
    osrmBaseUrl: options.osrmBaseUrl,
    routeCache,
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
}
