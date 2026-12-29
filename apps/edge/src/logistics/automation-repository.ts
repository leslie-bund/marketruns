import { sql, type SQL } from "drizzle-orm";
import { LogisticsRouteSchema, type LogisticsRoute } from "@market-runs/proto";
import type { FloorRateInputs } from "@market-runs/domain";
import { runnerDispatchPolicy } from "./dispatch-policy.js";
import type { LogisticsDatabase } from "./db.js";
import { afterLogisticsCommit, type LogisticsInvalidationRuntime } from "./repository.js";
import type {
  AutomationOutboxWrite,
  AutomationSaveResult,
  DispatchBroadcastWrite,
  DispatchContract,
  DispatchOfferHistory,
  DispatchTripSnapshot,
  LastMileTripWrite,
  LastMileRouteRevisionWrite,
  LogisticsAutomationRepository,
  PlanningCart,
  PlanningGroup,
} from "./automation.js";

type Row = Record<string, unknown>;
type Transaction = Parameters<Parameters<LogisticsDatabase["transaction"]>[0]>[0];
type Executor = LogisticsDatabase | Transaction;

const BLOCKING_LAST_MILE_STATUSES = ["proposed", "dispatching", "assigned", "in-progress", "completed"] as const;

async function rows(executor: Executor, query: SQL): Promise<Row[]> {
  const result = await executor.execute(query);
  return Array.isArray(result) ? result as Row[] : Array.from(result as unknown as Iterable<Row>);
}

async function one(executor: Executor, query: SQL): Promise<Row | null> {
  return (await rows(executor, query))[0] ?? null;
}

function parseJson<T>(value: T): T {
  if (typeof value !== "string") return value;
  return JSON.parse(value) as T;
}

function text(value: unknown): string {
  return String(value);
}

function numeric(value: unknown): number {
  return Number(value);
}

function millis(value: unknown): number {
  return value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
}

