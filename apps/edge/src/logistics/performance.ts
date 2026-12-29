import { Hono, type Context } from "hono";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { VersionedCache } from "@market-runs/redis";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import type { Env } from "../config/env.js";
import { edgeRedis } from "../config/redis.js";
import { createLogisticsDatabase, logisticsDatabaseConfigured, type LogisticsDatabase } from "./db.js";

type Row = Record<string, unknown>;
type PerformanceEnvironment = { Bindings: Env };
type PerformanceContext = Context<PerformanceEnvironment>;

export interface OpsObservationWindow {
  from: string;
  to: string;
}

export interface OpsPerformanceQuery {
  marketId: string | null;
  observationWindow: OpsObservationWindow;
}

interface SampledMetric {
  value: number | null;
  sampleCount: number;
}

interface PointMetric {
  pointId: string;
  occupiedBags: number;
  inboundCarts: number | null;
  outboundCarts: number | null;
  inboundBags: number | null;
  outboundBags: number | null;
  averageDwellMinutes: SampledMetric;
  p95DwellMinutes: SampledMetric;
  onTimeDispatchPct: SampledMetric;
  discrepancyRatePct: SampledMetric;
  damageRatePct: null;
  evidenceCompliancePct: SampledMetric;
  volumeDays: number | null;
  demurrageKobo: number | null;
  costPerCartKobo: number | null;
  costPerBagKobo: number | null;
  platformVarianceKobo: number | null;
  sampleCounts: {
    inbound: number;
    outbound: number;
    dwell: number;
    dispatch: number;
    discrepancy: number;
    damage: number;
    evidence: number;
    volumeDays: number;
    demurrage: number;
    cost: number;
    costCarts: number;
    costBags: number;
  };
}

export interface OpsPerformanceRouteOptions {
  now?: () => number;
  read?: (query: OpsPerformanceQuery) => Promise<unknown>;
  cache?: VersionedCache | null;
}

const DEFAULT_WINDOW_MS = 30 * 24 * 60 * 60_000;
const MINUTE_MS = 60_000;
const iso = (value: number | Date): string => (value instanceof Date ? value : new Date(value)).toISOString();
const text = (value: unknown): string => String(value);
const numeric = (value: unknown): number => Number(value);
const optionalNumeric = (value: unknown): number | null => value === null || value === undefined ? null : numeric(value);
const millis = (value: unknown): number => value instanceof Date ? value.getTime() : new Date(String(value)).getTime();

