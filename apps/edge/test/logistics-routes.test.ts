import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { OpsRole } from "../src/ops-console/auth.js";
import { fulfillmentLogisticsRoutes, operatorLogisticsRoutes, operatorOrganizationRoutes, opsLogisticsRoutes, type LogisticsEnvironment, type LogisticsHonoEnvironment } from "../src/logistics/routes.js";
import { LogisticsError, type AssignedRunnerTripView, type LogisticsRepository, type OperatorScope } from "../src/logistics/repository.js";
import { LogisticsService } from "../src/logistics/service.js";
import type { RehearsalProvisioningRequest } from "../src/logistics/provisioning.js";

const TOKEN = "test-muster-internal-token-with-32-characters";
const SECRET = "test-logistics-custody-secret-with-32-characters";
const env = { ALLOW_HEADER_AUTH: "true", DATABASE_URL: "" } as LogisticsEnvironment;

function repository(overrides: Partial<LogisticsRepository>): LogisticsRepository {
  return overrides as LogisticsRepository;
}

function opsApp(service: LogisticsService | undefined, role: OpsRole = "admin") {
  const app = new Hono<LogisticsHonoEnvironment>();
  app.use("*", async (c, next) => {
    c.set("opsIdentity", { id: `ops:${role}`, email: `${role}@example.test`, name: role, role, mustChangePassword: false });
    await next();
  });
  app.route("/ops/api/logistics", opsLogisticsRoutes(service ? { service } : {}));
  return app;
}

function fulfillmentApp(service: LogisticsService | undefined) {
  const app = new Hono<LogisticsHonoEnvironment>();
  app.route("/fulfillment", fulfillmentLogisticsRoutes(service ? { service } : {}));
  return app;
}

function operatorApp(service: LogisticsService | undefined, token = TOKEN) {
  const app = new Hono<LogisticsHonoEnvironment>();
  app.route("/operator/logistics", operatorLogisticsRoutes({ ...(service ? { service } : {}), musterInternalToken: token }));
  return app;
}

function organizationOperatorApp(service: LogisticsService | undefined, token = TOKEN) {
  const app = new Hono<LogisticsHonoEnvironment>();
  app.route("/operator/logistics/organization", operatorOrganizationRoutes({ ...(service ? { service } : {}), musterInternalToken: token }));
  return app;
}

