import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  LOGISTICS_ROUTE_CACHE_TTL_MS,
  planProposedRunnerRoute,
  ProposedRouteUnavailableError,
  type LogisticsRouteCache,
  type ProposedLogisticsRoute,
} from "../src/logistics/route-planner.js";

const origin = { id: "consolidation", location: { latitude: 6.5, longitude: 3.3 } };
const stops = [
  { id: "group-b", location: { latitude: 6.52, longitude: 3.32 } },
  { id: "group-a", location: { latitude: 6.51, longitude: 3.31 } },
];

class Cache implements LogisticsRouteCache {
  readonly values = new Map<string, ProposedLogisticsRoute>();
  async read(key: string) { return this.values.get(key) ?? null; }
  async write(route: ProposedLogisticsRoute) { this.values.set(route.cacheKey, route); }
}

function osrmResponse() {
  return new Response(JSON.stringify({
    code: "Ok",
    trips: [{ distance: 12_400, duration: 1_020.4, geometry: { coordinates: [[3.3, 6.5], [3.31, 6.51], [3.32, 6.52]] } }],
    waypoints: [{ waypoint_index: 0 }, { waypoint_index: 2 }, { waypoint_index: 1 }],
  }), { status: 200, headers: { "content-type": "application/json" } });
}

describe("proposed runner routes", () => {
  it("uses the OSRM multi-stop order and exposes map geometry", async () => {
    const route = await planProposedRunnerRoute({
      baseUrl: "https://osrm.test", origin, stops, cache: new Cache(), now: 1_000, fetchImpl: async () => osrmResponse(),
    });
    expect(route.orderedStopIds).toEqual(["group-a", "group-b"]);
    expect(route.distanceMeters).toBe(12_400);
    expect(route.durationMs).toBe(1_020_400);
    expect(route.geometry).toHaveLength(3);
    expect(route.expiresAt).toBe(1_000 + LOGISTICS_ROUTE_CACHE_TTL_MS);
  });

  it("uses a fresh cached route without another OSRM request", async () => {
    const cache = new Cache();
    let calls = 0;
    const input = { baseUrl: "https://osrm.test", origin, stops, cache, now: 1_000, fetchImpl: async () => { calls += 1; return osrmResponse(); } };
    const first = await planProposedRunnerRoute(input);
    await expect(planProposedRunnerRoute(input)).resolves.toEqual(first);
    expect(calls).toBe(1);
  });

  it("does not invent a straight-line paid quote when routing fails", async () => {
    await expect(planProposedRunnerRoute({
      baseUrl: "https://osrm.test", origin, stops, cache: new Cache(), fetchImpl: async () => new Response("down", { status: 503 }),
    })).rejects.toBeInstanceOf(ProposedRouteUnavailableError);
  });

  const liveOsrmBaseUrl = (env as unknown as { OSRM_LIVE_TEST_BASE_URL?: string }).OSRM_LIVE_TEST_BASE_URL;
  (liveOsrmBaseUrl ? it : it.skip)("queries a real map-backed OSRM HTTP engine when explicitly enabled", { timeout: 20_000 }, async () => {
    const route = await planProposedRunnerRoute({
      baseUrl: liveOsrmBaseUrl!,
      origin: { id: "lagos-origin", location: { latitude: 6.5244, longitude: 3.3792 } },
      stops: [{ id: "lagos-stop", location: { latitude: 6.455, longitude: 3.384 } }],
      cache: new Cache(),
    });
    expect(route.distanceMeters).toBeGreaterThan(0);
    expect(route.durationMs).toBeGreaterThan(0);
    expect(route.geometry.length).toBeGreaterThanOrEqual(2);
    expect(route.orderedStopIds).toEqual(["lagos-stop"]);
  });
});
