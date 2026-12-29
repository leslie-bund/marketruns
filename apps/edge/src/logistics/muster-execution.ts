import { sql } from "drizzle-orm";
import { buildMultiStopExecutionPlan, estimateSecondMile, type ExecutionPallet, type ExecutionPlan } from "@market-runs/domain";
import {
  ExecutionAutomationInputSchema,
  ExecutionPlanCreateInputSchema,
  ExecutionPlanVersionMutationSchema,
  HomeConsolidationMutationSchema,
  type LogisticsRoute,
} from "@market-runs/proto";
import type { LogisticsDatabase } from "./db.js";
import type { OperatorScope } from "./repository.js";
import { LogisticsError, PostgresLogisticsRepository } from "./repository.js";
import { planProposedRunnerRoute, type LogisticsRouteCache, type LogisticsWaypoint } from "./route-planner.js";
import type { RunnerPresenceReader } from "./runner-presence.js";
import { activeContracts, assertUnrestricted, runnerVehicles } from "./sitewide-execution.js";
import { DrizzleFulfillmentPayoutStore, settleCancelledRunnerAssignment } from "./payouts.js";
import { readSqlRows, sqlNumber, sqlText, type SqlRow } from "./sql-readers.js";

type Transaction = Parameters<Parameters<LogisticsDatabase["transaction"]>[0]>[0];
type Executor = LogisticsDatabase | Transaction;