function jsonRequest(path: string, method = "POST", body: unknown = {}, headers: Record<string, string> = {}) {
  return new Request(`http://edge${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function participantHeaders(id: string, role: "buyer" | "seller" | "runner") {
  return { "x-participant-id": id, "x-participant-role": role };
}

function proxyHeaders(extra: Record<string, string> = {}) {
  return {
    authorization: `Bearer ${TOKEN}`,
    "x-muster-user-id": "auth-user:one",
    "x-muster-organization-id": "organization:one",
    "x-muster-point-id": "point:one",
    ...extra,
  };
}

const scope: OperatorScope = {
  kind: "operator",
  participantId: "participant:operator",
  userId: "auth-user:one",
  memberId: "member:one",
  organizationId: "organization:one",
  pointId: "point:one",
  role: "viewer",
};

describe("Ops logistics routes", () => {
  it("serves mapped network and planned routes at the paths used by the Ops UI", async () => {
    const service = new LogisticsService({
      repository: repository({
        network: async () => ({
          markets: [{ id: "market:a", name: "Market A", kind: "market", active: true, location: { latitude: 6.45, longitude: 3.39 } }],
          facilities: [{ id: "point:one", name: "Point One", kind: "consolidation", active: true, operational: true, location: { latitude: 6.46, longitude: 3.4 }, marketIds: ["market:a"] }],
          points: [],
          dispatchPolicies: [{ marketId: "market:a", legKind: "last-mile", preferredChannel: "internal", advantageWindowMs: 120000, openWindowMs: 480000 }],
        }),
        listRoutes: async () => [{ id: "plan:one", marketId: "market:a", active: true, legs: [], carts: [], pallets: [], deliveryGroups: [] }],
      }),
      custodySecret: SECRET,
    });
    const app = opsApp(service);
    const network = await app.fetch(new Request("http://edge/ops/api/logistics/network"), env);
    expect(network.status).toBe(200);
    expect(await network.json()).toMatchObject({ markets: [{ id: "market:a" }], facilities: [{ id: "point:one", operational: true }] });
    const routes = await app.fetch(new Request("http://edge/ops/api/logistics/routes"), env);
    expect(routes.status).toBe(200);
    expect(await routes.json()).toMatchObject({ routes: [{ id: "plan:one" }] });
  });

  it("previews an admin Directed Route through OSRM without client-supplied geometry", async () => {
    const service = new LogisticsService({
      repository: repository({
        listPoints: async () => [
          { id: "point:origin", candidateForNewRoutes: true, location: { latitude: 6.45, longitude: 3.39 }, marketIds: ["market:a", "market:shared"] },
          { id: "point:destination", candidateForNewRoutes: true, location: { latitude: 6.46, longitude: 3.4 }, marketIds: ["market:b", "market:shared"] },
        ],
      }),
    });
    const write = vi.fn(async () => undefined);
    const osrmFetch = vi.fn(async () => Response.json({
      code: "Ok",
      trips: [{ distance: 1250, duration: 95.2, geometry: { coordinates: [[3.39, 6.45], [3.395, 6.455], [3.4, 6.46]] } }],
      waypoints: [{ waypoint_index: 0 }, { waypoint_index: 1 }],
    }));
    const app = new Hono<LogisticsHonoEnvironment>();
    app.use("*", async (c, next) => {
      c.set("opsIdentity", { id: "ops:admin", email: "admin@example.test", name: "Admin", role: "admin", mustChangePassword: false });
      await next();
    });
    app.route("/ops/api/logistics", opsLogisticsRoutes({
      service,
      osrmBaseUrl: "http://osrm.test",
      routeCache: { read: async () => null, write },
      fetchImpl: osrmFetch,
      now: () => 1_000,
    }));

    const response = await app.fetch(jsonRequest("/ops/api/logistics/routes/preview", "POST", {
      originPointId: "point:origin", destinationPointId: "point:destination",
    }), env);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({
      originPointId: "point:origin",
      destinationPointId: "point:destination",
      marketIds: ["market:a", "market:shared"],
      geometry: { type: "LineString", coordinates: [[3.39, 6.45], [3.395, 6.455], [3.4, 6.46]] },
      distanceMeters: 1250,
      durationMs: 95200,
      calculatedAt: 1000,
    });
    expect(String(osrmFetch.mock.calls[0]?.[0])).toContain("/trip/v1/driving/3.390000,6.450000;3.400000,6.460000");
    expect(write).toHaveBeenCalledOnce();
  });

  it("accepts ordered per-Market Sortation ids and legacy shared ids on rehearsal provisioning", async () => {
    const rehearsalProvisioning = vi.fn(async (input: RehearsalProvisioningRequest) => {
      const sortationPointIds = input.sortationPointIds ?? [input.expectedSharedSortationPointId!, input.expectedSharedSortationPointId!] as const;
      return {
        ready: true,
        marketIds: input.marketIds,
        sortationPointIds,
        expectedSharedSortationPointId: input.expectedSharedSortationPointId ?? null,
        checkedAt: input.now,
        checks: [],
        failureCodes: [],
        consolidationPointIds: ["point:consolidation"],
        routeVersions: [],
        pathPlans: input.marketIds.map((marketId, index) => ({
          marketId,
          sortationPointId: sortationPointIds[index],
          status: "planned" as const,
          consolidationPointId: "point:consolidation",
          pointIds: [marketId, sortationPointIds[index], "point:consolidation"],
          edgeIds: ["route:direct"],
          routeVersions: [{ routeId: "route:direct", version: 1 }],
          totalEstimatedCostKobo: 0,
          reasons: [],
        })),
      };
    });
    const app = opsApp(new LogisticsService({ repository: repository({ rehearsalProvisioning }) }));

    const separate = await app.fetch(new Request("http://edge/ops/api/logistics/rehearsal-provisioning?marketIds=market:a,market:b&sortationPointIds=sort:a,sort:b"), env);
    expect(separate.status).toBe(200);
    expect(await separate.json()).toMatchObject({
      sortationPointIds: ["sort:a", "sort:b"],
      pathPlans: [{ marketId: "market:a", sortationPointId: "sort:a" }, { marketId: "market:b", sortationPointId: "sort:b" }],
    });
    const legacy = await app.fetch(new Request("http://edge/ops/api/logistics/rehearsal-provisioning?marketIds=market:a,market:b&sharedSortationPointId=sort:shared"), env);
    expect(legacy.status).toBe(200);
    expect(rehearsalProvisioning.mock.calls.map((call) => call[0].sortationPointIds ?? call[0].expectedSharedSortationPointId)).toEqual([
      ["sort:a", "sort:b"],
      "sort:shared",
    ]);
  });

  it("requires an existing Ops identity and admin role for mutations", async () => {
    const service = new LogisticsService({ repository: repository({}), custodySecret: SECRET });
    const publicApp = new Hono<LogisticsHonoEnvironment>();
    publicApp.route("/ops/api/logistics", opsLogisticsRoutes({ service }));
    expect((await publicApp.fetch(new Request("http://edge/ops/api/logistics/network"), env)).status).toBe(401);
    const denied = await opsApp(service, "viewer").fetch(jsonRequest("/ops/api/logistics/dispatch-policies", "POST", {
      marketId: "market:a", leg: "last-mile", preferredChannel: "internal", advantageWindowMs: 120000, openWindowMs: 480000,
    }), env);
    expect(denied.status).toBe(403);
  });

  it("validates admin writes and returns 503 instead of fake success without a database", async () => {
    const saveDispatchPolicy = vi.fn();
    const service = new LogisticsService({ repository: repository({ saveDispatchPolicy }), custodySecret: SECRET });
    const invalid = await opsApp(service).fetch(jsonRequest("/ops/api/logistics/dispatch-policies", "POST", { marketId: "market:a" }), env);
    expect(invalid.status).toBe(400);
    expect(saveDispatchPolicy).not.toHaveBeenCalled();
    const unavailable = await opsApp(undefined).fetch(new Request("http://edge/ops/api/logistics/network"), env);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ error: "logistics-database-unconfigured" });
  });

  it("keeps manual worksheet review on the manual-only Ops path", async () => {
    const reviewManualWorksheet = vi.fn(async () => ({ worksheetId: "worksheet:one", status: "approved", providerDispatchCreated: false }));
    const service = new LogisticsService({ repository: repository({ reviewManualWorksheet }), custodySecret: SECRET });
    const response = await opsApp(service, "finance").fetch(jsonRequest("/ops/api/logistics/payout-worksheets/worksheet:one/submission", "POST", {
      category: "consolidation",
      calculatedAmountKobo: 12000,
      adjustmentReason: "Monthly volume-days review",
      approvalReference: "approval:month",
      approvalEvidenceRef: "evidence:approval",
      externalReference: "invoice:month",
      externalEvidenceRef: "evidence:invoice",
    }), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ providerDispatchCreated: false });
    expect(reviewManualWorksheet).toHaveBeenCalledOnce();
  });
});

describe("Participant fulfillment routes", () => {
  it("authorizes the Buyer from Participant context and emits only safe fields", async () => {
    const buyerDeliveryGroup = vi.fn(async () => ({
      deliveryGroupId: "group:one",
      status: "ready-for-collection",
      destination: { kind: "collection", label: "Collection", instructions: "Bring your code" },
      charges: { goodsKobo: 1000, deliveryKobo: 500, totalKobo: 1500, outstandingDemurrageKobo: 0 },
      collectionAvailableFrom: null,
      prepaidStorageEndsAt: null,
      actionRequired: "collect",
      updatedAt: 1000,
    }));
    const service = new LogisticsService({ repository: repository({ buyerDeliveryGroup }), custodySecret: SECRET });
    const response = await fulfillmentApp(service).fetch(new Request("http://edge/fulfillment/delivery-groups/group:one", {
      headers: participantHeaders("buyer:one", "buyer"),
    }), env);
    expect(response.status).toBe(200);
    expect(buyerDeliveryGroup).toHaveBeenCalledWith("buyer:one", "group:one");
    const serialized = JSON.stringify(await response.json());
    expect(serialized).not.toMatch(/route|pallet|margin|seller|payable|allocation/i);
  });

  it("rejects anonymous and wrong-role requests", async () => {
    const service = new LogisticsService({ repository: repository({}), custodySecret: SECRET });
    const anonymous = await fulfillmentApp(service).fetch(new Request("http://edge/fulfillment/delivery-groups/group:one"), env);
    expect(anonymous.status).toBe(401);
    const wrongRole = await fulfillmentApp(service).fetch(new Request("http://edge/fulfillment/delivery-groups/group:one", {
      headers: participantHeaders("runner:one", "runner"),
    }), env);
    expect(wrongRole.status).toBe(403);
  });

  it("mounts proposed Runner offers and acceptance beneath /fulfillment/runner", async () => {
    const listRunnerOffers = vi.fn(async () => [{ id: "offer:one", tripId: "trip:one", route: { geometry: { coordinates: [[3.39, 6.45], [3.4, 6.46]] } } }]);
    const acceptRunnerOffer = vi.fn(async () => ({ assignmentId: "assignment:one", offerId: "offer:one", status: "assigned" }));
    const service = new LogisticsService({ repository: repository({ listRunnerOffers, acceptRunnerOffer }), custodySecret: SECRET });
    const app = fulfillmentApp(service);
    const offers = await app.fetch(new Request("http://edge/fulfillment/runner/offers?leg=last-mile", {
      headers: participantHeaders("runner:one", "runner"),
    }), env);
    expect(offers.status).toBe(200);
    expect(listRunnerOffers).toHaveBeenCalledWith({ kind: "runner", id: "runner:one" }, expect.any(Number), "last-mile");
    const accepted = await app.fetch(jsonRequest("/fulfillment/runner/offers/offer:one/accept", "POST", {}, participantHeaders("runner:one", "runner")), env);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ assignmentId: "assignment:one", status: "assigned" });
  });

  it("mounts First-Mile list, Trip mapping, review, acceptance, and decline on canonical Runner routes", async () => {
    const offer = {
      id: "offer:first", tripId: "trip:first", runnerId: "runner:one", runnerChannel: "internal" as const,
      channelPreference: "internal" as const, status: "open" as const, offeredAt: 1000, expiresAt: 601000,
      route: {
        id: "route:first", version: 1, leg: "first-mile" as const, originPointId: "store:one", destinationPointId: "sortation:one",
        geometry: { type: "LineString", coordinates: [[3.39, 6.45], [3.4, 6.46]] }, distanceMeters: 8000, durationMs: 300000, active: true,
        stops: [
          { id: "stop:pickup", sequence: 1, kind: "pickup", pointId: "store:one", location: { latitude: 6.45, longitude: 3.39 } },
          { id: "stop:sortation", sequence: 2, kind: "sortation", pointId: "sortation:one", location: { latitude: 6.46, longitude: 3.4 } },
        ],
      },
      load: { consignmentCount: 1, cartIds: ["cart:one"], bagCount: 2, declaredVolumeCm3: 2000 },
      capacity: { used: 1, limit: 1, unit: "consignments" },
      earningSnapshot: { contractId: "contract:first", runnerPayableKobo: 1000, amountKobo: 1000 },
      deliveryGroups: [{ id: "group:one" }],
    };
    const listRunnerOffers = vi.fn(async () => [offer]);
    const listRunnerAssignments = vi.fn(async (): Promise<AssignedRunnerTripView[]> => []);
    const runnerOffer = vi.fn(async () => offer);
    const acceptRunnerOffer = vi.fn(async () => ({ assignmentId: "assignment:first", offerId: offer.id, status: "assigned" }));
    const declineRunnerOffer = vi.fn(async () => ({ offerId: offer.id, status: "rejected", idempotent: false }));
    const service = new LogisticsService({
      repository: repository({ listRunnerOffers, listRunnerAssignments, runnerOffer, acceptRunnerOffer, declineRunnerOffer }), custodySecret: SECRET,
    });
    const app = fulfillmentApp(service);
    const headers = participantHeaders("runner:one", "runner");

    const offers = await app.fetch(new Request("http://edge/fulfillment/runner/offers?leg=first-mile", { headers }), env);
    expect(offers.status).toBe(200);
    expect(listRunnerOffers).toHaveBeenCalledWith({ kind: "runner", id: "runner:one" }, expect.any(Number), "first-mile");
    const trips = await app.fetch(new Request("http://edge/fulfillment/runner/trips?leg=first-mile", { headers }), env);
    expect(trips.status).toBe(200);
    expect(await trips.json()).toMatchObject({ trips: [{ assignment: null, consignmentCount: 1, estimatedEarningsKobo: 1000 }] });
    listRunnerAssignments.mockResolvedValueOnce([{
      offer: { ...offer, status: "accepted" },
      assignment: { assignmentId: "assignment:first", status: "assigned", acceptedAt: 2000 },
    }]);
    const assignedTrips = await app.fetch(new Request("http://edge/fulfillment/runner/trips?leg=first-mile", { headers }), env);
    expect(assignedTrips.status).toBe(200);
    expect(await assignedTrips.json()).toMatchObject({
      trips: [
        { assignment: null },
        { assignment: { assignmentId: "assignment:first", status: "assigned" }, consignmentCount: 1, estimatedEarningsKobo: 1000 },
      ],
    });
    const reviewed = await app.fetch(new Request("http://edge/fulfillment/runner/offers/offer:first", { headers }), env);
    expect(reviewed.status).toBe(200);
    expect(JSON.stringify(await reviewed.json())).not.toMatch(/sellerContact|contactPhone|sellerPhone/i);
    const accepted = await app.fetch(jsonRequest("/fulfillment/runner/offers/offer:first/accept", "POST", {}, headers), env);
    expect(accepted.status).toBe(200);
    expect(acceptRunnerOffer).toHaveBeenCalledWith({ kind: "runner", id: "runner:one" }, "offer:first", expect.any(Number));
    const declined = await app.fetch(jsonRequest("/fulfillment/runner/offers/offer:first/decline", "POST", {}, headers), env);
    expect(declined.status).toBe(200);
    expect(declineRunnerOffer).toHaveBeenCalledWith({ kind: "runner", id: "runner:one" }, "offer:first", expect.any(Number));
    const acceptedTrip = await app.fetch(jsonRequest("/fulfillment/runner/trips/trip:first/accept", "POST", {}, headers), env);
    expect(acceptedTrip.status).toBe(200);
    const declinedTrip = await app.fetch(jsonRequest("/fulfillment/runner/trips/trip:first/decline", "POST", {}, headers), env);
    expect(declinedTrip.status).toBe(200);
  });

  it("returns only assigned seller pickup fields and denies buyers and other Runners", async () => {
    const runnerTripSellerContacts = vi.fn(async (actor: { id: string }, tripId: string) => {
      if (actor.id !== "runner:one") throw new LogisticsError(403, "first-mile-assignment-required", "Assigned Runner required");
      return {
        tripId,
        sellers: [{
          storeId: "store:one",
          displayName: "Seller One",
          email: "seller@example.test",
          pickupAddress: "12 Market Road",
          exchangePoint: "Stall B14",
          pickupInstructions: "Call at the loading bay",
        }],
      };
    });
    const service = new LogisticsService({ repository: repository({ runnerTripSellerContacts }), custodySecret: SECRET });
    const app = fulfillmentApp(service);
    const path = "/fulfillment/runner/trips/trip:first/seller-contacts";

    const buyer = await app.fetch(new Request(`http://edge${path}`, { headers: participantHeaders("buyer:one", "buyer") }), env);
    expect(buyer.status).toBe(403);
    const otherRunner = await app.fetch(new Request(`http://edge${path}`, { headers: participantHeaders("runner:two", "runner") }), env);
    expect(otherRunner.status).toBe(403);
    const assigned = await app.fetch(new Request(`http://edge${path}`, { headers: participantHeaders("runner:one", "runner") }), env);
    expect(assigned.status).toBe(200);
    const body = await assigned.json();
    expect(Object.keys(body)).toEqual(["tripId", "sellers"]);
    expect(Object.keys(body.sellers[0])).toEqual(["storeId", "displayName", "email", "pickupAddress", "exchangePoint", "pickupInstructions"]);
    expect(JSON.stringify(body)).not.toMatch(/legal|bvn|nin|hash|biometric|buyer/i);
  });

  it("validates custody requests and reports missing custody configuration", async () => {
    const service = new LogisticsService({ repository: repository({}), now: () => 1000 });
    const app = fulfillmentApp(service);
    const invalid = await app.fetch(jsonRequest("/fulfillment/custody/challenges", "POST", {}, participantHeaders("seller:one", "seller")), env);
    expect(invalid.status).toBe(400);
    const unconfigured = await app.fetch(jsonRequest("/fulfillment/custody/challenges", "POST", {
      action: "pickup", subjects: { productIds: ["product:one"] },
    }, participantHeaders("seller:one", "seller")), env);
    expect(unconfigured.status).toBe(503);
    expect(await unconfigured.json()).toMatchObject({ error: "custody-unconfigured" });
  });
});

