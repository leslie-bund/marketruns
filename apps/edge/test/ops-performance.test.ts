import { Hono } from "hono";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { VersionedCache } from "@market-runs/redis";
import { LocalRedis, ManualClock } from "@market-runs/redis/testing";
import { fulfillmentTrips, secondMileLoadCarts } from "../../../infra/drizzle/fulfillment.js";
import type { OpsRole } from "../src/ops-console/auth.js";
import { opsPerformanceRoutes, type OpsPerformanceQuery } from "../src/logistics/performance.js";
import type { Env } from "../src/config/env.js";

const NOW = Date.UTC(2027, 0, 15, 12);
const empty = {
  points: [], routes: [], metrics: [], lastMileEconomics: [],
  observationWindow: { from: new Date(NOW - 30 * 86400000).toISOString(), to: new Date(NOW).toISOString() },
};

function performanceCache(originFillBudget = { capacity: 20, refillTokens: 20, intervalMs: 1_000 }) {
  const store = new LocalRedis(new ManualClock(NOW));
  const cache = new VersionedCache({
    store,
    namespace: "ops-performance-test:v1",
    endpoints: {
      "ops-performance": {
        freshTtlMs: 60_000,
        staleTtlMs: 120_000,
        leaseMs: 5_000,
        followerWaitMs: 20,
        followerPollMs: 1,
        retryAfterMs: 500,
        originFillBudget,
        redisOutage: { policy: "origin", originBudget: originFillBudget },
      },
    },
    random: () => 0.5,
    token: () => crypto.randomUUID(),
  });
  return { cache, store };
}

function app(
  role?: OpsRole,
  mustChangePassword = false,
  options: { now?: () => number; cache?: VersionedCache | null } = {},
  read = vi.fn(async () => empty),
) {
  const edge = new Hono<{ Bindings: Env }>();
  if (role) edge.use("*", async (c, next) => {
    c.set("opsIdentity", { id: `ops:${role}`, email: `${role}@example.test`, name: role, role, mustChangePassword });
    await next();
  });
  edge.route("/ops/api/logistics", opsPerformanceRoutes({ now: () => NOW, read, ...options }));
  return { edge, read };
}

function request(query = "") {
  return new Request(`http://edge/ops/api/logistics/performance${query}`);
}

