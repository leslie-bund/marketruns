import { sql } from "drizzle-orm";
import type { LogisticsRoute } from "@market-runs/proto";
import { palletReadiness } from "@market-runs/domain";
import type { GeoFence } from "@market-runs/domain";
import type { LogisticsDatabase } from "./db.js";
import type { CheckoutCartPathSnapshot } from "./checkout-repository.js";
import { LOGISTICS_ROUTE_CACHE_TTL_MS, proposedRouteCacheKey } from "./route-planner.js";
import { postgresRunnerPresenceReader, runnerPresenceAvailable, type RunnerPresenceReader } from "./runner-presence.js";
import { parseSqlJson, readSqlRows, sqlMillis, sqlNumber, sqlText, type SqlRow } from "./sql-readers.js";

type Transaction = Parameters<Parameters<LogisticsDatabase["transaction"]>[0]>[0];

type Candidate = {
  cartId: string;
  deliveryGroupId: string;
  planId: string;
  marketId: string;
  bagCount: number;
  actualWeightKg: number;
  actualVolumeCm3: number;
  nextLeg: CheckoutCartPathSnapshot["secondMileLegs"][number];
};

type RunnerCapacity = {
  runnerId: string;
  marketId: string;
  weightCapacityKg: number;
  volumeCapacityCm3: number;
};

type TripCapacity = {
  weightCapacityKg: number;
  volumeCapacityCm3: number;
};

