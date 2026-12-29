import { sql } from "drizzle-orm";
import { estimateSecondMile, planReadyPalletTrip, type ExecutionPallet, type GeoFence, type RunnerVehicleCapacity } from "@market-runs/domain";
import type { LogisticsRoute, RunnerContract } from "@market-runs/proto";
import type { LogisticsDatabase } from "./db.js";
import { planProposedRunnerRoute, type LogisticsRouteCache, type LogisticsWaypoint } from "./route-planner.js";
import type { RunnerPresenceReader } from "./runner-presence.js";
import { postgresRunnerPresenceReader, runnerPresenceAvailable } from "./runner-presence.js";
import { readSqlRows, sqlNumber, sqlText, type SqlRow } from "./sql-readers.js";

type Transaction = Parameters<Parameters<LogisticsDatabase["transaction"]>[0]>[0];
type Executor = LogisticsDatabase | Transaction;
type CandidateRow = SqlRow & {
  id: string;
  pallet_id: string;
  market_id: string;
  sortation_point_id: string;
  consolidation_point_id: string;
  offer_trigger: string;
  declared_bag_count: number;
  actual_weight_kg: number;
  actual_volume_cm3: number;
  reference_weight_kg: number;
  cart_ids: string[];
  plan_id: string;
  trip_id: string | null;
  origin_latitude: number;
  origin_longitude: number;
  destination_latitude: number;
  destination_longitude: number;
};

