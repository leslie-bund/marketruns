import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import {
  buyerStatusToTimelineEvents,
  packagingResponseToFormValue,
  runnerTripToCard,
} from "../src/features/logistics/wire-adapters.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes("/packages/proto/src/") && specifier.startsWith(".") && specifier.endsWith(".js")) {
      return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const {
  parseBuyerFulfillmentStatusResponse,
  parseProductPackagingResponse,
  parseRunnerOfferMutationResponse,
  parseRunnerTripSellerContactsResponse,
  parseRunnerTripsResponse,
} = await import("../src/api/logistics-wire.ts");

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const route = {
  id: "route:one",
  version: 1,
  leg: "second-mile",
  originPointId: "point:origin",
  destinationPointId: "point:destination",
  geometry: {
    type: "LineString",
    coordinates: [[3.3, 6.5], [3.35, 6.52], [3.37, 6.54]],
  },
  distanceMeters: 5250,
  durationMs: 1_140_000,
  stops: [
    { id: "stop:two", sequence: 2, kind: "consolidation", location: { latitude: 6.52, longitude: 3.35 } },
    { id: "stop:one", sequence: 1, kind: "pickup", location: { latitude: 6.51, longitude: 3.34 }, instructions: "Loading bay" },
  ],
  active: true,
};

const offer = {
  id: "offer:one",
  tripId: "trip:one",
  runnerId: "runner:one",
  runnerChannel: "internal",
  channelPreference: "any",
  route,
  offeredAt: 1000,
  expiresAt: 5000,
  status: "open",
};

const runnerTrip = {
  offer,
  assignment: null,
  tripStatus: "proposed",
  custody: { cartIds: ["cart:one", "cart:two"], palletIds: ["pallet:one"], deliveries: [] },
  originLabel: "North Sortation",
  destinationLabel: "Central Consolidation",
  load: { bagCount: 3, usedCapacity: 18, capacity: 30, capacityUnit: "kg" },
  estimatedEarningsKobo: 250000,
  cartStopCount: 2,
};

const bagCategory = {
  id: "bag:standard",
  name: "Standard",
  lengthCm: 40,
  widthCm: 30,
  heightCm: 20,
  maxWeightKg: 20,
  referenceWeightKg: 10,
  svgRef: "bag-standard-v1.svg",
  active: true,
  version: 1,
};

const packagingSnapshot = {
  bagCategoryId: "bag:standard",
  bagCategoryVersion: 1,
  bagCount: 2,
  lengthCm: 40,
  widthCm: 30,
  heightCm: 20,
  maxWeightKg: 20,
  referenceWeightKg: 10,
  svgRef: "bag-standard-v1.svg",
};

test("runner Trips validate shared offers and map geometry, ordered stops, load, and earnings", () => {
  const parsed = parseRunnerTripsResponse({ trips: [runnerTrip] });
  assert.equal(parsed.length, 1);
  const card = runnerTripToCard(parsed[0]);
  assert.equal(card.id, "trip:one");
  assert.equal(card.kind, "second-mile");
  assert.equal(card.cartStopCount, 2);
  assert.deepEqual(card.route.origin.coordinate, { latitude: 6.5, longitude: 3.3 });
  assert.deepEqual(card.route.destination.coordinate, { latitude: 6.54, longitude: 3.37 });
  assert.deepEqual(card.route.stops.map((stop) => stop.id), ["stop:one", "stop:two"]);
  assert.equal(card.route.stops[0].detail, "Loading bay");
  assert.equal(card.route.durationSeconds, 1140);
  assert.equal(card.estimatedEarningsKobo, 250000);
  assert.deepEqual(parsed[0].custody, { cartIds: ["cart:one", "cart:two"], palletIds: ["pallet:one"], deliveries: [] });
  const [assigned] = parseRunnerTripsResponse({ trips: [{
    ...runnerTrip,
    tripStatus: "assigned",
    offer: { ...offer, status: "accepted" },
    assignment: { assignmentId: "assignment:second", status: "assigned", acceptedAt: 2000 },
  }] });
  assert.equal(assigned.assignment.assignmentId, "assignment:second");
  assert.equal(assigned.tripStatus, "assigned");
});

