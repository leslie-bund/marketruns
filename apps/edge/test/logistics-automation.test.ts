import { describe, expect, it } from "vitest";
import type { LogisticsRoute } from "@market-runs/proto";
import type { FloorRateInputs } from "@market-runs/domain";
import type { LogisticsRouteCache, ProposedLogisticsRoute } from "../src/logistics/route-planner.js";
import {
  runScheduledLogisticsAutomation,
  type AutomationOutboxWrite,
  type DispatchBroadcastWrite,
  type DispatchContract,
  type DispatchTripSnapshot,
  type LastMileTripWrite,
  type LastMileRouteRevisionWrite,
  type LogisticsAutomationRepository,
  type PlanningGroup,
} from "../src/logistics/automation.js";

const NOW = 1_800_000_000_000;

class RouteCache implements LogisticsRouteCache {
  readonly values = new Map<string, ProposedLogisticsRoute>();
  async read(key: string) { return this.values.get(key) ?? null; }
  async write(route: ProposedLogisticsRoute) { this.values.set(route.cacheKey, route); }
}

function standalone(distanceMeters: number, estimatedDurationMs: number): FloorRateInputs {
  return { distanceMeters, estimatedDurationMs, baseKobo: 1_000, perKilometerKobo: 100, perMinuteKobo: 10 };
}

function group(id: string, bagCount: number, latitude: number): PlanningGroup {
  return {
    id,
    buyerId: `buyer:${id}`,
    planId: `plan:${id}`,
    consolidationPoint: {
      id: "consolidation:main",
      marketId: "market:main",
      location: { latitude: 6.5, longitude: 3.3 },
      operationalState: "active",
      verification: "verified",
      verificationDueAt: NOW + 60 * 60_000,
    },
    destination: {
      mode: "home",
      address: `Home ${id}`,
      location: { latitude, longitude: 3.31 },
    },
    serviceDay: "2027-01-15",
    lockedAt: NOW - 10_000,
    cutoffAt: NOW + 60 * 60_000,
    standaloneLastMile: standalone(10_000, 600_000),
    blockingDiscrepancyIds: [],
    carts: [{
      cartId: `cart:${id}`,
      marketId: "market:main",
      buyerId: `buyer:${id}`,
      paymentStatus: "paid",
      preparationStatus: "ready-for-collection",
      bagCount,
      declaredBagVolumeCm3: bagCount * 1_000,
    }],
  };
}

function lastMileContract(runnerId = "runner:internal", channel: "internal" | "gig" = "internal"): DispatchContract {
  return {
    id: `contract:${runnerId}`,
    runnerId,
    leg: "last-mile",
    channel,
    floorRate: { baseKobo: 1_000, perKilometerKobo: 100, perMinuteKobo: 10 },
    bagCapacity: 5,
  };
}

class RepositoryFake implements LogisticsAutomationRepository {
  readonly groups: PlanningGroup[] = [];
  readonly contracts: DispatchContract[] = [lastMileContract()];
  readonly trips: DispatchTripSnapshot[] = [];
  readonly offers: Array<DispatchBroadcastWrite["offers"][number]> = [];
  readonly outbox: AutomationOutboxWrite[] = [];
  readonly lastMileWrites: LastMileTripWrite[] = [];
  readonly revisionWrites: LastMileRouteRevisionWrite[] = [];
  replanningReads = 0;

  async planningGroups() {
    const planned = new Set(this.trips.filter((trip) => trip.leg === "last-mile" && trip.status !== "cancelled")
      .flatMap((trip) => trip.lastMilePlan?.groupIds ?? []));
    return structuredClone(this.groups.filter((candidate) => !planned.has(candidate.id)));
  }

  async lastMileContracts() { return structuredClone(this.contracts.filter((contract) => contract.leg === "last-mile")); }

