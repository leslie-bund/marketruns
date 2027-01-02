import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const script = read("scripts/build-staging-apk.sh");
const launch = read("app/index.tsx");
const signIn = read("app/signin.tsx");
const profile = read("app/onboarding/profile.tsx");
const appJson = JSON.parse(read("app.json"));
const appConfig = read("app.config.js");

test("staging APK build keeps one environment through prebuild and Gradle and validates the bundle", () => {
  const source = script.indexOf('source "$ENV_FILE"');
  const prebuild = script.indexOf("expo prebuild");
  const gradle = script.indexOf(":app:assembleRelease");
  const localhostGuard = script.indexOf('development localhost is embedded');
  const stagingGuard = script.indexOf('required staging Edge URL is missing');
  assert.ok(source >= 0 && source < prebuild && prebuild < gradle);
  assert.ok(script.includes("export EAS_BUILD_PROFILE=staging"));
  assert.ok(localhostGuard > gradle && stagingGuard > gradle);
  assert.ok(script.includes('python3 - "$APK" "$EXPO_PUBLIC_EDGE_URL"'));
});

test("launch and authentication use production branding and plain language", () => {
  assert.ok(launch.includes('eyebrow="ERRANDS, COORDINATED"'));
  assert.ok(launch.includes("NIGERIA"));
  assert.ok(!launch.includes("market.toUpperCase()"));
  assert.ok(!launch.includes("infra/dev-servers.sh"));
  assert.ok(!launch.includes("Edge unreachable at"));
  assert.ok(!signIn.includes("Participant bearer"));
  assert.ok(!signIn.includes("biometric-capture-v2"));
  assert.ok(!profile.includes('useState("Balogun")'));
  assert.ok(profile.includes("markets.data?.[0]"));
});

test("native splash uses the Market Runs icon and brand background", () => {
  assert.deepEqual(appJson.expo.splash, {
    image: "./assets/icon.png",
    resizeMode: "contain",
    backgroundColor: "#111713",
  });
});

test("Expo splash plugin uses the Market Runs icon instead of the SDK default", () => {
  const plugin = appJson.expo.plugins.find((entry) => Array.isArray(entry) && entry[0] === "expo-splash-screen");
  assert.ok(plugin);
  assert.equal(plugin[1].image, "./assets/icon.png");
  assert.equal(plugin[1].backgroundColor, "#111713");
  assert.equal(plugin[1].resizeMode, "contain");
});

test("Android cookie networking matches Smile ID OkHttp through prebuild", () => {
  assert.ok(appConfig.includes("withAppBuildGradle"));
  assert.ok(appConfig.includes("com.squareup.okhttp3:okhttp-urlconnection:5.4.0"));
});