function date(value: number | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function textArray(values: readonly string[]): string {
  return `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
}

const READ_CHUNK_SIZE = 100;

async function chunkedRows(
  executor: Executor,
  values: readonly string[],
  read: (chunk: readonly string[]) => Promise<Row[]>,
): Promise<Row[]> {
  const result: Row[] = [];
  for (let offset = 0; offset < values.length; offset += READ_CHUNK_SIZE) {
    result.push(...await read(values.slice(offset, offset + READ_CHUNK_SIZE)));
  }
  return result;
}

function appendRow(map: Map<string, Row[]>, key: string, row: Row): void {
  const entries = map.get(key) ?? [];
  entries.push(row);
  map.set(key, entries);
}

function routeKey(id: string, version: number): string {
  return JSON.stringify([id, version]);
}

function policyKey(marketId: string, leg: string): string {
  return JSON.stringify([marketId, leg]);
}

function contractProjection(row: Row): DispatchContract {
  const floor = parseJson((row.floor_rate ?? null) as (NonNullable<DispatchContract["floorRate"]> & { bagCapacity?: number }) | null);
  return {
    id: text(row.id),
    runnerId: text(row.runner_id),
    leg: text(row.leg) as DispatchContract["leg"],
    channel: text(row.channel) as DispatchContract["channel"],
    ...(row.fixed_consignment_fee_kobo !== null ? { fixedConsignmentFeeKobo: numeric(row.fixed_consignment_fee_kobo) } : {}),
    ...(row.rate_amount_kobo !== null ? {
      rate: {
        amountKobo: numeric(row.rate_amount_kobo),
        weightAmount: numeric(row.rate_weight_amount),
        weightUnitKg: numeric(row.rate_weight_unit_kg),
        distanceKm: numeric(row.rate_distance_km),
      },
    } : {}),
    ...(floor ? { floorRate: {
      baseKobo: numeric(floor.baseKobo),
      perKilometerKobo: numeric(floor.perKilometerKobo),
      perMinuteKobo: numeric(floor.perMinuteKobo),
    } } : {}),
    ...(floor && "bagCapacity" in floor && floor.bagCapacity !== undefined ? { bagCapacity: numeric(floor.bagCapacity) } : {}),
    ...(row.weight_capacity_kg !== null ? { weightCapacityKg: numeric(row.weight_capacity_kg) } : {}),
    ...(row.volume_capacity_cm3 !== null ? { volumeCapacityCm3: numeric(row.volume_capacity_cm3) } : {}),
  };
}

function cartProjection(row: Row): PlanningCart {
  return {
    cartId: text(row.cart_id),
    marketId: text(row.market_id),
    buyerId: text(row.buyer_id),
    paymentStatus: text(row.payment_status) as PlanningCart["paymentStatus"],
    preparationStatus: text(row.preparation_status) as PlanningCart["preparationStatus"],
    bagCount: numeric(row.bag_count),
    declaredBagVolumeCm3: numeric(row.declared_bag_volume_cm3),
  };
}

function stopProjection(row: Row): LogisticsRoute["stops"][number] {
  return {
    id: text(row.id),
    sequence: numeric(row.sequence),
    kind: text(row.kind) as LogisticsRoute["stops"][number]["kind"],
    ...(row.point_id !== null ? { pointId: text(row.point_id) } : {}),
    ...(row.delivery_group_id !== null ? { deliveryGroupId: text(row.delivery_group_id) } : {}),
    location: { latitude: numeric(row.latitude), longitude: numeric(row.longitude) },
    ...(row.instructions !== null ? { instructions: text(row.instructions) } : {}),
  };
}

function standaloneFloorRate(group: Row): FloorRateInputs | null {
  const charges = parseJson((group.charge_snapshot ?? {}) as Record<string, unknown>);
  const routes = charges.standaloneLastMileRoutes;
  if (!Array.isArray(routes) || routes.length !== 1) return null;
  const entry = routes[0] as { floorRateInputs?: unknown };
  if (!entry.floorRateInputs || typeof entry.floorRateInputs !== "object") return null;
  const input = entry.floorRateInputs as Record<string, unknown>;
  const projected = {
    distanceMeters: numeric(input.distanceMeters),
    estimatedDurationMs: numeric(input.estimatedDurationMs),
    baseKobo: numeric(input.baseKobo),
    perKilometerKobo: numeric(input.perKilometerKobo),
    perMinuteKobo: numeric(input.perMinuteKobo),
  };
  return Object.values(projected).every((value) => Number.isFinite(value) && value >= 0) ? projected : null;
}

async function appendOutbox(executor: Executor, write: AutomationOutboxWrite): Promise<boolean> {
  const inserted = await rows(executor, sql`
    INSERT INTO fulfillment_outbox (
      id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at, created_at
    ) VALUES (
      ${write.id}, ${write.aggregateType}, ${write.aggregateId}, ${write.eventType}, ${write.dedupeKey},
      ${JSON.stringify(write.payload)}::jsonb, 'pending', ${date(write.now)}, ${date(write.now)}
    ) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id
  `);
  return inserted.length === 1;
}

interface DispatchReadSnapshot {
  stopsByTrip: Map<string, Row[]>;
  routesByKey: Map<string, Row>;
  offersByTrip: Map<string, Row[]>;
  plannedEventsByTrip: Map<string, Row>;
  openedEventsByTrip: Map<string, Row>;
  latestRevisionsByTrip: Map<string, Row>;
  routeQuotesByRouteId: Map<string, Row>;
  executionRoutesByTrip: Map<string, LogisticsRoute>;
  pointMarketsById: Map<string, string>;
  policiesByKey: Map<string, Row>;
  contractsByLeg: Map<string, DispatchContract[]>;
  groupsByPlan: Map<string, PlanningGroup[]>;
  firstMileCartByRouteId: Map<string, string>;
  secondMileLoadsById: Map<string, Row>;
  secondMileLoadIdsByTrip: Map<string, string[]>;
}

export class PostgresLogisticsAutomationRepository implements LogisticsAutomationRepository {
  constructor(
    private readonly db: LogisticsDatabase,
    private readonly redis?: LogisticsInvalidationRuntime | null,
  ) {}

  async planningGroups(_now: number): Promise<PlanningGroup[]> {
    const groupRows = await rows(this.db, sql`
      SELECT g.*, pg.plan_id, p.market_id AS point_market_id, p.latitude AS point_latitude,
        p.longitude AS point_longitude, p.operational_state, p.verification, p.verification_due_at
      FROM delivery_groups g
      JOIN fulfillment_plan_groups pg ON pg.delivery_group_id = g.id
      JOIN logistics_network_points p ON p.id = g.consolidation_point_id
      WHERE g.mode = 'home' AND (
        g.locked_at IS NOT NULL OR EXISTS (
          SELECT 1 FROM fulfillment_carts ready WHERE ready.delivery_group_id = g.id
            AND ready.preparation_status = 'ready-for-collection'
        ) OR EXISTS (
          SELECT 1 FROM fulfillment_outbox event WHERE event.aggregate_type = 'delivery-group'
            AND event.aggregate_id = g.id AND event.event_type = 'logistics.delivery-group.locked'
        )
      ) AND NOT EXISTS (
        SELECT 1 FROM fulfillment_trip_stops existing_stop
        JOIN fulfillment_trips existing_trip ON existing_trip.id = existing_stop.trip_id
        WHERE existing_stop.delivery_group_id = g.id AND existing_trip.leg = 'last-mile'
          AND existing_trip.status = ANY(${textArray(BLOCKING_LAST_MILE_STATUSES)}::text[])
      )
      ORDER BY g.consolidation_point_id, g.locked_at NULLS LAST, g.id
      LIMIT 200
    `);
    return this.projectGroups(this.db, groupRows);
  }

  private async projectGroups(executor: Executor, groupRows: Row[]): Promise<PlanningGroup[]> {
    if (groupRows.length === 0) return [];
    const groupIds = groupRows.map((group) => text(group.id));
    const [cartRows, quoteRows] = await Promise.all([
      chunkedRows(executor, groupIds, (chunk) => rows(executor, sql`
        SELECT * FROM fulfillment_carts WHERE delivery_group_id = ANY(${textArray(chunk)}::text[]) ORDER BY cart_id
      `)),
      chunkedRows(executor, groupIds, (chunk) => rows(executor, sql`
        SELECT q.delivery_group_id, q.snapshot, m.config FROM fulfillment_checkout_quotes q
        LEFT JOIN markets m ON m.id = q.market_id
        WHERE q.delivery_group_id = ANY(${textArray(chunk)}::text[])
      `)),
    ]);
    const cartsByGroup = new Map<string, Row[]>();
    for (const cart of cartRows) appendRow(cartsByGroup, text(cart.delivery_group_id), cart);
    const quotesByGroup = new Map<string, Row[]>();
    for (const quote of quoteRows) appendRow(quotesByGroup, text(quote.delivery_group_id), quote);
    const cartIds = cartRows.map((cart) => text(cart.cart_id));
    const discrepancyRows = await chunkedRows(executor, cartIds, (chunk) => rows(executor, sql`
      SELECT id, cart_id FROM packaging_discrepancies
      WHERE cart_id = ANY(${textArray(chunk)}::text[]) AND status = 'open' ORDER BY id
    `));
    const discrepanciesByCart = new Map<string, Row[]>();
    for (const discrepancy of discrepancyRows) appendRow(discrepanciesByCart, text(discrepancy.cart_id), discrepancy);

    return groupRows.map((group) => {
      const groupId = text(group.id);
      const carts = (cartsByGroup.get(groupId) ?? []).map(cartProjection);
      const quotes = quotesByGroup.get(groupId) ?? [];
      let cutoffAt: number | null = null;
      for (const quote of quotes) {
        const snapshot = parseJson(quote.snapshot as Record<string, unknown>);
        const config = parseJson((quote.config ?? {}) as Record<string, unknown>);
        const rawCutoff = Number(snapshot.cutoffAt);
        const buffer = numeric(config.bufferMs ?? 0);
        const effective = rawCutoff - buffer;
        if (Number.isSafeInteger(effective)) cutoffAt = cutoffAt === null ? effective : Math.min(cutoffAt, effective);
      }
      const destination = parseJson(group.destination as Record<string, unknown>);
      let projectedDestination: PlanningGroup["destination"];
      if (destination.mode === "home") {
        const location = destination.location as { latitude?: unknown; longitude?: unknown } | undefined;
        if (!location || !Number.isFinite(Number(location.latitude)) || !Number.isFinite(Number(location.longitude))) {
          throw new Error(`Home Delivery Group ${groupId} has no resolved destination coordinates`);
        }
        projectedDestination = {
          mode: "home",
          address: text(destination.address),
          ...(destination.plusCode !== undefined ? { plusCode: text(destination.plusCode) } : {}),
          ...(destination.instructions !== undefined ? { instructions: text(destination.instructions) } : {}),
          location: { latitude: numeric(location.latitude), longitude: numeric(location.longitude) },
        };
      } else if (destination.mode === "collection" && destination.collectionPointId !== undefined) {
        projectedDestination = {
          mode: "collection",
          address: text(destination.address),
          collectionPointId: text(destination.collectionPointId),
          ...(destination.instructions !== undefined ? { instructions: text(destination.instructions) } : {}),
        };
      } else {
        throw new Error(`Delivery Group ${groupId} has an invalid destination snapshot`);
      }
      return {
        id: groupId,
        buyerId: text(group.buyer_id),
        planId: text(group.plan_id),
        consolidationPoint: {
          id: text(group.consolidation_point_id),
          marketId: text(group.point_market_id),
          location: { latitude: numeric(group.point_latitude), longitude: numeric(group.point_longitude) },
          operationalState: text(group.operational_state) as PlanningGroup["consolidationPoint"]["operationalState"],
          verification: text(group.verification) as PlanningGroup["consolidationPoint"]["verification"],
          verificationDueAt: group.verification_due_at === null ? null : millis(group.verification_due_at),
        },
        destination: projectedDestination,
        serviceDay: text(parseJson((group.charge_snapshot ?? {}) as Record<string, unknown>).serviceDay),
        ...(group.locked_at !== null ? { lockedAt: millis(group.locked_at) } : {}),
        cutoffAt,
        standaloneLastMile: standaloneFloorRate(group),
        blockingDiscrepancyIds: carts.flatMap((cart) => discrepanciesByCart.get(cart.cartId) ?? [])
          .map((row) => text(row.id)).sort(),
        carts,
      };
    });
  }

  async lastMileContracts(consolidationPointId: string, now: number): Promise<DispatchContract[]> {
    const result = await rows(this.db, sql`
      SELECT c.* FROM runner_contracts c
      JOIN logistics_network_points point ON point.id = ${consolidationPointId}
      JOIN dispatch_policies policy ON policy.market_id = point.market_id AND policy.leg = 'last-mile' AND policy.active = true
      WHERE c.leg = 'last-mile' AND c.active = true AND c.effective_from <= ${date(now)}
        AND (c.effective_to IS NULL OR c.effective_to > ${date(now)})
        AND (c.channel = 'internal' OR (c.channel = 'gig' AND policy.gig_enabled = true))
      ORDER BY c.runner_id, c.effective_from DESC, c.id DESC
    `);
    const latestByRunner = new Map<string, DispatchContract>();
    for (const row of result) {
      if (!latestByRunner.has(text(row.runner_id))) latestByRunner.set(text(row.runner_id), contractProjection(row));
    }
    return [...latestByRunner.values()];
  }

  async saveLastMileTrip(write: LastMileTripWrite): Promise<AutomationSaveResult> {
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const existing = await one(tx, sql`SELECT id FROM fulfillment_trips WHERE id = ${write.tripId} FOR UPDATE`);
      if (existing) return "already-exists";
      const groupIds = [...write.groupIds].sort();
      const groupRows = await rows(tx, sql`
        SELECT g.*, pg.plan_id FROM delivery_groups g
        JOIN fulfillment_plan_groups pg ON pg.delivery_group_id = g.id
        WHERE g.id = ANY(${textArray(groupIds)}::text[])
        ORDER BY g.id FOR UPDATE OF g
      `);
      if (groupRows.length !== groupIds.length) return "no-longer-eligible";
      const carts = await rows(tx, sql`
        SELECT * FROM fulfillment_carts WHERE delivery_group_id = ANY(${textArray(groupIds)}::text[])
        ORDER BY cart_id FOR UPDATE
      `);
      const cartsByGroup = new Map<string, Row[]>();
      for (const cart of carts) {
        const entries = cartsByGroup.get(text(cart.delivery_group_id)) ?? [];
        entries.push(cart);
        cartsByGroup.set(text(cart.delivery_group_id), entries);
      }
      const sourcePlanIds = [...new Set(groupRows.map((group) => text(group.plan_id)))].sort();
      if (JSON.stringify(sourcePlanIds) !== JSON.stringify([...write.sourcePlanIds].sort()) || groupRows.some((group) => {
        const groupCarts = cartsByGroup.get(text(group.id)) ?? [];
        return group.mode !== "home" || group.locked_at === null || groupCarts.length === 0 || groupCarts.some((cart) =>
          cart.buyer_id !== group.buyer_id || cart.payment_status !== "paid" || cart.preparation_status !== "ready-for-collection");
      })) return "no-longer-eligible";
      const blocking = await one(tx, sql`
        SELECT d.id FROM packaging_discrepancies d
        JOIN fulfillment_carts c ON c.cart_id = d.cart_id
        WHERE c.delivery_group_id = ANY(${textArray(groupIds)}::text[]) AND d.status = 'open' LIMIT 1
      `);
      if (blocking) return "no-longer-eligible";
      const point = await one(tx, sql`
        SELECT id, operational_state, verification, verification_due_at FROM logistics_network_points
        WHERE id = ${write.route.originPointId} FOR UPDATE
      `);
      if (!point || point.operational_state !== "active" || point.verification !== "verified" ||
          (point.verification_due_at !== null && millis(point.verification_due_at) <= write.now)) {
        return "no-longer-eligible";
      }
      const active = await one(tx, sql`
        SELECT t.id FROM fulfillment_trips t
        JOIN fulfillment_trip_stops s ON s.trip_id = t.id
        WHERE s.delivery_group_id = ANY(${textArray(groupIds)}::text[]) AND t.leg = 'last-mile'
          AND t.status = ANY(${textArray(BLOCKING_LAST_MILE_STATUSES)}::text[]) LIMIT 1
      `);
      if (active) return "no-longer-eligible";

      const canonicalPlanId = text(groupRows[0]!.plan_id);
      for (let index = 0; index < groupRows.length; index += 1) {
        const group = groupRows[index]!;
        const oldPlanId = text(group.plan_id);
        if (oldPlanId !== canonicalPlanId) {
          await tx.execute(sql`
            UPDATE fulfillment_plan_groups SET plan_id = ${canonicalPlanId}, sequence = ${index + 1}
            WHERE delivery_group_id = ${text(group.id)} AND plan_id = ${oldPlanId}
          `);
          await tx.execute(sql`UPDATE fulfillment_trips SET plan_id = ${canonicalPlanId} WHERE plan_id = ${oldPlanId}`);
        }
      }
      await tx.execute(sql`
        UPDATE fulfillment_plans SET status = 'locked', updated_at = ${date(write.now)} WHERE id = ${canonicalPlanId}
      `);
      await tx.execute(sql`
        INSERT INTO logistics_routes (
          id, version, leg, origin_point_id, destination_point_id, geometry, distance_meters, duration_ms,
          stops, active, created_at
        ) VALUES (
          ${write.route.id}, ${write.route.version}, 'last-mile', ${write.route.originPointId}, NULL,
          ${JSON.stringify(write.route.geometry)}::jsonb, ${write.route.distanceMeters}, ${write.route.durationMs},
          ${JSON.stringify(write.route.stops)}::jsonb, true, ${date(write.now)}
        ) ON CONFLICT (id, version) DO NOTHING
      `);
      await tx.execute(sql`
        INSERT INTO fulfillment_trips (
          id, plan_id, leg, route_id, route_version, proposed_geometry, proposed_distance_meters,
          proposed_duration_ms, second_mile_load_id, status, created_at
        ) VALUES (
          ${write.tripId}, ${canonicalPlanId}, 'last-mile', ${write.route.id}, ${write.route.version},
          ${JSON.stringify(write.route.geometry)}::jsonb, ${write.route.distanceMeters}, ${write.route.durationMs},
          NULL, 'proposed', ${date(write.now)}
        )
      `);
      for (const stop of write.route.stops) {
        await tx.execute(sql`
          INSERT INTO fulfillment_trip_stops (
            id, trip_id, sequence, kind, point_id, delivery_group_id, latitude, longitude, instructions
          ) VALUES (
            ${stop.id}, ${write.tripId}, ${stop.sequence}, ${stop.kind}, ${stop.pointId ?? null},
            ${stop.deliveryGroupId ?? null}, ${stop.location.latitude}, ${stop.location.longitude}, ${stop.instructions ?? null}
          )
        `);
      }
      await appendOutbox(tx, {
        id: `outbox:last-mile-trip:${write.tripId}`,
        aggregateType: "fulfillment-trip",
        aggregateId: write.tripId,
        eventType: "logistics.last-mile-trip.planned",
        dedupeKey: `logistics.last-mile-trip.planned:${write.tripId}`,
        payload: {
          tripId: write.tripId,
          planId: canonicalPlanId,
          groupIds: write.groupIds,
          sourcePlanIds: write.sourcePlanIds,
          route: write.route,
          capacity: write.capacity,
          load: write.load,
          earningSnapshot: write.earningSnapshot,
          cutoffAt: write.cutoffAt,
        },
        now: write.now,
      });
      return "created";
    }), (result) => ({ groupIds: result === "created" ? write.groupIds : [] }));
  }

  async saveLastMileRouteRevision(write: LastMileRouteRevisionWrite): Promise<AutomationSaveResult> {
    const runnerIds = new Set<string>();
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const revisionId = `route-revision:${write.tripId}:${write.revision}`;
      const existingRevision = await one(tx, sql`SELECT id FROM fulfillment_route_revisions WHERE id = ${revisionId}`);
      if (existingRevision) return "already-exists";
      const trip = await one(tx, sql`SELECT * FROM fulfillment_trips WHERE id = ${write.tripId} FOR UPDATE`);
      if (!trip || (trip.status !== "proposed" && trip.status !== "dispatching") || trip.started_at !== null ||
          numeric(trip.route_version) !== write.oldRoute.version || write.route.version !== write.oldRoute.version + 1) {
        return "no-longer-eligible";
      }
      const assignment = await one(tx, sql`SELECT id FROM dispatch_assignments WHERE trip_id = ${write.tripId}`);
      if (assignment) return "no-longer-eligible";
      const groupIds = [...write.groupIds].sort();
      const groupRows = await rows(tx, sql`
        SELECT g.*, pg.plan_id FROM delivery_groups g
        JOIN fulfillment_plan_groups pg ON pg.delivery_group_id = g.id
        WHERE g.id = ANY(${textArray(groupIds)}::text[])
        ORDER BY g.id FOR UPDATE OF g
      `);
      if (groupRows.length !== groupIds.length) return "no-longer-eligible";
      const carts = await rows(tx, sql`
        SELECT * FROM fulfillment_carts WHERE delivery_group_id = ANY(${textArray(groupIds)}::text[])
        ORDER BY cart_id FOR UPDATE
      `);
      const cartsByGroup = new Map<string, Row[]>();
      for (const cart of carts) {
        const entries = cartsByGroup.get(text(cart.delivery_group_id)) ?? [];
        entries.push(cart);
        cartsByGroup.set(text(cart.delivery_group_id), entries);
      }
      const sourcePlanIds = [...new Set(groupRows.map((group) => text(group.plan_id)))].sort();
      if (JSON.stringify(sourcePlanIds) !== JSON.stringify([...write.sourcePlanIds].sort()) || groupRows.some((group) => {
        const groupCarts = cartsByGroup.get(text(group.id)) ?? [];
        return group.mode !== "home" || group.locked_at === null || groupCarts.length === 0 || groupCarts.some((cart) =>
          cart.buyer_id !== group.buyer_id || cart.payment_status !== "paid" || cart.preparation_status !== "ready-for-collection");
      })) return "no-longer-eligible";
      const blocking = await one(tx, sql`
        SELECT d.id FROM packaging_discrepancies d JOIN fulfillment_carts c ON c.cart_id = d.cart_id
        WHERE c.delivery_group_id = ANY(${textArray(groupIds)}::text[]) AND d.status = 'open' LIMIT 1
      `);
      if (blocking) return "no-longer-eligible";
      const duplicate = await one(tx, sql`
        SELECT t.id FROM fulfillment_trips t JOIN fulfillment_trip_stops s ON s.trip_id = t.id
        WHERE s.delivery_group_id = ${write.addedDeliveryGroupId} AND t.leg = 'last-mile'
          AND t.status = ANY(${textArray(BLOCKING_LAST_MILE_STATUSES)}::text[]) LIMIT 1
      `);
      if (duplicate) return "no-longer-eligible";
      const point = await one(tx, sql`
        SELECT id, operational_state, verification, verification_due_at FROM logistics_network_points
        WHERE id = ${write.route.originPointId} FOR UPDATE
      `);
      if (!point || point.operational_state !== "active" || point.verification !== "verified" ||
          (point.verification_due_at !== null && millis(point.verification_due_at) <= write.now)) {
        return "no-longer-eligible";
      }
      const oldRoute = await one(tx, sql`
        SELECT id, version FROM logistics_routes WHERE id = ${write.oldRoute.id} AND version = ${write.oldRoute.version} FOR UPDATE
      `);
      if (!oldRoute) return "no-longer-eligible";
      const addedGroup = groupRows.find((group) => text(group.id) === write.addedDeliveryGroupId);
      if (!addedGroup) return "no-longer-eligible";
      const canonicalPlanId = text(trip.plan_id);
      const oldPlanId = text(addedGroup.plan_id);
      const sequence = await one(tx, sql`
        SELECT COALESCE(MAX(sequence), 0)::int + 1 AS next FROM fulfillment_plan_groups WHERE plan_id = ${canonicalPlanId}
      `);
      await tx.execute(sql`
        UPDATE fulfillment_plan_groups SET plan_id = ${canonicalPlanId}, sequence = ${numeric(sequence?.next)}
        WHERE delivery_group_id = ${write.addedDeliveryGroupId} AND plan_id = ${oldPlanId}
      `);
      if (oldPlanId !== canonicalPlanId) {
        await tx.execute(sql`UPDATE fulfillment_trips SET plan_id = ${canonicalPlanId} WHERE plan_id = ${oldPlanId}`);
      }
      await tx.execute(sql`
        UPDATE logistics_routes SET active = false, retired_at = ${date(write.now)}
        WHERE id = ${write.oldRoute.id} AND version = ${write.oldRoute.version}
      `);
      await tx.execute(sql`
        INSERT INTO logistics_routes (
          id, version, leg, origin_point_id, destination_point_id, geometry, distance_meters, duration_ms,
          stops, active, created_at
        ) VALUES (
          ${write.route.id}, ${write.route.version}, 'last-mile', ${write.route.originPointId}, NULL,
          ${JSON.stringify(write.route.geometry)}::jsonb, ${write.route.distanceMeters}, ${write.route.durationMs},
          ${JSON.stringify(write.route.stops)}::jsonb, true, ${date(write.now)}
        )
      `);
      const updatedTrip = await rows(tx, sql`
        UPDATE fulfillment_trips SET route_id = ${write.route.id}, route_version = ${write.route.version},
          proposed_geometry = ${JSON.stringify(write.route.geometry)}::jsonb,
          proposed_distance_meters = ${write.route.distanceMeters}, proposed_duration_ms = ${write.route.durationMs}
        WHERE id = ${write.tripId} AND route_version = ${write.oldRoute.version} AND started_at IS NULL
          AND status IN ('proposed', 'dispatching') RETURNING id
      `);
      if (updatedTrip.length === 0) throw new Error("Last-Mile route changed during revision commit");
      await tx.execute(sql`DELETE FROM fulfillment_trip_stops WHERE trip_id = ${write.tripId}`);
      for (const stop of write.route.stops) {
        await tx.execute(sql`
          INSERT INTO fulfillment_trip_stops (
            id, trip_id, sequence, kind, point_id, delivery_group_id, latitude, longitude, instructions
          ) VALUES (
            ${stop.id}, ${write.tripId}, ${stop.sequence}, ${stop.kind}, ${stop.pointId ?? null},
            ${stop.deliveryGroupId ?? null}, ${stop.location.latitude}, ${stop.location.longitude}, ${stop.instructions ?? null}
          )
        `);
      }
      const expiredOffers = await rows(tx, sql`
        UPDATE dispatch_offers SET status = 'expired' WHERE trip_id = ${write.tripId} AND status = 'open' RETURNING id, runner_id
      `);
      for (const offer of expiredOffers) runnerIds.add(text(offer.runner_id));
      await tx.execute(sql`
        INSERT INTO fulfillment_route_revisions (
          id, trip_id, revision, added_delivery_group_id, added_package_id,
          old_route_id, old_route_version, new_route_id, new_route_version,
          old_geometry, new_geometry, old_stops, new_stops,
          old_distance_meters, new_distance_meters, old_duration_ms, new_duration_ms,
          old_runner_payable_kobo, new_runner_payable_kobo,
          old_economics_snapshot, new_economics_snapshot, old_capacity_snapshot, new_capacity_snapshot,
          old_load_snapshot, new_load_snapshot, actor_id, reason, created_at
        ) VALUES (
          ${revisionId}, ${write.tripId}, ${write.revision}, ${write.addedDeliveryGroupId}, NULL,
          ${write.oldRoute.id}, ${write.oldRoute.version}, ${write.route.id}, ${write.route.version},
          ${JSON.stringify(write.oldRoute.geometry)}::jsonb, ${JSON.stringify(write.route.geometry)}::jsonb,
          ${JSON.stringify(write.oldRoute.stops)}::jsonb, ${JSON.stringify(write.route.stops)}::jsonb,
          ${write.oldRoute.distanceMeters}, ${write.route.distanceMeters}, ${write.oldRoute.durationMs}, ${write.route.durationMs},
          ${write.oldEarningSnapshot.runnerPayableKobo}, ${write.earningSnapshot.runnerPayableKobo},
          ${JSON.stringify(write.oldEarningSnapshot)}::jsonb, ${JSON.stringify(write.earningSnapshot)}::jsonb,
          ${JSON.stringify(write.oldCapacity)}::jsonb, ${JSON.stringify(write.capacity)}::jsonb,
          ${JSON.stringify(write.oldLoad)}::jsonb, ${JSON.stringify(write.load)}::jsonb,
          ${write.actorId}, ${write.reason}, ${date(write.now)}
        )
      `);
      await appendOutbox(tx, {
        id: `outbox:${revisionId}`,
        aggregateType: "fulfillment-trip",
        aggregateId: write.tripId,
        eventType: "logistics.last-mile-route.revised",
        dedupeKey: `logistics.last-mile-route.revised:${revisionId}`,
        payload: {
          revisionId,
          tripId: write.tripId,
          revision: write.revision,
          addedDeliveryGroupId: write.addedDeliveryGroupId,
          oldRouteVersion: write.oldRoute.version,
          newRouteVersion: write.route.version,
          oldGeometry: write.oldRoute.geometry,
          newGeometry: write.route.geometry,
          oldStops: write.oldRoute.stops,
          newStops: write.route.stops,
          oldDistanceMeters: write.oldRoute.distanceMeters,
          newDistanceMeters: write.route.distanceMeters,
          oldDurationMs: write.oldRoute.durationMs,
          newDurationMs: write.route.durationMs,
          oldRunnerPayableKobo: write.oldEarningSnapshot.runnerPayableKobo,
          newRunnerPayableKobo: write.earningSnapshot.runnerPayableKobo,
          actorId: write.actorId,
          reason: write.reason,
          expiredOfferIds: expiredOffers.map((offer) => text(offer.id)),
        },
        now: write.now,
      });
      return "created";
    }), (result) => ({
      groupIds: result === "created" ? write.groupIds : [],
      runnerIds: result === "created" ? [...runnerIds] : [],
    }));
  }

  async appendOutbox(write: AutomationOutboxWrite): Promise<void> {
    await appendOutbox(this.db, write);
  }

  async dispatchTrips(now: number): Promise<DispatchTripSnapshot[]> {
    const tripRows = await rows(this.db, sql`
      SELECT t.* FROM fulfillment_trips t
      WHERE t.status IN ('proposed', 'dispatching')
        AND NOT EXISTS (SELECT 1 FROM dispatch_assignments a WHERE a.trip_id = t.id)
        AND (
          t.leg <> 'second-mile' OR
          (t.offer_trigger = 'manual' AND t.status = 'dispatching') OR
          EXISTS (
            SELECT 1 FROM second_mile_loads load
            WHERE load.id = t.second_mile_load_id AND load.ready_at IS NOT NULL AND load.status = 'sealed'
          )
        )
      ORDER BY t.created_at, t.id LIMIT 100
    `);
    if (tripRows.length === 0) return [];
    const snapshot = await this.dispatchReadSnapshot(this.db, tripRows, now);
    return tripRows.map((trip) => this.dispatchTrip(trip, snapshot));
  }

  async replanningTrips(now: number): Promise<DispatchTripSnapshot[]> {
    const tripRows = await rows(this.db, sql`
      SELECT * FROM fulfillment_trips WHERE leg = 'last-mile'
        AND status IN ('proposed', 'dispatching', 'assigned', 'in-progress')
      ORDER BY created_at, id LIMIT 100
    `);
    if (tripRows.length === 0) return [];
    const snapshot = await this.dispatchReadSnapshot(this.db, tripRows, now);
    return tripRows.map((trip) => this.dispatchTrip(trip, snapshot));
  }

  private async dispatchReadSnapshot(executor: Executor, tripRows: Row[], now: number): Promise<DispatchReadSnapshot> {
    const tripIds = [...new Set(tripRows.map((trip) => text(trip.id)))];
    const routeIds = [...new Set(tripRows.map((trip) => text(trip.route_id)))];
    const [stopRows, routeRows, offerRows, eventRows, revisionRows] = await Promise.all([
      chunkedRows(executor, tripIds, (chunk) => rows(executor, sql`
        SELECT * FROM fulfillment_trip_stops WHERE trip_id = ANY(${textArray(chunk)}::text[])
        ORDER BY trip_id, sequence, id
      `)),
      chunkedRows(executor, routeIds, (chunk) => rows(executor, sql`
        SELECT * FROM logistics_routes WHERE id = ANY(${textArray(chunk)}::text[])
      `)),
      chunkedRows(executor, tripIds, (chunk) => rows(executor, sql`
        SELECT * FROM dispatch_offers WHERE trip_id = ANY(${textArray(chunk)}::text[])
        ORDER BY trip_id, offered_at, id
      `)),
      chunkedRows(executor, tripIds, (chunk) => rows(executor, sql`
        SELECT aggregate_id, event_type, payload FROM fulfillment_outbox
        WHERE aggregate_type = 'fulfillment-trip' AND aggregate_id = ANY(${textArray(chunk)}::text[])
          AND event_type IN ('logistics.last-mile-trip.planned', 'logistics.trip.dispatch-opened')
      `)),
      chunkedRows(executor, tripIds, (chunk) => rows(executor, sql`
        SELECT * FROM fulfillment_route_revisions WHERE trip_id = ANY(${textArray(chunk)}::text[])
        ORDER BY trip_id, revision DESC
      `)),
    ]);
    const stopsByTrip = new Map<string, Row[]>();
    for (const stop of stopRows) appendRow(stopsByTrip, text(stop.trip_id), stop);
    const routesByKey = new Map<string, Row>();
    for (const route of routeRows) routesByKey.set(routeKey(text(route.id), numeric(route.version)), route);
    const offersByTrip = new Map<string, Row[]>();
    for (const offer of offerRows) appendRow(offersByTrip, text(offer.trip_id), offer);
    const plannedEventsByTrip = new Map<string, Row>();
    const openedEventsByTrip = new Map<string, Row>();
    for (const event of eventRows) {
      const target = text(event.event_type) === "logistics.last-mile-trip.planned" ? plannedEventsByTrip : openedEventsByTrip;
      if (!target.has(text(event.aggregate_id))) target.set(text(event.aggregate_id), event);
    }
    const latestRevisionsByTrip = new Map<string, Row>();
    for (const revision of revisionRows) {
      if (!latestRevisionsByTrip.has(text(revision.trip_id))) latestRevisionsByTrip.set(text(revision.trip_id), revision);
    }

    const missingRouteIds = [...new Set(tripRows.filter((trip) =>
      !routesByKey.has(routeKey(text(trip.route_id), numeric(trip.route_version)))).map((trip) => text(trip.route_id)))];
    const routeQuoteRows = await chunkedRows(executor, missingRouteIds, (chunk) => rows(executor, sql`
      SELECT market_id, snapshot FROM fulfillment_checkout_quotes
      WHERE snapshot->'firstMileRoute'->>'id' = ANY(${textArray(chunk)}::text[])
        OR snapshot->'secondMileRoute'->>'id' = ANY(${textArray(chunk)}::text[])
      ORDER BY created_at
    `));
    const executionRows = await chunkedRows(executor, tripIds, (chunk) => rows(executor, sql`
      SELECT trip.id AS trip_id, plan.snapshot FROM fulfillment_trips trip
      JOIN execution_plans plan ON plan.id = trip.execution_plan_id AND plan.version = trip.execution_plan_version
      WHERE trip.id = ANY(${textArray(chunk)}::text[])
    `));
    const executionRoutesByTrip = new Map<string, LogisticsRoute>();
    for (const row of executionRows) {
      if (!row) continue;
      const snapshot = parseJson(row.snapshot as { route?: unknown } | null | undefined);
      const route = LogisticsRouteSchema.safeParse(snapshot?.route);
      if (route.success) executionRoutesByTrip.set(text(row.trip_id), route.data);
    }
    const missingRouteIdSet = new Set(missingRouteIds);
    const routeQuotesByRouteId = new Map<string, Row>();
    const pointIds = new Set<string>([
      ...routeRows.map((route) => text(route.origin_point_id)),
      ...[...executionRoutesByTrip.values()].map((route) => route.originPointId),
    ]);
    for (const quote of routeQuoteRows) {
      const quoteSnapshot = parseJson(quote.snapshot as Record<string, unknown>);
      for (const candidate of [quoteSnapshot.firstMileRoute, quoteSnapshot.secondMileRoute]) {
        if (!candidate || typeof candidate !== "object") continue;
        const route = candidate as { id?: unknown; originPointId?: unknown };
        if (typeof route.originPointId === "string") pointIds.add(route.originPointId);
        if (typeof route.id !== "string" || !missingRouteIdSet.has(route.id) || routeQuotesByRouteId.has(route.id)) continue;
        routeQuotesByRouteId.set(route.id, quote);
      }
    }
    const pointRows = await chunkedRows(executor, [...pointIds], (chunk) => rows(executor, sql`
      SELECT id, market_id FROM logistics_network_points WHERE id = ANY(${textArray(chunk)}::text[])
    `));
    const pointMarketsById = new Map<string, string>();
    for (const point of pointRows) pointMarketsById.set(text(point.id), text(point.market_id));
    const marketIds = [...new Set([
      ...pointMarketsById.values(),
      ...[...routeQuotesByRouteId.values()].map((quote) => text(quote.market_id)),
    ])];
    const legs = [...new Set(tripRows.map((trip) => text(trip.leg)))];
    const planIds = [...new Set(tripRows.map((trip) => text(trip.plan_id)))];
    const firstMileRouteIds = [...new Set(tripRows.filter((trip) => text(trip.leg) === "first-mile")
      .map((trip) => text(trip.route_id)))];
    const secondMileLoadIds = [...new Set(tripRows.filter((trip) => text(trip.leg) === "second-mile" && trip.second_mile_load_id !== null)
      .map((trip) => text(trip.second_mile_load_id)))];
    const tripPalletRows = await chunkedRows(executor, tripIds, (chunk) => rows(executor, sql`
      SELECT trip_id, load_id FROM fulfillment_trip_pallets WHERE trip_id = ANY(${textArray(chunk)}::text[])
      ORDER BY trip_id, sequence, load_id
    `));
    const secondMileLoadIdsByTrip = new Map<string, string[]>();
    for (const row of tripPalletRows) {
      const tripId = text(row.trip_id);
      const loadId = text(row.load_id);
      secondMileLoadIdsByTrip.set(tripId, [...secondMileLoadIdsByTrip.get(tripId) ?? [], loadId]);
      if (!secondMileLoadIds.includes(loadId)) secondMileLoadIds.push(loadId);
    }
    const [policyRows, contractRows, firstMileQuoteRows, secondMileLoadRows, groupRows] = await Promise.all([
      chunkedRows(executor, marketIds, (chunk) => rows(executor, sql`
        SELECT * FROM dispatch_policies WHERE market_id = ANY(${textArray(chunk)}::text[])
          AND leg = ANY(${textArray(legs)}::text[]) AND active = true
      `)),
      rows(executor, sql`
        SELECT * FROM runner_contracts WHERE leg = ANY(${textArray(legs)}::text[]) AND active = true
          AND effective_from <= ${date(now)} AND (effective_to IS NULL OR effective_to > ${date(now)})
        ORDER BY leg, runner_id, effective_from DESC, id DESC
      `),
      chunkedRows(executor, firstMileRouteIds, (chunk) => rows(executor, sql`
        SELECT cart_id, snapshot FROM fulfillment_checkout_quotes
        WHERE snapshot->'firstMileRoute'->>'id' = ANY(${textArray(chunk)}::text[])
        ORDER BY created_at DESC
      `)),
      chunkedRows(executor, secondMileLoadIds, (chunk) => rows(executor, sql`
        SELECT l.*, COALESCE((SELECT jsonb_agg(lc.cart_id ORDER BY lc.sequence)
          FROM second_mile_load_carts lc WHERE lc.load_id = l.id), '[]'::jsonb) AS cart_ids,
          COALESCE((SELECT SUM(p.reference_weight_kg * p.bag_count)
            FROM second_mile_load_carts lc JOIN fulfillment_product_packaging p ON p.cart_id = lc.cart_id
            WHERE lc.load_id = l.id), 0)::float AS reference_weight_kg,
          COALESCE((SELECT SUM(c.declared_bag_volume_cm3)
            FROM second_mile_load_carts lc JOIN fulfillment_carts c ON c.cart_id = lc.cart_id
            WHERE lc.load_id = l.id), 0)::float AS declared_volume_cm3
        FROM second_mile_loads l WHERE l.id = ANY(${textArray(chunk)}::text[])
      `)),
      chunkedRows(executor, planIds, (chunk) => rows(executor, sql`
        SELECT g.*, pg.plan_id, p.market_id AS point_market_id, p.latitude AS point_latitude,
          p.longitude AS point_longitude, p.operational_state, p.verification, p.verification_due_at
        FROM fulfillment_plan_groups pg
        JOIN delivery_groups g ON g.id = pg.delivery_group_id
        JOIN logistics_network_points p ON p.id = g.consolidation_point_id
        WHERE pg.plan_id = ANY(${textArray(chunk)}::text[]) ORDER BY pg.plan_id, pg.sequence, g.id
      `)),
    ]);
    const policiesByKey = new Map<string, Row>();
    for (const policy of policyRows) policiesByKey.set(policyKey(text(policy.market_id), text(policy.leg)), policy);
    const contractRowsByLeg = new Map<string, Row[]>();
    for (const contract of contractRows) appendRow(contractRowsByLeg, text(contract.leg), contract);
    const contractsByLeg = new Map<string, DispatchContract[]>();
    for (const [leg, entries] of contractRowsByLeg) {
      const contracts: DispatchContract[] = [];
      const seenRunners = new Set<string>();
      for (const row of entries) {
        if (seenRunners.has(text(row.runner_id))) continue;
        seenRunners.add(text(row.runner_id));
        contracts.push(contractProjection(row));
      }
      contractsByLeg.set(leg, contracts);
    }
    const firstMileRouteIdSet = new Set(firstMileRouteIds);
    const firstMileCartByRouteId = new Map<string, string>();
    for (const quote of firstMileQuoteRows) {
      const quoteSnapshot = parseJson(quote.snapshot as Record<string, unknown>);
      const candidate = quoteSnapshot.firstMileRoute as { id?: unknown } | undefined;
      if (typeof candidate?.id !== "string" || !firstMileRouteIdSet.has(candidate.id) || firstMileCartByRouteId.has(candidate.id)) continue;
      firstMileCartByRouteId.set(candidate.id, text(quote.cart_id));
    }
    const secondMileLoadsById = new Map<string, Row>();
    for (const load of secondMileLoadRows) secondMileLoadsById.set(text(load.id), load);
    const projectedGroups = await this.projectGroups(executor, groupRows);
    const groupsByPlan = new Map<string, PlanningGroup[]>();
    for (const group of projectedGroups) {
      const entries = groupsByPlan.get(group.planId) ?? [];
      entries.push(group);
      groupsByPlan.set(group.planId, entries);
    }
    return {
      stopsByTrip,
      routesByKey,
      offersByTrip,
      plannedEventsByTrip,
      openedEventsByTrip,
      latestRevisionsByTrip,
      routeQuotesByRouteId,
      executionRoutesByTrip,
      pointMarketsById,
      policiesByKey,
      contractsByLeg,
      groupsByPlan,
      firstMileCartByRouteId,
      secondMileLoadsById,
      secondMileLoadIdsByTrip,
    };
  }

  private dispatchTrip(trip: Row, snapshot: DispatchReadSnapshot): DispatchTripSnapshot {
    const tripId = text(trip.id);
    const stopRows = snapshot.stopsByTrip.get(tripId) ?? [];
    const routeRow = snapshot.routesByKey.get(routeKey(text(trip.route_id), numeric(trip.route_version))) ?? null;
    const offerRows = snapshot.offersByTrip.get(tripId) ?? [];
    const plannedEvent = snapshot.plannedEventsByTrip.get(tripId) ?? null;
    const openedEvent = snapshot.openedEventsByTrip.get(tripId) ?? null;
    const latestRevision = snapshot.latestRevisionsByTrip.get(tripId) ?? null;
    let baseRoute: LogisticsRoute | null = null;
    let marketId: string | null = null;
    if (routeRow) {
      baseRoute = LogisticsRouteSchema.parse({
        id: text(routeRow.id),
        version: numeric(routeRow.version),
        leg: text(routeRow.leg),
        originPointId: text(routeRow.origin_point_id),
        ...(routeRow.destination_point_id !== null ? { destinationPointId: text(routeRow.destination_point_id) } : {}),
        geometry: parseJson(routeRow.geometry),
        distanceMeters: numeric(routeRow.distance_meters),
        durationMs: numeric(routeRow.duration_ms),
        stops: parseJson(routeRow.stops),
        active: Boolean(routeRow.active),
      });
      marketId = snapshot.pointMarketsById.get(text(routeRow.origin_point_id)) ?? null;
    } else if (snapshot.executionRoutesByTrip.has(tripId)) {
      baseRoute = snapshot.executionRoutesByTrip.get(tripId)!;
      marketId = snapshot.pointMarketsById.get(baseRoute.originPointId) ?? null;
    } else {
      const quote = snapshot.routeQuotesByRouteId.get(text(trip.route_id));
      if (quote) {
        marketId = text(quote.market_id);
        const quoteSnapshot = parseJson(quote.snapshot as Record<string, unknown>);
        const candidate = text(trip.leg) === "first-mile" ? quoteSnapshot.firstMileRoute : quoteSnapshot.secondMileRoute;
        const parsed = LogisticsRouteSchema.safeParse(candidate);
        if (parsed.success) baseRoute = parsed.data;
      }
    }
    const route = baseRoute ? LogisticsRouteSchema.parse({
      ...baseRoute,
      geometry: parseJson(trip.proposed_geometry),
      distanceMeters: numeric(trip.proposed_distance_meters),
      durationMs: numeric(trip.proposed_duration_ms),
      stops: stopRows.map(stopProjection),
      active: true,
    }) : null;
    if (!marketId && route) marketId = snapshot.pointMarketsById.get(route.originPointId) ?? null;
    const policyRow = marketId ? snapshot.policiesByKey.get(policyKey(marketId, text(trip.leg))) ?? null : null;
    const contracts = snapshot.contractsByLeg.get(text(trip.leg)) ?? [];
    const firstMileCartId = text(trip.leg) === "first-mile"
      ? snapshot.firstMileCartByRouteId.get(text(trip.route_id)) ?? null
      : null;
    if (text(trip.leg) === "first-mile" && !firstMileCartId) throw new Error("First-Mile Trip has no route-linked Cart");
    const groups = (snapshot.groupsByPlan.get(text(trip.plan_id)) ?? []).flatMap((group) => {
      if (!firstMileCartId) return [group];
      const carts = group.carts.filter((cart) => cart.cartId === firstMileCartId);
      return carts.length ? [{ ...group, carts }] : [];
    });
    if (firstMileCartId && groups.length === 0) throw new Error("First-Mile Trip route-linked Cart is outside its Delivery Groups");
    let secondMileLoad: DispatchTripSnapshot["secondMileLoad"] = null;
    if (text(trip.leg) === "second-mile") {
      const anchorId = text(trip.second_mile_load_id);
      const loadIds = [anchorId, ...snapshot.secondMileLoadIdsByTrip.get(tripId) ?? []].filter((id, index, ids) => ids.indexOf(id) === index);
      const loads = loadIds.flatMap((id) => {
        const load = snapshot.secondMileLoadsById.get(id);
        return load ? [load] : [];
      });
      const anchor = snapshot.secondMileLoadsById.get(anchorId);
      if (anchor && loads.length === loadIds.length) secondMileLoad = {
        id: anchorId,
        palletId: text(anchor.pallet_id),
        palletIds: loads.map((load) => text(load.pallet_id)),
        cartIds: [...new Set(loads.flatMap((load) => parseJson(load.cart_ids as string[])))],
        bagCount: loads.reduce((sum, load) => sum + numeric(load.declared_bag_count), 0),
        weightCapacityKg: loads.every((load) => load.weight_capacity_kg !== null) ? Math.max(...loads.map((load) => numeric(load.weight_capacity_kg))) : null,
        volumeCapacityCm3: loads.every((load) => load.volume_capacity_cm3 !== null) ? Math.max(...loads.map((load) => numeric(load.volume_capacity_cm3))) : null,
        declaredVolumeCm3: loads.reduce((sum, load) => sum + numeric(load.declared_volume_cm3), 0),
        actualWeightKg: loads.every((load) => load.actual_weight_kg !== null) ? loads.reduce((sum, load) => sum + numeric(load.actual_weight_kg), 0) : null,
        actualVolumeCm3: loads.every((load) => load.actual_volume_cm3 !== null) ? loads.reduce((sum, load) => sum + numeric(load.actual_volume_cm3), 0) : null,
        referenceWeightKg: loads.reduce((sum, load) => sum + numeric(load.reference_weight_kg), 0),
      };
    }
    let lastMilePlan: DispatchTripSnapshot["lastMilePlan"] = null;
    if (latestRevision) {
      lastMilePlan = {
        groupIds: groups.map((group) => group.id),
        capacity: parseJson(latestRevision.new_capacity_snapshot as NonNullable<DispatchTripSnapshot["lastMilePlan"]>["capacity"]),
        load: parseJson(latestRevision.new_load_snapshot as Record<string, unknown>),
        earningSnapshot: parseJson(latestRevision.new_economics_snapshot as NonNullable<DispatchTripSnapshot["lastMilePlan"]>["earningSnapshot"]),
      };
    } else if (plannedEvent) {
      const payload = parseJson(plannedEvent.payload as Record<string, unknown>);
      lastMilePlan = {
        groupIds: payload.groupIds as string[],
        capacity: payload.capacity as NonNullable<DispatchTripSnapshot["lastMilePlan"]>["capacity"],
        load: payload.load as Record<string, unknown>,
        earningSnapshot: payload.earningSnapshot as NonNullable<DispatchTripSnapshot["lastMilePlan"]>["earningSnapshot"],
      };
    }
    const opened = openedEvent ? parseJson(openedEvent.payload as Record<string, unknown>) : null;
    const offers: DispatchOfferHistory[] = offerRows.map((offer) => {
      const offerSnapshot = parseJson(offer.route_snapshot as { route?: { version?: number } });
      return {
        id: text(offer.id),
        runnerId: text(offer.runner_id),
        status: text(offer.status) as DispatchOfferHistory["status"],
        offeredAt: millis(offer.offered_at),
        routeVersion: numeric(offerSnapshot.route?.version ?? 1),
      };
    });
    return {
      id: tripId,
      planId: text(trip.plan_id),
      leg: text(trip.leg) as DispatchTripSnapshot["leg"],
      status: text(trip.status) as DispatchTripSnapshot["status"],
      marketId,
      preferredRunnerId: trip.preferred_runner_id === null ? null : text(trip.preferred_runner_id),
      fixedRunnerPayableKobo: trip.fixed_runner_payable_kobo === null ? null : numeric(trip.fixed_runner_payable_kobo),
      payableSnapshot: trip.payable_snapshot === null ? null : parseJson(trip.payable_snapshot as Record<string, unknown>),
      route,
      policy: policyRow ? runnerDispatchPolicy({
        marketId: marketId!,
        leg: text(trip.leg) as DispatchTripSnapshot["leg"],
        preferredChannel: text(policyRow.preferred_channel) as "internal" | "gig",
        gigEnabled: Boolean(policyRow.gig_enabled),
        advantageWindowMs: numeric(policyRow.preferred_window_ms),
        openWindowMs: numeric(policyRow.all_runner_window_ms),
      }) : null,
      contracts,
      offers,
      broadcastAt: opened && Number.isSafeInteger(Number(opened.broadcastAt)) ? numeric(opened.broadcastAt) : null,
      ...(trip.started_at !== null ? { manifestLockedAt: millis(trip.started_at) } : {}),
      groups,
      secondMileLoad,
      lastMilePlan,
    };
  }

  async saveDispatchBroadcast(write: DispatchBroadcastWrite): Promise<{
    offersCreated: number;
    offersExpired: number;
    exceptionCreated: boolean;
  }> {
    const runnerIds = new Set<string>();
    let groupIds: string[] = [];
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const trip = await one(tx, sql`
        SELECT t.*, COALESCE((
          SELECT jsonb_agg(pg.delivery_group_id) FROM fulfillment_plan_groups pg WHERE pg.plan_id = t.plan_id
        ), '[]'::jsonb) AS group_ids
        FROM fulfillment_trips t WHERE t.id = ${write.tripId}
          AND t.status IN ('proposed', 'dispatching') FOR UPDATE OF t
      `);
      if (!trip) return { offersCreated: 0, offersExpired: 0, exceptionCreated: false };
      groupIds = parseJson(trip.group_ids as string[]);
      const assignment = await one(tx, sql`SELECT id FROM dispatch_assignments WHERE trip_id = ${write.tripId}`);
      if (assignment) return { offersCreated: 0, offersExpired: 0, exceptionCreated: false };
      const opened = await one(tx, sql`
        SELECT payload FROM fulfillment_outbox WHERE event_type = 'logistics.trip.dispatch-opened'
          AND aggregate_type = 'fulfillment-trip' AND aggregate_id = ${write.tripId} FOR UPDATE
      `);
      if (opened) {
        const payload = parseJson(opened.payload as Record<string, unknown>);
        if (numeric(payload.broadcastAt) !== write.broadcastAt) throw new Error("Dispatch broadcast timestamp is immutable");
      } else {
        await appendOutbox(tx, {
          id: `outbox:dispatch-opened:${write.tripId}`,
          aggregateType: "fulfillment-trip",
          aggregateId: write.tripId,
          eventType: "logistics.trip.dispatch-opened",
          dedupeKey: `logistics.trip.dispatch-opened:${write.tripId}`,
          payload: { tripId: write.tripId, leg: text(trip.leg), broadcastAt: write.broadcastAt },
          now: write.broadcastAt,
        });
      }
      const existingOffers = await rows(tx, sql`SELECT * FROM dispatch_offers WHERE trip_id = ${write.tripId} FOR UPDATE`);
      for (const offer of existingOffers) runnerIds.add(text(offer.runner_id));
      const offeredWork = new Set(existingOffers.map((offer) => {
        const snapshot = parseJson(offer.route_snapshot as { route?: { version?: number } });
        return `${text(offer.runner_id)}:${numeric(snapshot.route?.version ?? 1)}`;
      }));
      let offersCreated = 0;
      for (const offer of write.offers) {
        const workKey = `${offer.runnerId}:${numeric((offer.routeSnapshot.route as { version?: unknown }).version ?? 1)}`;
        if (offeredWork.has(workKey)) continue;
        const inserted = await rows(tx, sql`
          INSERT INTO dispatch_offers (
            id, trip_id, runner_id, runner_channel, channel_preference, route_snapshot, status, offered_at, expires_at
          ) VALUES (
            ${offer.id}, ${offer.tripId}, ${offer.runnerId}, ${offer.runnerChannel}, ${offer.channelPreference},
            ${JSON.stringify(offer.routeSnapshot)}::jsonb, 'open', ${date(offer.offeredAt)}, ${date(offer.expiresAt)}
          ) ON CONFLICT (id) DO NOTHING RETURNING id
        `);
        if (inserted.length === 0) continue;
        offeredWork.add(workKey);
        offersCreated += 1;
        runnerIds.add(offer.runnerId);
        await appendOutbox(tx, {
          id: `outbox:runner-offer-created:${offer.id}`,
          aggregateType: "fulfillment-trip",
          aggregateId: offer.tripId,
          eventType: "logistics.runner-offer.created",
          dedupeKey: `logistics.runner-offer.created:${offer.id}`,
          payload: {
            offerId: offer.id,
            tripId: offer.tripId,
            runnerId: offer.runnerId,
            runnerChannel: offer.runnerChannel,
            offeredAt: offer.offeredAt,
            expiresAt: offer.expiresAt,
          },
          now: write.now,
        });
      }
      await tx.execute(sql`UPDATE fulfillment_trips SET status = 'dispatching' WHERE id = ${write.tripId}`);
      let offersExpired = 0;
      let exceptionCreated = false;
      if (write.expireUnassigned) {
        const expired = await rows(tx, sql`
          UPDATE dispatch_offers SET status = 'expired' WHERE trip_id = ${write.tripId} AND status = 'open' RETURNING id, runner_id
        `);
        for (const offer of expired) runnerIds.add(text(offer.runner_id));
        offersExpired = expired.length;
        exceptionCreated = await appendOutbox(tx, {
          id: `outbox:dispatch-unassigned:${write.tripId}`,
          aggregateType: "fulfillment-trip",
          aggregateId: write.tripId,
          eventType: "logistics.dispatch.unassigned",
          dedupeKey: `logistics.dispatch.unassigned:${write.tripId}`,
          payload: {
            tripId: write.tripId,
            leg: text(trip.leg),
            reason: "allocation-window-expired",
            opsException: true,
            expiredAt: write.now,
          },
          now: write.now,
        });
      }
      return { offersCreated, offersExpired, exceptionCreated };
    }), () => ({ runnerIds: [...runnerIds], groupIds }));
  }
}
