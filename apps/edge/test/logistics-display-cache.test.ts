import { Hono } from "hono";
import { PgDialect, type SQL } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { EpochInvalidator, VersionedCache, type RedisMetric } from "@market-runs/redis";
import { LocalRedis, ManualClock } from "@market-runs/redis/testing";
import type { LogisticsDatabase } from "../src/logistics/db.js";
import type { BuyerFulfillmentProjection } from "../src/logistics/buyer-projection.js";
import {
  afterLogisticsCommit,
  LogisticsError,
  PostgresLogisticsRepository,
  type LogisticsRepository,
  type RunnerOfferView,
} from "../src/logistics/repository.js";
import { PostgresLogisticsAutomationRepository } from "../src/logistics/automation-repository.js";
import { fulfillmentLogisticsRoutes, type LogisticsEnvironment } from "../src/logistics/routes.js";
import { LogisticsService, type LogisticsParticipant } from "../src/logistics/service.js";

const NOW = Date.UTC(2027, 0, 15, 12);
const runner = (id = "runner:one"): LogisticsParticipant => ({ id, role: "runner", source: "header" });
const buyer = (id = "buyer:one"): LogisticsParticipant => ({ id, role: "buyer", source: "header" });
const generousBudget = { capacity: 100, refillTokens: 100, intervalMs: 1_000 };

function redisRuntime(originFillBudget = generousBudget) {
  const clock = new ManualClock(NOW);
  const store = new LocalRedis(clock, "edge-display-test:v1");
  const metrics: RedisMetric[] = [];
  let token = 0;
  const endpoints = Object.fromEntries(["runner-trips", "buyer-group"].map((endpoint) => [endpoint, {
    freshTtlMs: 15_000,
    staleTtlMs: 15_000,
    leaseMs: 5_000,
    followerWaitMs: 20,
    followerPollMs: 1,
    retryAfterMs: 500,
    originFillBudget,
    jitterRatio: 0,
    redisOutage: { policy: "origin" as const, originBudget: originFillBudget },
  }]));
  const cache = new VersionedCache({
    store,
    namespace: "edge-display-test:v1",
    endpoints,
    clock,
    random: () => 0.5,
    token: () => `token-${++token}`,
    metrics: (metric) => metrics.push(metric),
  });
  const epochs = new EpochInvalidator({
    store,
    namespace: "edge-display-test:v1",
    clock,
    metrics: (metric) => metrics.push(metric),
  });
  return { cache, epochs, clock, store, metrics };
}

function repository(overrides: Partial<LogisticsRepository>): LogisticsRepository {
  return overrides as LogisticsRepository;
}

