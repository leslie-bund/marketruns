import { describe, expect, it } from "vitest";
import { PgDialect, type SQL } from "drizzle-orm/pg-core";
import { PostgresLogisticsAutomationRepository } from "../src/logistics/automation-repository.js";
import type { LogisticsDatabase } from "../src/logistics/db.js";

const NOW = 1_800_000_000_000;
const dialect = new PgDialect();

function groupRow(index: number) {
  const suffix = String(index).padStart(3, "0");
  return {
    id: `group:${suffix}`,
    buyer_id: `buyer:${suffix}`,
    plan_id: `plan:${suffix}`,
    consolidation_point_id: "point:consolidation",
    point_market_id: "market:main",
    point_latitude: 6.5,
    point_longitude: 3.3,
    operational_state: "active",
    verification: "verified",
    verification_due_at: null,
    destination: {
      mode: "home",
      address: `Home ${suffix}`,
      location: { latitude: 6.51, longitude: 3.31 },
    },
    charge_snapshot: { serviceDay: "2027-01-15" },
    locked_at: new Date(NOW - 10_000),
  };
}

function cartRow(index: number) {
  const suffix = String(index).padStart(3, "0");
  return {
    cart_id: `cart:${suffix}`,
    delivery_group_id: `group:${suffix}`,
    market_id: "market:main",
    buyer_id: `buyer:${suffix}`,
    payment_status: "paid",
    preparation_status: "ready-for-collection",
    bag_count: 2,
    declared_bag_volume_cm3: 2_000,
  };
}

function quoteRow(index: number) {
  const suffix = String(index).padStart(3, "0");
  return {
    delivery_group_id: `group:${suffix}`,
    snapshot: { cutoffAt: NOW + 60_000 + index },
    config: { bufferMs: 1_000 },
  };
}

function routeRow(index: number) {
  return {
    id: `route:${index}`,
    version: 1,
    leg: "last-mile",
    origin_point_id: "point:consolidation",
    destination_point_id: null,
    geometry: { type: "LineString", coordinates: [[3.3, 6.5], [3.31, 6.51]] },
    distance_meters: 10_000,
    duration_ms: 600_000,
    stops: [],
    active: true,
  };
}

function tripRow(index: number) {
  return {
    id: `trip:${index}`,
    plan_id: `plan:00${index}`,
    leg: "last-mile",
    route_id: `route:${index}`,
    route_version: 1,
    proposed_geometry: { type: "LineString", coordinates: [[3.3, 6.5], [3.31, 6.51]] },
    proposed_distance_meters: 10_000 + index,
    proposed_duration_ms: 600_000,
    second_mile_load_id: null,
    status: "proposed",
    started_at: null,
    created_at: new Date(NOW - 5_000 + index),
  };
}

function stopRows(index: number) {
  return [{
    id: `stop:${index}:1`,
    trip_id: `trip:${index}`,
    sequence: 1,
    kind: "consolidation",
    point_id: "point:consolidation",
    delivery_group_id: null,
    latitude: 6.5,
    longitude: 3.3,
    instructions: null,
  }, {
    id: `stop:${index}:2`,
    trip_id: `trip:${index}`,
    sequence: 2,
    kind: "delivery",
    point_id: null,
    delivery_group_id: `group:00${index}`,
    latitude: 6.51,
    longitude: 3.31,
    instructions: null,
  }];
}

