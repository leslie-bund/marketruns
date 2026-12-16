import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 4,
  grepInvert: process.env.E2E_LIVE === "1" ? undefined : /@live/,
  reporter: process.env.CI
    ? [["line"], ["html", { outputFolder: "tmp/playwright-report", open: "never" }]]
    : "list",
  outputDir: "tmp/playwright-results",
  use: {
    headless: true,
    viewport: { width: 1440, height: 1000 },
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "ops",
      testMatch: "ops/**/*.spec.ts",
      use: { baseURL: "http://127.0.0.1:7100" },
    },
    {
      name: "muster",
      testMatch: "muster/**/*.spec.ts",
      use: { baseURL: "http://localhost:8796" },
    },
  ],
  webServer: [
    {
      command: "pnpm --filter @market-runs/ops dev -- --host 127.0.0.1",
      url: "http://127.0.0.1:7100",
      reuseExistingServer: false,
      timeout: 120_000,
      env: { OPS_EDGE_URL: "http://localhost:8787" },
    },
    {
      command: "pnpm --filter @market-runs/muster build && pnpm --filter @market-runs/muster start",
      url: "http://localhost:8796/healthz",
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        IDENTITY_URL: "http://localhost:8789",
        EDGE_API_URL: "http://localhost:8787",
        MUSTER_EDGE_SHARED_SECRET: "market-runs-dev-muster-internal-32chars",
      },
    },
  ],
});