function projection(groupId: string, status: BuyerFulfillmentProjection["status"] = "confirmed"): BuyerFulfillmentProjection {
  return {
    deliveryGroupId: groupId,
    status,
    destination: { kind: "collection", label: "Collection Point", instructions: "Bring the code" },
    charges: { goodsKobo: 1_000, deliveryKobo: 200, totalKobo: 1_200, outstandingDemurrageKobo: 0 },
    collectionAvailableFrom: null,
    prepaidStorageEndsAt: null,
    actionRequired: "none",
    updatedAt: NOW,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe("Runner and Buyer display caching", () => {
  it("fills misses, caches empty arrays, and isolates Participant and leg keys", async () => {
    const redis = redisRuntime();
    const listRunnerOffers = vi.fn(async () => []);
    const listRunnerAssignments = vi.fn(async () => []);
    const service = new LogisticsService({
      repository: repository({ listRunnerOffers, listRunnerAssignments }),
      redis,
      now: () => NOW,
    });

    expect(await service.runnerTripOffers(runner())).toEqual([]);
    expect(await service.runnerTripOffers(runner())).toEqual([]);
    expect(await service.runnerTripOffers(runner(), "last-mile")).toEqual([]);
    expect(await service.runnerTripOffers(runner("runner:two"))).toEqual([]);
    expect(listRunnerOffers).toHaveBeenCalledTimes(3);
    expect(listRunnerAssignments).toHaveBeenCalledTimes(3);
    expect(listRunnerOffers).toHaveBeenNthCalledWith(1, { kind: "runner", id: "runner:one" }, NOW, undefined);
    expect(listRunnerOffers).toHaveBeenNthCalledWith(2, { kind: "runner", id: "runner:one" }, NOW, "last-mile");
  });

  it("uses the exact concurrent direct repository path when Redis is not configured", async () => {
    const listRunnerOffers = vi.fn(async () => []);
    const listRunnerAssignments = vi.fn(async () => []);
    const service = new LogisticsService({
      repository: repository({ listRunnerOffers, listRunnerAssignments }),
      now: () => NOW,
    });

    await Promise.all([service.runnerTripOffers(runner()), service.runnerTripOffers(runner())]);
    expect(listRunnerOffers).toHaveBeenCalledTimes(2);
    expect(listRunnerAssignments).toHaveBeenCalledTimes(2);
  });

  it("coalesces a concurrent cold display fill through the service", async () => {
    const redis = redisRuntime();
    const fill = deferred<never[]>();
    const listRunnerOffers = vi.fn(() => fill.promise);
    const listRunnerAssignments = vi.fn(async () => []);
    const service = new LogisticsService({
      repository: repository({ listRunnerOffers, listRunnerAssignments }),
      redis,
    });
    const reads = Array.from({ length: 10 }, () => service.runnerTripOffers(runner()));
    await vi.waitFor(() => expect(listRunnerOffers).toHaveBeenCalledOnce());
    fill.resolve([]);
    expect(await Promise.all(reads)).toEqual(Array.from({ length: 10 }, () => []));
    expect(listRunnerOffers).toHaveBeenCalledOnce();
    expect(listRunnerAssignments).toHaveBeenCalledOnce();
  });

  it("shares Buyer projection/status fills, isolates Buyers, and reloads only invalidated groups", async () => {
    const redis = redisRuntime();
    const views = new Map([
      ["group:one", projection("group:one")],
      ["group:two", projection("group:two")],
    ]);
    const buyerDeliveryGroup = vi.fn(async (_buyerId: string, groupId: string) => views.get(groupId)!);
    const service = new LogisticsService({ repository: repository({ buyerDeliveryGroup }), redis });

    await service.buyerDeliveryGroup(buyer(), "group:one");
    expect((await service.buyerDeliveryGroupStatus(buyer(), "group:one")).status).toBe("confirmed");
    await service.buyerDeliveryGroup(buyer(), "group:two");
    expect(buyerDeliveryGroup).toHaveBeenCalledTimes(2);
    expect(() => service.buyerDeliveryGroup(runner(), "group:one")).toThrow(expect.objectContaining({ status: 403 }));
    expect(buyerDeliveryGroup).toHaveBeenCalledTimes(2);

    views.set("group:one", projection("group:one", "out-for-delivery"));
    const invalidated = await redis.epochs.afterCommit(async () => undefined, { groupIds: ["group:one"] });
    expect(invalidated.invalidation).toEqual({ status: "ok" });
    expect((await redis.store.readEpochs({ groupId: "group:one" })).group).toBe(1);
    expect((await service.buyerDeliveryGroupStatus(buyer(), "group:one")).status).toBe("out-for-delivery");
    await service.buyerDeliveryGroup(buyer(), "group:two");
    expect(buyerDeliveryGroup).toHaveBeenCalledTimes(3);
  });

  it("returns the existing retryable route error shape when the origin-fill budget is exhausted", async () => {
    const redis = redisRuntime({ capacity: 1, refillTokens: 0.001, intervalMs: 60_000 });
    const service = new LogisticsService({
      repository: repository({ listRunnerOffers: async () => [], listRunnerAssignments: async () => [] }),
      redis,
    });
    const app = new Hono();
    app.route("/fulfillment", fulfillmentLogisticsRoutes({ service, rateLimiter: null }));
    const env = { ALLOW_HEADER_AUTH: "true" } as LogisticsEnvironment;
    const request = (id: string) => new Request("http://edge/fulfillment/runner/trips", {
      headers: { "x-participant-id": id, "x-participant-role": "runner" },
    });

    expect((await app.fetch(request("runner:one"), env)).status).toBe(200);
    const response = await app.fetch(request("runner:two"), env);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "display-refresh-required",
      message: "Display refresh is in progress; retry after 500 ms (origin-fill-budget)",
    });
  });

  it("never serves a slow old-epoch Buyer fill after post-commit invalidation", async () => {
    const redis = redisRuntime();
    const oldFill = deferred<BuyerFulfillmentProjection>();
    const buyerDeliveryGroup = vi.fn()
      .mockImplementationOnce(() => oldFill.promise)
      .mockResolvedValue(projection("group:one", "completed"));
    const service = new LogisticsService({ repository: repository({ buyerDeliveryGroup }), redis });
    const oldRead = service.buyerDeliveryGroup(buyer(), "group:one");
    await vi.waitFor(() => expect(buyerDeliveryGroup).toHaveBeenCalledOnce());

    await redis.epochs.afterCommit(async () => undefined, { groupIds: ["group:one"] });
    expect((await service.buyerDeliveryGroup(buyer(), "group:one")).status).toBe("completed");
    oldFill.resolve(projection("group:one", "confirmed"));
    expect((await oldRead).status).toBe("confirmed");
    expect((await service.buyerDeliveryGroup(buyer(), "group:one")).status).toBe("completed");
    expect(buyerDeliveryGroup).toHaveBeenCalledTimes(2);
  });

  it("does not cache origin or authorization failures", async () => {
    const redis = redisRuntime();
    const buyerDeliveryGroup = vi.fn()
      .mockRejectedValueOnce(new LogisticsError(404, "not-found", "Buyer Delivery Group not found"))
      .mockResolvedValueOnce(projection("group:one"));
    const service = new LogisticsService({ repository: repository({ buyerDeliveryGroup }), redis });
    await expect(service.buyerDeliveryGroup(buyer(), "group:one")).rejects.toMatchObject({ status: 404 });
    await expect(service.buyerDeliveryGroup(buyer(), "group:one")).resolves.toMatchObject({ status: "confirmed" });
    await service.buyerDeliveryGroup(buyer(), "group:one");
    expect(buyerDeliveryGroup).toHaveBeenCalledTimes(2);
  });

  it("invalidates Runner reads after config changes and contains invalidation failures with metrics", async () => {
    const redis = redisRuntime();
    const listRunnerOffers = vi.fn(async () => []);
    const service = new LogisticsService({
      repository: repository({ listRunnerOffers, listRunnerAssignments: async () => [] }),
      redis,
    });
    await service.runnerTripOffers(runner());
    await afterLogisticsCommit(redis, async () => "committed", { config: true });
    await service.runnerTripOffers(runner());
    expect(listRunnerOffers).toHaveBeenCalledTimes(2);

    redis.store.failNext("incrementEpochs", new Error("Redis unavailable"));
    await expect(afterLogisticsCommit(redis, async () => "still-committed", { groupIds: ["group:one"] }))
      .resolves.toBe("still-committed");
    expect(redis.metrics).toContainEqual(expect.objectContaining({ name: "cache.invalidation_failed" }));
  });
});

