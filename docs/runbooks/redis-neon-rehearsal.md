# Redis/Neon isolated rehearsal (ADR-0045)

Use this runbook to validate selective Redis caching, invalidation, stampede protection, and rate limits against the dedicated empty Neon Redis rehearsal. It does not authorize traffic against the previous Neon account, staging, or production. Routine automated suites remain on local Postgres.

## Prepare

1. Store the isolated Neon `DATABASE_URL` and targeted `*_TEST_DATABASE_URL` overrides in ignored `infra/.redis-rehearsal/.dev.vars`. Provision the Upstash primary in `eu-west-2`, alongside the isolated Neon rehearsal; store `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, and an independent `RATE_LIMIT_HMAC_SECRET` through the same ignored file or the selected Worker secret manager.
2. Create separate fresh and cached Hyperdrive configurations for the isolated database. Disable caching on the fresh configuration. Start the cached configuration with a 60-second maximum age for approved reference reads only.
3. Apply the ordered migrations:

   ```bash
   node --env-file=infra/.redis-rehearsal/.dev.vars infra/drizzle/migrate-bundles.mjs
   ```

4. Seed synthetic two-Market fixtures through the domain/rehearsal seams. Do not copy records from the previous account.

Deployed verification requires `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, and `RATE_LIMIT_HMAC_SECRET` on both edge and identity. A missing HMAC secret while the Upstash URL is configured intentionally fails health checks and other requests before database work. When Upstash is not configured, the limiter is disabled instead. Routine local Workers tests blank the Upstash URL/token and do not depend on the HMAC secret.

## Verify locally first

The single shared-runtime edge command encounters the existing `workerd` V8 heap limit, so run the complete suite with each file in a fresh process:

```bash
pnpm --filter @market-runs/edge typecheck
set -e
for file in apps/edge/test/*.test.ts; do
  pnpm --filter @market-runs/edge exec vitest run "${file#apps/edge/}"
done
pnpm --filter @market-runs/identity exec tsc --noEmit
pnpm --filter @market-runs/identity test
pnpm --filter @market-runs/mobile typecheck
pnpm --filter @market-runs/mobile test
pnpm test
```

Cache tests must cover fresh/empty/stale reads, invalidation races, cold and expired-request coalescing, leader failure, lease fencing, multi-key origin-fill limits, and Redis outages. Rate-limit tests must prove atomic rejection, `Retry-After`, and zero database construction on rejected requests.

## Run targeted Neon integration

The integration suites use namespaced synthetic records and the explicitly supplied override; they do not use the old account. Example:

```bash
apps/edge/node_modules/.bin/tsx --env-file=infra/.redis-rehearsal/.dev.vars --test apps/edge/test/logistics-runner-offers.integration.mts
LOGISTICS_TEST_TIMEOUT_MS=900000 apps/edge/node_modules/.bin/tsx --env-file=infra/.redis-rehearsal/.dev.vars --test apps/edge/test/logistics-two-market-rehearsal.integration.mts
apps/edge/node_modules/.bin/tsx --env-file=infra/.redis-rehearsal/.dev.vars --test apps/edge/test/ops-performance.integration.mts
```

The explicit timeout override is available because remote Neon can exceed the local default 120-second parent-test limit. Run integration files sequentially so independently namespaced fixtures cannot appear in another suite's global network reads.

After local deterministic suites pass, opt into the real Upstash + Neon integration. The first env file supplies Upstash credentials and the second selects the isolated Neon database:

```bash
REDIS_LIVE_TEST=1 apps/edge/node_modules/.bin/tsx --env-file=infra/.dev.vars --env-file=infra/.redis-rehearsal/.dev.vars --test apps/edge/test/redis-live.integration.mts
```

This live test proves fresh empty-result hits, committed config invalidation, 12-way cold-request coalescing, and a 429 with no repository work. Routine Workers tests explicitly blank Upstash bindings; only this opt-in file may call live Redis.

Use `pg_stat_statements` on the isolated database to compare identical workloads before and after each slice. Record normalized statement calls/time, Redis hit/stale/coalesced/lease-takeover counts, origin-fill budget rejections, CU-hours, and compute active time. `pg_stat_statements_reset()` is optional and permitted only on this isolated rehearsal immediately before a controlled workload.

Validate these behaviors end to end:

- one foreground Runner refresh calls `/fulfillment/runner/trips` once and partitions all three legs locally;
- fresh and legitimate empty Runner results avoid Postgres reads;
- committed mutations increment the correct Runner, group, and config epochs;
- a pre-invalidation origin read cannot become the post-invalidation cached value;
- concurrent cold and expired requests produce only the permitted origin fills;
- mutations always use fresh Postgres state;
- rejected requests return 429/`Retry-After` without constructing a database client;
- the default Ops performance window shares minute-bucketed entries without losing sample counts or `null` metrics.

## Rollout and free-tier exhaustion

After the rehearsal passes, review migrations and deploy thin slices with bounded prewarming and controlled cron resumption. Apply the previous account's configuration only after its CU is available and a separate deployment is authorized. No production-data migration or record copying is part of this rehearsal.

A free-tier account exhausting CU-hours is an operational capacity event, not a production design assumption. If an account is exhausted, pause nonessential Postgres cron, serve last-known cached data where available, fail cold reads without opening Hyperdrive/Postgres, and make authoritative commands unavailable rather than using Redis as the ledger. Production capacity must be provisioned for expected load.