const date = (value: number): string => new Date(value).toISOString();
const textArray = (values: readonly string[]): string => `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;

async function one(executor: Executor, query: ReturnType<typeof sql>): Promise<SqlRow | null> {
  return (await readSqlRows(executor, query))[0] ?? null;
}

function candidate(row: CandidateRow): ExecutionPallet & { ready: boolean; detourMs: number } {
  return {
    id: sqlText(row.pallet_id),
    marketId: sqlText(row.market_id),
    originPointId: sqlText(row.sortation_point_id),
    destinationPointId: sqlText(row.consolidation_point_id),
    cartIds: Array.isArray(row.cart_ids) ? row.cart_ids.map(String) : [],
    bagCount: sqlNumber(row.declared_bag_count),
    weightKg: sqlNumber(row.actual_weight_kg),
    volumeCm3: sqlNumber(row.actual_volume_cm3),
    ready: true,
    detourMs: 0,
  };
}

function waypoint(row: CandidateRow, origin: boolean): LogisticsWaypoint {
  return origin
    ? { id: sqlText(row.sortation_point_id), location: { latitude: sqlNumber(row.origin_latitude), longitude: sqlNumber(row.origin_longitude) } }
    : { id: sqlText(row.consolidation_point_id), location: { latitude: sqlNumber(row.destination_latitude), longitude: sqlNumber(row.destination_longitude) } };
}

async function eligibleLoads(executor: Executor, now: number): Promise<CandidateRow[]> {
  return await readSqlRows(executor, sql`
    SELECT l.*, COALESCE(t.id, null) AS trip_id, COALESCE(t.plan_id, pg.plan_id) AS plan_id,
      origin.latitude AS origin_latitude, origin.longitude AS origin_longitude,
      destination.latitude AS destination_latitude, destination.longitude AS destination_longitude,
      COALESCE(cart_values.cart_ids, '[]'::jsonb) AS cart_ids,
      COALESCE(cart_values.reference_weight_kg, 0)::float AS reference_weight_kg
    FROM second_mile_loads l
    JOIN logistics_network_points origin ON origin.id = l.sortation_point_id
      AND origin.operational_state = 'active' AND origin.automation_paused_at IS NULL
    JOIN logistics_network_points destination ON destination.id = l.consolidation_point_id AND destination.operational_state = 'active'
    LEFT JOIN fulfillment_trips t ON t.second_mile_load_id = l.id
    LEFT JOIN LATERAL (
      SELECT pg.plan_id FROM second_mile_load_carts lc
      JOIN fulfillment_carts c ON c.cart_id = lc.cart_id
      JOIN fulfillment_plan_groups pg ON pg.delivery_group_id = c.delivery_group_id
      WHERE lc.load_id = l.id ORDER BY pg.plan_id LIMIT 1
    ) pg ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(lc.cart_id ORDER BY lc.sequence) AS cart_ids,
        SUM(p.reference_weight_kg * p.bag_count) AS reference_weight_kg
      FROM second_mile_load_carts lc
      JOIN fulfillment_product_packaging p ON p.cart_id = lc.cart_id
      WHERE lc.load_id = l.id
    ) cart_values ON true
    WHERE l.status = 'sealed' AND l.ready_at IS NOT NULL
      AND (t.id IS NULL OR t.status = 'proposed')
      AND NOT EXISTS (SELECT 1 FROM dispatch_offers offer WHERE offer.trip_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM dispatch_assignments assignment WHERE assignment.trip_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM fulfillment_trip_pallets membership WHERE membership.load_id = l.id)
    ORDER BY l.market_id, l.sortation_point_id, l.id
  `) as CandidateRow[];
}

export async function runnerVehicles(executor: Executor, now: number, presence?: RunnerPresenceReader, marketIds: string[] = []): Promise<RunnerVehicleCapacity[]> {
  const rows = await readSqlRows(executor, sql`
    SELECT c.runner_id, c.weight_capacity_kg, c.volume_capacity_cm3, policy.market_id
    FROM runner_contracts c
    JOIN dispatch_policies policy ON policy.leg = 'second-mile' AND policy.active = true
      AND (c.channel = 'internal' OR c.channel = 'gig' AND policy.gig_enabled = true)
    WHERE c.leg = 'second-mile' AND c.active = true AND c.effective_from <= ${date(now)}
      AND (c.effective_to IS NULL OR c.effective_to > ${date(now)})
      AND c.weight_capacity_kg > 0 AND c.volume_capacity_cm3 > 0
      ${marketIds.length ? sql`AND policy.market_id = ANY(${textArray(marketIds)}::text[])` : sql``}
      AND EXISTS (
        SELECT 1 FROM participant_profiles profile
        WHERE profile.participant_id = c.runner_id AND profile.role = 'runner' AND profile.kyc_status = 'verified'
      )
      AND EXISTS (
        SELECT 1 FROM participant_capabilities capability
        WHERE capability.participant_id = c.runner_id AND capability.capability = 'runner'
          AND capability.admission = 'admitted' AND capability.suspended_at IS NULL AND capability.runner_kind = c.channel
      )
      AND (
        c.channel = 'gig' OR EXISTS (
          SELECT 1 FROM internal_runner_applications application
          WHERE application.participant_id = c.runner_id AND application.market_id = policy.market_id AND application.status = 'approved'
        ) AND EXISTS (
          SELECT 1 FROM runner_pool_memberships membership
          JOIN runner_pools pool ON pool.id = membership.pool_id AND pool.active = true
          WHERE membership.runner_id = c.runner_id AND membership.market_id = policy.market_id AND membership.active = true
        )
      )
    ORDER BY c.runner_id, policy.market_id
  `);
  const byRunner = new Map<string, RunnerVehicleCapacity>();
  for (const row of rows) {
    const runnerId = sqlText(row.runner_id);
    const existing = byRunner.get(runnerId);
    byRunner.set(runnerId, {
      runnerId,
      marketIds: [...new Set([...(existing?.marketIds ?? []), sqlText(row.market_id)])],
      weightCapacityKg: Math.max(existing?.weightCapacityKg ?? 0, sqlNumber(row.weight_capacity_kg)),
      volumeCapacityCm3: Math.max(existing?.volumeCapacityCm3 ?? 0, sqlNumber(row.volume_capacity_cm3)),
    });
  }
  const available = await Promise.all([...byRunner.values()].map(async (vehicle) => {
    const checks = await Promise.all(vehicle.marketIds.map(async (marketId) => {
      const row = await one(executor, sql`SELECT config FROM markets WHERE id = ${marketId}`);
      const config = row?.config as { geo?: GeoFence } | undefined;
      return runnerPresenceAvailable(presence ?? postgresRunnerPresenceReader(executor), marketId, vehicle.runnerId, now, config?.geo);
    }));
    return checks.every(Boolean);
  }));
  return [...byRunner.values()].filter((_vehicle, index) => available[index]);
}

export async function activeContracts(
  executor: Executor,
  now: number,
  marketIds: string[],
  vehicles: RunnerVehicleCapacity[],
): Promise<Array<Extract<RunnerContract, { leg: "second-mile" }>>> {
  const eligible = new Set(vehicles.filter((vehicle) => marketIds.every((marketId) => vehicle.marketIds.includes(marketId))).map((vehicle) => vehicle.runnerId));
  if (eligible.size === 0) return [];
  const rows = await readSqlRows(executor, sql`
    SELECT * FROM runner_contracts
    WHERE leg = 'second-mile' AND active = true AND effective_from <= ${date(now)}
      AND (effective_to IS NULL OR effective_to > ${date(now)})
    ORDER BY id
  `);
  return rows.filter((row) => eligible.has(sqlText(row.runner_id))).map((row) => ({
    id: sqlText(row.id),
    version: sqlNumber(row.version ?? 1),
    runnerId: sqlText(row.runner_id),
    channel: sqlText(row.channel) as "internal" | "gig",
    active: true,
    leg: "second-mile",
    rate: {
      amountKobo: sqlNumber(row.rate_amount_kobo),
      weightAmount: sqlNumber(row.rate_weight_amount),
      weightUnitKg: sqlNumber(row.rate_weight_unit_kg),
      distanceKm: sqlNumber(row.rate_distance_km),
    },
    weightCapacityKg: sqlNumber(row.weight_capacity_kg),
    volumeCapacityCm3: sqlNumber(row.volume_capacity_cm3),
  }));
}

async function appendTriage(executor: Executor, palletId: string, reason: string, now: number): Promise<void> {
  await executor.execute(sql`
    INSERT INTO fulfillment_outbox (id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at, created_at)
    VALUES (
      ${`outbox:sitewide-execution:${palletId}:${reason}`}, 'second-mile-load', ${palletId}, 'logistics.second-mile-planning.triage',
      ${`logistics.second-mile-planning.triage:${palletId}:${reason}`},
      ${JSON.stringify({ palletId, reason, createdAt: now })}::jsonb, 'pending', ${date(now)}, ${date(now)}
    ) ON CONFLICT (dedupe_key) DO NOTHING
  `);
}

export async function assertUnrestricted(executor: Executor, originPointId: string, stopPointIds: string[], now: number): Promise<void> {
  let origin = originPointId;
  for (const destination of stopPointIds) {
    const restriction = await one(executor, sql`
      SELECT id FROM logistics_route_restrictions
      WHERE active = true AND origin_point_id = ${origin} AND destination_point_id = ${destination}
        AND effective_from <= ${date(now)} AND (effective_to IS NULL OR effective_to > ${date(now)})
    `);
    if (restriction) throw new Error(`Route ${origin} to ${destination} is restricted`);
    origin = destination;
  }
}

async function releaseMarketClosedPallets(db: LogisticsDatabase, now: number): Promise<void> {
  await db.execute(sql`
    UPDATE second_mile_loads load SET market_id = (
      SELECT cart.market_id FROM second_mile_load_carts membership
      JOIN fulfillment_carts cart ON cart.cart_id = membership.cart_id
      WHERE membership.load_id = load.id ORDER BY cart.market_id LIMIT 1
    ) WHERE load.market_id IS NULL
  `);
  await db.execute(sql`
    UPDATE second_mile_loads load SET ready_at = ${date(now)}, offer_trigger = 'market-close'
    WHERE load.status = 'sealed' AND load.ready_at IS NULL AND EXISTS (
      SELECT 1 FROM markets market WHERE market.id = load.market_id AND market.active = true AND (
        CASE jsonb_typeof(market.config->'closeAt')
          WHEN 'number' THEN to_timestamp((market.config->>'closeAt')::double precision / 1000)
          ELSE (market.config->>'closeAt')::timestamptz
        END
      ) <= ${date(now)}
    )
  `);
}

export async function planSitewideSecondMileTrips(input: {
  db: LogisticsDatabase;
  now: number;
  osrmBaseUrl: string;
  routeCache: LogisticsRouteCache;
  fetchImpl?: typeof fetch;
  presence?: RunnerPresenceReader;
}): Promise<string[]> {
  await releaseMarketClosedPallets(input.db, input.now);
  const rows = await eligibleLoads(input.db, input.now);
  if (rows.length === 0) return [];
  const vehicles = await runnerVehicles(input.db, input.now, input.presence);
  const remaining = new Map(rows.map((row) => [sqlText(row.pallet_id), row]));
  const created: string[] = [];
  while (remaining.size > 0) {
    const anchor = remaining.keys().next().value!;
    const anchorRow = remaining.get(anchor)!;
    const origin = waypoint(anchorRow, true);
    const sameOrigin = [...remaining.values()].filter((row) => sqlText(row.sortation_point_id) === origin.id);
    const candidates: Array<ExecutionPallet & { ready: boolean; detourMs: number }> = [];
    for (const row of sameOrigin) {
      let detourMs = 0;
      if (sqlText(row.pallet_id) !== anchor) {
        try {
          const detour = await planProposedRunnerRoute({
            baseUrl: input.osrmBaseUrl,
            origin: waypoint(anchorRow, false),
            stops: [waypoint(row, false)],
            cache: input.routeCache,
            now: input.now,
            ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
          });
          detourMs = detour.durationMs;
        } catch {
          continue;
        }
      }
      candidates.push({ ...candidate(row), detourMs });
    }
    let plan: ReturnType<typeof planReadyPalletTrip>;
    try {
      plan = planReadyPalletTrip({
        id: `execution:${anchor}`,
        version: 1,
        originPointId: origin.id,
        anchorPalletId: anchor,
        pallets: candidates,
        vehicles,
      });
    } catch (error) {
      await appendTriage(input.db, anchor, error instanceof Error ? error.message : String(error), input.now);
      remaining.delete(anchor);
      continue;
    }
    const selectedRows = plan.palletIds.map((id) => remaining.get(id)!);
    const destinationByPallet = new Map(selectedRows.map((row) => [sqlText(row.pallet_id), waypoint(row, false)]));
    const stops = plan.stops.map((stop) => ({
      id: stop.pointId,
      pointId: stop.pointId,
      location: destinationByPallet.get(stop.unloadPalletIds[0]!)!.location,
    }));
    try {
      await assertUnrestricted(input.db, origin.id, stops.map((stop) => stop.pointId), input.now);
      const proposed = await planProposedRunnerRoute({
        baseUrl: input.osrmBaseUrl,
        origin,
        stops,
        cache: input.routeCache,
        now: input.now,
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      });
      const referenceWeightKg = selectedRows.reduce((sum, row) => sum + sqlNumber(row.reference_weight_kg), 0);
      const contracts = await activeContracts(input.db, input.now, [...new Set(selectedRows.map((row) => sqlText(row.market_id)))], vehicles);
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
      const trigger = selectedRows.some((row) => sqlText(row.offer_trigger) === "market-close") ? "market-close" : "pallet-ready";
      const tripId = `trip:second-mile:${anchor}`;
      const manifests = new Map(plan.stops.map((stop) => [stop.pointId, stop]));
      const route: LogisticsRoute = {
        id: plan.id,
        version: plan.version,
        leg: "second-mile",
        originPointId: origin.id,
        destinationPointId: plan.stops.at(-1)!.pointId,
        geometry: { type: "LineString", coordinates: proposed.geometry.map((point) => [point.longitude, point.latitude]) },
        distanceMeters: proposed.distanceMeters,
        durationMs: proposed.durationMs,
        stops: [
          { id: `stop:${plan.id}:1`, sequence: 1, kind: "sortation", pointId: origin.id, location: origin.location },
          ...proposed.orderedStopIds.map((pointId, index) => {
            const manifest = manifests.get(pointId)!;
            return {
              id: `stop:${plan.id}:${index + 2}`,
              sequence: index + 2,
              kind: "consolidation" as const,
              pointId,
              location: destinationByPallet.get(manifest.unloadPalletIds[0]!)!.location,
              manifest: {
                loadPalletIds: manifest.loadPalletIds,
                unloadPalletIds: manifest.unloadPalletIds,
                throughPalletIds: manifest.throughPalletIds,
              },
            };
          }),
        ],
        active: true,
      };
      await input.db.transaction(async (tx) => {
        const anchorTripId = anchorRow.trip_id ? sqlText(anchorRow.trip_id) : tripId;
        await tx.execute(sql`
          INSERT INTO execution_plans (id, version, origin_point_id, trip_id, status, reason, snapshot, created_by, created_at)
          VALUES (
            ${plan.id}, ${plan.version}, ${origin.id}, ${anchorTripId}, 'approved', ${trigger},
            ${JSON.stringify({ plan, route, payableSnapshot, runnerPayableKobo, runnerId: plan.runnerId, cancellationAmountKobo: 0 })}::jsonb, 'sitewide-planner', ${date(input.now)}
          )
        `);
        if (anchorRow.trip_id) {
          await tx.execute(sql`
            UPDATE fulfillment_trips SET route_id = ${plan.id}, route_version = ${plan.version}, proposed_geometry = ${JSON.stringify(route.geometry)}::jsonb,
              proposed_distance_meters = ${proposed.distanceMeters}, proposed_duration_ms = ${proposed.durationMs},
              execution_plan_id = ${plan.id}, execution_plan_version = ${plan.version}, offer_trigger = ${trigger},
              preferred_runner_id = ${plan.runnerId}, fixed_runner_payable_kobo = ${runnerPayableKobo},
              payable_snapshot = ${JSON.stringify(payableSnapshot)}::jsonb
            WHERE id = ${anchorTripId} AND status = 'proposed'
          `);
        } else {
          await tx.execute(sql`
            INSERT INTO fulfillment_trips (
              id, plan_id, leg, route_id, route_version, proposed_geometry, proposed_distance_meters, proposed_duration_ms,
              second_mile_load_id, execution_plan_id, execution_plan_version, offer_trigger, preferred_runner_id,
              fixed_runner_payable_kobo, payable_snapshot, status, created_at
            ) VALUES (
              ${anchorTripId}, ${sqlText(anchorRow.plan_id)}, 'second-mile', ${plan.id}, ${plan.version},
              ${JSON.stringify(route.geometry)}::jsonb, ${proposed.distanceMeters}, ${proposed.durationMs}, ${sqlText(anchorRow.id)},
              ${plan.id}, ${plan.version}, ${trigger}, ${plan.runnerId}, ${runnerPayableKobo},
              ${JSON.stringify(payableSnapshot)}::jsonb, 'proposed', ${date(input.now)}
            )
          `);
        }
        for (const row of selectedRows) {
          const existingTripId = row.trip_id ? sqlText(row.trip_id) : null;
          if (existingTripId && existingTripId !== anchorTripId) {
            await tx.execute(sql`UPDATE fulfillment_trips SET status = 'cancelled' WHERE id = ${existingTripId} AND status = 'proposed'`);
          }
          await tx.execute(sql`
            INSERT INTO fulfillment_trip_pallets (trip_id, load_id, sequence)
            VALUES (${anchorTripId}, ${sqlText(row.id)}, ${plan.palletIds.indexOf(sqlText(row.pallet_id)) + 1})
          `);
        }
        await tx.execute(sql`DELETE FROM fulfillment_trip_stops WHERE trip_id = ${anchorTripId}`);
        for (const [index, pointId] of [origin.id, ...proposed.orderedStopIds].entries()) {
          const isOrigin = index === 0;
          const stopPointId = isOrigin ? origin.id : pointId;
          const location = isOrigin ? origin.location : destinationByPallet.get(manifests.get(stopPointId)?.unloadPalletIds[0] ?? "")!.location;
          const manifest = manifests.get(stopPointId);
          await tx.execute(sql`
            INSERT INTO fulfillment_trip_stops (
              id, trip_id, sequence, kind, point_id, delivery_group_id, latitude, longitude, instructions, manifest
            ) VALUES (
              ${`stop:${anchorTripId}:${index + 1}`}, ${anchorTripId}, ${index + 1}, ${isOrigin ? "sortation" : "consolidation"},
              ${stopPointId}, null, ${location.latitude}, ${location.longitude}, null,
              ${manifest ? JSON.stringify({
                loadPalletIds: manifest.loadPalletIds,
                unloadPalletIds: manifest.unloadPalletIds,
                throughPalletIds: manifest.throughPalletIds,
              }) : null}::jsonb
            )
          `);
        }
        await tx.execute(sql`
          INSERT INTO fulfillment_outbox (id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at, created_at)
          VALUES (
            ${`outbox:execution-planned:${plan.id}`}, 'execution-plan', ${plan.id}, 'logistics.execution-plan.approved',
            ${`logistics.execution-plan.approved:${plan.id}:${plan.version}`},
            ${JSON.stringify({ executionPlanId: plan.id, tripId: anchorTripId, palletIds: plan.palletIds, runnerId: plan.runnerId, runnerPayableKobo, trigger })}::jsonb,
            'pending', ${date(input.now)}, ${date(input.now)}
          ) ON CONFLICT (dedupe_key) DO NOTHING
        `);
      });
      created.push(plan.id);
      for (const id of plan.palletIds) remaining.delete(id);
    } catch (error) {
      await appendTriage(input.db, anchor, error instanceof Error ? error.message : String(error), input.now);
      remaining.delete(anchor);
    }
  }
  return created;
}