describe("Ops performance route", () => {
  it.each(["viewer", "operator", "finance", "admin"] as const)("allows the read-only %s role and reports its source window", async (role) => {
    const { edge, read } = app(role);
    const response = await edge.fetch(request(), {} as Env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(empty);
    expect(read).toHaveBeenCalledWith({
      marketId: null,
      observationWindow: empty.observationWindow,
    });
  });

  it("requires the existing Ops identity and a redeemed bootstrap password", async () => {
    const anonymous = app();
    expect((await anonymous.edge.fetch(request(), {} as Env)).status).toBe(401);
    expect(anonymous.read).not.toHaveBeenCalled();
    const bootstrap = app("viewer", true);
    const response = await bootstrap.edge.fetch(request(), {} as Env);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "password-change-required" });
    expect(bootstrap.read).not.toHaveBeenCalled();
  });

  it("passes an explicit ISO Market/window filter and rejects invalid ranges", async () => {
    const { edge, read } = app("viewer");
    const from = new Date(NOW - 60_000).toISOString();
    const to = new Date(NOW).toISOString();
    const response = await edge.fetch(request(`?marketId=market%3Aa&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`), {} as Env);
    expect(response.status).toBe(200);
    expect(read).toHaveBeenCalledWith({ marketId: "market:a", observationWindow: { from, to } });
    const reversed = await edge.fetch(request(`?from=${encodeURIComponent(to)}&to=${encodeURIComponent(from)}`), {} as Env);
    expect(reversed.status).toBe(400);
    expect(read).toHaveBeenCalledOnce();
  });

  it("shares hits only within the same Ops role, Market, and observation window", async () => {
    const { cache } = performanceCache();
    const read = vi.fn(async () => empty);
    const viewer = app("viewer", false, { cache }, read);
    const marketA = request("?marketId=market%3Aa");
    expect((await viewer.edge.fetch(marketA, {} as Env)).status).toBe(200);
    expect((await viewer.edge.fetch(marketA, {} as Env)).status).toBe(200);
    expect(read).toHaveBeenCalledOnce();

    const admin = app("admin", false, { cache }, read);
    expect((await admin.edge.fetch(marketA, {} as Env)).status).toBe(200);
    expect(read).toHaveBeenCalledTimes(2);
    expect((await viewer.edge.fetch(request("?marketId=market%3Ab"), {} as Env)).status).toBe(200);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("quantizes the default rolling window to shared one-minute boundaries", async () => {
    let now = NOW + 20_123;
    const { cache } = performanceCache();
    const read = vi.fn(async (query: OpsPerformanceQuery) => ({ ...empty, observationWindow: query.observationWindow }));
    const { edge } = app("viewer", false, { cache, now: () => now }, read);
    const first = await edge.fetch(request(), {} as Env);
    expect(await first.json()).toMatchObject({
      observationWindow: { from: new Date(NOW - 30 * 86400000).toISOString(), to: new Date(NOW).toISOString() },
    });

    now = NOW + 59_999;
    expect((await edge.fetch(request(), {} as Env)).status).toBe(200);
    expect(read).toHaveBeenCalledOnce();
    now = NOW + 60_000;
    expect((await edge.fetch(request(), {} as Env)).status).toBe(200);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[1]?.[0].observationWindow.to).toBe(new Date(NOW + 60_000).toISOString());
  });

  it("retains exact custom boundaries and separates windows that differ by one millisecond", async () => {
    const { cache } = performanceCache();
    const read = vi.fn(async (query: OpsPerformanceQuery) => ({ ...empty, observationWindow: query.observationWindow }));
    const { edge } = app("viewer", false, { cache }, read);
    const from = new Date(NOW - 60_000 + 123).toISOString();
    const to = new Date(NOW + 987).toISOString();
    const query = `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    expect((await edge.fetch(request(query), {} as Env)).status).toBe(200);
    expect((await edge.fetch(request(query), {} as Env)).status).toBe(200);
    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith({ marketId: null, observationWindow: { from, to } });

    const nextFrom = new Date(NOW - 60_000 + 124).toISOString();
    expect((await edge.fetch(request(`?from=${encodeURIComponent(nextFrom)}&to=${encodeURIComponent(to)}`), {} as Env)).status).toBe(200);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[1]?.[0].observationWindow).toEqual({ from: nextFrom, to });
  });

  it("preserves null metrics and zero sample counts on a cached hit", async () => {
    const { cache } = performanceCache();
    const body = {
      ...empty,
      metrics: [{
        pointId: "point:a",
        averageDwellMinutes: { value: null, sampleCount: 0 },
        onTimeDispatchPct: { value: null, sampleCount: 0 },
        damageRatePct: null,
        costPerCartKobo: null,
      }],
    };
    const read = vi.fn(async () => body);
    const { edge } = app("viewer", false, { cache }, read);
    expect(await (await edge.fetch(request(), {} as Env)).json()).toEqual(body);
    expect(await (await edge.fetch(request(), {} as Env)).json()).toEqual(body);
    expect(read).toHaveBeenCalledOnce();
  });

  it("uses direct reads when Redis is absent or unavailable", async () => {
    const direct = app("viewer", false, { cache: null });
    expect((await direct.edge.fetch(request(), {} as Env)).status).toBe(200);
    expect((await direct.edge.fetch(request(), {} as Env)).status).toBe(200);
    expect(direct.read).toHaveBeenCalledTimes(2);

    const { cache, store } = performanceCache();
    const outage = app("viewer", false, { cache });
    store.failNext("readEpochs", new Error("Redis unavailable"));
    expect((await outage.edge.fetch(request(), {} as Env)).status).toBe(200);
    expect(outage.read).toHaveBeenCalledOnce();
  });

  it("maps bounded cache retries to the existing retryable performance error", async () => {
    const { cache } = performanceCache({ capacity: 1, refillTokens: 1, intervalMs: 60_000 });
    const { edge, read } = app("viewer", false, { cache });
    expect((await edge.fetch(request("?marketId=market%3Aa"), {} as Env)).status).toBe(200);
    const response = await edge.fetch(request("?marketId=market%3Ab"), {} as Env);
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("1");
    expect(await response.json()).toEqual({
      error: "logistics-performance-unavailable",
      message: "Durable logistics performance records are unavailable",
      retryAfterMs: 500,
    });
    expect(read).toHaveBeenCalledOnce();
  });
});

describe("multi-hop Pallet schema compatibility", () => {
  it("allows successive Trips and preserves load history for each Cart", () => {
    const tripIndexes = getTableConfig(fulfillmentTrips).indexes;
    const loadIndex = tripIndexes.find((index) => index.config.name === "fulfillment_trips_second_mile_load_idx");
    expect(loadIndex?.config.unique).toBe(false);
    expect(tripIndexes.some((index) => index.config.name === "fulfillment_trips_second_mile_load_unique")).toBe(false);
    const cartIndexes = getTableConfig(secondMileLoadCarts).indexes;
    expect(cartIndexes.some((index) => index.config.name === "second_mile_load_carts_one_load_per_cart_unique")).toBe(false);
    expect(cartIndexes.find((index) => index.config.name === "second_mile_load_carts_cart_idx")?.config.unique).toBe(false);
  });
});