  async saveLastMileTrip(write: LastMileTripWrite) {
    if (this.trips.some((trip) => trip.id === write.tripId)) return "already-exists" as const;
    const selected = this.groups.filter((candidate) => write.groupIds.includes(candidate.id));
    if (selected.length !== write.groupIds.length || selected.some((candidate) =>
      candidate.lockedAt === undefined || candidate.blockingDiscrepancyIds.length > 0 || candidate.carts.length === 0 ||
      candidate.carts.some((cart) => cart.paymentStatus !== "paid" || cart.preparationStatus !== "ready-for-collection"))) {
      return "no-longer-eligible" as const;
    }
    const planId = selected[0]!.planId;
    for (const candidate of selected) candidate.planId = planId;
    this.lastMileWrites.push(structuredClone(write));
    this.trips.push({
      id: write.tripId,
      planId,
      leg: "last-mile",
      status: "proposed",
      marketId: "market:main",
      route: write.route,
      policy: {
        marketId: "market:main",
        leg: "last-mile",
        preferredChannel: "internal",
        gigEnabled: false,
        advantageWindowMs: 120_000,
        openWindowMs: 480_000,
      },
      contracts: structuredClone(this.contracts),
      offers: [],
      broadcastAt: null,
      groups: structuredClone(selected),
      secondMileLoad: null,
      lastMilePlan: {
        groupIds: [...write.groupIds],
        capacity: write.capacity,
        load: write.load,
        earningSnapshot: write.earningSnapshot,
      },
    });
    this.outbox.push({
      id: `outbox:${write.tripId}`,
      aggregateType: "fulfillment-trip",
      aggregateId: write.tripId,
      eventType: "logistics.last-mile-trip.planned",
      dedupeKey: `logistics.last-mile-trip.planned:${write.tripId}`,
      payload: { groupIds: write.groupIds, earningSnapshot: write.earningSnapshot },
      now: write.now,
    });
    return "created" as const;
  }

  async replanningTrips() {
    this.replanningReads += 1;
    return structuredClone(this.trips.filter((trip) => trip.leg === "last-mile" &&
      ["proposed", "dispatching", "assigned", "in-progress"].includes(trip.status)));
  }

  async saveLastMileRouteRevision(write: LastMileRouteRevisionWrite) {
    if (this.revisionWrites.some((revision) => revision.tripId === write.tripId && revision.revision === write.revision)) {
      return "already-exists" as const;
    }
    const trip = this.trips.find((candidate) => candidate.id === write.tripId);
    if (!trip || (trip.status !== "proposed" && trip.status !== "dispatching") || trip.manifestLockedAt !== undefined ||
        trip.route?.version !== write.oldRoute.version) return "no-longer-eligible" as const;
    const selected = this.groups.filter((candidate) => write.groupIds.includes(candidate.id));
    if (selected.length !== write.groupIds.length) return "no-longer-eligible" as const;
    for (const candidate of selected) candidate.planId = trip.planId;
    for (const offer of trip.offers) if (offer.status === "open") offer.status = "expired";
    trip.route = structuredClone(write.route);
    trip.groups = structuredClone(selected);
    trip.lastMilePlan = {
      groupIds: [...write.groupIds], capacity: write.capacity, load: write.load, earningSnapshot: write.earningSnapshot,
    };
    this.revisionWrites.push(structuredClone(write));
    this.outbox.push({
      id: `outbox:route-revision:${write.tripId}:${write.revision}`,
      aggregateType: "fulfillment-trip",
      aggregateId: write.tripId,
      eventType: "logistics.last-mile-route.revised",
      dedupeKey: `logistics.last-mile-route.revised:${write.tripId}:${write.revision}`,
      payload: {
        tripId: write.tripId, revision: write.revision, addedDeliveryGroupId: write.addedDeliveryGroupId,
        oldRouteVersion: write.oldRoute.version, newRouteVersion: write.route.version,
        oldRunnerPayableKobo: write.oldEarningSnapshot.runnerPayableKobo,
        newRunnerPayableKobo: write.earningSnapshot.runnerPayableKobo,
      },
      now: write.now,
    });
    return "created" as const;
  }

  async appendOutbox(write: AutomationOutboxWrite) {
    if (!this.outbox.some((event) => event.dedupeKey === write.dedupeKey)) this.outbox.push(structuredClone(write));
  }

