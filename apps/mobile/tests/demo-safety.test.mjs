import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Runner background location is consent-gated and media capture stays camera-only", () => {
  const config = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));
  const location = config.expo.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === "expo-location");
  assert.match(location[1].locationWhenInUseUsageDescription, /foreground location/);
  assert.match(location[1].locationAlwaysAndWhenInUseUsageDescription, /consent/);
  assert.equal(location[1].isIosBackgroundLocationEnabled, true);
  assert.equal(location[1].isAndroidBackgroundLocationEnabled, true);
  assert.ok(config.expo.plugins.includes("expo-task-manager"));
  assert.ok(config.expo.android.permissions.includes("ACCESS_BACKGROUND_LOCATION"));
  assert.ok(config.expo.android.permissions.includes("FOREGROUND_SERVICE_LOCATION"));
  assert.ok(config.expo.ios.infoPlist.UIBackgroundModes.includes("location"));
  assert.equal(config.expo.plugins.some((plugin) => String(plugin).includes("media-library")), false);
});