test("First-Mile Trips use fixed consignment earnings and require explicit assignment state", () => {
  const firstMileTrip = {
    offer: {
      ...offer,
      route: {
        ...route,
        leg: "first-mile",
        stops: [
          { id: "stop:pickup", sequence: 1, kind: "pickup", location: { latitude: 6.51, longitude: 3.34 } },
          { id: "stop:sortation", sequence: 2, kind: "sortation", location: { latitude: 6.52, longitude: 3.35 } },
        ],
      },
    },
    assignment: null,
    tripStatus: "proposed",
    custody: { cartIds: ["cart:one"], palletIds: [], deliveries: [] },
    originLabel: "Seller Store",
    destinationLabel: "North Sortation",
    load: { bagCount: 4, usedCapacity: 2, capacity: 2, capacityUnit: "consignments" },
    estimatedEarningsKobo: 4000,
    earningsLabel: "Fixed consignment earnings",
    consignmentCount: 2,
  };
  const [proposed] = parseRunnerTripsResponse({ trips: [firstMileTrip] });
  assert.equal(proposed.assignment, null);
  assert.equal(JSON.stringify(proposed).includes("seller"), false);
  const card = runnerTripToCard(proposed);
  assert.equal(card.kind, "first-mile");
  assert.equal(card.consignmentCount, 2);
  assert.equal(card.estimatedEarningsKobo, 4000);
  assert.equal(card.earningsLabel, "Fixed consignment earnings");

  const [assigned] = parseRunnerTripsResponse({ trips: [{
    ...firstMileTrip,
    offer: { ...firstMileTrip.offer, status: "accepted" },
    assignment: { assignmentId: "assignment:one", status: "assigned", acceptedAt: 2000 },
  }] });
  assert.deepEqual(assigned.assignment, { assignmentId: "assignment:one", status: "assigned", acceptedAt: 2000 });
  assert.throws(() => parseRunnerTripsResponse({ trips: [{ ...firstMileTrip, assignment: undefined }] }), /assignment/);
  assert.throws(() => parseRunnerTripsResponse({ trips: [{ ...firstMileTrip, consignmentCount: undefined }] }), /consignmentCount/);
  assert.throws(() => parseRunnerTripsResponse({ trips: [{ ...firstMileTrip, assignment: { assignmentId: "assignment:one", status: "assigned", acceptedAt: 2000 } }] }), /accepted offer/);
});

test("assigned seller contact reads project only seller pickup fields", () => {
  const parsed = parseRunnerTripSellerContactsResponse({
    tripId: "trip:first",
    sellers: [{
      storeId: "store:one",
      displayName: "Seller One",
      email: "seller@example.test",
      pickupAddress: null,
      exchangePoint: "Stall B14",
      pickupInstructions: "Use the loading bay",
      verifiedLegalName: "must not be projected",
      buyerId: "must not be projected",
    }],
  });
  assert.deepEqual(parsed, {
    tripId: "trip:first",
    sellers: [{
      storeId: "store:one",
      displayName: "Seller One",
      email: "seller@example.test",
      pickupAddress: null,
      exchangePoint: "Stall B14",
      pickupInstructions: "Use the loading bay",
    }],
  });
  assert.equal(JSON.stringify(parsed).includes("must not be projected"), false);
});

test("runner Trip reads reject missing kind-specific stop counts and invalid geometry", () => {
  assert.throws(() => parseRunnerTripsResponse({ trips: [{ ...runnerTrip, cartStopCount: undefined }] }), /cartStopCount/);
  assert.throws(() => parseRunnerTripsResponse({ trips: [{ ...runnerTrip, load: { ...runnerTrip.load, usedCapacity: 3, capacity: 5, capacityUnit: "bags" } }] }), /capacityUnit must be kg/);
  assert.throws(() => parseRunnerTripsResponse({ trips: [{ ...runnerTrip, assignment: { assignmentId: "assignment:one", status: "assigned", acceptedAt: 2000 } }] }), /accepted offer/);
  assert.throws(() => parseRunnerTripsResponse({ trips: [{ ...runnerTrip, offer: { ...offer, route: { ...route, geometry: { type: "LineString", coordinates: [] } } } }] }), /shared fulfillment schema/);
});

