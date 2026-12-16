import { Hono } from "hono";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { fulfillmentTrips, secondMileLoadCarts } from "../../../infra/drizzle/fulfillment.js";
import type { OpsRole } from "../src/ops-console/auth.js";
import { opsPerformanceRoutes } from "../src/logistics/performance.js";
import type { Env } from "../src/config/env.js";

const NOW = Date.UTC(2027, 0, 15, 12);
const empty = {
  points: [], routes: [], metrics: [], lastMileEconomics: [],
  observationWindow: { from: new Date(NOW - 30 * 86400000).toISOString(), to: new Date(NOW).toISOString() },
};

function app(role?: OpsRole, mustChangePassword = false) {
  const read = vi.fn(async () => empty);
  const edge = new Hono<{ Bindings: Env }>();
  if (role) edge.use("*", async (c, next) => {
    c.set("opsIdentity", { id: `ops:${role}`, email: `${role}@example.test`, name: role, role, mustChangePassword });
    await next();
  });
  edge.route("/ops/api/logistics", opsPerformanceRoutes({ now: () => NOW, read }));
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
});

describe("multi-hop Pallet schema compatibility", () => {
  it("allows successive Trips for one load while preserving one logical load per Cart", () => {
    const tripIndexes = getTableConfig(fulfillmentTrips).indexes;
    const loadIndex = tripIndexes.find((index) => index.config.name === "fulfillment_trips_second_mile_load_idx");
    expect(loadIndex?.config.unique).toBe(false);
    expect(tripIndexes.some((index) => index.config.name === "fulfillment_trips_second_mile_load_unique")).toBe(false);
    const cartIndexes = getTableConfig(secondMileLoadCarts).indexes;
    expect(cartIndexes.find((index) => index.config.name === "second_mile_load_carts_one_load_per_cart_unique")?.config.unique).toBe(true);
  });
});
