import { defineConfig, type PlaywrightTestConfig } from "@playwright/test";

const batch = process.env.STATEFUL_BATCH ?? "all";
const grep: Record<string, RegExp> = {
  ops: /Collection provider|Ops manual finance|Real self-hosted|Second-Mile seal|Final dispute/,
  commerce: /Seller A packaging|Seller B packaging|Buyer Cart A|Buyer Cart B/,
  fixture: /Repository-only paid fixture/,
  runner: /Runner First-Mile|Runner Second\/Last-Mile/,
  muster: /Participant HTTP custody fixture|Muster (Sortation|Second-Mile)/,
  tracking: /Buyer tracking/,
};
const webServer: NonNullable<PlaywrightTestConfig["webServer"]> = [];
if (["commerce", "fixture", "runner", "all"].includes(batch)) {
  webServer.push({
    command: "node e2e/stateful/osrm-stub.mjs",
    url: "http://127.0.0.1:5050/healthz",
    reuseExistingServer: false,
    timeout: 30_000,
  });
}
if (["ops", "all"].includes(batch)) {
  webServer.push({
    command: "pnpm --filter @market-runs/ops dev -- --host 127.0.0.1",
    url: "http://127.0.0.1:7100",
    reuseExistingServer: false,
    timeout: 120_000,
    env: { OPS_EDGE_URL: "http://localhost:8787" },
  });
}
if (["muster", "all"].includes(batch)) {
  webServer.push({
    command: "pnpm --filter @market-runs/muster build && pnpm --filter @market-runs/muster start",
    url: "http://localhost:8796/healthz",
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      IDENTITY_URL: "http://localhost:8789",
      EDGE_API_URL: "http://localhost:8787",
      MUSTER_EDGE_SHARED_SECRET: process.env.STATEFUL_MUSTER_BEARER ?? "market-runs-dev-muster-internal-32chars",
    },
  });
}

export default defineConfig({
  testDir: "./e2e/stateful",
  globalSetup: "./e2e/stateful/global-setup.ts",
  ...(grep[batch] ? { grep: grep[batch] } : {}),
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  forbidOnly: true,
  retries: 0,
  reporter: [["list"], ["json", { outputFile: `tmp/stateful-e2e/results-${batch}.json` }]],
  outputDir: `tmp/stateful-e2e/artifacts-${batch}`,
  use: {
    baseURL: "http://localhost:8796",
    headless: true,
    viewport: { width: 1440, height: 1000 },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  ...(webServer.length ? { webServer } : {}),
});