test("runner Trip mutations must return the same Trip with the server-confirmed offer status", () => {
  const accepted = parseRunnerOfferMutationResponse({ offer: { ...offer, status: "accepted" } }, "trip:one", "accepted");
  assert.equal(accepted.status, "accepted");
  assert.throws(() => parseRunnerOfferMutationResponse({ offer: { ...offer, status: "accepted" } }, "trip:other", "accepted"), /different Trip/);
  assert.throws(() => parseRunnerOfferMutationResponse({ offer }, "trip:one", "rejected"), /offer status/);
});

test("buyer status is strict and strips no internal fields by UI convention", () => {
  const buyerStatus = {
    deliveryGroupId: "group:one",
    status: "out-for-delivery",
    destination: { mode: "home", label: "Home", address: "12 Market Street" },
    charges: { goodsKobo: 100000, deliveryKobo: 50000, totalKobo: 150000 },
    updatedAt: 3000,
  };
  const parsed = parseBuyerFulfillmentStatusResponse(buyerStatus);
  assert.equal(parsed.charges.outstandingDemurrageKobo, 0);
  assert.deepEqual(buyerStatusToTimelineEvents(parsed), [{ status: "out-for-delivery", occurredAt: 3000 }]);
  assert.throws(() => parseBuyerFulfillmentStatusResponse({ ...buyerStatus, palletIds: ["pallet:secret"] }), /shared fulfillment schema/);
  assert.throws(() => parseBuyerFulfillmentStatusResponse({ ...buyerStatus, otherBuyers: ["buyer:other"] }), /shared fulfillment schema/);
});

test("delayed buyer status remains buyer-safe without inventing supply-chain progress", () => {
  const parsed = parseBuyerFulfillmentStatusResponse({
    deliveryGroupId: "group:one",
    status: "delayed",
    destination: { mode: "collection", label: "Collection Point", address: "4 Market Road" },
    charges: { goodsKobo: 100000, deliveryKobo: 50000, totalKobo: 150000, outstandingDemurrageKobo: 0 },
    updatedAt: 4000,
  });
  assert.deepEqual(buyerStatusToTimelineEvents(parsed), [
    { status: "confirmed" },
    { status: "delayed", occurredAt: 4000 },
  ]);
});

test("packaging reads validate categories, snapshots, methods, and historical recommendations", () => {
  const parsed = parseProductPackagingResponse({
    bagCategories: [bagCategory],
    packaging: { snapshot: packagingSnapshot, submissionMethod: "seller-self-submit" },
    historicalRecommendation: { bagCategoryId: "bag:standard", bagCount: 3, label: "Used for similar Products" },
  });
  assert.deepEqual(packagingResponseToFormValue(parsed), {
    bagCategory: "bag:standard",
    bagCount: "2",
    submissionMethod: "seller-self-submit",
  });
  assert.equal(parsed.historicalRecommendation.bagCount, 3);
  assert.throws(() => parseProductPackagingResponse({ bagCategories: [{ ...bagCategory, referenceWeightKg: 30 }], packaging: null, historicalRecommendation: null }), /shared fulfillment schema/);
});

test("logistics requests reuse established authenticated-write, session, participant, and 401 cleanup seams", () => {
  const api = read("src/api/logistics.ts");
  for (const helper of ["assertAuthenticatedWrite", "sessionHeaders", "participantHeaders", "clearSession", "ApiError"]) {
    assert.match(api, new RegExp(helper));
  }
  assert.doesNotMatch(api, /AsyncStorage|SecureStore/);
  assert.match(api, /response\.status === 401 && authorization\.authorization/);
  assert.match(api, /invalid-fulfillment-response/);
});

