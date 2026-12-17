import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { BuyerFulfillmentStatusSchema } from "@market-runs/proto";
import { fulfillmentLogisticsRoutes, type LogisticsEnvironment, type LogisticsHonoEnvironment } from "../src/logistics/routes.js";
import { LogisticsService } from "../src/logistics/service.js";
import type { LogisticsRepository } from "../src/logistics/repository.js";
import { createApp } from "../src/app/app.js";
import { bindings } from "./helpers.js";

const env = { ALLOW_HEADER_AUTH: "true", DATABASE_URL: "" } as LogisticsEnvironment;
const headers = { "x-participant-id": "runner:one", "x-participant-role": "runner" };
const offer = {
  id: "offer:one", tripId: "trip:one", runnerId: "runner:one", runnerChannel: "internal" as const, channelPreference: "any" as const,
  offeredAt: 1_000, expiresAt: 2_000, status: "open" as const,
  route: {
    id: "route:one", version: 1, leg: "last-mile" as const, originPointId: "point:one", destinationPointId: "point:two",
    geometry: { type: "LineString" as const, coordinates: [[3.3, 6.5], [3.31, 6.51]] as Array<[number, number]> },
    distanceMeters: 1000, durationMs: 60000, active: true,
    stops: [
      { id: "stop:1", sequence: 1, kind: "consolidation" as const, pointId: "Warehouse", location: { latitude: 6.5, longitude: 3.3 } },
      { id: "stop:2", sequence: 2, kind: "delivery" as const, deliveryGroupId: "group:one", location: { latitude: 6.51, longitude: 3.31 } },
    ],
  },
  load: { bagCount: 2, deliveryGroupIds: ["group:one"], cartIds: ["cart:one"] },
  capacity: { used: 2, limit: 10, unit: "bags" },
  earningSnapshot: { amountKobo: 2500, runnerPayableKobo: 2500, contractId: "contract:one", calculation: {} },
  deliveryGroups: [],
};

describe("mobile logistics route envelopes", () => {
  it("does not apply buyer checkout authorization to Runner Trip routes", async () => {
    const response = await createApp().fetch(new Request("http://edge/fulfillment/runner/trips?leg=first-mile", { headers }), bindings);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "logistics-database-unconfigured" });
  });

  it("lets Muster proxy credentials reach operator auth without a Participant session", async () => {
    const token = "test-muster-internal-token-with-32-characters";
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => {
        if (property === "MUSTER_INTERNAL_TOKEN") return token;
        if (property === "ALLOW_HEADER_AUTH" || property === "DATABASE_URL") return "";
        return Reflect.get(target, property, receiver);
      },
    });
    const requestHeaders = {
      authorization: `Bearer ${token}`,
      "x-muster-user-id": "auth-user:one",
      "x-muster-organization-id": "organization:one",
      "x-muster-point-id": "point:one",
    };
    const response = await createApp().fetch(new Request("http://edge/operator/logistics/points/point:one/permissions", { headers: requestHeaders }), env);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "logistics-database-unconfigured" });

    const participantResponse = await createApp().fetch(new Request("http://edge/fulfillment/runner/trips?leg=first-mile", { headers: requestHeaders }), env);
    expect(participantResponse.status).toBe(401);
  });

  it("returns mapped Trip proposals with earnings and accepts by Trip id", async () => {
    const listRunnerOffers = vi.fn(async () => [offer]);
    const acceptRunnerOffer = vi.fn(async () => ({ assignmentId: "assignment:one" }));
    const runnerOffer = vi.fn(async () => ({ ...offer, status: "accepted" as const }));
    const listRunnerAssignments = vi.fn(async () => []);
    const service = new LogisticsService({ repository: { listRunnerOffers, listRunnerAssignments, acceptRunnerOffer, runnerOffer } as unknown as LogisticsRepository });
    const app = new Hono<LogisticsHonoEnvironment>();
    app.route("/fulfillment", fulfillmentLogisticsRoutes({ service }));
    const listed = await app.fetch(new Request("http://edge/fulfillment/runner/trips?leg=last-mile", { headers }), env);
    expect(listed.status).toBe(200);
    const body = await listed.json() as { trips: Array<Record<string, unknown>> };
    expect(body.trips[0]).toMatchObject({ estimatedEarningsKobo: 2500, deliveryGroupStopCount: 1, load: { bagCount: 2, capacity: 10 } });
    const accepted = await app.fetch(new Request("http://edge/fulfillment/runner/trips/trip:one/accept", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: "{}" }), env);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ offer: { tripId: "trip:one", status: "accepted" } });
    expect(acceptRunnerOffer).toHaveBeenCalledWith({ kind: "runner", id: "runner:one" }, "offer:one", expect.any(Number));
  });

  it("uploads fresh Runner custody evidence only for an assigned Trip", async () => {
    const assertRunnerCustodyCapture = vi.fn(async () => {});
    const put = vi.fn(async () => ({}));
    const service = new LogisticsService({ repository: { assertRunnerCustodyCapture } as unknown as LogisticsRepository });
    const app = new Hono<LogisticsHonoEnvironment>();
    app.route("/fulfillment", fulfillmentLogisticsRoutes({ service, now: () => 5000 }));
    const captureEnv = { ...env, ARCHIVE_BUCKET: { put } } as LogisticsEnvironment;
    const response = await app.fetch(new Request("http://edge/fulfillment/runner/trips/trip:one/custody-captures", {
      method: "POST",
      headers: { ...headers, "content-type": "image/jpeg" },
      body: new Uint8Array([1, 2, 3]),
    }), captureEnv);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ capturedAt: 5000 });
    expect(assertRunnerCustodyCapture).toHaveBeenCalledWith({ kind: "runner", id: "runner:one" }, "trip:one");
    expect(put).toHaveBeenCalledWith(expect.stringContaining("evidence/runs/logistics/participants/trip%3Aone/"), expect.any(ArrayBuffer), expect.objectContaining({
      httpMetadata: { contentType: "image/jpeg" },
      customMetadata: expect.objectContaining({ logisticsTripId: "trip:one", capturedByParticipantId: "runner:one", capturedAt: "5000" }),
    }));
  });

  it("returns the strict buyer-status schema at the mobile path", async () => {
    const buyerDeliveryGroup = vi.fn(async () => ({
      deliveryGroupId: "group:one", status: "ready-for-collection", destination: { kind: "collection", label: "Point One", instructions: "Bring your code" },
      charges: { goodsKobo: 1000, deliveryKobo: 500, totalKobo: 1500, outstandingDemurrageKobo: 0 },
      collectionAvailableFrom: null, prepaidStorageEndsAt: null, actionRequired: "collect", updatedAt: 1000,
    }));
    const service = new LogisticsService({ repository: { buyerDeliveryGroup } as unknown as LogisticsRepository });
    const app = new Hono<LogisticsHonoEnvironment>();
    app.route("/fulfillment", fulfillmentLogisticsRoutes({ service }));
    const response = await app.fetch(new Request("http://edge/fulfillment/delivery-groups/group:one/buyer-status", {
      headers: { "x-participant-id": "buyer:one", "x-participant-role": "buyer" },
    }), env);
    expect(response.status).toBe(200);
    expect(BuyerFulfillmentStatusSchema.parse(await response.json())).toMatchObject({ deliveryGroupId: "group:one", charges: { totalKobo: 1500 } });
  });
});