  async dispatchTrips() {
    return structuredClone(this.trips.filter((trip) => trip.status === "proposed" || trip.status === "dispatching")
      .map((trip) => trip.leg === "last-mile"
        ? { ...trip, contracts: this.contracts.filter((contract) => contract.leg === "last-mile") }
        : trip));
  }

  async saveDispatchBroadcast(write: DispatchBroadcastWrite) {
    const trip = this.trips.find((candidate) => candidate.id === write.tripId);
    if (!trip || trip.status === "assigned") return { offersCreated: 0, offersExpired: 0, exceptionCreated: false };
    trip.status = "dispatching";
    trip.broadcastAt = write.broadcastAt;
    let offersCreated = 0;
    for (const offer of write.offers) {
      const routeVersion = Number((offer.routeSnapshot.route as { version?: number }).version ?? 1);
      if (this.offers.some((existing) => existing.tripId === offer.tripId && existing.runnerId === offer.runnerId &&
          Number((existing.routeSnapshot.route as { version?: number }).version ?? 1) === routeVersion)) continue;
      this.offers.push(structuredClone(offer));
      trip.offers.push({ id: offer.id, runnerId: offer.runnerId, status: "open", offeredAt: offer.offeredAt, routeVersion });
      offersCreated += 1;
      this.outbox.push({
        id: `outbox:${offer.id}`,
        aggregateType: "fulfillment-trip",
        aggregateId: offer.tripId,
        eventType: "logistics.runner-offer.created",
        dedupeKey: `logistics.runner-offer.created:${offer.id}`,
        payload: { offerId: offer.id, tripId: offer.tripId },
        now: write.now,
      });
    }
    let offersExpired = 0;
    let exceptionCreated = false;
    if (write.expireUnassigned) {
      exceptionCreated = !this.outbox.some((event) => event.dedupeKey === `logistics.dispatch.unassigned:${trip.id}`);
      for (const offer of trip.offers) {
        if (offer.status === "open") {
          offer.status = "expired";
          offersExpired += 1;
        }
      }
      if (exceptionCreated) this.outbox.push({
        id: `outbox:unassigned:${trip.id}`,
        aggregateType: "fulfillment-trip",
        aggregateId: trip.id,
        eventType: "logistics.dispatch.unassigned",
        dedupeKey: `logistics.dispatch.unassigned:${trip.id}`,
        payload: { tripId: trip.id },
        now: write.now,
      });
    }
    return { offersCreated, offersExpired, exceptionCreated };
  }
}

function osrmFetch(): typeof fetch {
  return async (input) => {
    const waypointCount = new URL(String(input)).pathname.split("/").at(-1)!.split(";").length;
    return Response.json({
      code: "Ok",
      trips: [{
        distance: waypointCount === 2 ? 10_000 : 12_400,
        duration: waypointCount === 2 ? 600 : 1_020.4,
        geometry: { coordinates: [[3.3, 6.5], [3.31, 6.52], [3.31, 6.51]] },
      }],
      waypoints: waypointCount === 3
        ? [{ waypoint_index: 0 }, { waypoint_index: 2 }, { waypoint_index: 1 }]
        : Array.from({ length: waypointCount }, (_, waypoint_index) => ({ waypoint_index })),
    });
  };
}

function run(repository: RepositoryFake, now = NOW) {
  return runScheduledLogisticsAutomation({
    repository,
    osrmBaseUrl: "https://osrm.test",
    routeCache: new RouteCache(),
    fetchImpl: osrmFetch(),
    now,
  });
}