describe("direct Runner display invalidation", () => {
  it("invalidates the winner, other expired offer Runners, and affected groups after acceptance", async () => {
    const redis = redisRuntime();
    const dialect = new PgDialect();
    const db = {
      execute: async (query: SQL) => {
        const text = dialect.sqlToQuery(query).sql.replace(/\s+/g, " ").trim();
        if (text.includes("FROM dispatch_assignments a")) return [];
        if (text.includes("FROM dispatch_offers o JOIN fulfillment_trips t")) {
          return [{ status: "open", expires_at: new Date(NOW + 60_000), trip_status: "dispatching" }];
        }
        if (text.includes("UPDATE dispatch_offers SET status = 'accepted'")) return [{ id: "offer:winner" }];
        if (text.includes("INSERT INTO dispatch_assignments")) {
          return [{
            id: "assignment:winner",
            offer_id: "offer:winner",
            trip_id: "trip:one",
            contract_id: "contract:winner",
            runner_id: "runner:winner",
            runner_channel: "internal",
            runner_payable_kobo: 1_000,
            accepted_at: new Date(NOW),
          }];
        }
        if (text.includes("UPDATE fulfillment_trips SET status = 'assigned'")) return [{ id: "trip:one" }];
        if (text.includes("UPDATE dispatch_offers SET status = 'expired'")) {
          return [{ runner_id: "runner:other" }, { runner_id: "runner:third" }];
        }
        return [];
      },
      transaction: async (work: (tx: unknown) => Promise<unknown>) => work(db),
    } as unknown as LogisticsDatabase;
    const repository = new PostgresLogisticsRepository(db, redis);
    const view = {
      tripId: "trip:one",
      runnerChannel: "internal",
      capacity: { used: 1, limit: 2, unit: "bags" },
      earningSnapshot: { contractId: "contract:winner", runnerPayableKobo: 1_000 },
      deliveryGroups: [{ id: "group:one" }, { id: "group:two" }],
    } as RunnerOfferView;
    Object.assign(repository, { runnerOfferView: async () => view });

    await repository.acceptRunnerOffer({ kind: "runner", id: "runner:winner" }, "offer:winner", NOW);
    for (const runnerId of ["runner:winner", "runner:other", "runner:third"]) {
      expect((await redis.store.readEpochs({ runnerId })).runner).toBe(1);
    }
    for (const groupId of ["group:one", "group:two"]) {
      expect((await redis.store.readEpochs({ groupId })).group).toBe(1);
    }
  });

  it("invalidates the declining Runner and Trip groups after decline", async () => {
    const redis = redisRuntime();
    const dialect = new PgDialect();
    const db = {
      execute: async (query: SQL) => {
        const text = dialect.sqlToQuery(query).sql.replace(/\s+/g, " ").trim();
        if (text.includes("FROM dispatch_offers o WHERE o.id =")) {
          return [{ id: "offer:one", trip_id: "trip:one", status: "open", group_ids: ["group:one"] }];
        }
        return [];
      },
      transaction: async (work: (tx: unknown) => Promise<unknown>) => work(db),
    } as unknown as LogisticsDatabase;
    const repository = new PostgresLogisticsRepository(db, redis);

    await repository.declineRunnerOffer({ kind: "runner", id: "runner:one" }, "offer:one", NOW);
    expect((await redis.store.readEpochs({ runnerId: "runner:one" })).runner).toBe(1);
    expect((await redis.store.readEpochs({ groupId: "group:one" })).group).toBe(1);
  });
});

