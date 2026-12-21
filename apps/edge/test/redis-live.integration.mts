import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { Redis } from "@upstash/redis";
import {
  EpochInvalidator,
  SlidingWindowLimiter,
  UpstashRedisStore,
  VersionedCache,
} from "@market-runs/redis";
import { createLogisticsDatabase } from "../src/logistics/db.js";
import { PostgresLogisticsRepository } from "../src/logistics/repository.js";
import { LogisticsService } from "../src/logistics/service.js";
import { fulfillmentLogisticsRoutes } from "../src/logistics/routes.js";

const enabled = process.env.REDIS_LIVE_TEST === "1" && Boolean(
  process.env.DATABASE_URL && process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN,
);
const namespace = `market-runs:live-${Date.now()}-${crypto.randomUUID()}:v1`;
const runnerId = `runner:live-${crypto.randomUUID()}`;
const bagId = `bag:live-${crypto.randomUUID()}`;
const participant = { id: runnerId, role: "runner", source: "header" };
const runnerKey = JSON.stringify([runnerId, null]);
const runnerEpoch = `${namespace}:epoch:runner:${encodeURIComponent(runnerId)}`;
const configEpoch = `${namespace}:epoch:config`;
const originBudget = `${namespace}:origin-budget:runner-trips`;
let redis;
let resources;
let repositoryReads;
let cleanupCacheKeys = [];

function cacheKey(configVersion) {
  const base = `${namespace}:cache:runner-trips:${encodeURIComponent(runnerKey)}:r${encodeURIComponent(runnerId)}-0:c${configVersion}`;
  return [base, `${base}:lease`, `${base}:fence`];
}

before(async () => {
  if (!enabled) return;
  redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
  });
  resources = createLogisticsDatabase({ DATABASE_URL: process.env.DATABASE_URL });
  cleanupCacheKeys = [...cacheKey(0), ...cacheKey(1), runnerEpoch, configEpoch, originBudget];
});

after(async () => {
  if (!enabled) return;
  if (resources) {
    await resources.client`DELETE FROM fulfillment_outbox WHERE aggregate_id = ${bagId}`;
    await resources.client`DELETE FROM bag_categories WHERE id = ${bagId}`;
    await resources.client.end();
  }
  if (redis) await redis.unlink(...cleanupCacheKeys);
});

test("live Neon and Upstash preserve cache, invalidation, stampede, and pre-origin limits", { skip: !enabled, timeout: 120_000 }, async () => {
  const store = new UpstashRedisStore(redis, namespace);
  const cache = new VersionedCache({
    store,
    namespace,
    endpoints: {
      "runner-trips": {
        freshTtlMs: 60_000,
        staleTtlMs: 30_000,
        leaseMs: 30_000,
        followerWaitMs: 15_000,
        followerPollMs: 25,
        retryAfterMs: 100,
        originFillBudget: { capacity: 1, refillTokens: 1, intervalMs: 1_000 },
        redisOutage: { policy: "retry" },
      },
    },
  });
  const epochs = new EpochInvalidator({ store, namespace });
  const postgresRepository = new PostgresLogisticsRepository(resources.db, { epochs });
  repositoryReads = 0;
  const repository = new Proxy(postgresRepository, {
    get(target, property, receiver) {
      if (property !== "listRunnerOffers" && property !== "listRunnerAssignments") return Reflect.get(target, property, receiver);
      return async (...args) => {
        repositoryReads += 1;
        return Reflect.apply(target[property], target, args);
      };
    },
  });
  const service = new LogisticsService({
    repository,
    custodySecret: "live-redis-test-custody-secret",
    redis: { cache, epochs },
  });

  const cold = await Promise.all(Array.from({ length: 12 }, () => service.runnerTripOffers(participant)));
  assert.deepEqual(cold.map(() => []), Array.from({ length: 12 }, () => []));
  assert.equal(repositoryReads, 2, "concurrent cold reads coalesce to one open-offer and one assignment query");
  assert.deepEqual(await service.runnerTripOffers(participant), []);
  assert.equal(repositoryReads, 2, "a fresh empty result avoids Postgres");

  await postgresRepository.saveBagCategory({ kind: "ops", id: "ops:live" }, {
    id: bagId,
    version: 1,
    name: "Live cache test bag",
    lengthCm: 30,
    widthCm: 20,
    heightCm: 10,
    maxWeightKg: 10,
    referenceWeightKg: 5,
    svgRef: "bag:live",
    active: true,
  }, Date.now());
  assert.deepEqual(await service.runnerTripOffers(participant), []);
  assert.equal(repositoryReads, 4, "a committed config write invalidates the cached projection");
  assert.deepEqual(await service.runnerTripOffers(participant), []);
  assert.equal(repositoryReads, 4);

  const limiter = new SlidingWindowLimiter({ redis, namespace });
  const app = new Hono();
  app.route("/fulfillment", fulfillmentLogisticsRoutes({ service, rateLimiter: limiter }));
  const env = {
    ALLOW_HEADER_AUTH: "true",
    DATABASE_URL: process.env.DATABASE_URL,
    RATE_LIMIT_RUNNER_TRIPS_PARTICIPANT: "2",
    RATE_LIMIT_RUNNER_TRIPS_IP: "120",
  };
  const headers = { "x-participant-id": runnerId, "x-participant-role": "runner", "cf-connecting-ip": "203.0.113.10" };
  assert.equal((await app.fetch(new Request("http://edge/fulfillment/runner/trips", { headers }), env)).status, 200);
  assert.equal((await app.fetch(new Request("http://edge/fulfillment/runner/trips", { headers }), env)).status, 200);
  const readsBeforeRejection = repositoryReads;
  const rejected = await app.fetch(new Request("http://edge/fulfillment/runner/trips", { headers }), env);
  assert.equal(rejected.status, 429);
  assert.ok(Number(rejected.headers.get("retry-after")) >= 1);
  assert.equal(repositoryReads, readsBeforeRejection, "the rejected request performs no repository work");
});