describe("scheduled Last-Mile planning", () => {
  it("plans route v1 then appends the second group through a recalculated v2 revision and is idempotent", async () => {
    const repository = new RepositoryFake();
    repository.groups.push(group("group:a", 2, 6.51), group("group:b", 2, 6.52));
    const chargesBefore = repository.groups.map((candidate) => candidate.standaloneLastMile);

    const first = await run(repository);

    expect(first.plannedTrips).toBe(1);
    expect(first.revisedTrips).toBe(1);
    expect(repository.lastMileWrites).toHaveLength(1);
    expect(repository.lastMileWrites[0]).toMatchObject({ groupIds: ["group:a"], route: { version: 1 } });
    expect(repository.lastMileWrites[0]!.earningSnapshot.runnerPayableKobo).toBe(2_100);
    expect(repository.revisionWrites).toHaveLength(1);
    const write = repository.revisionWrites[0]!;
    expect(write.groupIds).toEqual(["group:a", "group:b"]);
    expect(write.oldRoute.version).toBe(1);
    expect(write.route.version).toBe(2);
    expect(write.route.stops.map((stop) => stop.deliveryGroupId ?? stop.pointId)).toEqual([
      "consolidation:main", "group:b", "group:a",
    ]);
    expect(write.route.geometry.coordinates).toHaveLength(3);
    expect(write.oldEarningSnapshot.runnerPayableKobo).toBe(2_100);
    expect(write.earningSnapshot).toMatchObject({
      runnerPayableKobo: 2_411,
      customerChargesKobo: 4_200,
      platformGainLossKobo: 1_789,
      optimizedTrip: true,
    });
    expect(write.capacity).toEqual({ used: 4, limit: 5, unit: "bags" });
    expect(repository.groups.map((candidate) => candidate.standaloneLastMile)).toEqual(chargesBefore);
    expect(repository.trips.filter((trip) => trip.status === "assigned")).toHaveLength(0);
    expect(repository.replanningReads).toBe(3);

    const retry = await run(repository);
    expect(retry.plannedTrips).toBe(0);
    expect(retry.revisedTrips).toBe(0);
    expect(repository.lastMileWrites).toHaveLength(1);
    expect(repository.revisionWrites).toHaveLength(1);
    expect(repository.trips.filter((trip) => trip.leg === "last-mile")).toHaveLength(1);
    expect(repository.outbox.filter((event) => event.eventType === "logistics.last-mile-trip.planned")).toHaveLength(1);
  });

  it("reads replanning candidates once when no planning mutation commits", async () => {
    const repository = new RepositoryFake();
    repository.groups.push(
      group("group:oversized-a", 6, 6.51),
      group("group:oversized-b", 6, 6.52),
      group("group:oversized-c", 6, 6.53),
    );

    const result = await run(repository);

    expect(result.plannedTrips).toBe(0);
    expect(result.revisedTrips).toBe(0);
    expect(result.planningTriages).toBe(3);
    expect(repository.replanningReads).toBe(1);
  });

  it("refuses a group that cannot fit any eligible vehicle and records triage", async () => {
    const repository = new RepositoryFake();
    repository.groups.push(group("group:oversized", 6, 6.51));

    const result = await run(repository);

    expect(result.plannedTrips).toBe(0);
    expect(result.planningTriages).toBe(1);
    expect(repository.trips).toHaveLength(0);
    expect(repository.outbox).toContainEqual(expect.objectContaining({
      eventType: "logistics.last-mile-planning.triage",
      payload: expect.objectContaining({ deliveryGroupId: "group:oversized", reason: "capacity-exceeded", used: 6, limit: 5 }),
    }));
  });

  it("refuses routes that miss the effective cutoff without inventing a trip", async () => {
    const repository = new RepositoryFake();
    repository.groups.push({ ...group("group:late", 1, 6.51), cutoffAt: NOW + 1_000 });

    const result = await run(repository);

    expect(result.plannedTrips).toBe(0);
    expect(repository.trips).toHaveLength(0);
    expect(repository.outbox).toContainEqual(expect.objectContaining({
      eventType: "logistics.last-mile-planning.triage",
      payload: expect.objectContaining({ reason: "route-cutoff-exceeded", cutoffAt: NOW + 1_000 }),
    }));
  });

  it("leaves an explicit exception when OSRM cannot supply a trustworthy route", async () => {
    const repository = new RepositoryFake();
    repository.groups.push(group("group:no-route", 1, 6.51));

    const result = await runScheduledLogisticsAutomation({
      repository,
      osrmBaseUrl: "https://osrm.test",
      routeCache: new RouteCache(),
      fetchImpl: async () => new Response("unavailable", { status: 503 }),
      now: NOW,
    });

    expect(result.plannedTrips).toBe(0);
    expect(repository.trips).toHaveLength(0);
    expect(repository.outbox).toContainEqual(expect.objectContaining({
      eventType: "logistics.last-mile-planning.triage",
      payload: expect.objectContaining({ deliveryGroupId: "group:no-route", reason: "route-unavailable" }),
    }));
  });

  it("does not plan a locked ready group with an unresolved blocking discrepancy", async () => {
    const repository = new RepositoryFake();
    repository.groups.push({ ...group("group:discrepancy", 1, 6.51), blockingDiscrepancyIds: ["discrepancy:open"] });

    const result = await run(repository);

    expect(result.plannedTrips).toBe(0);
    expect(repository.trips).toHaveLength(0);
    expect(repository.outbox).toContainEqual(expect.objectContaining({
      eventType: "logistics.last-mile-planning.triage",
      payload: expect.objectContaining({ reason: "blocking-discrepancy", blockingDiscrepancyIds: ["discrepancy:open"] }),
    }));
  });

  it("leaves the prior route untouched when an addition exceeds capacity", async () => {
    const repository = new RepositoryFake();
    repository.groups.push(group("group:a", 2, 6.51));
    await run(repository);
    const before = structuredClone(repository.trips[0]!);
    repository.groups.push(group("group:b", 4, 6.52));

    const result = await run(repository);

    expect(result.revisedTrips).toBe(0);
    expect(result.plannedTrips).toBe(0);
    expect(repository.revisionWrites).toHaveLength(0);
    expect(repository.trips).toHaveLength(1);
    expect(repository.trips[0]).toEqual(before);
    expect(repository.outbox).toContainEqual(expect.objectContaining({
      eventType: "logistics.last-mile-planning.triage",
      payload: expect.objectContaining({ deliveryGroupId: "group:b", reason: "capacity-exceeded", tripId: before.id }),
    }));
  });

  it("forms a new trip for later groups after manifest lock", async () => {
    const repository = new RepositoryFake();
    repository.groups.push(group("group:a", 2, 6.51));
    await run(repository);
    repository.trips[0]!.status = "in-progress";
    repository.trips[0]!.manifestLockedAt = NOW;
    const originalRoute = structuredClone(repository.trips[0]!.route);
    repository.groups.push(group("group:b", 2, 6.52));

    const result = await run(repository, NOW + 1_000);

    expect(result.plannedTrips).toBe(1);
    expect(result.revisedTrips).toBe(0);
    expect(repository.trips).toHaveLength(2);
    expect(repository.trips[0]!.route).toEqual(originalRoute);
    expect(repository.revisionWrites).toHaveLength(0);
  });

  it("does not revise an assigned pre-pickup trip without runner re-confirmation", async () => {
    const repository = new RepositoryFake();
    repository.groups.push(group("group:a", 2, 6.51));
    await run(repository);
    repository.trips[0]!.status = "assigned";
    const accepted = structuredClone(repository.trips[0]!.lastMilePlan);
    repository.groups.push(group("group:b", 2, 6.52));

    const result = await run(repository, NOW + 1_000);

    expect(result.plannedTrips).toBe(1);
    expect(result.revisedTrips).toBe(0);
    expect(repository.trips[0]!.lastMilePlan).toEqual(accepted);
    expect(repository.outbox).toContainEqual(expect.objectContaining({
      eventType: "logistics.last-mile-planning.triage",
      payload: expect.objectContaining({ reason: "assigned-trip-review-required", tripId: repository.trips[0]!.id }),
    }));
  });
});


