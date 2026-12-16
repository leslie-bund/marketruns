import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBuyerFulfillmentTimeline,
  formatLogisticsRouteSummary,
  formatProposedTripStops,
  formatRouteDistance,
  formatRouteDuration,
  formatRunnerTripLoad,
  isCustodyShortCodeComplete,
  normalizeCustodyShortCode,
  normalizeSellerPackaging,
  routeCoordinates,
  routeRegion,
  validateSellerPackaging,
} from "../src/features/logistics/logistics.ts";

const route = {
  id: "route:one",
  origin: { label: "Central store", coordinate: { latitude: 6.5, longitude: 3.3 } },
  destination: { label: "Collection point", coordinate: { latitude: 6.54, longitude: 3.37 } },
  stops: [
    { id: "stop:one", label: "Market cart", coordinate: { latitude: 6.51, longitude: 3.34 } },
    { id: "stop:two", label: "Neighbourhood group", coordinate: { latitude: 6.52, longitude: 3.35 } },
  ],
  geometry: [{ latitude: 6.505, longitude: 3.32 }],
  distanceMeters: 5250,
  durationSeconds: 1140,
};

test("route coordinates and accessible summary preserve origin, geometry, stop order, and destination", () => {
  assert.deepEqual(routeCoordinates(route), [
    route.origin.coordinate,
    route.geometry[0],
    route.stops[0].coordinate,
    route.stops[1].coordinate,
    route.destination.coordinate,
  ]);
  const summary = formatLogisticsRouteSummary(route);
  assert.match(summary, /Central store to Collection point/);
  assert.match(summary, /1, Market cart; 2, Neighbourhood group/);
  assert.match(summary, /5\.3 km, 19 min/);
});

test("route region contains all points and enforces a useful minimum zoom", () => {
  const region = routeRegion(routeCoordinates(route));
  assert.equal(region.latitude, (6.5 + 6.54) / 2);
  assert.equal(region.longitude, (3.3 + 3.37) / 2);
  assert.ok(region.latitudeDelta > 0.04);
  assert.ok(region.longitudeDelta > 0.07);
  assert.equal(routeRegion([]), null);
  assert.equal(routeRegion([route.origin.coordinate]).latitudeDelta, 0.004);
});

test("route and runner load formatters stay concise and grammatically correct", () => {
  assert.equal(formatRouteDistance(850), "850 m");
  assert.equal(formatRouteDistance(1000), "1.0 km");
  assert.equal(formatRouteDuration(59), "1 min");
  assert.equal(formatRouteDuration(60), "1 min");
  assert.equal(formatRouteDuration(61), "2 min");
  assert.equal(formatRunnerTripLoad({ bagCount: 1, usedCapacity: 12.25, capacity: 30, capacityUnit: "kg" }), "1 bag · 12.3 / 30 kg");
});

test("proposed trips expose the stop count appropriate to each mile", () => {
  const base = { id: "proposal:one", route, load: { bagCount: 2, usedCapacity: 10, capacity: 20, capacityUnit: "kg" }, estimatedEarningsKobo: 250000 };
  assert.equal(formatProposedTripStops({ ...base, kind: "first-mile", consignmentCount: 2 }), "2 consignments");
  assert.equal(formatProposedTripStops({ ...base, kind: "second-mile", cartStopCount: 1 }), "1 cart stop");
  assert.equal(formatProposedTripStops({ ...base, kind: "last-mile", deliveryGroupStopCount: 3 }), "3 delivery-group stops");
});

test("buyer timeline uses only fixed buyer-safe collection stages", () => {
  const timeline = buildBuyerFulfillmentTimeline([
    { status: "confirmed", occurredAt: 1000 },
    { status: "being-prepared", occurredAt: 2000 },
  ], "collection");
  assert.deepEqual(timeline.stages.map((stage) => [stage.label, stage.state]), [
    ["Confirmed", "completed"],
    ["Being prepared", "current"],
    ["Ready for collection", "upcoming"],
    ["Completed", "upcoming"],
  ]);
  assert.equal(timeline.delayed, false);
  assert.equal(timeline.summary, "Latest status: Being prepared.");
});

test("delay preserves the latest buyer progress and a later update clears the delay", () => {
  const delayed = buildBuyerFulfillmentTimeline([
    { status: "confirmed" },
    { status: "out-for-delivery" },
    { status: "delayed" },
  ], "delivery");
  assert.equal(delayed.delayed, true);
  assert.equal(delayed.stages[2].label, "Out for delivery");
  assert.equal(delayed.stages[2].state, "current");
  assert.equal(delayed.summary, "Delayed. Latest progress: Out for delivery.");

  const completed = buildBuyerFulfillmentTimeline([
    { status: "confirmed" },
    { status: "delayed" },
    { status: "completed", occurredAt: 3000 },
  ], "delivery");
  assert.equal(completed.delayed, false);
  assert.ok(completed.stages.every((stage) => stage.state === "completed"));
  assert.equal(completed.stages[3].occurredAt, 3000);
});

test("seller packaging validation rejects missing, zero, fractional, and unsafe bag counts", () => {
  const empty = { bagCategory: "", bagCount: "", submissionMethod: "runner-pickup" };
  assert.deepEqual(validateSellerPackaging(empty), {
    bagCategory: "Choose a bag category.",
    bagCount: "Enter a whole number of bags greater than zero.",
  });
  for (const bagCount of ["0", "-1", "1.5", "two", "9007199254740992"]) {
    assert.ok(validateSellerPackaging({ ...empty, bagCategory: "standard", bagCount }).bagCount);
  }
  assert.equal(normalizeSellerPackaging({ ...empty, bagCount: "2" }), null);
});

test("valid seller packaging normalizes to a numeric count and preserves submission method", () => {
  assert.deepEqual(normalizeSellerPackaging({
    bagCategory: "standard",
    bagCount: "3",
    submissionMethod: "seller-self-submit",
  }), {
    bagCategory: "standard",
    bagCount: 3,
    submissionMethod: "seller-self-submit",
  });
});

test("custody short codes normalize to their bounded transfer-specific alphabet", () => {
  assert.equal(normalizeCustodyShortCode("12-34ab", "numeric", 6), "1234");
  assert.equal(normalizeCustodyShortCode("ab-12cd-99", "alphanumeric", 6), "AB12CD");
  assert.equal(isCustodyShortCodeComplete("123456", "numeric", 6), true);
  assert.equal(isCustodyShortCodeComplete("12345", "numeric", 6), false);
  assert.equal(isCustodyShortCodeComplete("abc123", "alphanumeric", 6), false);
  assert.equal(isCustodyShortCodeComplete("ABC123", "alphanumeric", 6), true);
});
