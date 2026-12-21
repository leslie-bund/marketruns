import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { SlidingWindowPolicy, SlidingWindowResult } from "@market-runs/redis";
import {
  fulfillmentLogisticsRoutes,
  type FulfillmentLogisticsRouteOptions,
  type LogisticsEnvironment,
  type LogisticsHonoEnvironment,
} from "../src/logistics/routes.js";
import type { LogisticsService } from "../src/logistics/service.js";

const database = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("../src/logistics/db.js", () => ({
  createLogisticsDatabase: database.create,
  logisticsDatabaseConfigured: () => true,
}));

const env = {
  ALLOW_HEADER_AUTH: "true",
  DATABASE_URL: "postgres://localhost/market_runs_test",
} as LogisticsEnvironment;

function allowed(): SlidingWindowResult {
  return { status: "allowed", limit: 30, remaining: 29, resetAt: 60_000, retryAfterMs: 0, degraded: false };
}

function limited(retryAfterMs: number): SlidingWindowResult {
  return { status: "limited", limit: 30, remaining: 0, resetAt: 60_000, retryAfterMs };
}

function app(options: FulfillmentLogisticsRouteOptions) {
  const instance = new Hono<LogisticsHonoEnvironment>();
  instance.route("/fulfillment", fulfillmentLogisticsRoutes(options));
  return instance;
}

function tripsRequest(ip = "203.0.113.10") {
  return new Request("http://edge/fulfillment/runner/trips", {
    headers: {
      "x-participant-id": "runner:one",
      "x-participant-role": "runner",
      "cf-connecting-ip": ip,
    },
  });
}

describe("Runner Trips distributed rate limits", () => {
  it("evaluates independent Participant and IP limits before any database factory work", async () => {
    let rejectParticipant: ((result: SlidingWindowResult) => void) | undefined;
    const limit = vi.fn(async (identifier: string, _policy: SlidingWindowPolicy): Promise<SlidingWindowResult> => {
      if (identifier.startsWith("participant:")) {
        return new Promise((resolve) => { rejectParticipant = resolve; });
      }
      return allowed();
    });
    const pending = app({ rateLimiter: { limit } }).fetch(tripsRequest(), env);
    await vi.waitFor(() => expect(limit).toHaveBeenCalledTimes(2));
    rejectParticipant!(limited(12_500));
    const response = await pending;

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("13");
    expect(await response.json()).toEqual({
      error: "rate-limited",
      message: "Too many Runner Trip requests; retry later",
    });
    expect(limit.mock.calls.map(([identifier, policy]) => [identifier, policy.policy, policy.limit, policy.window, policy.outage])).toEqual([
      ["participant:runner:one", "fulfillment.runner-trips.participant", 30, "1 m", "fail-open"],
      ["ip:203.0.113.10", "fulfillment.runner-trips.ip", 120, "1 m", "fail-open"],
    ]);
    expect(database.create).not.toHaveBeenCalled();
  });

  it("uses the largest Retry-After value and configurable limits", async () => {
    const limit = vi.fn(async (identifier: string): Promise<SlidingWindowResult> =>
      identifier.startsWith("ip:") ? limited(30_100) : limited(2_000));
    const response = await app({ rateLimiter: { limit } }).fetch(tripsRequest(), {
      ...env,
      RATE_LIMIT_RUNNER_TRIPS_PARTICIPANT: "7",
      RATE_LIMIT_RUNNER_TRIPS_IP: "9",
    });

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("31");
    expect(limit.mock.calls.map(([, policy]) => policy.limit)).toEqual([7, 9]);
    expect(database.create).not.toHaveBeenCalled();
  });

  it("fails open when the ordinary-read limiter is unavailable", async () => {
    const runnerTripOffers = vi.fn(async () => []);
    const service = { runnerTripOffers } as unknown as LogisticsService;
    const limit = vi.fn(async (identifier: string): Promise<SlidingWindowResult> => identifier.startsWith("participant:")
      ? { status: "unavailable", retryAfterMs: 1_000, error: new Error("Redis unavailable") }
      : allowed());
    const response = await app({ service, rateLimiter: { limit } }).fetch(tripsRequest(), env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ trips: [] });
    expect(runnerTripOffers).toHaveBeenCalledOnce();
    expect(limit).toHaveBeenCalledTimes(2);
  });

  it("does not apply the consolidated-read policy to other Runner endpoints", async () => {
    const acceptRunnerTrip = vi.fn(async () => ({ assignmentId: "assignment:one", status: "assigned" }));
    const service = { acceptRunnerTrip } as unknown as LogisticsService;
    const limit = vi.fn(async (): Promise<SlidingWindowResult> => limited(1_000));
    const response = await app({ service, rateLimiter: { limit } }).fetch(new Request("http://edge/fulfillment/runner/trips/trip:one/accept", {
      method: "POST",
      headers: { "x-participant-id": "runner:one", "x-participant-role": "runner" },
    }), env);

    expect(response.status).toBe(200);
    expect(acceptRunnerTrip).toHaveBeenCalledOnce();
    expect(limit).not.toHaveBeenCalled();
  });

  it("keeps direct local behavior when no limiter is configured", async () => {
    const runnerTripOffers = vi.fn(async () => []);
    const service = { runnerTripOffers } as unknown as LogisticsService;
    const response = await app({ service }).fetch(tripsRequest(), env);

    expect(response.status).toBe(200);
    expect(runnerTripOffers).toHaveBeenCalledOnce();
  });
});
