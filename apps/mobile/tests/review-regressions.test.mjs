import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { auctionTopUpKobo, recoverPendingAuctionSelection } from "../src/features/buyer/auction-state.ts";
import { backgroundTasksActive, batteryPercent } from "../src/features/runner/presence-rules.ts";
import { trustedEdgeMediaUrl } from "../src/api/config.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const auction = read("src/features/buyer/TripAuctionPanel.tsx");
const auctionApi = read("src/api/adr.ts");
const presence = read("src/features/runner/presence.tsx");

test("a lower offer needs no top-up when the proposed delivery price is above Floor Rate", () => {
  const floorRateKobo = 1_000;
  const proposedPriceKobo = 1_200;
  assert.equal(auctionTopUpKobo(900, proposedPriceKobo), 0);
  assert.equal(auctionTopUpKobo(floorRateKobo, proposedPriceKobo), 0);
  assert.equal(auctionTopUpKobo(1_500, proposedPriceKobo), 300);
  assert.match(auction, /auctionTopUpKobo\(offer\.deliveryPriceKobo, heldDeliveryKobo\)/);
});

test("server pending selection and funding restore a higher-price selection after remount", () => {
  const pendingSelection = {
    offerId: "offer:higher",
    funding: { selectedPriceKobo: 1_500, heldDeliveryKobo: 1_200, requiredTopUpKobo: 300, overHoldKobo: 0 },
  };
  const view = {
    pendingSelection,
    offers: [{ id: "offer:higher", deliveryPriceKobo: 1_500 }],
  };
  assert.deepEqual(recoverPendingAuctionSelection(view), pendingSelection);
  assert.equal(recoverPendingAuctionSelection({
    pendingSelection,
    offers: [{ id: "offer:higher", deliveryPriceKobo: 1_400 }],
  }), null);
  assert.match(auctionApi, /pendingSelection\?:/);
  assert.match(auction, /recoverPendingAuctionSelection\(auction\.data\)/);
  assert.match(auction, /setPending\(recovered\)/);
});

test("provider-open payment recovery remains connected to the server-restored pending selection", () => {
  assert.match(auction, /candidate\.stage === "provider-open"/);
  assert.match(auction, /candidate\.stage === "confirmation-unknown"/);
  assert.match(auction, /void confirmAttempt\(attempt\)/);
  assert.match(auction, /finishSelection\(pending\.offerId/);
  assert.match(auction, /active && active\.stage !== "ready"/);
});

test("background remount restores collection when either native task is still active", () => {
  assert.equal(backgroundTasksActive({ locationStarted: true, geofenceStarted: false }), true);
  assert.equal(backgroundTasksActive({ locationStarted: false, geofenceStarted: true }), true);
  assert.equal(backgroundTasksActive({ locationStarted: false, geofenceStarted: false }), false);
  assert.match(presence, /hasStartedLocationUpdatesAsync\(LOCATION_TASK\)/);
  assert.match(presence, /hasStartedGeofencingAsync\(GEOFENCE_TASK\)/);
  assert.match(presence, /setEnabled\(true\)/);
  assert.match(presence, /setBackground\(backgroundTasksActive/);
});

test("stopping Presence invalidates an in-flight restore and stops native collection", () => {
  assert.match(presence, /restoreVersion\.current \+= 1/);
  assert.match(presence, /restoreVersion\.current !== version/);
  assert.match(presence, /await stopRunnerPresence\(\)/);
  assert.match(presence, /AsyncStorage\.removeItem\(CONFIG_KEY\)/);
  assert.match(presence, /stopLocationUpdatesAsync\(LOCATION_TASK\)/);
  assert.match(presence, /stopGeofencingAsync\(GEOFENCE_TASK\)/);
});

test("raw 49.5% and 49.9% fail the inclusive 50% battery gate", () => {
  for (const [raw, percent] of [[0.495, 49], [0.499, 49], [0.5, 50]]) {
    assert.equal(batteryPercent(raw), percent);
  }
  assert.equal(batteryPercent(0.495) >= 50, false);
  assert.equal(batteryPercent(0.499) >= 50, false);
  assert.equal(batteryPercent(0.5) >= 50, true);
  assert.match(presence, /batteryAllowsNewWork\(batteryLevel\)/);
});

test("credentialed product video requests are restricted to the configured edge origin", () => {
  const edge = "https://edge.example.com";
  assert.equal(trustedEdgeMediaUrl("https://edge.example.com/products/one/capture?media=video", edge), "https://edge.example.com/products/one/capture?media=video");
  assert.equal(trustedEdgeMediaUrl("https://attacker.example.com/video.mp4", edge), null);
  assert.equal(trustedEdgeMediaUrl("https://edge.example.com@attacker.example.com/video.mp4", edge), null);
  assert.equal(trustedEdgeMediaUrl("https://user:pass@edge.example.com/video.mp4", edge), null);
  assert.equal(trustedEdgeMediaUrl("file:///private/video.mp4", edge), null);
  assert.equal(trustedEdgeMediaUrl("not a URL", edge), null);
  assert.match(read("src/features/product-video.tsx"), /trustedEdgeMediaUrl\(uri\)/);
});
