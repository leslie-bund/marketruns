import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { backgroundTasksActive, batteryPercent } from "../src/features/runner/presence-rules.ts";
import { trustedEdgeMediaUrl } from "../src/api/config.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const presence = read("src/features/runner/presence.tsx");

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