describe("Muster operator logistics routes", () => {
  it("requires both the BFF credential and a real mapped Participant/Organization/Point scope", async () => {
    const resolveOperatorScope = vi.fn(async () => { throw new LogisticsError(403, "point-scope-required", "No mapped Point Role"); });
    const service = new LogisticsService({ repository: repository({ resolveOperatorScope }), custodySecret: SECRET });
    const response = await operatorApp(service).fetch(new Request("http://edge/operator/logistics/points/point:one/permissions", {
      headers: proxyHeaders({ "x-muster-role": "owner" }),
    }), env);
    expect(response.status).toBe(403);
    expect(resolveOperatorScope).toHaveBeenCalledWith("auth-user:one", "organization:one", "point:one");
    const noToken = await operatorApp(service).fetch(new Request("http://edge/operator/logistics/points/point:one/permissions"), env);
    expect(noToken.status).toBe(401);
  });

  it("ignores client role assertions and rejects path/header scope mismatches", async () => {
    const resolveOperatorScope = vi.fn(async () => scope);
    const recordInventoryMovement = vi.fn(async (actor: OperatorScope) => {
      if (actor.role !== "receiver" && actor.role !== "manager" && actor.role !== "owner") {
        throw new LogisticsError(403, "forbidden", "Inventory Point Role required");
      }
      return { id: "movement:one" };
    });
    const service = new LogisticsService({ repository: repository({ resolveOperatorScope, recordInventoryMovement }), custodySecret: SECRET });
    const app = operatorApp(service);
    const permissions = await app.fetch(new Request("http://edge/operator/logistics/points/point:one/permissions", {
      headers: proxyHeaders({ "x-muster-role": "owner" }),
    }), env);
    expect(permissions.status).toBe(200);
    expect(await permissions.json()).toMatchObject({ role: "viewer", participantId: "participant:operator" });
    const mismatch = await app.fetch(new Request("http://edge/operator/logistics/points/point:two/permissions", {
      headers: proxyHeaders(),
    }), env);
    expect(mismatch.status).toBe(403);
    const denied = await app.fetch(jsonRequest("/operator/logistics/points/point:one/inventory/movements", "POST", {
      cartId: "cart:one", fromLocation: "A", toLocation: "B",
    }, proxyHeaders({ "x-muster-role": "owner", "idempotency-key": "movement:one" })), env);
    expect(denied.status).toBe(403);
  });

  it("discovers Organization-mapped Points without a Point header or Point scope resolution", async () => {
    const points = [{ id: "point:ikeja", name: "Ikeja Sortation", kind: "sortation", operationalState: "active", marketIds: ["market:lagos"] }];
    const listOperatorPoints = vi.fn(async () => points);
    const resolveOperatorScope = vi.fn(async () => { throw new Error("Point discovery must not resolve a Point scope"); });
    const service = new LogisticsService({ repository: repository({ listOperatorPoints, resolveOperatorScope }), custodySecret: SECRET });
    const response = await organizationOperatorApp(service).fetch(new Request("http://edge/operator/logistics/organization/points", {
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "x-muster-user-id": "auth-user:one",
        "x-muster-organization-id": "organization:one",
      },
    }), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ points });
    expect(listOperatorPoints).toHaveBeenCalledWith("auth-user:one", "organization:one");
    expect(resolveOperatorScope).not.toHaveBeenCalled();
  });

  it("requires BFF credentials and Organization identity headers for Point discovery", async () => {
    const listOperatorPoints = vi.fn(async () => []);
    const service = new LogisticsService({ repository: repository({ listOperatorPoints }), custodySecret: SECRET });
    const app = organizationOperatorApp(service);
    const noToken = await app.fetch(new Request("http://edge/operator/logistics/organization/points", {
      headers: { "x-muster-user-id": "auth-user:one", "x-muster-organization-id": "organization:one" },
    }), env);
    expect(noToken.status).toBe(401);
    const noOrganization = await app.fetch(new Request("http://edge/operator/logistics/organization/points", {
      headers: { authorization: `Bearer ${TOKEN}`, "x-muster-user-id": "auth-user:one" },
    }), env);
    expect(noOrganization.status).toBe(400);
    expect(listOperatorPoints).not.toHaveBeenCalled();
    const unconfigured = await organizationOperatorApp(service, "").fetch(new Request("http://edge/operator/logistics/organization/points", {
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "x-muster-user-id": "auth-user:one",
        "x-muster-organization-id": "organization:one",
      },
    }), env);
    expect(unconfigured.status).toBe(503);
    expect(listOperatorPoints).not.toHaveBeenCalled();
  });

  it("returns 503 when the proxy credential is not configured", async () => {
    const service = new LogisticsService({ repository: repository({}), custodySecret: SECRET });
    const app = new Hono<LogisticsHonoEnvironment>();
    app.route("/operator/logistics", operatorLogisticsRoutes({ service }));
    const response = await app.fetch(new Request("http://edge/operator/logistics/points/point:one/permissions", {
      headers: proxyHeaders(),
    }), { ...env, MUSTER_INTERNAL_TOKEN: "" } as LogisticsEnvironment);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "operator-proxy-unconfigured" });
  });
});