function automationDatabase(groupCount: number, withTrips = false) {
  const queries: string[] = [];
  const groups = Array.from({ length: groupCount }, (_, index) => groupRow(index));
  const carts = Array.from({ length: groupCount }, (_, index) => cartRow(index));
  const quotes = Array.from({ length: groupCount }, (_, index) => quoteRow(index));
  const trips = Array.from({ length: groupCount }, (_, index) => tripRow(index));
  const db = {
    execute: async (query: SQL) => {
      const compiled = dialect.sqlToQuery(query);
      const text = compiled.sql.replace(/\s+/g, " ").trim();
      const firstParameter = compiled.params[0];
      const ids = typeof firstParameter === "string" && firstParameter.startsWith("{")
        ? JSON.parse(`[${firstParameter.slice(1, -1)}]`) as string[]
        : [];
      queries.push(text);
      if (text.includes("FROM delivery_groups g JOIN fulfillment_plan_groups")) return groups;
      if (text.includes("FROM fulfillment_carts WHERE delivery_group_id = ANY")) {
        return carts.filter((cart) => ids.includes(cart.delivery_group_id));
      }
      if (text.includes("FROM fulfillment_checkout_quotes q LEFT JOIN markets")) {
        return quotes.filter((quote) => ids.includes(quote.delivery_group_id));
      }
      if (text.includes("FROM packaging_discrepancies")) {
        return carts.filter((cart) => ids.includes(cart.cart_id))
          .map((cart) => ({ id: `discrepancy:${cart.cart_id}`, cart_id: cart.cart_id }));
      }
      if (text.includes("FROM fulfillment_trips t")) return withTrips ? trips : [];
      if (text.includes("FROM fulfillment_trip_stops")) {
        return trips.filter((trip) => ids.includes(trip.id)).flatMap((trip) => stopRows(Number(trip.id.split(":")[1])));
      }
      if (text.includes("FROM logistics_routes WHERE id = ANY")) {
        return trips.filter((trip) => ids.includes(trip.route_id)).map((trip) => routeRow(Number(trip.id.split(":")[1])));
      }
      if (text.includes("FROM dispatch_offers")) {
        return trips.filter((trip) => ids.includes(trip.id)).map((trip, index) => ({
          id: `offer:${index}`,
          trip_id: trip.id,
          runner_id: "runner:one",
          status: "open",
          offered_at: new Date(NOW - 2_000),
          route_snapshot: { route: { version: 1 } },
        }));
      }
      if (text.includes("FROM fulfillment_outbox WHERE aggregate_type = 'fulfillment-trip'")) {
        return trips.filter((trip) => ids.includes(trip.id)).flatMap((trip, index) => [{
          aggregate_id: trip.id,
          event_type: "logistics.last-mile-trip.planned",
          payload: {
            groupIds: [`group:00${index}`],
            capacity: { used: 2, limit: 5, unit: "bags" },
            load: { bagCount: 2 },
            earningSnapshot: { optimizedTrip: true, runnerPayableKobo: 2_100 },
          },
        }, {
          aggregate_id: trip.id,
          event_type: "logistics.trip.dispatch-opened",
          payload: { broadcastAt: NOW - 2_000 },
        }]);
      }
      if (text.includes("FROM fulfillment_route_revisions")) return [];
      if (text.includes("FROM logistics_network_points WHERE id = ANY")) {
        return ids.includes("point:consolidation") ? [{ id: "point:consolidation", market_id: "market:main" }] : [];
      }
      if (text.includes("FROM dispatch_policies")) {
        return [{
          market_id: "market:main",
          leg: "last-mile",
          preferred_channel: "internal",
          gig_enabled: false,
          preferred_window_ms: 120_000,
          all_runner_window_ms: 480_000,
        }];
      }
      if (text.includes("FROM runner_contracts")) {
        return [{
          id: "contract:latest",
          runner_id: "runner:one",
          leg: "last-mile",
          channel: "internal",
          effective_from: new Date(NOW - 10_000),
          fixed_consignment_fee_kobo: null,
          floor_rate: { baseKobo: 1_000, perKilometerKobo: 100, perMinuteKobo: 10, bagCapacity: 5 },
        }, {
          id: "contract:old",
          runner_id: "runner:one",
          leg: "last-mile",
          channel: "internal",
          effective_from: new Date(NOW - 20_000),
          fixed_consignment_fee_kobo: null,
          floor_rate: { baseKobo: 900, perKilometerKobo: 100, perMinuteKobo: 10, bagCapacity: 5 },
        }, {
          id: "contract:two",
          runner_id: "runner:two",
          leg: "last-mile",
          channel: "internal",
          effective_from: new Date(NOW - 10_000),
          fixed_consignment_fee_kobo: null,
          floor_rate: { baseKobo: 1_000, perKilometerKobo: 100, perMinuteKobo: 10, bagCapacity: 5 },
        }];
      }
      if (text.includes("FROM fulfillment_trip_pallets")) return [];
      if (text.includes("FROM fulfillment_plan_groups pg JOIN delivery_groups")) {
        return groups.filter((group) => ids.includes(group.plan_id));
      }
      throw new Error(`Unexpected query: ${text}`);
    },
  } as unknown as LogisticsDatabase;
  return { db, queries };
}

describe("Postgres logistics automation read batching", () => {
  it("chunks planning reads and preserves cart, quote, and discrepancy projections", async () => {
    const { db, queries } = automationDatabase(101);

    const result = await new PostgresLogisticsAutomationRepository(db).planningGroups(NOW);

    expect(result).toHaveLength(101);
    expect(result[0]).toMatchObject({
      id: "group:000",
      planId: "plan:000",
      cutoffAt: NOW + 59_000,
      blockingDiscrepancyIds: ["discrepancy:cart:000"],
      carts: [{ cartId: "cart:000", bagCount: 2, declaredBagVolumeCm3: 2_000 }],
    });
    expect(result[100]).toMatchObject({
      id: "group:100",
      cutoffAt: NOW + 59_100,
      blockingDiscrepancyIds: ["discrepancy:cart:100"],
      carts: [{ cartId: "cart:100" }],
    });
    expect(queries).toHaveLength(7);
    expect(queries.filter((query) => query.includes("delivery_group_id = ANY"))).toHaveLength(4);
    expect(queries.filter((query) => query.includes("cart_id = ANY"))).toHaveLength(2);
  });

  it("projects multiple dispatch trips with a fixed statement count and latest contracts", async () => {
    const { db, queries } = automationDatabase(3, true);

    const result = await new PostgresLogisticsAutomationRepository(db).dispatchTrips(NOW);

    expect(result.map((trip) => trip.id)).toEqual(["trip:0", "trip:1", "trip:2"]);
    expect(result.map((trip) => trip.groups[0]?.id)).toEqual(["group:000", "group:001", "group:002"]);
    expect(result.map((trip) => trip.route?.distanceMeters)).toEqual([10_000, 10_001, 10_002]);
    for (const [index, trip] of result.entries()) {
      expect(trip.marketId).toBe("market:main");
      expect(trip.broadcastAt).toBe(NOW - 2_000);
      expect(trip.offers).toEqual([{
        id: `offer:${index}`,
        runnerId: "runner:one",
        status: "open",
        offeredAt: NOW - 2_000,
        routeVersion: 1,
      }]);
      expect(trip.contracts.map((contract) => contract.id)).toEqual(["contract:latest", "contract:two"]);
      expect(trip.lastMilePlan?.groupIds).toEqual([`group:00${index}`]);
      expect(trip.groups[0]?.blockingDiscrepancyIds).toEqual([`discrepancy:cart:00${index}`]);
    }
    expect(queries).toHaveLength(15);
    expect(queries.filter((query) => query.includes("FROM fulfillment_trip_stops"))).toHaveLength(1);
    expect(queries.filter((query) => query.includes("FROM runner_contracts"))).toHaveLength(1);
    expect(queries.filter((query) => query.includes("FROM fulfillment_plan_groups pg"))).toHaveLength(1);
  });
});