describe("scheduled dispatch broadcast", () => {
  it("moves from preferred to all enabled channels without resetting the trip window or enabling Gig", async () => {
    const repository = new RepositoryFake();
    repository.groups.push(group("group:dispatch", 1, 6.51));
    await run(repository);
    expect(repository.offers.map((offer) => offer.runnerId)).toEqual(["runner:internal"]);

    repository.contracts.push(lastMileContract("runner:internal-two"), lastMileContract("runner:gig", "gig"));
    const opened = await run(repository, NOW + 120_000);

    expect(opened.offersCreated).toBe(1);
    expect(repository.offers.map((offer) => offer.runnerId)).toEqual(["runner:internal", "runner:internal-two"]);
    expect(repository.offers.some((offer) => offer.runnerChannel === "gig")).toBe(false);
    const allChannelOffer = repository.offers.find((offer) => offer.runnerId === "runner:internal-two")!;
    expect(allChannelOffer.offeredAt).toBe(NOW);
    expect(allChannelOffer.expiresAt).toBe(NOW + 600_000);
    expect(allChannelOffer.channelPreference).toBe("any");
    expect(allChannelOffer.routeSnapshot).toMatchObject({
      broadcastAt: NOW,
      route: { leg: "last-mile", stops: expect.any(Array), geometry: { type: "LineString" } },
      load: { deliveryGroupIds: ["group:dispatch"], bagCount: 1 },
      capacity: { used: 1, limit: 5, unit: "bags" },
      earningSnapshot: { optimizedTrip: true, runnerPayableKobo: 2_100 },
    });
    expect((allChannelOffer.routeSnapshot.route as LogisticsRoute).geometry.coordinates).toHaveLength(3);

    const trip = repository.trips[0]!;
    trip.offers.find((offer) => offer.runnerId === "runner:internal-two")!.status = "rejected";
    await run(repository, NOW + 180_000);
    expect(repository.offers).toHaveLength(2);

    const expired = await run(repository, NOW + 600_000);
    expect(expired.offersExpired).toBe(1);
    expect(expired.dispatchExceptions).toBe(1);
    expect(expired.assignmentsCreated).toBe(0);
    expect(repository.trips.some((candidate) => candidate.status === "assigned")).toBe(false);
    expect(repository.outbox.filter((event) => event.eventType === "logistics.dispatch.unassigned")).toHaveLength(1);

    await run(repository, NOW + 660_000);
    expect(repository.offers).toHaveLength(2);
    expect(repository.outbox.filter((event) => event.eventType === "logistics.dispatch.unassigned")).toHaveLength(1);
  });

  it("offers to Gig only after the open phase when explicitly enabled", async () => {
    const repository = new RepositoryFake();
    repository.groups.push(group("group:gig", 1, 6.51));
    await run(repository);
    repository.trips[0]!.policy!.gigEnabled = true;
    repository.contracts.push(lastMileContract("runner:gig", "gig"));

    await run(repository, NOW + 120_000);

    const gig = repository.offers.find((offer) => offer.runnerId === "runner:gig");
    expect(gig).toMatchObject({ runnerChannel: "gig", offeredAt: NOW, channelPreference: "any" });
    expect(gig?.routeSnapshot).toMatchObject({ policySnapshot: { gigEnabled: true } });
  });
});