const date = (value: number): string => new Date(value).toISOString();
const textArray = (values: readonly string[]): string => `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;

export interface ExecutionStopCommand {
  pointId: string;
  kind: "sortation" | "consolidation";
  loadPalletIds: string[];
  unloadPalletIds: string[];
}

export interface ExecutionPlanCommand {
  id: string;
  supersedesPlanId?: string;
  originPointId: string;
  palletIds: string[];
  stops: ExecutionStopCommand[];
  runnerId: string;
  reason: string;
  cancellationAmountKobo?: number;
}

async function one(executor: Executor, query: ReturnType<typeof sql>): Promise<SqlRow | null> {
  return (await readSqlRows(executor, query))[0] ?? null;
}

async function rows(executor: Executor, query: ReturnType<typeof sql>): Promise<SqlRow[]> {
  return readSqlRows(executor, query);
}

async function outbox(executor: Executor, input: {
  id: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
  now: number;
}): Promise<void> {
  await executor.execute(sql`
    INSERT INTO fulfillment_outbox (id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at, created_at)
    VALUES (
      ${input.id}, 'execution-plan', ${input.aggregateId}, ${input.eventType}, ${input.id},
      ${JSON.stringify(input.payload)}::jsonb, 'pending', ${date(input.now)}, ${date(input.now)}
    ) ON CONFLICT (dedupe_key) DO NOTHING
  `);
}

async function assertScope(executor: Executor, scope: OperatorScope, pointId: string, manage: boolean): Promise<void> {
  if (scope.pointId !== pointId || manage && !["owner", "manager", "dispatcher"].includes(scope.role)) {
    throw new LogisticsError(403, "forbidden", "The current Point Role cannot manage this Execution Plan");
  }
}

function routeSnapshot(input: {
  id: string;
  version: number;
  origin: LogisticsWaypoint & { pointId: string };
  stops: Array<LogisticsWaypoint & { pointId: string }>;
  plan: ExecutionPlan;
  proposed: { orderedStopIds: string[]; geometry: Array<{ latitude: number; longitude: number }>; distanceMeters: number; durationMs: number };
}): LogisticsRoute {
  const manifests = new Map(input.plan.stops.map((stop) => [stop.pointId, stop]));
  return {
    id: input.id,
    version: input.version,
    leg: "second-mile",
    originPointId: input.origin.pointId,
    destinationPointId: input.plan.stops.at(-1)!.pointId,
    geometry: {
      type: "LineString",
      coordinates: input.proposed.geometry.map((point) => [point.longitude, point.latitude]),
    },
    distanceMeters: input.proposed.distanceMeters,
    durationMs: input.proposed.durationMs,
    stops: [{
      id: `stop:${input.id}:1`,
      sequence: 1,
      kind: "sortation",
      pointId: input.origin.pointId,
      location: input.origin.location,
    }, ...input.proposed.orderedStopIds.map((pointId, index) => {
      const stop = input.stops.find((candidate) => candidate.pointId === pointId);
      const manifest = manifests.get(pointId);
      if (!stop || !manifest) throw new LogisticsError(503, "route-stop-mismatch", "OSRM returned an unknown Execution Plan stop");
      return {
        id: `stop:${input.id}:${index + 2}`,
        sequence: index + 2,
        kind: manifest.kind,
        pointId,
        location: stop.location,
        manifest: {
          loadPalletIds: manifest.loadPalletIds,
          unloadPalletIds: manifest.unloadPalletIds,
          throughPalletIds: manifest.throughPalletIds,
        },
      };
    })],
    active: true,
  };
}

export class MusterExecutionService {
  constructor(
    private readonly db: LogisticsDatabase,
    private readonly options: {
      osrmBaseUrl: string;
      routeCache: LogisticsRouteCache;
      fetchImpl?: typeof fetch;
      presence?: RunnerPresenceReader;
    },
  ) {}

  async create(scope: OperatorScope, input: ExecutionPlanCommand, now: number): Promise<Record<string, unknown>> {
    await assertScope(this.db, scope, scope.pointId, true);
    if (input.originPointId !== scope.pointId) throw new LogisticsError(403, "forbidden", "Execution Plan origin must match the current Point");
    if (!Number.isSafeInteger(now) || input.palletIds.length === 0 || input.stops.length === 0) {
      throw new LogisticsError(400, "invalid-execution-plan", "Execution Plan requires Pallets and stops");
    }
    const requestedPlanId = input.supersedesPlanId ?? input.id;
    const existing = await one(this.db, sql`SELECT * FROM execution_plans WHERE id = ${requestedPlanId} ORDER BY version DESC LIMIT 1`);
    if (existing) {
      const snapshot = parseSnapshot(existing.snapshot);
      if (JSON.stringify(snapshot.command) !== JSON.stringify(input)) {
        throw new LogisticsError(409, "idempotency-conflict", "Execution Plan id names a different command");
      }
      return {
        executionPlanId: sqlText(existing.id),
        version: sqlNumber(existing.version),
        status: sqlText(existing.status),
        route: snapshot.route,
        runnerPayableKobo: snapshot.runnerPayableKobo,
        payableSnapshot: snapshot.payableSnapshot,
        tripId: existing.trip_id === null ? null : sqlText(existing.trip_id),
      };
    }
    const palletRows = await rows(this.db, sql`
      SELECT l.*, origin.latitude AS origin_latitude, origin.longitude AS origin_longitude,
        destination.latitude AS destination_latitude, destination.longitude AS destination_longitude,
        COALESCE((SELECT jsonb_agg(lc.cart_id ORDER BY lc.sequence) FROM second_mile_load_carts lc WHERE lc.load_id = l.id), '[]'::jsonb) AS cart_ids,
        COALESCE((SELECT SUM(p.reference_weight_kg * p.bag_count) FROM second_mile_load_carts lc
          JOIN fulfillment_product_packaging p ON p.cart_id = lc.cart_id WHERE lc.load_id = l.id), 0)::float AS reference_weight_kg,
        (SELECT g.consolidation_point_id FROM second_mile_load_carts lc
          JOIN fulfillment_carts c ON c.cart_id = lc.cart_id JOIN delivery_groups g ON g.id = c.delivery_group_id
          WHERE lc.load_id = l.id ORDER BY lc.sequence LIMIT 1) AS group_destination_point_id
      FROM second_mile_loads l
      JOIN logistics_network_points origin ON origin.id = ${input.originPointId}
      JOIN logistics_network_points destination ON destination.id = l.consolidation_point_id
      WHERE l.pallet_id = ANY(${textArray(input.palletIds)}::text[]) AND (
        l.status = 'sealed' OR l.status = 'received' AND EXISTS (
          SELECT 1 FROM custody_events event JOIN fulfillment_trip_stops stop ON stop.trip_id = event.trip_id
          WHERE event.action = 'consolidation-receipt' AND event.confirmation_state = 'confirmed'
            AND stop.point_id = ${input.originPointId} AND stop.manifest->'unloadPalletIds' ? l.pallet_id
        )
      )
      ORDER BY l.id FOR UPDATE OF l
    `);
    if (palletRows.length !== input.palletIds.length) throw new LogisticsError(409, "pallet-not-ready", "Every selected Pallet must be sealed or have confirmed receipt at the current origin");
    const selectedLoadIds = palletRows.map((row) => sqlText(row.id));
    const blocking = await rows(this.db, sql`
      SELECT trip.id FROM fulfillment_trips trip
      LEFT JOIN fulfillment_trip_pallets membership ON membership.trip_id = trip.id
      WHERE trip.status IN ('assigned', 'in-progress') AND (
        trip.second_mile_load_id = ANY(${textArray(selectedLoadIds)}::text[]) OR
        membership.load_id = ANY(${textArray(selectedLoadIds)}::text[])
      )
    `);
    if (blocking.length > 0) throw new LogisticsError(409, "pallet-already-assigned", "A Pallet with assigned or in-progress work cannot enter a new Execution Plan");
    const pallets: ExecutionPallet[] = palletRows.map((row) => ({
      id: sqlText(row.pallet_id),
      marketId: sqlText(row.market_id),
      originPointId: row.status === "received" ? input.originPointId : sqlText(row.sortation_point_id),
      destinationPointId: sqlText(row.group_destination_point_id ?? row.consolidation_point_id),
      cartIds: Array.isArray(row.cart_ids) ? row.cart_ids.map(String) : [],
      bagCount: sqlNumber(row.declared_bag_count),
      weightKg: sqlNumber(row.actual_weight_kg),
      volumeCm3: sqlNumber(row.actual_volume_cm3),
    }));
    const marketIds = [...new Set(pallets.map((pallet) => pallet.marketId))];
    const singleMarketSortationPointIds = marketIds.length === 1
      ? (await rows(this.db, sql`
          SELECT point_id FROM logistics_market_points WHERE market_id = ${marketIds[0]}
        `)).map((row) => sqlText(row.point_id))
      : undefined;
    const vehicles = await runnerVehicles(this.db, now, this.options.presence, marketIds);
    const vehicle = vehicles.find((candidate) => candidate.runnerId === input.runnerId);
    if (!vehicle) throw new LogisticsError(409, "runner-unavailable", "The selected Runner has no current eligible vehicle capacity");
    const version = input.supersedesPlanId
      ? sqlNumber((await one(this.db, sql`SELECT MAX(version)::int AS version FROM execution_plans WHERE id = ${input.supersedesPlanId}`))?.version) + 1
      : 1;
    const planId = input.supersedesPlanId ?? input.id;
    const plan = buildMultiStopExecutionPlan({
      id: planId,
      version,
      originPointId: input.originPointId,
      pallets,
      stops: input.stops,
      vehicle,
      ...(singleMarketSortationPointIds ? { singleMarketSortationPointIds } : {}),
    });
    const pointRows = await rows(this.db, sql`
      SELECT id, latitude, longitude FROM logistics_network_points
      WHERE id = ANY(${textArray([input.originPointId, ...input.stops.map((stop) => stop.pointId)])}::text[])
    `);
    const pointById = new Map(pointRows.map((row) => [sqlText(row.id), row]));
    const waypoint = (pointId: string): LogisticsWaypoint & { pointId: string } => {
      const point = pointById.get(pointId);
      if (!point) throw new LogisticsError(404, "unknown-point", `Point ${pointId} not found`);
      return { id: pointId, pointId, location: { latitude: sqlNumber(point.latitude), longitude: sqlNumber(point.longitude) } };
    };
    const origin = waypoint(input.originPointId);
    const stops = input.stops.map((stop) => waypoint(stop.pointId));
    await assertUnrestricted(this.db, input.originPointId, input.stops.map((stop) => stop.pointId), now);
    const proposed = await planProposedRunnerRoute({
      baseUrl: this.options.osrmBaseUrl,
      origin,
      stops,
      cache: this.options.routeCache,
      now,
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
    });
    const contracts = await activeContracts(this.db, now, marketIds, vehicles);
    const referenceWeightKg = palletRows.reduce((sum, row) => sum + sqlNumber(row.reference_weight_kg), 0);
    const runnerPayableKobo = estimateSecondMile({
      bags: [{ category: {
        id: "execution-weight",
        name: "execution-weight",
        version: 1,
        lengthCm: 1,
        widthCm: 1,
        heightCm: 1,
        maxWeightKg: Math.max(1, referenceWeightKg),
        referenceWeightKg: Math.max(1, referenceWeightKg),
        svgRef: "execution-weight",
        active: true,
      }, quantity: 1 }],
      routeKm: proposed.distanceMeters / 1_000,
      contracts,
    }).amountKobo;
    const normalizedRates = contracts.map((contract) => contract.rate.amountKobo /
      (contract.rate.weightAmount * contract.rate.weightUnitKg * contract.rate.distanceKm));
    const payableSnapshot = {
      contractIds: contracts.map((contract) => `${contract.id}@${contract.version ?? 1}`),
      normalizedAverageRate: normalizedRates.reduce((sum, rate) => sum + rate, 0) / normalizedRates.length,
      distanceMeters: proposed.distanceMeters,
      durationMs: proposed.durationMs,
      referenceWeightKg,
      contractSnapshots: contracts,
    };
    const route = routeSnapshot({ id: planId, version, origin, stops, plan, proposed });
    const tripId = `trip:second-mile:${planId}:v${version}`;
    await this.db.transaction(async (tx) => {
      if (input.supersedesPlanId) {
        const prior = await one(tx, sql`
          SELECT status, trip_id FROM execution_plans WHERE id = ${planId} AND version = ${version - 1} FOR UPDATE
        `);
        if (!prior) throw new LogisticsError(404, "not-found", "Superseded Execution Plan not found");
        if (prior.trip_id) {
          const assigned = await one(tx, sql`
            SELECT t.started_at, a.id AS assignment_id FROM fulfillment_trips t
            LEFT JOIN dispatch_assignments a ON a.trip_id = t.id WHERE t.id = ${sqlText(prior.trip_id)}
          `);
          if (assigned && (assigned.started_at !== null || assigned.assignment_id)) {
            throw new LogisticsError(409, "plan-already-assigned", "Ordinary revisions end at Runner assignment");
          }
        }
      }
      await tx.execute(sql`
        INSERT INTO execution_plans (
          id, version, origin_point_id, trip_id, status, reason, snapshot, created_by, created_at
        ) VALUES (
          ${planId}, ${version}, ${input.originPointId}, ${tripId}, 'draft', ${input.reason},
          ${JSON.stringify({ command: input, plan, route, payableSnapshot, runnerPayableKobo, runnerId: input.runnerId, cancellationAmountKobo: input.cancellationAmountKobo ?? 0 })}::jsonb,
          ${scope.participantId}, ${date(now)}
        )
      `);
      await tx.execute(sql`
        INSERT INTO execution_plan_approvals (plan_id, version, point_id, approved_by, approved_at)
        VALUES (${planId}, ${version}, ${input.originPointId}, ${scope.participantId}, ${date(now)})
      `);
      await outbox(tx, {
        id: `outbox:execution-draft:${planId}:${version}`,
        aggregateId: planId,
        eventType: "logistics.execution-plan.drafted",
        payload: { executionPlanId: planId, version, originPointId: input.originPointId, palletIds: input.palletIds, runnerPayableKobo },
        now,
      });
    });
    return { executionPlanId: planId, version, status: "draft", route, runnerPayableKobo, payableSnapshot, tripId };
  }

  async approve(scope: OperatorScope, planId: string, version: number, now: number): Promise<Record<string, unknown>> {
    const plan = requirePlan(await one(this.db, sql`SELECT * FROM execution_plans WHERE id = ${planId} AND version = ${version}`));
    if (plan.status !== "draft") throw new LogisticsError(409, "plan-not-draft", "Only a draft Execution Plan can be approved");
    const snapshot = parseSnapshot(plan.snapshot);
    const required = snapshot.plan.stops.some((stop: ExecutionPlan["stops"][number]) => stop.kind === "sortation" && stop.pointId === scope.pointId);
    if (!required) throw new LogisticsError(403, "approval-not-required", "This Point is not an exchange destination in the plan");
    await assertScope(this.db, scope, scope.pointId, true);
    await this.db.execute(sql`
      INSERT INTO execution_plan_approvals (plan_id, version, point_id, approved_by, approved_at)
      VALUES (${planId}, ${version}, ${scope.pointId}, ${scope.participantId}, ${date(now)})
      ON CONFLICT (plan_id, version, point_id) DO UPDATE SET approved_by = EXCLUDED.approved_by, approved_at = EXCLUDED.approved_at
    `);
    return { executionPlanId: planId, version, pointId: scope.pointId, status: "approved" };
  }

  async publish(scope: OperatorScope, planId: string, version: number, now: number): Promise<Record<string, unknown>> {
    const row = requirePlan(await one(this.db, sql`SELECT * FROM execution_plans WHERE id = ${planId} AND version = ${version}`));
    await assertScope(this.db, scope, sqlText(row.origin_point_id), true);
    const snapshot = parseSnapshot(row.snapshot);
    const tripId = sqlText(row.trip_id);
    if (row.status !== "draft" && row.status !== "approved") {
      if (!["offered", "assigned", "in-progress", "completed"].includes(sqlText(row.status))) {
        throw new LogisticsError(409, "plan-not-publishable", "Execution Plan is not publishable");
      }
      const existing = await one(this.db, sql`SELECT * FROM dispatch_offers WHERE trip_id = ${tripId} ORDER BY offered_at, id LIMIT 1`);
      return { executionPlanId: planId, version, tripId, offer: existing };
    }
    const requiredPoints = snapshot.plan.stops.filter((stop) => stop.kind === "sortation").map((stop) => stop.pointId);
    const approvals = await rows(this.db, sql`
      SELECT point_id FROM execution_plan_approvals WHERE plan_id = ${planId} AND version = ${version}
    `);
    if (requiredPoints.some((pointId) => !approvals.some((approval) => sqlText(approval.point_id) === pointId))) {
      throw new LogisticsError(409, "destination-approval-required", "Every exchange Sortation Point must approve before publication");
    }
    const firstPalletId = snapshot.plan.palletIds[0]!;
    const firstLoadId = sqlText(requirePlan(await one(this.db, sql`SELECT id FROM second_mile_loads WHERE pallet_id = ${firstPalletId}`)).id);
    const selectedLoadRows = await rows(this.db, sql`SELECT id, pallet_id FROM second_mile_loads WHERE pallet_id = ANY(${textArray(snapshot.plan.palletIds)}::text[])`);
    const selectedLoadIds = selectedLoadRows.map((row) => sqlText(row.id));
    const loadIdByPallet = new Map(selectedLoadRows.map((row) => [sqlText(row.pallet_id), sqlText(row.id)]));
    const planIdForTrip = sqlText((await one(this.db, sql`
      SELECT pg.plan_id FROM second_mile_load_carts lc JOIN fulfillment_carts c ON c.cart_id = lc.cart_id
      JOIN fulfillment_plan_groups pg ON pg.delivery_group_id = c.delivery_group_id
      WHERE lc.load_id = ${firstLoadId} ORDER BY pg.plan_id LIMIT 1
    `))?.plan_id);
    const route = snapshot.route;
    await this.db.transaction(async (tx) => {
      const blocking = await rows(tx, sql`
        SELECT trip.id FROM fulfillment_trips trip
        LEFT JOIN fulfillment_trip_pallets membership ON membership.trip_id = trip.id
        WHERE trip.status IN ('assigned', 'in-progress') AND (
          trip.second_mile_load_id = ANY(${textArray(selectedLoadIds)}::text[]) OR
          membership.load_id = ANY(${textArray(selectedLoadIds)}::text[])
        ) FOR UPDATE OF trip
      `);
      if (blocking.length > 0) throw new LogisticsError(409, "pallet-already-assigned", "A Pallet acquired assigned work before publication");
      await tx.execute(sql`
        UPDATE dispatch_offers SET status = 'withdrawn'
        WHERE status = 'open' AND trip_id IN (
          SELECT trip.id FROM fulfillment_trips trip
          LEFT JOIN fulfillment_trip_pallets membership ON membership.trip_id = trip.id
          WHERE trip.status IN ('proposed', 'dispatching') AND (
            trip.second_mile_load_id = ANY(${textArray(snapshot.plan.palletIds)}::text[]) OR
            membership.load_id = ANY(${textArray(snapshot.plan.palletIds)}::text[])
          )
        )
      `);
      await tx.execute(sql`
        UPDATE fulfillment_trips SET status = 'cancelled'
        WHERE status IN ('proposed', 'dispatching') AND (
          second_mile_load_id = ANY(${textArray(selectedLoadIds)}::text[]) OR
          id IN (SELECT trip_id FROM fulfillment_trip_pallets WHERE load_id = ANY(${textArray(selectedLoadIds)}::text[]))
        )
      `);
      await tx.execute(sql`
        UPDATE second_mile_loads SET sortation_point_id = ${route.originPointId},
          consolidation_point_id = ${route.destinationPointId ?? null}, status = 'sealed', received_at = NULL
        WHERE id = ANY(${textArray(selectedLoadIds)}::text[]) AND status = 'received'
      `);
      await tx.execute(sql`
        INSERT INTO fulfillment_trips (
          id, plan_id, leg, route_id, route_version, proposed_geometry, proposed_distance_meters, proposed_duration_ms,
          second_mile_load_id, execution_plan_id, execution_plan_version, offer_trigger, preferred_runner_id,
          fixed_runner_payable_kobo, payable_snapshot, status, created_at
        ) VALUES (
          ${tripId}, ${planIdForTrip}, 'second-mile', ${route.id}, ${route.version}, ${JSON.stringify(route.geometry)}::jsonb,
          ${route.distanceMeters}, ${route.durationMs}, ${firstLoadId}, ${planId}, ${version}, 'manual', ${snapshot.runnerId},
          ${snapshot.runnerPayableKobo}, ${JSON.stringify(snapshot.payableSnapshot)}::jsonb, 'proposed', ${date(now)}
        )
      `);
      for (const [index, palletId] of snapshot.plan.palletIds.entries()) {
        await tx.execute(sql`INSERT INTO fulfillment_trip_pallets (trip_id, load_id, sequence) VALUES (${tripId}, ${loadIdByPallet.get(palletId)!}, ${index + 1})`);
      }
      for (const stop of route.stops) {
        await tx.execute(sql`
          INSERT INTO fulfillment_trip_stops (
            id, trip_id, sequence, kind, point_id, delivery_group_id, latitude, longitude, instructions, manifest
          ) VALUES (
            ${stop.id}, ${tripId}, ${stop.sequence}, ${stop.kind}, ${stop.pointId ?? null}, null,
            ${stop.location.latitude}, ${stop.location.longitude}, ${stop.instructions ?? null},
            ${stop.manifest ? JSON.stringify(stop.manifest) : null}::jsonb
          )
        `);
      }
      await tx.execute(sql`UPDATE execution_plans SET status = 'offered' WHERE id = ${planId} AND version = ${version}`);
      await outbox(tx, {
        id: `outbox:execution-published:${planId}:${version}`,
        aggregateId: planId,
        eventType: "logistics.execution-plan.published",
        payload: { executionPlanId: planId, version, tripId, runnerId: snapshot.runnerId, runnerPayableKobo: snapshot.runnerPayableKobo },
        now,
      });
    });
    const offer = await new PostgresLogisticsRepository(this.db).createDispatchOffer(scope, scope.pointId, {
      offerId: `dispatch-offer:${tripId}:${snapshot.runnerId}`,
      tripId,
      runnerId: snapshot.runnerId,
    }, now);
    if (snapshot.cancellationAmountKobo > 0) {
      const offerRow = requirePlan(await one(this.db, sql`SELECT route_snapshot FROM dispatch_offers WHERE id = ${sqlText(offer.offerId)}`));
      const routeOffer = parseSnapshotValue(offerRow.route_snapshot) as Record<string, unknown>;
      const earningSnapshot = routeOffer.earningSnapshot as Record<string, unknown>;
      routeOffer.earningSnapshot = { ...earningSnapshot, cancellationAmountKobo: snapshot.cancellationAmountKobo };
      await this.db.execute(sql`UPDATE dispatch_offers SET route_snapshot = ${JSON.stringify(routeOffer)}::jsonb WHERE id = ${sqlText(offer.offerId)}`);
    }
    return { executionPlanId: planId, version, tripId, offer };
  }

  async cancel(scope: OperatorScope, planId: string, version: number, now: number): Promise<Record<string, unknown>> {
    const row = requirePlan(await one(this.db, sql`SELECT * FROM execution_plans WHERE id = ${planId} AND version = ${version}`));
    await assertScope(this.db, scope, sqlText(row.origin_point_id), true);
    const snapshot = parseSnapshot(row.snapshot);
    const tripId = sqlText(row.trip_id);
    return this.db.transaction(async (tx) => {
      const trip = await one(tx, sql`SELECT * FROM fulfillment_trips WHERE id = ${tripId} FOR UPDATE`);
      if (trip?.started_at !== null) throw new LogisticsError(409, "trip-already-started", "Only an unstarted trip can be cancelled");
      await tx.execute(sql`UPDATE dispatch_offers SET status = 'withdrawn' WHERE trip_id = ${tripId} AND status = 'open'`);
      await tx.execute(sql`UPDATE fulfillment_trips SET status = 'cancelled' WHERE id = ${tripId} AND started_at IS NULL`);
      await tx.execute(sql`UPDATE execution_plans SET status = 'cancelled' WHERE id = ${planId} AND version = ${version}`);
      const cancellationAmountKobo = snapshot.cancellationAmountKobo ?? 0;
      await outbox(tx, {
        id: `outbox:execution-cancelled:${planId}:${version}`,
        aggregateId: planId,
        eventType: "logistics.execution-plan.cancelled",
        payload: { executionPlanId: planId, version, tripId, runnerId: snapshot.runnerId, cancellationAmountKobo },
        now,
      });
      let cancellationSettlementId: string | null = null;
      if (cancellationAmountKobo > 0) {
        const assignment = requirePlan(await one(tx, sql`SELECT id FROM dispatch_assignments WHERE trip_id = ${tripId}`));
        const settlement = await settleCancelledRunnerAssignment(new DrizzleFulfillmentPayoutStore(tx), {
          assignmentId: sqlText(assignment.id), cancellationAmountKobo, cancelledAt: now,
        });
        cancellationSettlementId = settlement.record.id;
      }
      return { executionPlanId: planId, version, tripId, status: "cancelled", cancellationAmountKobo, cancellationSettlementId };
    });
  }

  async changeHomeConsolidation(scope: OperatorScope, deliveryGroupId: string, nextPointId: string, now: number): Promise<Record<string, unknown>> {
    await assertScope(this.db, scope, scope.pointId, true);
    const initial = await one(this.db, sql`
      SELECT * FROM delivery_groups WHERE id = ${deliveryGroupId} AND consolidation_point_id = ${scope.pointId}
    `);
    if (!initial) throw new LogisticsError(404, "not-found", "Delivery Group not found at the current Consolidation Point");
    if (sqlText(initial.mode) !== "home" || initial.locked_at !== null) {
      throw new LogisticsError(409, "home-replan-not-available", "Only an unlocked home-delivery Delivery Group can change Consolidation Point");
    }
    if (nextPointId === scope.pointId) throw new LogisticsError(409, "home-replan-unchanged", "Select a different Consolidation Point");
    const destination = parseSnapshotValue(initial.destination) as { location?: { latitude: number; longitude: number } };
    if (!destination.location) throw new LogisticsError(503, "home-destination-invalid", "The home destination has no routing coordinates");
    const carts = await rows(this.db, sql`
      SELECT cart_id, market_id FROM fulfillment_carts
      WHERE delivery_group_id = ${deliveryGroupId} AND payment_status = 'paid' AND preparation_status = 'ready-for-collection'
    `);
    const cartCount = sqlNumber((await one(this.db, sql`SELECT COUNT(*)::int AS count FROM fulfillment_carts WHERE delivery_group_id = ${deliveryGroupId}`))?.count);
    if (carts.length === 0 || carts.length !== cartCount) {
      throw new LogisticsError(409, "home-replan-not-ready", "Every Cart must be paid and received at the current Consolidation Point");
    }
    const candidate = requirePlan(await one(this.db, sql`
      SELECT point.*, COALESCE((SELECT jsonb_agg(market_id) FROM logistics_market_points WHERE point_id = point.id), '[]'::jsonb) AS market_ids
      FROM logistics_network_points point
      WHERE point.id = ${nextPointId} AND point.kind = 'consolidation' AND point.operational_state = 'active'
        AND point.verification = 'verified' AND (point.verification_due_at IS NULL OR point.verification_due_at > ${date(now)})
    `));
    const eligibleMarkets = new Set((Array.isArray(candidate.market_ids) ? candidate.market_ids : parseSnapshotValue(candidate.market_ids) as unknown[]).map(String));
    if (!carts.every((cart) => eligibleMarkets.has(sqlText(cart.market_id)))) {
      throw new LogisticsError(409, "home-replan-market-mismatch", "The new Consolidation Point must serve every Cart Market");
    }
    const home = { id: `home:${deliveryGroupId}`, location: destination.location };
    const origin = { id: nextPointId, location: { latitude: sqlNumber(candidate.latitude), longitude: sqlNumber(candidate.longitude) } };
    const proposed = await planProposedRunnerRoute({
      baseUrl: this.options.osrmBaseUrl,
      origin,
      stops: [home],
      cache: this.options.routeCache,
      now,
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
    });
    const charges = parseSnapshotValue(initial.charge_snapshot) as { cartQuotes?: Array<{ createdAt: number; snapshot: { cartPath: { totalEstimatedDurationMs: number }; standaloneLastMileRoute: { durationMs: number } | null } }> };
    const quotedArrivals = (charges.cartQuotes ?? []).map((quote) => quote.createdAt + quote.snapshot.cartPath.totalEstimatedDurationMs + (quote.snapshot.standaloneLastMileRoute?.durationMs ?? 0));
    const quotedLatestAt = quotedArrivals.length > 0 ? Math.max(...quotedArrivals) : null;
    const arrivalAt = now + proposed.durationMs;
    if (quotedLatestAt === null || !Number.isSafeInteger(quotedLatestAt)) {
      throw new LogisticsError(409, "quoted-arrival-unavailable", "The original quoted arrival range is unavailable");
    }
    if (arrivalAt > quotedLatestAt) {
      throw new LogisticsError(409, "home-replan-worse-arrival", "The new Consolidation Point would worsen the quoted arrival range");
    }
    const route: LogisticsRoute = {
      id: `derived:${nextPointId}:${home.id}`,
      version: 1,
      leg: "last-mile",
      originPointId: nextPointId,
      geometry: { type: "LineString", coordinates: proposed.geometry.map((point) => [point.longitude, point.latitude]) },
      distanceMeters: proposed.distanceMeters,
      durationMs: proposed.durationMs,
      stops: [
        { id: `stop:${nextPointId}`, sequence: 1, kind: "consolidation", pointId: nextPointId, location: origin.location },
        { id: home.id, sequence: 2, kind: "delivery", deliveryGroupId, location: home.location, instructions: undefined },
      ],
      active: true,
    };
    const planId = `execution:home-consolidation:${deliveryGroupId}`;
    return this.db.transaction(async (tx) => {
      const group = requirePlan(await one(tx, sql`SELECT * FROM delivery_groups WHERE id = ${deliveryGroupId} FOR UPDATE`));
      if (sqlText(group.consolidation_point_id) !== scope.pointId || sqlText(group.mode) !== "home" || group.locked_at !== null) {
        throw new LogisticsError(409, "home-replan-changed", "Delivery Group readiness or Consolidation Point changed; retry the replan");
      }
      const lastMile = await one(tx, sql`
        SELECT trip.id FROM fulfillment_trips trip
        JOIN fulfillment_plan_groups membership ON membership.plan_id = trip.plan_id
        WHERE membership.delivery_group_id = ${deliveryGroupId} AND trip.leg = 'last-mile' AND trip.status <> 'cancelled'
        LIMIT 1
      `);
      if (lastMile) throw new LogisticsError(409, "last-mile-already-planned", "Consolidation Point cannot change after Last-Mile planning");
      const version = sqlNumber((await one(tx, sql`SELECT COALESCE(MAX(version), 0)::int AS version FROM execution_plans WHERE id = ${planId}`))?.version) + 1;
      await tx.execute(sql`
        INSERT INTO execution_plans (
          id, version, origin_point_id, delivery_group_id, trip_id, status, reason, snapshot, created_by, created_at
        ) VALUES (
          ${planId}, ${version}, ${scope.pointId}, ${deliveryGroupId}, null, 'approved', 'Home-delivery Consolidation replan',
          ${JSON.stringify({ command: { deliveryGroupId, previousPointId: scope.pointId, nextPointId }, route, arrivalAt, quotedLatestAt })}::jsonb,
          ${scope.participantId}, ${date(now)}
        )
      `);
      await tx.execute(sql`
        INSERT INTO execution_plan_approvals (plan_id, version, point_id, approved_by, approved_at)
        VALUES (${planId}, ${version}, ${scope.pointId}, ${scope.participantId}, ${date(now)})
      `);
      await tx.execute(sql`
        UPDATE delivery_groups SET consolidation_point_id = ${nextPointId}, buyer_status = 'being-prepared', updated_at = ${date(now)}
        WHERE id = ${deliveryGroupId}
      `);
      await tx.execute(sql`
        UPDATE fulfillment_carts SET preparation_status = 'being-prepared', ready_at = NULL, updated_at = ${date(now)}
        WHERE delivery_group_id = ${deliveryGroupId}
      `);
      await outbox(tx, {
        id: `outbox:home-consolidation:${deliveryGroupId}:${version}`,
        aggregateId: deliveryGroupId,
        eventType: "logistics.execution-plan.home-consolidation-changed",
        payload: { deliveryGroupId, previousPointId: scope.pointId, nextPointId, executionPlanId: planId, version, arrivalAt, chargeChanged: false },
        now,
      });
      return { deliveryGroupId, previousPointId: scope.pointId, consolidationPointId: nextPointId, executionPlanId: planId, version, arrivalAt, chargeChanged: false, transferRequired: true };
    });
  }

  async setAutomation(scope: OperatorScope, pointId: string, paused: boolean, now: number): Promise<Record<string, unknown>> {
    await assertScope(this.db, scope, pointId, true);
    await this.db.execute(sql`
      UPDATE logistics_network_points SET automation_paused_at = ${paused ? date(now) : null} WHERE id = ${pointId}
    `);
    return { pointId, automationPaused: paused, changedAt: now };
  }

  async list(scope: OperatorScope, pointId: string): Promise<Record<string, unknown>> {
    await assertScope(this.db, scope, pointId, false);
    const plans = await rows(this.db, sql`
      SELECT * FROM execution_plans WHERE origin_point_id = ${pointId} OR snapshot->'plan'->'stops' @> ${JSON.stringify([{ pointId }])}::jsonb
      ORDER BY created_at DESC, id, version DESC
    `);
    return {
      items: plans.map((plan) => ({
        id: sqlText(plan.id),
        version: sqlNumber(plan.version),
        originPointId: sqlText(plan.origin_point_id),
        tripId: plan.trip_id === null ? null : sqlText(plan.trip_id),
        deliveryGroupId: plan.delivery_group_id === null ? null : sqlText(plan.delivery_group_id),
        status: sqlText(plan.status),
        reason: sqlText(plan.reason),
        createdAt: new Date(String(plan.created_at)).getTime(),
        ...parseSnapshot(plan.snapshot),
      })),
    };
  }
}

function requirePlan(row: SqlRow | null): SqlRow {
  if (!row) throw new LogisticsError(404, "not-found", "Execution Plan not found");
  return row;
}

function parseSnapshotValue(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function parseSnapshot(value: unknown): {
  plan: ExecutionPlan;
  route: LogisticsRoute;
  payableSnapshot: Record<string, unknown>;
  runnerPayableKobo: number;
  runnerId: string;
  cancellationAmountKobo: number;
  command?: unknown;
} {
  const snapshot = typeof value === "string" ? JSON.parse(value) : value;
  return snapshot as ReturnType<typeof parseSnapshot>;
}

import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Env } from "../config/env.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { operatorProxyAuth, operatorProxyIdentity } from "./operator-auth.js";
import { createLogisticsDatabase } from "./db.js";
import { PostgresLogisticsRouteCache } from "./postgres-route-cache.js";

const IdSchema = z.string().trim().min(1).max(200);
type MusterExecutionContext = Context<{ Bindings: Env }>;

export function musterExecutionOperatorRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", operatorProxyAuth());
  app.onError((error, c) => {
    if (error instanceof LogisticsError) return errorResponse(error.status, error.code, error.message);
    if (error instanceof z.ZodError) return errorResponse(400, "invalid-request", "Request failed validation", { issues: error.issues });
    return errorResponse(503, "execution-planning-unavailable", error instanceof Error ? error.message : String(error));
  });
  const createService = (c: MusterExecutionContext) => {
    const resources = createLogisticsDatabase(c.env);
    return {
      resources,
      service: new MusterExecutionService(resources.db, {
        osrmBaseUrl: c.env.OSRM_BASE_URL ?? "",
        routeCache: new PostgresLogisticsRouteCache(resources.db),
      }),
    };
  };
  const scope = async (c: MusterExecutionContext, pointId: string, db: LogisticsDatabase) => {
    const identity = operatorProxyIdentity(c);
    if (identity.pointId !== pointId) throw new LogisticsError(403, "proxy-scope-mismatch", "Authenticated Point must match the request");
    return new PostgresLogisticsRepository(db).resolveOperatorScope(identity.userId, identity.organizationId, pointId);
  };
  app.get("/points/:pointId/execution-plans", async (c) => {
    const { resources, service } = createService(c);
    try {
      const pointId = IdSchema.parse(c.req.param("pointId"));
      return jsonResponse(await service.list(await scope(c, pointId, resources.db), pointId));
    } finally { await resources.client.end().catch(() => undefined); }
  });
  app.post("/points/:pointId/execution-plans", async (c) => {
    const { resources, service } = createService(c);
    try {
      const pointId = IdSchema.parse(c.req.param("pointId"));
      const input = ExecutionPlanCreateInputSchema.parse(await c.req.json().catch(() => null));
      if (input.originPointId !== pointId) throw new LogisticsError(403, "origin-scope-mismatch", "Execution Plan origin must match the current Point");
      const { supersedesPlanId, cancellationAmountKobo, ...planInput } = input;
      return jsonResponse(await service.create(await scope(c, pointId, resources.db), {
        ...planInput,
        id: input.id ?? `execution:${c.req.header("idempotency-key") ?? crypto.randomUUID()}`,
        ...(supersedesPlanId ? { supersedesPlanId } : {}),
        ...(cancellationAmountKobo ? { cancellationAmountKobo } : {}),
      }, Date.now()), 201);
    } finally { await resources.client.end().catch(() => undefined); }
  });
  for (const action of ["approve", "publish", "cancel"] as const) {
    app.post(`/points/:pointId/execution-plans/:planId/${action}`, async (c) => {
      const { resources, service } = createService(c);
      try {
        const pointId = IdSchema.parse(c.req.param("pointId"));
        const planId = IdSchema.parse(c.req.param("planId"));
        const input = ExecutionPlanVersionMutationSchema.parse(await c.req.json().catch(() => null));
        const currentScope = await scope(c, pointId, resources.db);
        if (action === "approve") return jsonResponse(await service.approve(currentScope, planId, input.version, Date.now()));
        if (action === "publish") return jsonResponse(await service.publish(currentScope, planId, input.version, Date.now()));
        return jsonResponse(await service.cancel(currentScope, planId, input.version, Date.now()));
      } finally { await resources.client.end().catch(() => undefined); }
    });
  }
  app.post("/points/:pointId/delivery-groups/:deliveryGroupId/consolidation", async (c) => {
    const { resources, service } = createService(c);
    try {
      const pointId = IdSchema.parse(c.req.param("pointId"));
      const deliveryGroupId = IdSchema.parse(c.req.param("deliveryGroupId"));
      const input = HomeConsolidationMutationSchema.parse(await c.req.json().catch(() => null));
      return jsonResponse(await service.changeHomeConsolidation(await scope(c, pointId, resources.db), deliveryGroupId, input.nextPointId, Date.now()));
    } finally { await resources.client.end().catch(() => undefined); }
  });
  app.post("/points/:pointId/automation", async (c) => {
    const { resources, service } = createService(c);
    try {
      const pointId = IdSchema.parse(c.req.param("pointId"));
      const input = ExecutionAutomationInputSchema.parse(await c.req.json().catch(() => null));
      return jsonResponse(await service.setAutomation(await scope(c, pointId, resources.db), pointId, input.paused, Date.now()));
    } finally { await resources.client.end().catch(() => undefined); }
  });
  return app;
}