test("seller contacts are fetched only by an explicit assigned First-Mile Trip action", () => {
  const screen = read("app/runner/trips.tsx");
  const card = read("src/features/logistics/ProposedRunnerTripCard.tsx");
  const api = read("src/api/logistics.ts");
  assert.match(screen, /trip\.assignment\?\.status === "assigned"/);
  assert.match(screen, /assignment\?\.status === "assigned"\)\) return/);
  assert.match(screen, /getRunnerTripSellerContacts\(tripId\)/);
  assert.match(screen, /seller\.displayName/);
  assert.match(screen, /seller\.pickupAddress/);
  assert.match(card, /assigned \? \(\s*<Button/);
  assert.match(api, /\/fulfillment\/runner\/trips\/\$\{encodeURIComponent\(tripId\)\}\/seller-contacts/);
});

test("assigned Runner Trips mount evidence-gated custody controls for every target leg", () => {
  const screen = read("app/runner/trips.tsx");
  const control = read("src/features/logistics/RunnerCustodyControl.tsx");
  const api = read("src/api/logistics.ts");
  for (const action of ["pickup", "load", "collection", "delivery"]) assert.match(screen, new RegExp(`"${action}"`));
  assert.match(screen, /trip\.tripStatus === "assigned"/);
  assert.match(screen, /trip\.tripStatus === "in-progress"/);
  assert.match(control, /issueRunnerCustodyChallenge/);
  assert.match(control, /verifyRunnerCustody/);
  assert.match(control, /uploadRunnerCustodyPhoto/);
  assert.match(control, /takePictureAsync/);
  assert.match(control, /Record pending sync/);
  assert.match(api, /\/fulfillment\/custody\/challenges/);
  assert.match(api, /\/fulfillment\/custody\/verify/);
  assert.match(api, /custody-captures/);
  assert.match(api, /idempotency-key/);
});

test("role screens mount real fulfillment routes and checkout no longer sets up designated receivers", () => {
  assert.match(read("app/runner/index.tsx"), /export \{ default \} from "\.\/trips"/);
  assert.match(read("app/buyer/index.tsx"), /\/buyer\/fulfillment/);
  assert.match(read("app/seller/negotiations.tsx"), /\/seller\/packaging/);
  assert.match(read("app/runner/trips.tsx"), /usePoll\(\(\) => listRunnerTrips\(\), 10000\)/);
  assert.match(read("app/runner/trips.tsx"), /partitionRunnerTrips\(poll\.data\)/);
  assert.doesNotMatch(read("app/runner/trips.tsx"), /listRunnerTrips\("/);
  assert.match(read("app/buyer/fulfillment.tsx"), /getBuyerFulfillmentStatus/);
  assert.match(read("app/seller/packaging.tsx"), /saveProductPackaging/);

  const checkout = read("app/buyer/checkout.tsx");
  assert.doesNotMatch(checkout, /Someone else|receiverSelection|receiverKind|receiverName/);
  assert.match(checkout, /Final Handoff is to you, the Buyer/);
  assert.doesNotMatch(read("src/api/client.ts"), /quoteCart|getCartDeliveryOptions|checkout\.requested|recordRunId|kind: "designated"/);
});


test("linked Muster capture uses a fresh camera photo and the authenticated one-time edge upload", () => {
  const screen = read("app/muster-capture.tsx");
  const client = read("src/api/client.ts");
  assert.match(screen, /useActiveParticipant/);
  assert.match(screen, /takePictureAsync/);
  assert.match(screen, /uploadLinkedCapture\(picture\.uri, \{ captureId, token \}\)/);
  assert.doesNotMatch(screen, /launchImageLibrary|MediaLibrary|requestMediaLibraryPermissions/);
  assert.match(client, /\/captures\/linked\/\$\{encodeURIComponent\(input\.captureId\)\}/);
  assert.match(client, /"x-capture-token": input\.token/);
  assert.match(client, /const authorization = sessionHeaders\(\)/);
  assert.match(client, /\.\.\.authorization,/);
});
