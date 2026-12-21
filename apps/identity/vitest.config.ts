import { defineConfig } from "vitest/config";

/**
 * The identity worker's logic is storage-agnostic (repository seam) and its
 * crypto is WebCrypto — plain node vitest covers it. No Durable Object or
 * Cloudflare bindings are exercised, so no vitest-pool-workers here
 * (contrast apps/edge). postgres.integration.test.ts exercises the public Identity
 * app against the Docker-backed market_runs_test database; the Smile ID sandbox
 * token check is opt-in and uses only documented synthetic identity data.
 */
export default defineConfig({
  test: {
    environment: "node",
    env: {
      UPSTASH_REDIS_REST_URL: "",
      UPSTASH_REDIS_REST_TOKEN: "",
    },
    // Integration files share market_runs_test and truncate tables; run files
    // serially so one suite's cleanup cannot remove a concurrent suite's rows.
    fileParallelism: false,
  },
});