const date = (value: number): string => new Date(value).toISOString();
const textArray = (values: readonly string[]): string => `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;

async function one(executor: Transaction, query: ReturnType<typeof sql>): Promise<SqlRow | null> {
  return (await readSqlRows(executor, query))[0] ?? null;
}

async function appendOutbox(tx: Transaction, input: {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
  now: number;
}) {
  await tx.execute(sql`
    INSERT INTO fulfillment_outbox (id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at, created_at)
    VALUES (${input.id}, ${input.aggregateType}, ${input.aggregateId}, ${input.eventType}, ${input.id},
      ${JSON.stringify(input.payload)}::jsonb, 'pending', ${date(input.now)}, ${date(input.now)})
    ON CONFLICT (dedupe_key) DO NOTHING
  `);
}

function nextLeg(path: CheckoutCartPathSnapshot, pointId: string): CheckoutCartPathSnapshot["secondMileLegs"][number] | null {
  return path.secondMileLegs.find((leg) => leg.originPointId === pointId && leg.destinationPointId !== pointId) ?? null;
}

async function candidates(tx: Transaction, pointId: string): Promise<Candidate[]> {
  const rows = await readSqlRows(tx, sql`
    SELECT c.cart_id, c.delivery_group_id, c.market_id, c.bag_count, pg.plan_id, cp.path_snapshot,
      measurement.actual_weight_kg, measurement.actual_volume_cm3
    FROM fulfillment_carts c
    JOIN fulfillment_cart_paths cp ON cp.cart_id = c.cart_id
    JOIN fulfillment_plan_groups pg ON pg.delivery_group_id = c.delivery_group_id
    JOIN sortation_cart_measurements measurement ON measurement.cart_id = c.cart_id AND measurement.point_id = ${pointId}
    LEFT JOIN LATERAL (
      SELECT load.status, load.consolidation_point_id
      FROM second_mile_load_carts membership
      JOIN second_mile_loads load ON load.id = membership.load_id
      WHERE membership.cart_id = c.cart_id
      ORDER BY membership.added_at DESC, load.created_at DESC LIMIT 1
    ) AS latest_load ON true
    WHERE c.payment_status = 'paid'
      AND (latest_load.status IS NULL OR (latest_load.status = 'received' AND latest_load.consolidation_point_id = ${pointId}))
      AND EXISTS (
        SELECT 1 FROM custody_event_subjects subject
        JOIN custody_events event ON event.id = subject.event_id
        JOIN custody_challenges challenge ON challenge.id = event.challenge_id
        WHERE subject.subject_type = 'cart' AND subject.subject_id = c.cart_id
          AND event.action = 'sortation-receipt' AND event.confirmation_state = 'confirmed'
          AND challenge.subjects->>'pointId' = ${pointId}
      )
    ORDER BY c.cart_id
    FOR UPDATE OF c
  `);
  return rows.flatMap((row): Candidate[] => {
    const path = parseSqlJson<CheckoutCartPathSnapshot>(row.path_snapshot as CheckoutCartPathSnapshot);
    const leg = nextLeg(path, pointId);
    if (!leg) return [];
    return [{
      cartId: sqlText(row.cart_id),
      deliveryGroupId: sqlText(row.delivery_group_id),
      planId: sqlText(row.plan_id),
      marketId: sqlText(row.market_id),
      bagCount: sqlNumber(row.bag_count),
      actualWeightKg: sqlNumber(row.actual_weight_kg),
      actualVolumeCm3: sqlNumber(row.actual_volume_cm3),
      nextLeg: leg,
    }];
  });
}

async function runnerCapacities(tx: Transaction, now: number, presence?: RunnerPresenceReader): Promise<RunnerCapacity[]> {
  const rows = await readSqlRows(tx, sql`
    SELECT contract.runner_id, contract.weight_capacity_kg, contract.volume_capacity_cm3, policy.market_id, market.config AS market_config
    FROM runner_contracts contract
    JOIN dispatch_policies policy ON policy.market_id IS NOT NULL AND policy.leg = 'second-mile' AND policy.active = true
      AND (contract.channel = 'internal' OR (contract.channel = 'gig' AND policy.gig_enabled = true))
    JOIN participant_capabilities capability ON capability.participant_id = contract.runner_id
      AND capability.capability = 'runner' AND capability.admission = 'admitted'
      AND capability.runner_kind = contract.channel AND capability.suspended_at IS NULL
    JOIN markets market ON market.id = policy.market_id AND market.active = true
    WHERE contract.leg = 'second-mile' AND contract.active = true
      AND contract.effective_from <= ${date(now)} AND (contract.effective_to IS NULL OR contract.effective_to > ${date(now)})
      AND contract.weight_capacity_kg IS NOT NULL AND contract.weight_capacity_kg > 0
      AND contract.volume_capacity_cm3 IS NOT NULL AND contract.volume_capacity_cm3 > 0
      AND (
        (contract.channel = 'internal' AND EXISTS (
          SELECT 1 FROM runner_pool_memberships membership
          JOIN runner_pools pool ON pool.id = membership.pool_id AND pool.market_id = policy.market_id
            AND pool.active = true AND pool.approved_by IS NOT NULL AND pool.approved_at IS NOT NULL
          JOIN rider_associations association ON association.id = pool.rider_association_id AND association.status = 'contracted'
          JOIN internal_runner_applications application ON application.participant_id = contract.runner_id
            AND application.rider_association_id = association.id AND application.market_id = policy.market_id AND application.status = 'approved'
          JOIN pool_settlement_accounts account ON account.pool_id = pool.id AND account.revoked_at IS NULL
          WHERE membership.runner_id = contract.runner_id AND membership.active = true AND membership.ended_at IS NULL
        ))
        OR (contract.channel = 'gig' AND EXISTS (
          SELECT 1 FROM payout_accounts account
          WHERE account.participant_id = contract.runner_id AND account.revoked_at IS NULL
        ))
      )
      AND NOT EXISTS (
        SELECT 1 FROM dispatch_assignments assignment
        JOIN fulfillment_trips trip ON trip.id = assignment.trip_id
        WHERE assignment.runner_id = contract.runner_id AND trip.leg = 'second-mile' AND trip.status IN ('assigned', 'in-progress')
      )
  `);
  const available = await Promise.all(rows.map(async (row) => {
    const config = parseSqlJson<Record<string, unknown>>(row.market_config as Record<string, unknown>);
    return runnerPresenceAvailable(presence, sqlText(row.market_id), sqlText(row.runner_id), now, config.geo as GeoFence | undefined);
  }));
  return rows.flatMap((row, index) => available[index] ? [{
    runnerId: sqlText(row.runner_id),
    marketId: sqlText(row.market_id),
    weightCapacityKg: sqlNumber(row.weight_capacity_kg),
    volumeCapacityCm3: sqlNumber(row.volume_capacity_cm3),
  }] : []);
}

function capacityFor(carts: Candidate[], contracts: RunnerCapacity[]): TripCapacity | null {
  const marketIds = new Set(carts.map((cart) => cart.marketId));
  const eligible = new Map<string, TripCapacity>();
  for (const contract of contracts) {
    if (!marketIds.has(contract.marketId)) continue;
    const markets = new Set(contracts.filter((entry) => entry.runnerId === contract.runnerId).map((entry) => entry.marketId));
    if ([...marketIds].every((marketId) => markets.has(marketId))) {
      const existing = eligible.get(contract.runnerId);
      eligible.set(contract.runnerId, {
        weightCapacityKg: Math.max(existing?.weightCapacityKg ?? 0, contract.weightCapacityKg),
        volumeCapacityCm3: Math.max(existing?.volumeCapacityCm3 ?? 0, contract.volumeCapacityCm3),
      });
    }
  }
  return [...eligible.values()].sort((left, right) =>
    left.weightCapacityKg - right.weightCapacityKg || left.volumeCapacityCm3 - right.volumeCapacityCm3
  )[0] ?? null;
}

async function reportUnavailable(tx: Transaction, carts: Candidate[], pointId: string, reason: string, now: number) {
  for (const cart of carts) {
    await appendOutbox(tx, {
      id: `outbox:second-mile-planning:${cart.cartId}:${pointId}:${reason}`,
      aggregateType: "fulfillment-cart",
      aggregateId: cart.cartId,
      eventType: "logistics.second-mile-planning.triage",
      payload: { cartId: cart.cartId, pointId, reason, routeId: cart.nextLeg.edgeId, routeVersion: cart.nextLeg.edgeVersion },
      now,
    });
  }
}

async function assertCurrentRoute(tx: Transaction, cart: Candidate, now: number): Promise<boolean> {
  const route = cart.nextLeg.route;
  const origin = route.stops.find((stop) => stop.pointId === route.originPointId);
  const destination = route.stops.find((stop) => stop.pointId === route.destinationPointId);
  if (!origin || !destination || route.stops.length !== 2) return false;
  const cacheKey = proposedRouteCacheKey(
    { id: route.originPointId, location: origin.location },
    [{ id: route.destinationPointId!, location: destination.location }],
  );
  const restricted = await one(tx, sql`
    SELECT id FROM logistics_route_restrictions
    WHERE active = true AND origin_point_id = ${route.originPointId} AND destination_point_id = ${route.destinationPointId}
      AND effective_from <= ${date(now)} AND (effective_to IS NULL OR effective_to > ${date(now)})
  `);
  if (restricted) return false;
  const current = await one(tx, sql`
    SELECT cache.expires_at, cache.calculated_at, cache.distance_meters, cache.duration_ms, cache.geometry
    FROM logistics_route_cache cache WHERE cache.cache_key = ${cacheKey}
  `);
  if (!current) return false;
  const calculatedAt = Date.parse(String(current.calculated_at));
  const expiresAt = Date.parse(String(current.expires_at));
  const geometry = parseSqlJson<Array<{ latitude: number; longitude: number }>>(current.geometry as Array<{ latitude: number; longitude: number }>);
  const cachedCoordinates = geometry.map((point) => [point.longitude, point.latitude]);
  return calculatedAt <= now && expiresAt > now && expiresAt - calculatedAt <= LOGISTICS_ROUTE_CACHE_TTL_MS &&
    sqlNumber(current.distance_meters) === route.distanceMeters && sqlNumber(current.duration_ms) === route.durationMs &&
    JSON.stringify(cachedCoordinates) === JSON.stringify(route.geometry.coordinates);
}

async function mergeIntoBuildingLoad(tx: Transaction, cart: Candidate, pointId: string, capacity: TripCapacity, now: number): Promise<string | null> {
  const candidates = await readSqlRows(tx, sql`
    SELECT load.id, load.weight_capacity_kg, load.volume_capacity_cm3, load.declared_bag_count,
      load.pallet_max_weight_kg, load.pallet_max_volume_cm3, load.pallet_max_cart_count, load.pallet_max_bag_count, trip.id AS trip_id,
      COALESCE((
        SELECT SUM(measurement.actual_weight_kg)
        FROM second_mile_load_carts membership
        JOIN sortation_cart_measurements measurement ON measurement.cart_id = membership.cart_id AND measurement.point_id = ${pointId}
        WHERE membership.load_id = load.id
      ), 0)::float AS actual_weight_kg,
      COALESCE((
        SELECT SUM(measurement.actual_volume_cm3)
        FROM second_mile_load_carts membership
        JOIN sortation_cart_measurements measurement ON measurement.cart_id = membership.cart_id AND measurement.point_id = ${pointId}
        WHERE membership.load_id = load.id
      ), 0)::float AS actual_volume_cm3
    FROM second_mile_loads load
    LEFT JOIN fulfillment_trips trip ON trip.second_mile_load_id = load.id AND trip.leg = 'second-mile'
    WHERE load.sortation_point_id = ${pointId}
      AND load.consolidation_point_id = ${cart.nextLeg.destinationPointId}
      AND load.status = 'building' AND load.ready_at IS NULL
      AND (trip.id IS NULL OR trip.status = 'proposed')
      AND (trip.id IS NULL OR trip.route_id = ${cart.nextLeg.edgeId} AND trip.route_version = ${cart.nextLeg.edgeVersion})
      AND NOT EXISTS (SELECT 1 FROM dispatch_offers offer WHERE offer.trip_id = trip.id)
    ORDER BY load.created_at, load.id
    FOR UPDATE OF load
  `);
  for (const load of candidates) {
    const currentWeight = sqlNumber(load.actual_weight_kg);
    const currentVolume = sqlNumber(load.actual_volume_cm3);
    const cartCount = sqlNumber((await one(tx, sql`SELECT COUNT(*)::int AS count FROM second_mile_load_carts WHERE load_id = ${load.id}`))?.count);
    const currentBags = sqlNumber(load.declared_bag_count);
    const palletOverflow = currentWeight + cart.actualWeightKg > sqlNumber(load.pallet_max_weight_kg) ||
      currentVolume + cart.actualVolumeCm3 > sqlNumber(load.pallet_max_volume_cm3) ||
      (load.pallet_max_cart_count !== null && cartCount + 1 > sqlNumber(load.pallet_max_cart_count)) ||
      (load.pallet_max_bag_count !== null && currentBags + cart.bagCount > sqlNumber(load.pallet_max_bag_count));
    if (palletOverflow) {
      await tx.execute(sql`UPDATE second_mile_loads SET ready_at = ${date(now)}, offer_trigger = 'pallet-ready' WHERE id = ${load.id} AND ready_at IS NULL`);
      continue;
    }
    const fitsVehicle = currentWeight + cart.actualWeightKg <= capacity.weightCapacityKg &&
      currentVolume + cart.actualVolumeCm3 <= capacity.volumeCapacityCm3;
    if (!fitsVehicle) continue;
    await tx.execute(sql`INSERT INTO second_mile_load_carts (load_id, cart_id, sequence, added_at) VALUES (${load.id}, ${cart.cartId}, ${cartCount + 1}, ${date(now)})`);
    await tx.execute(sql`UPDATE second_mile_loads SET declared_bag_count = declared_bag_count + ${cart.bagCount} WHERE id = ${load.id}`);
    return sqlText(load.id);
  }
  return null;
}

async function canonicalizePlans(tx: Transaction, carts: Candidate[]): Promise<string> {
  const canonicalPlanId = carts[0]!.planId;
  const moved = new Map<string, string>();
  for (const cart of carts) if (cart.planId !== canonicalPlanId) moved.set(cart.deliveryGroupId, cart.planId);
  for (const [deliveryGroupId, oldPlanId] of moved) {
    const next = await one(tx, sql`SELECT COALESCE(MAX(sequence), 0)::int + 1 AS sequence FROM fulfillment_plan_groups WHERE plan_id = ${canonicalPlanId}`);
    await tx.execute(sql`
      UPDATE fulfillment_plan_groups SET plan_id = ${canonicalPlanId}, sequence = ${sqlNumber(next?.sequence)}
      WHERE delivery_group_id = ${deliveryGroupId} AND plan_id = ${oldPlanId}
    `);
    await tx.execute(sql`UPDATE fulfillment_trips SET plan_id = ${canonicalPlanId} WHERE plan_id = ${oldPlanId}`);
  }
  return canonicalPlanId;
}

async function createLoad(tx: Transaction, carts: Candidate[], pointId: string, capacity: TripCapacity, now: number): Promise<string> {
  const ordered = [...carts].sort((left, right) => left.cartId.localeCompare(right.cartId));
  const first = ordered[0]!;
  const loadId = `load:${first.cartId}:${first.nextLeg.edgeId}:${first.nextLeg.edgeVersion}`;
  const palletId = `pallet:${loadId}`;
  const planId = await canonicalizePlans(tx, ordered);
  const bagCount = ordered.reduce((sum, cart) => sum + cart.bagCount, 0);
  const actualWeightKg = ordered.reduce((sum, cart) => sum + cart.actualWeightKg, 0);
  const actualVolumeCm3 = ordered.reduce((sum, cart) => sum + cart.actualVolumeCm3, 0);
  const policy = await one(tx, sql`SELECT * FROM market_pallet_policies WHERE market_id = ${first.marketId}`);
  if (!policy) throw new Error(`Market ${first.marketId} has no Pallet policy`);
  const readiness = palletReadiness({
    cartCount: ordered.length,
    bagCount,
    weightKg: actualWeightKg,
    volumeCm3: actualVolumeCm3,
  }, {
    maxWeightKg: sqlNumber(policy.max_weight_kg),
    maxVolumeCm3: sqlNumber(policy.max_volume_cm3),
    maxCartCount: policy.max_cart_count === null ? null : sqlNumber(policy.max_cart_count),
    maxBagCount: policy.max_bag_count === null ? null : sqlNumber(policy.max_bag_count),
  });
  const readyAt = readiness.status === "ready" ? now : null;
  const offerTrigger = readiness.status === "ready" ? "pallet-ready" : "manual";
  await tx.execute(sql`
    INSERT INTO second_mile_loads (
      id, pallet_id, sortation_point_id, consolidation_point_id, market_id, status, weight_capacity_kg, volume_capacity_cm3,
      pallet_max_weight_kg, pallet_max_volume_cm3, pallet_max_cart_count, pallet_max_bag_count,
      declared_bag_count, ready_at, offer_trigger, created_at
    ) VALUES (
      ${loadId}, ${palletId}, ${pointId}, ${first.nextLeg.destinationPointId}, ${first.marketId}, 'building',
      ${capacity.weightCapacityKg}, ${capacity.volumeCapacityCm3}, ${sqlNumber(policy.max_weight_kg)}, ${sqlNumber(policy.max_volume_cm3)},
      ${policy.max_cart_count === null ? null : sqlNumber(policy.max_cart_count)}, ${policy.max_bag_count === null ? null : sqlNumber(policy.max_bag_count)},
      ${bagCount}, ${readyAt === null ? null : date(readyAt)}, ${offerTrigger}, ${date(now)}
    )
  `);
  for (const [index, cart] of ordered.entries()) {
    await tx.execute(sql`INSERT INTO second_mile_load_carts (load_id, cart_id, sequence, added_at) VALUES (${loadId}, ${cart.cartId}, ${index + 1}, ${date(now)})`);
  }
  const route: LogisticsRoute = first.nextLeg.route;
  const tripId = `trip:second-mile:${loadId}`;
  await tx.execute(sql`
    INSERT INTO fulfillment_trips (
      id, plan_id, leg, route_id, route_version, proposed_geometry, proposed_distance_meters, proposed_duration_ms,
      second_mile_load_id, offer_trigger, status, created_at
    ) VALUES (${tripId}, ${planId}, 'second-mile', ${route.id}, ${route.version}, ${JSON.stringify(route.geometry)}::jsonb,
      ${route.distanceMeters}, ${route.durationMs}, ${loadId}, ${offerTrigger}, 'proposed', ${date(now)})
  `);
  for (const stop of route.stops) {
    const manifest = stop.sequence > 1 ? { loadPalletIds: [], unloadPalletIds: [palletId], throughPalletIds: [] } : null;
    await tx.execute(sql`
      INSERT INTO fulfillment_trip_stops (id, trip_id, sequence, kind, point_id, delivery_group_id, latitude, longitude, instructions, manifest)
      VALUES (${`stop:${tripId}:${stop.sequence}`}, ${tripId}, ${stop.sequence}, ${stop.kind}, ${stop.pointId ?? null},
        ${stop.deliveryGroupId ?? null}, ${stop.location.latitude}, ${stop.location.longitude}, ${stop.instructions ?? null}, ${manifest ? JSON.stringify(manifest) : null}::jsonb)
    `);
  }
  await appendOutbox(tx, {
    id: `outbox:second-mile-load-planned:${loadId}`,
    aggregateType: "second-mile-load",
    aggregateId: loadId,
    eventType: "logistics.second-mile-load.planned",
    payload: { loadId, palletId, tripId, pointId, destinationPointId: first.nextLeg.destinationPointId, cartIds: ordered.map((cart) => cart.cartId), bagCount, actualWeightKg, actualVolumeCm3, runnerWeightCapacityKg: capacity.weightCapacityKg, runnerVolumeCapacityCm3: capacity.volumeCapacityCm3, readyAt, offerTrigger },
    now,
  });
  return loadId;
}

export async function planSecondMileLoadsAtPoint(tx: Transaction, pointId: string, now: number, presence?: RunnerPresenceReader): Promise<string[]> {
  const pending = await candidates(tx, pointId);
  if (pending.length === 0) return [];
  const contracts = await runnerCapacities(tx, now, presence ?? postgresRunnerPresenceReader(tx));
  const groups = new Map<string, Candidate[]>();
  for (const cart of pending) {
    const key = `${cart.nextLeg.edgeId}:${cart.nextLeg.edgeVersion}:${cart.nextLeg.destinationPointId}`;
    groups.set(key, [...(groups.get(key) ?? []), cart]);
  }
  const created: string[] = [];
  for (const carts of groups.values()) {
    if (!(await assertCurrentRoute(tx, carts[0]!, now))) {
      await reportUnavailable(tx, carts, pointId, "route-version-or-cache-unavailable", now);
      continue;
    }
    const capacity = capacityFor(carts, contracts);
    if (!capacity) {
      await reportUnavailable(tx, carts, pointId, "runner-capacity-unavailable", now);
      continue;
    }
    const remaining: Candidate[] = [];
    for (const cart of carts) {
      if (cart.actualWeightKg > capacity.weightCapacityKg || cart.actualVolumeCm3 > capacity.volumeCapacityCm3) {
        await reportUnavailable(tx, [cart], pointId, "runner-capacity-exceeded", now);
        continue;
      }
      const merged = await mergeIntoBuildingLoad(tx, cart, pointId, capacity, now);
      if (merged) created.push(merged);
      else remaining.push(cart);
    }
    let batch: Candidate[] = [];
    let usedWeight = 0;
    let usedVolume = 0;
    for (const cart of remaining) {
      if ((usedWeight + cart.actualWeightKg > capacity.weightCapacityKg || usedVolume + cart.actualVolumeCm3 > capacity.volumeCapacityCm3) && batch.length > 0) {
        created.push(await createLoad(tx, batch, pointId, capacity, now));
        batch = [];
        usedWeight = 0;
        usedVolume = 0;
      }
      batch.push(cart);
      usedWeight += cart.actualWeightKg;
      usedVolume += cart.actualVolumeCm3;
    }
    if (batch.length > 0) created.push(await createLoad(tx, batch, pointId, capacity, now));
  }
  return [...new Set(created)];
}

export async function planPendingSecondMileLoads(db: LogisticsDatabase, now: number, presence?: RunnerPresenceReader): Promise<string[]> {
  const points = await readSqlRows(db, sql`
    SELECT DISTINCT challenge.subjects->>'pointId' AS point_id
    FROM custody_events event
    JOIN custody_challenges challenge ON challenge.id = event.challenge_id
    WHERE event.action = 'sortation-receipt' AND event.confirmation_state = 'confirmed'
  `);
  const created: string[] = [];
  for (const point of points) {
    created.push(...await db.transaction((tx) => planSecondMileLoadsAtPoint(tx, sqlText(point.point_id), now, presence)));
  }
  return created;
}