describe("First and Second-Mile offer economics", () => {
  it("snapshots fixed consignment earnings and the Second-Mile contract estimate", async () => {
    const repository = new RepositoryFake();
    const deliveryGroup: PlanningGroup = {
      ...group("group:legs", 2, 6.51),
      destination: { mode: "collection", address: "Main Consolidation", collectionPointId: "consolidation:main" },
      standaloneLastMile: null,
    };
    const geometry = { type: "LineString" as const, coordinates: [[3.3, 6.5], [3.31, 6.51]] as Array<[number, number]> };
    const policy = (leg: "first-mile" | "second-mile") => ({
      marketId: "market:main", leg, preferredChannel: "internal" as const, gigEnabled: false,
      advantageWindowMs: 120_000, openWindowMs: 480_000,
    });
    const firstRoute: LogisticsRoute = {
      id: "route:first", version: 1, leg: "first-mile", originPointId: "store:a", destinationPointId: "sortation:main",
      geometry, distanceMeters: 8_000, durationMs: 300_000, active: true,
      stops: [
        { id: "first:1", sequence: 1, kind: "pickup", pointId: "store:a", location: { latitude: 6.5, longitude: 3.3 } },
        { id: "first:2", sequence: 2, kind: "pickup", pointId: "store:b", location: { latitude: 6.505, longitude: 3.305 } },
        { id: "first:3", sequence: 3, kind: "sortation", pointId: "sortation:main", location: { latitude: 6.51, longitude: 3.31 } },
      ],
    };
    const secondRoute: LogisticsRoute = {
      id: "route:second", version: 1, leg: "second-mile", originPointId: "sortation:main", destinationPointId: "consolidation:main",
      geometry, distanceMeters: 12_000, durationMs: 600_000, active: true,
      stops: [
        { id: "second:1", sequence: 1, kind: "sortation", pointId: "sortation:main", location: { latitude: 6.5, longitude: 3.3 } },
        { id: "second:2", sequence: 2, kind: "consolidation", pointId: "consolidation:main", location: { latitude: 6.51, longitude: 3.31 } },
      ],
    };
    repository.trips.push({
      id: "trip:first", planId: deliveryGroup.planId, leg: "first-mile", status: "proposed", marketId: "market:main",
      route: firstRoute, policy: policy("first-mile"),
      contracts: [{ id: "contract:first", runnerId: "runner:first", leg: "first-mile", channel: "internal", fixedConsignmentFeeKobo: 1_000 }],
      offers: [], broadcastAt: null, groups: [deliveryGroup], secondMileLoad: null, lastMilePlan: null,
    }, {
      id: "trip:second", planId: deliveryGroup.planId, leg: "second-mile", status: "proposed", marketId: "market:main",
      route: secondRoute, policy: policy("second-mile"),
      contracts: [{
        id: "contract:second", runnerId: "runner:second", leg: "second-mile", channel: "internal",
        rate: { amountKobo: 100, weightAmount: 2, weightUnitKg: 1, distanceKm: 2 }, weightCapacityKg: 20, volumeCapacityCm3: 20_000,
      }],
      offers: [], broadcastAt: null, groups: [deliveryGroup],
      secondMileLoad: {
        id: "load:one", palletId: "pallet:one", palletIds: ["pallet:one"], cartIds: ["cart:group:legs"], bagCount: 2, weightCapacityKg: 20, volumeCapacityCm3: 20_000,
        declaredVolumeCm3: 2_000, actualWeightKg: null, actualVolumeCm3: null, referenceWeightKg: 10,
      },
      lastMilePlan: null,
    });

    const result = await run(repository);

    expect(result.offersCreated).toBe(1);
    expect(repository.offers.some((offer) => offer.tripId === "trip:second")).toBe(false);
    repository.trips.find((trip) => trip.id === "trip:second")!.secondMileLoad!.actualWeightKg = 8;
    repository.trips.find((trip) => trip.id === "trip:second")!.secondMileLoad!.actualVolumeCm3 = 1_800;
    const sealedResult = await run(repository);
    expect(sealedResult.offersCreated).toBe(1);
    const first = repository.offers.find((offer) => offer.tripId === "trip:first")!;
    const second = repository.offers.find((offer) => offer.tripId === "trip:second")!;
    expect(first.routeSnapshot).toMatchObject({
      load: { consignmentCount: 2 },
      earningSnapshot: { contractId: "contract:first", runnerPayableKobo: 2_000, amountKobo: 2_000 },
    });
    expect(second.routeSnapshot).toMatchObject({
      route: { leg: "second-mile", stops: expect.any(Array), geometry: { type: "LineString" } },
      load: { secondMileLoadId: "load:one", cartIds: ["cart:group:legs"], actualWeightKg: 8, actualVolumeCm3: 1_800, referenceWeightKg: 10 },
      capacity: { used: 8, limit: 20, unit: "kg" },
      earningSnapshot: { contractId: "contract:second", runnerPayableKobo: 3_000, amountKobo: 3_000 },
    });
    expect(repository.trips.every((trip) => trip.status === "dispatching")).toBe(true);
    expect(result.assignmentsCreated).toBe(0);
  });
});
