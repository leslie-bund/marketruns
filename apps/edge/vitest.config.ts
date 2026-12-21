import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

const betterAuthStub = new URL("./test/better-auth-stub.ts", import.meta.url).pathname;

/**
 * Durable Object tests run in the real Workers runtime (workerd) against the
 * bindings declared in the single wrangler config (AGENTS.md: tests use
 * @cloudflare/vitest-pool-workers). Run the complete suite one file per process
 * to avoid the shared-runtime V8 heap limit documented in AGENTS.md.
 */
export default defineWorkersConfig({
  resolve: {
    alias: [
      { find: /^better-auth$/, replacement: betterAuthStub },
      { find: /^better-auth\/adapters\/drizzle$/, replacement: betterAuthStub },
      { find: /^better-auth\/plugins$/, replacement: betterAuthStub },
    ],
  },
  test: {
    poolOptions: {
      workers: {
        wrangler: { configPath: "../../infra/wrangler.edge.toml" },
        miniflare: {
          // Network access stays disabled by default. The real-OSRM planner test
          // runs only when its explicit opt-in binding is supplied.
          bindings: {
            OSRM_BASE_URL: "",
            OSRM_LIVE_TEST_BASE_URL: process.env.OSRM_LIVE_TEST_BASE_URL ?? "",
            DATABASE_URL: "",
            UPSTASH_REDIS_REST_URL: "",
            UPSTASH_REDIS_REST_TOKEN: "",
            ALLOW_HEADER_AUTH: "true",
            ID_DOCUMENT_HMAC_SECRET: "test-document-hmac-key",
            OPS_LEGACY_DEV: "true",
            OPS_LOCAL_DEV: "true",
          },
        },
        // Pending DO alarms left over from timer tests trip the pool's
        // per-file storage-isolation bookkeeping ("Isolated storage failed"),
        // not the assertions. Isolation is preserved by convention instead:
        // every test file namespaces its DO ids by market (ao/ce/cg/st).
        isolatedStorage: false,
      },
    },
  },
});