function textArray(values: readonly string[]): string {
  return `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
}

function parsed<T>(value: T): T {
  return typeof value === "string" ? JSON.parse(value) as T : value;
}

async function rows(db: LogisticsDatabase, query: SQL): Promise<Row[]> {
  const result = await db.execute(query);
  return Array.isArray(result) ? result as Row[] : Array.from(result as unknown as Iterable<Row>);
}

function requiredCoordinate(latitude: unknown, longitude: unknown, id: string) {
  const location = { latitude: numeric(latitude), longitude: numeric(longitude) };
  if (!Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) {
    throw new Error(`Performance topology record ${id} has no durable coordinates`);
  }
  return location;
}

function sampled(value: unknown, sampleCount: unknown): SampledMetric {
  const count = numeric(sampleCount ?? 0);
  return { value: count === 0 || value === null || value === undefined ? null : numeric(value), sampleCount: count };
}

function metricIdFilter(marketId: string | null, alias: string): SQL {
  if (marketId === null) return sql`TRUE`;
  return sql`(${sql.raw(alias)}.market_id = ${marketId} OR EXISTS (
    SELECT 1 FROM logistics_market_points filter_mapping
    WHERE filter_mapping.point_id = ${sql.raw(alias)}.id AND filter_mapping.market_id = ${marketId}
  ))`;
}

async function readMarkets(db: LogisticsDatabase, marketId: string | null) {
  const result = await rows(db, sql`
    SELECT id, name, active, center_latitude, center_longitude
    FROM markets
    WHERE ${marketId === null ? sql`TRUE` : sql`id = ${marketId}`}
    ORDER BY name, id
  `);
  return result.map((market) => ({
    id: text(market.id),
    name: text(market.name),
    kind: "market" as const,
    marketIds: [text(market.id)],
    location: requiredCoordinate(market.center_latitude, market.center_longitude, text(market.id)),
    operationalState: market.active ? "active" as const : "closed" as const,
    overdue: false,
    capacity: null,
    verificationStatus: null,
  }));
}

async function readPoints(db: LogisticsDatabase, marketId: string | null, now: number) {
  const result = await rows(db, sql`
    SELECT p.id, p.kind, p.name, p.latitude, p.longitude, p.operational_state, p.bag_capacity,
      p.verification, p.verification_due_at,
      COALESCE((
        SELECT array_agg(mapping.market_id ORDER BY mapping.market_id)
        FROM logistics_market_points mapping WHERE mapping.point_id = p.id
      ), ARRAY[p.market_id]::text[]) AS market_ids
    FROM logistics_network_points p
    WHERE ${metricIdFilter(marketId, "p")}
    ORDER BY p.name, p.id
  `);
  return result.map((point) => {
    const verification = text(point.verification);
    const dueAt = point.verification_due_at === null ? null : millis(point.verification_due_at);
    return {
      id: text(point.id),
      name: text(point.name),
      kind: text(point.kind) as "sortation" | "consolidation",
      marketIds: (point.market_ids as string[]).map(String),
      location: requiredCoordinate(point.latitude, point.longitude, text(point.id)),
      operationalState: text(point.operational_state) as "active" | "paused" | "closed",
      overdue: dueAt !== null && dueAt <= now,
      capacity: { used: 0, limit: numeric(point.bag_capacity), unit: "bags" },
      verificationStatus: verification === "suspended" ? null : verification as "pending" | "verified",
    };
  });
}

async function readRoutes(db: LogisticsDatabase, marketId: string | null, to: string) {
  const result = await rows(db, sql`
    SELECT r.id, r.version, r.leg, r.origin_point_id, r.geometry, r.distance_meters, r.duration_ms,
      r.active, origin.name AS origin_name, origin.operational_state AS origin_state,
      destination.name AS destination_name, destination.kind AS destination_kind,
      destination.operational_state AS destination_state, origin.kind AS origin_kind,
      COALESCE(r.destination_point_id, r.stops->-1->>'pointId', r.stops->-1->>'id', last_stop.point_id, last_stop.id) AS destination_ref,
      planned.cutoff_ms,
      EXISTS (
        SELECT 1 FROM fulfillment_trips open_trip
        WHERE open_trip.route_id = r.id AND open_trip.route_version = r.version
          AND open_trip.status NOT IN ('completed', 'cancelled')
      ) AS has_open_trip,
      CASE WHEN second_capacity.load_count > 0 AND second_capacity.incomplete_count = 0 AND second_capacity.used IS NOT NULL AND second_capacity.capacity IS NOT NULL THEN jsonb_build_object(
        'used', second_capacity.used, 'limit', second_capacity.capacity, 'unit', 'kg'
      ) ELSE COALESCE(revision.new_capacity_snapshot, planned.payload->'capacity') END AS capacity
    FROM logistics_routes r
    JOIN logistics_network_points origin ON origin.id = r.origin_point_id
    LEFT JOIN logistics_network_points destination ON destination.id = r.destination_point_id
    LEFT JOIN LATERAL (
      SELECT stop.point_id, stop.id
      FROM fulfillment_trips trip
      JOIN fulfillment_trip_stops stop ON stop.trip_id = trip.id
      WHERE trip.route_id = r.id AND trip.route_version = r.version
      ORDER BY trip.created_at DESC, stop.sequence DESC, stop.id DESC LIMIT 1
    ) last_stop ON TRUE
    LEFT JOIN LATERAL (
      SELECT event.payload, NULLIF(event.payload->>'cutoffAt', '')::numeric AS cutoff_ms
      FROM fulfillment_outbox event
      WHERE event.event_type = 'logistics.last-mile-trip.planned'
        AND event.payload->'route'->>'id' = r.id
        AND NULLIF(event.payload->'route'->>'version', '')::integer = r.version
      ORDER BY event.created_at DESC, event.id DESC LIMIT 1
    ) planned ON TRUE
    LEFT JOIN LATERAL (
      SELECT revision.new_capacity_snapshot
      FROM fulfillment_route_revisions revision
      WHERE revision.new_route_id = r.id AND revision.new_route_version = r.version
      ORDER BY revision.revision DESC LIMIT 1
    ) revision ON TRUE
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS load_count, SUM(load.actual_weight_kg)::float AS used,
        SUM(load.weight_capacity_kg)::float AS capacity,
        COUNT(*) FILTER (WHERE load.actual_weight_kg IS NULL OR load.actual_volume_cm3 IS NULL OR load.weight_capacity_kg IS NULL)::int AS incomplete_count
      FROM (
        SELECT DISTINCT load.id, load.actual_weight_kg, load.actual_volume_cm3, load.weight_capacity_kg
        FROM fulfillment_trips trip
        JOIN second_mile_loads load ON load.id = trip.second_mile_load_id
        WHERE trip.route_id = r.id AND trip.route_version = r.version
          AND trip.status IN ('proposed', 'dispatching', 'assigned', 'in-progress')
      ) load
    ) second_capacity ON TRUE
    WHERE ${marketId === null ? sql`TRUE` : sql`(
      ${metricIdFilter(marketId, "origin")} OR ${metricIdFilter(marketId, "destination")} OR EXISTS (
        SELECT 1 FROM fulfillment_trips filter_trip
        JOIN fulfillment_trip_stops filter_stop ON filter_stop.trip_id = filter_trip.id
        JOIN fulfillment_carts filter_cart ON filter_cart.delivery_group_id = filter_stop.delivery_group_id
        WHERE filter_trip.route_id = r.id AND filter_trip.route_version = r.version AND filter_cart.market_id = ${marketId}
      )
    )`}
    ORDER BY r.id, r.version
  `);
  const actualRoutes = await rows(db, sql`
    SELECT trip.route_id AS id, trip.route_version AS version, trip.leg,
      origin_stop.point_id AS origin_point_id, trip.proposed_geometry AS geometry,
      trip.proposed_distance_meters AS distance_meters, trip.proposed_duration_ms AS duration_ms,
      (trip.status NOT IN ('completed', 'cancelled')) AS active,
      origin.name AS origin_name, origin.operational_state AS origin_state, origin.kind AS origin_kind,
      destination.name AS destination_name, destination.kind AS destination_kind, destination.operational_state AS destination_state,
      destination_stop.point_id AS destination_ref,
      TRUE AS has_open_trip,
      NULL::numeric AS cutoff_ms,
      CASE WHEN load_totals.load_count > 0 AND load_totals.incomplete_count = 0 THEN jsonb_build_object(
        'used', load_totals.used, 'limit', load_totals.capacity, 'unit', 'kg'
      ) ELSE NULL END AS capacity
    FROM fulfillment_trips trip
    JOIN LATERAL (
      SELECT stop.point_id FROM fulfillment_trip_stops stop WHERE stop.trip_id = trip.id ORDER BY stop.sequence, stop.id LIMIT 1
    ) origin_stop ON TRUE
    JOIN LATERAL (
      SELECT stop.point_id FROM fulfillment_trip_stops stop WHERE stop.trip_id = trip.id ORDER BY stop.sequence DESC, stop.id DESC LIMIT 1
    ) destination_stop ON TRUE
    JOIN logistics_network_points origin ON origin.id = origin_stop.point_id
    LEFT JOIN logistics_network_points destination ON destination.id = destination_stop.point_id
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS load_count, SUM(load.actual_weight_kg)::float AS used,
        SUM(load.weight_capacity_kg)::float AS capacity,
        COUNT(*) FILTER (WHERE load.actual_weight_kg IS NULL OR load.actual_volume_cm3 IS NULL OR load.weight_capacity_kg IS NULL)::int AS incomplete_count
      FROM (
        SELECT DISTINCT load.id, load.actual_weight_kg, load.actual_volume_cm3, load.weight_capacity_kg
        FROM fulfillment_trip_pallets membership
        JOIN second_mile_loads load ON load.id = membership.load_id
        WHERE membership.trip_id = trip.id
        UNION
        SELECT DISTINCT load.id, load.actual_weight_kg, load.actual_volume_cm3, load.weight_capacity_kg
        FROM second_mile_loads load WHERE load.id = trip.second_mile_load_id
      ) load
    ) load_totals ON TRUE
    WHERE NOT EXISTS (
      SELECT 1 FROM logistics_routes stored WHERE stored.id = trip.route_id AND stored.version = trip.route_version
    ) AND ${marketId === null ? sql`TRUE` : sql`(
      ${metricIdFilter(marketId, "origin")} OR ${metricIdFilter(marketId, "destination")} OR EXISTS (
        SELECT 1 FROM fulfillment_trip_stops filter_stop
        JOIN fulfillment_carts filter_cart ON filter_cart.delivery_group_id = filter_stop.delivery_group_id
        WHERE filter_stop.trip_id = trip.id AND filter_cart.market_id = ${marketId}
      )
    )`}
    ORDER BY trip.route_id, trip.route_version
  `);
  result.push(...actualRoutes);
  result.sort((left, right) => text(left.id).localeCompare(text(right.id)) || numeric(left.version) - numeric(right.version));
  return result.map((route) => {
    if (route.destination_ref === null) throw new Error(`Performance Route ${text(route.id)} has no durable destination`);
    const originState = text(route.origin_state);
    const destinationState = route.destination_state === null ? null : text(route.destination_state);
    const operationalState = !route.active || originState === "closed" || destinationState === "closed" ? "closed" as const
      : originState === "paused" || destinationState === "paused" ? "paused" as const : "active" as const;
    const cutoffMs = optionalNumeric(route.cutoff_ms);
    const geometry = parsed(route.geometry as { coordinates: Array<[number, number]> });
    return {
      id: `${text(route.id)}:${numeric(route.version)}`,
      kind: route.leg === "second-mile" && route.origin_kind === "sortation" && route.destination_kind === "sortation"
        ? "sortation-transfer" as const : text(route.leg) as "first-mile" | "second-mile" | "last-mile",
      label: `${text(route.origin_name)} → ${text(route.destination_name ?? "Last-Mile Trip")}`,
      originPointId: text(route.origin_point_id),
      destinationPointId: text(route.destination_ref),
      geometry: geometry.coordinates.map(([longitude, latitude]) => requiredCoordinate(latitude, longitude, `${text(route.id)}:${numeric(route.version)}`)),
      operationalState,
      overdue: cutoffMs !== null && cutoffMs <= millis(to) && route.has_open_trip === true && operationalState !== "closed",
      capacity: route.capacity === null ? null : parsed(route.capacity as Record<string, unknown>),
      distanceMeters: optionalNumeric(route.distance_meters),
      durationMs: optionalNumeric(route.duration_ms),
      cutoffAt: cutoffMs === null ? null : iso(cutoffMs),
    };
  });
}

async function readPointMetrics(db: LogisticsDatabase, pointIds: string[], window: OpsObservationWindow): Promise<Map<string, PointMetric>> {
  const result = new Map<string, PointMetric>();
  if (pointIds.length === 0) return result;
  const ids = textArray(pointIds);
  const [metricRows, costRows] = await Promise.all([
    rows(db, sql`
      WITH receipts AS (
        SELECT point.id AS point_id, event.id AS event_id, subject.subject_id AS cart_id,
          cart.bag_count, event.occurred_at
        FROM logistics_network_points point
        JOIN custody_challenges challenge ON challenge.subjects->>'pointId' = point.id
        JOIN custody_events event ON event.challenge_id = challenge.id AND event.confirmation_state = 'confirmed'
        JOIN custody_event_subjects subject ON subject.event_id = event.id AND subject.subject_type = 'cart'
        JOIN fulfillment_carts cart ON cart.cart_id = subject.subject_id
        WHERE point.id = ANY(${ids}::text[])
          AND ((point.kind = 'sortation' AND event.action = 'sortation-receipt')
            OR (point.kind = 'consolidation' AND event.action = 'consolidation-receipt'))
      ), departures AS (
        SELECT point.id AS point_id, event.id AS event_id, subject.subject_id AS cart_id,
          cart.bag_count, event.occurred_at
        FROM logistics_network_points point
        JOIN custody_challenges challenge ON challenge.subjects->>'pointId' = point.id
        JOIN custody_events event ON event.challenge_id = challenge.id AND event.confirmation_state = 'confirmed'
        JOIN custody_event_subjects subject ON subject.event_id = event.id AND subject.subject_type = 'cart'
        JOIN fulfillment_carts cart ON cart.cart_id = subject.subject_id
        WHERE point.id = ANY(${ids}::text[])
          AND event.action IN ('load', 'delivery', 'collection')
      ), inbound_samples AS (
        SELECT DISTINCT point_id, cart_id, bag_count FROM receipts
        WHERE occurred_at >= ${window.from}::timestamptz AND occurred_at < ${window.to}::timestamptz
      ), outbound_samples AS (
        SELECT DISTINCT point_id, cart_id, bag_count FROM departures
        WHERE occurred_at >= ${window.from}::timestamptz AND occurred_at < ${window.to}::timestamptz
      ), inbound AS (
        SELECT point_id, COUNT(*)::int AS carts, SUM(bag_count)::float AS bags FROM inbound_samples GROUP BY point_id
      ), outbound AS (
        SELECT point_id, COUNT(*)::int AS carts, SUM(bag_count)::float AS bags FROM outbound_samples GROUP BY point_id
      ), current_events AS (
        SELECT * FROM (
          SELECT point_id, cart_id, bag_count, 'receipt' AS action, occurred_at, event_id, 1 AS priority FROM receipts
          UNION ALL
          SELECT point_id, cart_id, bag_count, 'departure' AS action, occurred_at, event_id, 2 AS priority FROM departures
        ) movement
      ), current_inventory AS (
        SELECT point_id, cart_id, bag_count FROM (
          SELECT point_id, cart_id, bag_count, action,
            ROW_NUMBER() OVER (PARTITION BY point_id, cart_id ORDER BY occurred_at DESC, priority DESC, event_id DESC) AS position
          FROM current_events
        ) latest WHERE position = 1 AND action = 'receipt'
      ), occupied AS (
        SELECT point_id, SUM(bag_count)::float AS bags FROM current_inventory GROUP BY point_id
      ), dwell_samples AS (
        SELECT receipt.point_id, receipt.event_id,
          EXTRACT(EPOCH FROM (departure.departed_at - receipt.occurred_at)) * 1000 AS dwell_ms
        FROM receipts receipt
        JOIN LATERAL (
          SELECT MIN(departure.occurred_at) AS departed_at FROM departures departure
          WHERE departure.point_id = receipt.point_id AND departure.cart_id = receipt.cart_id
            AND departure.occurred_at >= receipt.occurred_at
        ) departure ON departure.departed_at IS NOT NULL
        WHERE receipt.occurred_at >= ${window.from}::timestamptz AND receipt.occurred_at < ${window.to}::timestamptz
      ), dwell AS (
        SELECT point_id, COUNT(*)::int AS samples, AVG(dwell_ms) / 60000 AS average_minutes,
          percentile_disc(0.95) WITHIN GROUP (ORDER BY dwell_ms) / 60000 AS p95_minutes
        FROM dwell_samples GROUP BY point_id
      ), dispatch_samples AS (
        SELECT route.origin_point_id AS point_id, trip.id,
          COALESCE(first_stop.completed_at, trip.started_at) AS dispatched_at,
          COALESCE(planned.cutoff_ms, quoted.cutoff_ms) AS cutoff_ms,
          trip.proposed_duration_ms
        FROM fulfillment_trips trip
        JOIN logistics_routes route ON route.id = trip.route_id AND route.version = trip.route_version
        LEFT JOIN LATERAL (
          SELECT stop.completed_at FROM fulfillment_trip_stops stop
          WHERE stop.trip_id = trip.id AND stop.completed_at IS NOT NULL
          ORDER BY stop.sequence, stop.id LIMIT 1
        ) first_stop ON TRUE
        LEFT JOIN LATERAL (
          SELECT NULLIF(event.payload->>'cutoffAt', '')::numeric AS cutoff_ms
          FROM fulfillment_outbox event
          WHERE event.event_type = 'logistics.last-mile-trip.planned' AND event.aggregate_id = trip.id
          ORDER BY event.created_at DESC, event.id DESC LIMIT 1
        ) planned ON TRUE
        LEFT JOIN LATERAL (
          SELECT MIN(NULLIF(quote.snapshot->>'cutoffAt', '')::numeric
            - COALESCE(NULLIF(market.config->>'bufferMs', '')::numeric, 0)) AS cutoff_ms
          FROM fulfillment_checkout_quotes quote
          JOIN markets market ON market.id = quote.market_id
          WHERE quote.plan_id = trip.plan_id
        ) quoted ON TRUE
        WHERE route.origin_point_id = ANY(${ids}::text[])
      ), dispatch AS (
        SELECT point_id, COUNT(*)::int AS samples,
          100.0 * COUNT(*) FILTER (WHERE dispatched_at + proposed_duration_ms * interval '1 millisecond' <= to_timestamp(cutoff_ms / 1000)) / COUNT(*) AS on_time_pct
        FROM dispatch_samples
        WHERE dispatched_at IS NOT NULL AND cutoff_ms IS NOT NULL
          AND dispatched_at >= ${window.from}::timestamptz AND dispatched_at < ${window.to}::timestamptz
        GROUP BY point_id
      ), discrepancy_samples AS (
        SELECT receipt.point_id, receipt.event_id,
          EXISTS (
            SELECT 1 FROM packaging_discrepancies discrepancy
            WHERE discrepancy.cart_id = receipt.cart_id AND discrepancy.recorded_at >= receipt.occurred_at
              AND discrepancy.recorded_at < COALESCE(departure.departed_at, ${window.to}::timestamptz)
          ) AS discrepancy
        FROM receipts receipt
        LEFT JOIN LATERAL (
          SELECT MIN(departure.occurred_at) AS departed_at FROM departures departure
          WHERE departure.point_id = receipt.point_id AND departure.cart_id = receipt.cart_id
            AND departure.occurred_at >= receipt.occurred_at
        ) departure ON TRUE
        WHERE receipt.occurred_at >= ${window.from}::timestamptz AND receipt.occurred_at < ${window.to}::timestamptz
      ), discrepancies AS (
        SELECT point_id, COUNT(*)::int AS samples,
          100.0 * COUNT(*) FILTER (WHERE discrepancy) / COUNT(*) AS discrepancy_pct
        FROM discrepancy_samples GROUP BY point_id
      ), evidence AS (
        SELECT point.id AS point_id, COUNT(event.id)::int AS samples,
          100.0 * COUNT(event.id) FILTER (WHERE
            event.confirmation_state = 'confirmed' AND event.connectivity = 'online'
            AND challenge.consumed_at IS NOT NULL
            AND event.occurred_at >= challenge.issued_at AND event.occurred_at <= challenge.expires_at
            AND COALESCE(array_length(event.photo_refs, 1), 0) > 0
          ) / NULLIF(COUNT(event.id), 0) AS compliance_pct
        FROM logistics_network_points point
        JOIN custody_challenges challenge ON challenge.subjects->>'pointId' = point.id
        JOIN custody_events event ON event.challenge_id = challenge.id
        WHERE point.id = ANY(${ids}::text[])
          AND event.occurred_at >= ${window.from}::timestamptz AND event.occurred_at < ${window.to}::timestamptz
        GROUP BY point.id
      ), storage AS (
        SELECT worksheet.point_id, SUM(worksheet.actual_volume_days)::float AS volume_days, COUNT(*)::int AS samples
        FROM manual_payout_worksheets worksheet
        JOIN manual_payout_approvals approval ON approval.worksheet_id = worksheet.id AND approval.decision = 'approved'
        WHERE worksheet.point_id = ANY(${ids}::text[]) AND worksheet.worksheet_type = 'consolidation'
          AND worksheet.status IN ('approved', 'paid')
          AND worksheet.period_start < ${window.to}::timestamptz AND worksheet.period_end > ${window.from}::timestamptz
        GROUP BY worksheet.point_id
      ), demurrage AS (
        SELECT delivery_group.consolidation_point_id AS point_id,
          SUM(delivery_group.outstanding_demurrage_kobo)::bigint AS demurrage_kobo, COUNT(*)::int AS samples
        FROM delivery_groups delivery_group
        WHERE delivery_group.consolidation_point_id = ANY(${ids}::text[])
        GROUP BY delivery_group.consolidation_point_id
      )
      SELECT point.id AS point_id, inbound.carts AS inbound_carts, inbound.bags AS inbound_bags,
        outbound.carts AS outbound_carts, outbound.bags AS outbound_bags, occupied.bags AS occupied_bags,
        dwell.samples AS dwell_samples, dwell.average_minutes, dwell.p95_minutes,
        dispatch.samples AS dispatch_samples, dispatch.on_time_pct,
        discrepancies.samples AS discrepancy_samples, discrepancies.discrepancy_pct,
        evidence.samples AS evidence_samples, evidence.compliance_pct,
        storage.volume_days, storage.samples AS storage_samples,
        demurrage.demurrage_kobo, demurrage.samples AS demurrage_samples
      FROM logistics_network_points point
      LEFT JOIN inbound ON inbound.point_id = point.id
      LEFT JOIN outbound ON outbound.point_id = point.id
      LEFT JOIN occupied ON occupied.point_id = point.id
      LEFT JOIN dwell ON dwell.point_id = point.id
      LEFT JOIN dispatch ON dispatch.point_id = point.id
      LEFT JOIN discrepancies ON discrepancies.point_id = point.id
      LEFT JOIN evidence ON evidence.point_id = point.id
      LEFT JOIN storage ON storage.point_id = point.id
      LEFT JOIN demurrage ON demurrage.point_id = point.id
      WHERE point.id = ANY(${ids}::text[])
      ORDER BY point.id
    `),
    rows(db, sql`
      WITH second_mile AS (
        SELECT route.origin_point_id AS point_id, worksheet.id AS cost_id, load_cart.cart_id, cart.bag_count,
          worksheet.proposed_amount_kobo::float / COUNT(*) OVER (PARTITION BY worksheet.id) AS actual_kobo,
          CASE WHEN (
            SELECT COUNT(DISTINCT other_route.origin_point_id)
            FROM second_mile_load_carts other_cart
            JOIN fulfillment_trips other_trip ON other_trip.second_mile_load_id = other_cart.load_id AND other_trip.status <> 'cancelled'
            JOIN logistics_routes other_route ON other_route.id = other_trip.route_id AND other_route.version = other_trip.route_version
            WHERE other_cart.cart_id = load_cart.cart_id
          ) = 1 THEN NULLIF(quote.snapshot->'pricing'->'charges'->>'secondMileKobo', '')::numeric ELSE NULL END AS customer_kobo
        FROM manual_payout_worksheets worksheet
        JOIN manual_payout_approvals approval ON approval.worksheet_id = worksheet.id AND approval.decision = 'approved'
        JOIN fulfillment_trips trip ON trip.id = worksheet.trip_id
        JOIN logistics_routes route ON route.id = trip.route_id AND route.version = trip.route_version
        JOIN second_mile_load_carts load_cart ON load_cart.load_id = trip.second_mile_load_id
        JOIN fulfillment_carts cart ON cart.cart_id = load_cart.cart_id
        LEFT JOIN fulfillment_checkout_quotes quote ON quote.cart_id = cart.cart_id
        WHERE worksheet.worksheet_type = 'second-mile' AND worksheet.status IN ('approved', 'paid')
          AND route.origin_point_id = ANY(${ids}::text[])
          AND worksheet.period_start < ${window.to}::timestamptz AND worksheet.period_end > ${window.from}::timestamptz
      ), consolidation_carts AS (
        SELECT worksheet.id AS cost_id, worksheet.point_id, worksheet.proposed_amount_kobo,
          subject.subject_id AS cart_id, cart.bag_count,
          COUNT(*) OVER (PARTITION BY worksheet.id) AS cart_count,
          NULLIF(quote.snapshot->'pricing'->'charges'->>'storageKobo', '')::numeric AS customer_kobo
        FROM manual_payout_worksheets worksheet
        JOIN manual_payout_approvals approval ON approval.worksheet_id = worksheet.id AND approval.decision = 'approved'
        JOIN custody_challenges challenge ON challenge.subjects->>'pointId' = worksheet.point_id
        JOIN custody_events event ON event.challenge_id = challenge.id AND event.action = 'consolidation-receipt'
          AND event.confirmation_state = 'confirmed'
          AND event.occurred_at >= worksheet.period_start AND event.occurred_at < worksheet.period_end
        JOIN custody_event_subjects subject ON subject.event_id = event.id AND subject.subject_type = 'cart'
        JOIN fulfillment_carts cart ON cart.cart_id = subject.subject_id
        LEFT JOIN fulfillment_checkout_quotes quote ON quote.cart_id = cart.cart_id
        WHERE worksheet.worksheet_type = 'consolidation' AND worksheet.status IN ('approved', 'paid')
          AND worksheet.point_id = ANY(${ids}::text[])
          AND worksheet.period_start < ${window.to}::timestamptz AND worksheet.period_end > ${window.from}::timestamptz
      ), first_mile_carts AS (
        SELECT settlement.id AS cost_id, route.destination_point_id AS point_id,
          settlement.accepted_runner_payable_kobo, cart.cart_id, cart.bag_count,
          COUNT(*) OVER (PARTITION BY settlement.id) AS cart_count,
          NULLIF(quote.snapshot->'pricing'->'charges'->>'firstMileKobo', '')::numeric AS customer_kobo
        FROM fulfillment_leg_settlements settlement
        JOIN fulfillment_trips trip ON trip.id = settlement.trip_id AND trip.leg = 'first-mile'
        JOIN logistics_routes route ON route.id = trip.route_id AND route.version = trip.route_version
        JOIN fulfillment_checkout_quotes quote ON quote.plan_id = trip.plan_id
        JOIN fulfillment_carts cart ON cart.cart_id = quote.cart_id
        WHERE route.destination_point_id = ANY(${ids}::text[])
          AND settlement.completed_at >= ${window.from}::timestamptz AND settlement.completed_at < ${window.to}::timestamptz
      ), last_mile_groups AS (
        SELECT DISTINCT trip.id AS trip_id, route.origin_point_id AS point_id, stop.delivery_group_id
        FROM fulfillment_trips trip
        JOIN logistics_routes route ON route.id = trip.route_id AND route.version = trip.route_version
        JOIN fulfillment_trip_stops stop ON stop.trip_id = trip.id AND stop.delivery_group_id IS NOT NULL
        WHERE trip.leg = 'last-mile' AND route.origin_point_id = ANY(${ids}::text[])
      ), last_mile_carts AS (
        SELECT settlement.id AS cost_id, groups.point_id, settlement.accepted_runner_payable_kobo,
          cart.cart_id, cart.bag_count, COUNT(*) OVER (PARTITION BY settlement.id) AS cart_count,
          NULLIF(quote.snapshot->'pricing'->'charges'->>'lastMileStandaloneKobo', '')::numeric AS customer_kobo
        FROM fulfillment_leg_settlements settlement
        JOIN last_mile_groups groups ON groups.trip_id = settlement.trip_id
        JOIN fulfillment_carts cart ON cart.delivery_group_id = groups.delivery_group_id
        JOIN fulfillment_checkout_quotes quote ON quote.cart_id = cart.cart_id
        WHERE settlement.completed_at >= ${window.from}::timestamptz AND settlement.completed_at < ${window.to}::timestamptz
      )
      SELECT point_id, cost_id, cart_id, bag_count, actual_kobo, customer_kobo FROM second_mile
      UNION ALL
      SELECT point_id, cost_id, cart_id, bag_count, proposed_amount_kobo::float / cart_count, customer_kobo FROM consolidation_carts
      UNION ALL
      SELECT point_id, cost_id, cart_id, bag_count, accepted_runner_payable_kobo::float / cart_count, customer_kobo FROM first_mile_carts
      UNION ALL
      SELECT point_id, cost_id, cart_id, bag_count, accepted_runner_payable_kobo::float / cart_count, customer_kobo FROM last_mile_carts
      ORDER BY point_id, cost_id, cart_id
    `),
  ]);

  const costs = new Map<string, Array<{ costId: string; cartId: string; bagCount: number; actual: number; customer: number | null }>>();
  for (const row of costRows) {
    const entries = costs.get(text(row.point_id)) ?? [];
    entries.push({
      costId: text(row.cost_id), cartId: text(row.cart_id), bagCount: numeric(row.bag_count),
      actual: numeric(row.actual_kobo), customer: optionalNumeric(row.customer_kobo),
    });
    costs.set(text(row.point_id), entries);
  }

  for (const row of metricRows) {
    const pointId = text(row.point_id);
    const pointCosts = costs.get(pointId) ?? [];
    const costIds = new Set(pointCosts.map((cost) => cost.costId));
    const carts = new Map<string, number>();
    for (const cost of pointCosts) carts.set(cost.cartId, cost.bagCount);
    const actual = pointCosts.reduce((sum, cost) => sum + cost.actual, 0);
    const bagCount = [...carts.values()].reduce((sum, bags) => sum + bags, 0);
    const hasCustomerAllocations = pointCosts.length > 0 && pointCosts.every((cost) => cost.customer !== null);
    const customer = hasCustomerAllocations ? pointCosts.reduce((sum, cost) => sum + cost.customer!, 0) : null;
    result.set(pointId, {
      pointId,
      occupiedBags: numeric(row.occupied_bags ?? 0),
      inboundCarts: optionalNumeric(row.inbound_carts),
      outboundCarts: optionalNumeric(row.outbound_carts),
      inboundBags: optionalNumeric(row.inbound_bags),
      outboundBags: optionalNumeric(row.outbound_bags),
      averageDwellMinutes: sampled(row.average_minutes, row.dwell_samples),
      p95DwellMinutes: sampled(row.p95_minutes, row.dwell_samples),
      onTimeDispatchPct: sampled(row.on_time_pct, row.dispatch_samples),
      discrepancyRatePct: sampled(row.discrepancy_pct, row.discrepancy_samples),
      damageRatePct: null,
      evidenceCompliancePct: sampled(row.compliance_pct, row.evidence_samples),
      volumeDays: optionalNumeric(row.volume_days),
      demurrageKobo: row.demurrage_samples === null ? null : numeric(row.demurrage_kobo ?? 0),
      costPerCartKobo: pointCosts.length === 0 || carts.size === 0 ? null : Math.round(actual / carts.size),
      costPerBagKobo: pointCosts.length === 0 || bagCount === 0 ? null : Math.round(actual / bagCount),
      platformVarianceKobo: customer === null ? null : Math.round(customer - actual),
      sampleCounts: {
        inbound: numeric(row.inbound_carts ?? 0), outbound: numeric(row.outbound_carts ?? 0),
        dwell: numeric(row.dwell_samples ?? 0), dispatch: numeric(row.dispatch_samples ?? 0),
        discrepancy: numeric(row.discrepancy_samples ?? 0), damage: 0, evidence: numeric(row.evidence_samples ?? 0),
        volumeDays: numeric(row.storage_samples ?? 0), demurrage: numeric(row.demurrage_samples ?? 0),
        cost: costIds.size, costCarts: carts.size, costBags: bagCount,
      },
    });
  }
  return result;
}

function safeNonnegative(value: unknown): number | null {
  const number = numeric(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

async function readLastMileEconomics(db: LogisticsDatabase, marketId: string | null, window: OpsObservationWindow) {
  const result = await rows(db, sql`
    SELECT trip.id, trip.route_id, trip.route_version,
      COALESCE(revision.new_load_snapshot->'deliveryGroupIds', planned.payload->'load'->'deliveryGroupIds', planned.payload->'groupIds') AS group_ids,
      COALESCE(revision.new_economics_snapshot, planned.payload->'earningSnapshot') AS earning,
      COALESCE(settlement.accepted_runner_payable_kobo, assignment.runner_payable_kobo) AS accepted_payable
    FROM fulfillment_trips trip
    JOIN logistics_routes route ON route.id = trip.route_id AND route.version = trip.route_version
    JOIN logistics_network_points origin ON origin.id = route.origin_point_id
    LEFT JOIN LATERAL (
      SELECT event.payload FROM fulfillment_outbox event
      WHERE event.event_type = 'logistics.last-mile-trip.planned' AND event.aggregate_id = trip.id
      ORDER BY event.created_at DESC, event.id DESC LIMIT 1
    ) planned ON TRUE
    LEFT JOIN LATERAL (
      SELECT revision.new_economics_snapshot, revision.new_load_snapshot
      FROM fulfillment_route_revisions revision WHERE revision.trip_id = trip.id
      ORDER BY revision.revision DESC LIMIT 1
    ) revision ON TRUE
    LEFT JOIN dispatch_assignments assignment ON assignment.trip_id = trip.id
    LEFT JOIN fulfillment_leg_settlements settlement ON settlement.trip_id = trip.id
    WHERE trip.leg = 'last-mile'
      AND (trip.created_at >= ${window.from}::timestamptz AND trip.created_at < ${window.to}::timestamptz
        OR trip.completed_at >= ${window.from}::timestamptz AND trip.completed_at < ${window.to}::timestamptz)
      AND ${marketId === null ? sql`TRUE` : sql`(
        ${metricIdFilter(marketId, "origin")} OR EXISTS (
          SELECT 1 FROM fulfillment_trip_stops filter_stop
          JOIN fulfillment_carts filter_cart ON filter_cart.delivery_group_id = filter_stop.delivery_group_id
          WHERE filter_stop.trip_id = trip.id AND filter_cart.market_id = ${marketId}
        )
      )`}
    ORDER BY trip.created_at, trip.id
  `);
  const economics = [];
  for (const row of result) {
    const earning = parsed((row.earning ?? null) as Record<string, unknown> | null);
    if (!earning) continue;
    const groupIds = parsed((row.group_ids ?? []) as string[]);
    const groupCharges = Array.isArray(earning.groupCharges) ? earning.groupCharges as Array<Record<string, unknown>> : [];
    const standalone = groupCharges.reduce((sum, charge) => sum + (safeNonnegative(charge.standaloneFloorRateKobo) ?? Number.NaN), 0);
    const optimizedCustomer = safeNonnegative(earning.customerChargesKobo);
    const optimizedRunner = row.accepted_payable === null
      ? safeNonnegative(earning.runnerPayableKobo ?? earning.amountKobo) : safeNonnegative(row.accepted_payable);
    if (!Number.isSafeInteger(standalone) || standalone < 0 || optimizedCustomer === null || optimizedRunner === null ||
        groupIds.length === 0 || new Set(groupIds).size !== groupIds.length || groupCharges.length !== groupIds.length) continue;
    economics.push({
      id: text(row.id),
      routeId: `${text(row.route_id)}:${numeric(row.route_version)}`,
      label: `Optimized Last-Mile ${text(row.id)}`,
      deliveryGroupIds: groupIds.map(String).sort(),
      standaloneCustomerTotalKobo: standalone,
      standaloneRunnerTotalKobo: standalone,
      optimizedCustomerTotalKobo: optimizedCustomer,
      optimizedRunnerPayableKobo: optimizedRunner,
      platformVarianceKobo: optimizedCustomer - optimizedRunner,
    });
  }
  return economics;
}

export async function readOpsPerformance(db: LogisticsDatabase, query: OpsPerformanceQuery): Promise<{
  points: unknown[];
  routes: unknown[];
  metrics: Array<Omit<PointMetric, "occupiedBags">>;
  lastMileEconomics: unknown[];
  observationWindow: OpsObservationWindow;
}> {
  const [markets, points, routes, lastMileEconomics] = await Promise.all([
    readMarkets(db, query.marketId),
    readPoints(db, query.marketId, millis(query.observationWindow.to)),
    readRoutes(db, query.marketId, query.observationWindow.to),
    readLastMileEconomics(db, query.marketId, query.observationWindow),
  ]);
  const metricsByPoint = await readPointMetrics(db, points.map((point) => point.id), query.observationWindow);
  for (const point of points) {
    point.capacity.used = metricsByPoint.get(point.id)?.occupiedBags ?? 0;
  }
  return {
    points: [...markets, ...points],
    routes,
    metrics: points.map((point) => metricsByPoint.get(point.id)).filter((metric): metric is PointMetric => metric !== undefined)
      .map(({ occupiedBags: _occupiedBags, ...metric }) => metric),
    lastMileEconomics,
    observationWindow: query.observationWindow,
  };
}

const querySchema = z.object({
  marketId: z.string().trim().min(1).max(200).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
}).strict();

function parseQuery(c: PerformanceContext, now: number): OpsPerformanceQuery {
  const input = querySchema.parse({
    marketId: c.req.query("marketId"), from: c.req.query("from"), to: c.req.query("to"),
  });
  const defaultWindow = input.from === undefined && input.to === undefined;
  const to = input.to === undefined ? (defaultWindow ? Math.floor(now / MINUTE_MS) * MINUTE_MS : now) : Date.parse(input.to);
  const from = input.from === undefined ? to - DEFAULT_WINDOW_MS : Date.parse(input.from);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) {
    throw new z.ZodError([{ code: "custom", path: ["from"], message: "Observation window must be a finite increasing range" }]);
  }
  return { marketId: input.marketId ?? null, observationWindow: { from: iso(from), to: iso(to) } };
}

export function opsPerformanceRoutes(options: OpsPerformanceRouteOptions = {}): Hono<PerformanceEnvironment> {
  const app = new Hono<PerformanceEnvironment>();
  app.use("*", async (c, next) => {
    const identity = c.get("opsIdentity");
    if (!identity) return errorResponse(401, "unauthenticated", "Existing Ops authentication is required");
    if (identity.mustChangePassword) return errorResponse(403, "password-change-required", "Change the bootstrap password before using logistics");
    await next();
  });
  app.get("/performance", async (c) => {
    try {
      const query = parseQuery(c, (options.now ?? Date.now)());
      if (!options.read && !logisticsDatabaseConfigured(c.env)) {
        return errorResponse(503, "logistics-database-unconfigured", "Configure HYPERDRIVE or local DATABASE_URL for logistics");
      }
      const load = async () => {
        if (options.read) return options.read(query);
        const resources = createLogisticsDatabase(c.env);
        try {
          return await readOpsPerformance(resources.db, query);
        } finally {
          await resources.client.end().catch(() => undefined);
        }
      };
      const cache = options.cache === undefined ? edgeRedis(c.env)?.cache : options.cache;
      if (!cache) return jsonResponse(await load());
      const identity = c.get("opsIdentity");
      const key = JSON.stringify([identity.role, query.marketId, query.observationWindow.from, query.observationWindow.to]);
      const cached = await cache.read({
        endpoint: "ops-performance",
        key,
        load,
        waitUntil: (promise) => c.executionCtx.waitUntil(promise),
      });
      if (cached.status === "retry") {
        const response = errorResponse(503, "logistics-performance-unavailable", "Durable logistics performance records are unavailable", {
          retryAfterMs: cached.retryAfterMs,
        });
        response.headers.set("Retry-After", String(Math.max(1, Math.ceil(cached.retryAfterMs / 1000))));
        return response;
      }
      return jsonResponse(cached.value);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return errorResponse(400, "invalid-request", "Request failed validation", { issues: error.issues });
      }
      return errorResponse(503, "logistics-performance-unavailable", "Durable logistics performance records are unavailable");
    }
  });
  return app;
}