describe("scheduled display invalidation", () => {
  it("increments created, existing, and expired Runner epochs plus Trip groups after dispatch commit", async () => {
    const redis = redisRuntime();
    const dialect = new PgDialect();
    const db = {
      execute: async (query: SQL) => {
        const text = dialect.sqlToQuery(query).sql.replace(/\s+/g, " ").trim();
        if (text.includes("FROM fulfillment_trips t WHERE t.id =")) {
          return [{ id: "trip:one", plan_id: "plan:one", leg: "last-mile", group_ids: ["group:one", "group:two"] }];
        }
        if (text.includes("FROM dispatch_assignments")) return [];
        if (text.includes("FROM fulfillment_outbox WHERE event_type = 'logistics.trip.dispatch-opened'")) return [];
        if (text.includes("SELECT * FROM dispatch_offers WHERE trip_id =")) {
          return [{ id: "offer:existing", runner_id: "runner:existing", route_snapshot: { route: { version: 1 } } }];
        }
        if (text.includes("INSERT INTO dispatch_offers")) return [{ id: "offer:new" }];
        if (text.includes("UPDATE dispatch_offers SET status = 'expired'")) {
          return [{ id: "offer:expired", runner_id: "runner:expired" }];
        }
        if (text.includes("INSERT INTO fulfillment_outbox")) return [{ id: "outbox:one" }];
        return [];
      },
      transaction: async (work: (tx: unknown) => Promise<unknown>) => work(db),
    } as unknown as LogisticsDatabase;
    const repository = new PostgresLogisticsAutomationRepository(db, redis);

    await expect(repository.saveDispatchBroadcast({
      tripId: "trip:one",
      now: NOW,
      broadcastAt: NOW,
      expireUnassigned: true,
      offers: [{
        id: "offer:new",
        tripId: "trip:one",
        runnerId: "runner:new",
        runnerChannel: "internal",
        channelPreference: "any",
        offeredAt: NOW,
        expiresAt: NOW + 60_000,
        routeSnapshot: { route: { version: 1 } },
      }],
    })).resolves.toEqual({ offersCreated: 1, offersExpired: 1, exceptionCreated: true });

    for (const runnerId of ["runner:new", "runner:existing", "runner:expired"]) {
      expect((await redis.store.readEpochs({ runnerId })).runner).toBe(1);
    }
    for (const groupId of ["group:one", "group:two"]) {
      expect((await redis.store.readEpochs({ groupId })).group).toBe(1);
    }
  });
});
