import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { resolveIntegrationDatabase } from "../../../packages/test-db/src/integration-db.js";
import { createLogisticsDatabase } from "../src/logistics/db.js";
import { runPostgresScheduledLogisticsAutomation } from "../src/logistics/automation.js";
import { PostgresLogisticsRepository } from "../src/logistics/repository.js";
import { issueCustodyChallenge } from "../src/logistics/custody-code.js";

const NOW = 1_800_000_000_000;
const secret = "route-revision-custody-integration-secret";
const market = "route-revision-it-market";
const point = "route-revision-it-consolidation";
const runner = "route-revision-it-runner";
const groups = ["route-revision-it-a", "route-revision-it-b", "route-revision-it-c", "route-revision-it-d"];
const challengeIds = [];
const iso = (value) => new Date(value).toISOString();
let resources;
let repository;
let createdRevisionTable = false;

async function rows(query) {
  const result = await resources.db.execute(query);
  return Array.isArray(result) ? result : Array.from(result);
}

async function cleanup() {
  const client = resources.client;
  await client`DELETE FROM custody_event_subjects WHERE event_id LIKE 'route-revision-it-event%'`;
  await client`DELETE FROM custody_events WHERE id LIKE 'route-revision-it-event%'`;
  await client`DELETE FROM custody_challenges WHERE id LIKE 'route-revision-it-challenge%' OR id = ANY(${challengeIds})`;
  await client`DELETE FROM dispatch_assignments WHERE runner_id = ${runner}`;
  await client`DELETE FROM dispatch_offers WHERE runner_id = ${runner}`;
  await client`DELETE FROM fulfillment_outbox WHERE aggregate_id LIKE 'route-revision-it%' OR aggregate_id LIKE 'trip:last-mile:%route-revision-it%'`;
  await client`DELETE FROM fulfillment_route_revisions WHERE trip_id LIKE 'trip:last-mile:%route-revision-it%'`;
  await client`DELETE FROM fulfillment_trip_stops WHERE trip_id LIKE 'trip:last-mile:%route-revision-it%'`;
  await client`DELETE FROM fulfillment_trips WHERE id LIKE 'trip:last-mile:%route-revision-it%'`;
  await client`DELETE FROM logistics_routes WHERE id LIKE 'route:trip:last-mile:%route-revision-it%'`;
  await client`DELETE FROM logistics_route_cache WHERE cache_key LIKE '%route-revision-it%'`;
  await client`DELETE FROM fulfillment_plan_groups WHERE delivery_group_id = ANY(${groups})`;
  await client`DELETE FROM fulfillment_checkout_quotes WHERE delivery_group_id = ANY(${groups})`;
  await client`DELETE FROM fulfillment_carts WHERE delivery_group_id = ANY(${groups})`;
  await client`DELETE FROM delivery_groups WHERE id = ANY(${groups})`;
  await client`DELETE FROM fulfillment_plans WHERE id = ANY(${groups.map((id) => `plan:${id}`)})`;
  await client`DELETE FROM runner_contracts WHERE runner_id = ${runner}`;
  await client`DELETE FROM dispatch_policies WHERE market_id = ${market}`;
  await client`DELETE FROM logistics_network_points WHERE id = ${point}`;
  await client`DELETE FROM markets WHERE id = ${market}`;
}

before(async () => {
  const databaseUrl = await resolveIntegrationDatabase({ envVar: "ROUTE_REVISION_TEST_DATABASE_URL" });
  resources = createLogisticsDatabase({ DATABASE_URL: databaseUrl });
  repository = new PostgresLogisticsRepository(resources.db);
  const existing = await resources.client`SELECT to_regclass('public.fulfillment_route_revisions') AS relation`;
  createdRevisionTable = existing[0].relation === null;
  await resources.client.unsafe(`
    CREATE TABLE IF NOT EXISTS fulfillment_route_revisions (
      id text PRIMARY KEY,
      trip_id text NOT NULL REFERENCES fulfillment_trips(id),
      revision integer NOT NULL,
      added_delivery_group_id text,
      added_package_id text,
      old_route_id text NOT NULL,
      old_route_version integer NOT NULL,
      new_route_id text NOT NULL,
      new_route_version integer NOT NULL,
      old_geometry jsonb NOT NULL,
      new_geometry jsonb NOT NULL,
      old_stops jsonb NOT NULL,
      new_stops jsonb NOT NULL,
      old_distance_meters double precision NOT NULL,
      new_distance_meters double precision NOT NULL,
      old_duration_ms bigint NOT NULL,
      new_duration_ms bigint NOT NULL,
      old_runner_payable_kobo bigint NOT NULL,
      new_runner_payable_kobo bigint NOT NULL,
      old_economics_snapshot jsonb NOT NULL,
      new_economics_snapshot jsonb NOT NULL,
      old_capacity_snapshot jsonb NOT NULL,
      new_capacity_snapshot jsonb NOT NULL,
      old_load_snapshot jsonb NOT NULL,
      new_load_snapshot jsonb NOT NULL,
      actor_id text NOT NULL,
      reason text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT fulfillment_route_revisions_trip_revision_unique UNIQUE (trip_id, revision),
      CONSTRAINT fulfillment_route_revisions_added_subject CHECK ((added_delivery_group_id IS NOT NULL) <> (added_package_id IS NOT NULL))
    )
  `);
  await cleanup();
  const client = resources.client;
  await client`INSERT INTO markets (id,name,opens_at,closes_at,config,active,created_at,updated_at) VALUES (${market},'Route revision integration market','00:00','23:59',${JSON.stringify({ bufferMs: 0 })}::jsonb,true,${iso(NOW-10000)},${iso(NOW-10000)})`;
  await client`INSERT INTO logistics_network_points (id,market_id,kind,name,latitude,longitude,operational_state,bag_capacity,usable_volume_cm3,verification,verified_by,verified_at,verification_due_at,created_at,updated_at) VALUES (${point},${market},'consolidation','Route revision consolidation',6.5,3.3,'active',100,100000,'verified','ops:route-revision-it',${iso(NOW-10000)},${iso(NOW+86400000)},${iso(NOW-10000)},${iso(NOW-10000)})`;
  const floor = { baseKobo: 1000, perKilometerKobo: 100, perMinuteKobo: 10 };
  for (let index = 0; index < groups.length; index += 1) {
    const id = groups[index];
    const bagCount = id.endsWith("-c") ? 4 : id.endsWith("-d") ? 1 : 2;
    const destination = { mode: "home", address: `Home ${id}`, location: { latitude: 6.51 + index / 100, longitude: 3.31 } };
    const standalone = { distanceMeters: 10000, estimatedDurationMs: 600000, ...floor };
    const charges = { serviceDay: "2027-01-15", goodsKobo: 1000, deliveryKobo: 2000, totalKobo: 3000 + index, cartQuotes: [], standaloneLastMileRoutes: [{ deliveryGroupId: id, floorRateInputs: standalone }] };
    await client`INSERT INTO delivery_groups (id,buyer_id,consolidation_point_id,mode,destination,charge_snapshot,buyer_status,locked_at,created_at,updated_at) VALUES (${id},${`buyer:${id}`},${point},'home',${JSON.stringify(destination)}::jsonb,${JSON.stringify(charges)}::jsonb,'ready-for-collection',${iso(NOW-5000)},${iso(NOW-5000)},${iso(NOW-5000)})`;
    await client`INSERT INTO fulfillment_plans (id,status,created_at,updated_at) VALUES (${`plan:${id}`},'draft',${iso(NOW-5000)},${iso(NOW-5000)})`;
    await client`INSERT INTO fulfillment_plan_groups (plan_id,delivery_group_id,sequence) VALUES (${`plan:${id}`},${id},1)`;
    await client`INSERT INTO fulfillment_carts (cart_id,delivery_group_id,market_id,buyer_id,payment_status,preparation_status,bag_count,declared_bag_volume_cm3,paid_at,ready_at,created_at,updated_at) VALUES (${`cart:${id}`},${id},${market},${`buyer:${id}`},'paid','ready-for-collection',${bagCount},${bagCount*1000},${iso(NOW-5000)},${iso(NOW-4000)},${iso(NOW-5000)},${iso(NOW-4000)})`;
    await client`INSERT INTO fulfillment_checkout_quotes (quote_id,cart_id,buyer_id,market_id,delivery_group_id,plan_id,service_day,destination,goods_kobo,delivery_kobo,total_kobo,status,payment_refs,snapshot,created_at,expires_at) VALUES (${`quote:${id}`},${`cart:${id}`},${`buyer:${id}`},${market},${id},${`plan:${id}`},'2027-01-15',${JSON.stringify(destination)}::jsonb,1000,2000,3000,'finalized','[]'::jsonb,${JSON.stringify({ cutoffAt: NOW+3600000 })}::jsonb,${iso(NOW-5000)},${iso(NOW+3600000)})`;
  }
  await client`INSERT INTO runner_contracts (id,runner_id,leg,channel,active,floor_rate,effective_from,created_at) VALUES ('route-revision-it-contract',${runner},'last-mile','internal',true,${JSON.stringify({ ...floor, bagCapacity: 5 })}::jsonb,${iso(NOW-10000)},${iso(NOW-10000)})`;
  await client`INSERT INTO dispatch_policies (id,market_id,leg,preferred_channel,gig_enabled,preferred_window_ms,all_runner_window_ms,active,created_at,updated_at) VALUES ('route-revision-it-policy',${market},'last-mile','internal',false,120000,480000,true,${iso(NOW-10000)},${iso(NOW-10000)})`;
});

after(async () => {
  await cleanup();
  if (createdRevisionTable) await resources.client.unsafe("DROP TABLE fulfillment_route_revisions");
  await resources.client.end();
});

function osrmFetch() {
  return async (input) => {
    const count = new URL(String(input)).pathname.split("/").at(-1).split(";").length;
    return Response.json({
      code: "Ok",
      trips: [{
        distance: count === 2 ? 10000 : count === 3 ? 12400 : 16000,
        duration: count === 2 ? 600 : count === 3 ? 1020.4 : 1200,
        geometry: { coordinates: Array.from({ length: count }, (_, index) => [3.3 + index/100, 6.5 + index/100]) },
      }],
      waypoints: count === 3 ? [{ waypoint_index: 0 },{ waypoint_index: 2 },{ waypoint_index: 1 }] : Array.from({ length: count }, (_, waypoint_index) => ({ waypoint_index })),
    });
  };
}

async function automate(now) {
  return runPostgresScheduledLogisticsAutomation({ db: resources.db, now, osrmBaseUrl: "https://osrm.test", fetchImpl: osrmFetch() });
}

async function issueAndConfirm({ suffix, action, cartIds, tripId, pointId, connectivity = "online", now }) {
  const material = await issueCustodyChallenge(secret, now-2000);
  const challengeId = material.id;
  challengeIds.push(challengeId);
  await repository.issueCustodyChallenge({ kind: "participant", id: runner, role: "runner" }, {
    id: challengeId, codeDigest: material.codeDigest, action, subjects: { cartIds }, tripId, pointId,
    issuedBy: runner, issuedAt: now-2000, expiresAt: now+60000,
  });
  const input = {
    proof: { kind: "short-code", challengeId, code: material.code },
    photos: [{ ref: `r2://custody/route-revision-it-${suffix}.jpg`, capturedAt: now-1000 }],
    eventId: `route-revision-it-event-${suffix}`, outboxId: `outbox:route-revision-it-event-${suffix}`,
    connectivity, occurredAt: now-1000,
  };
  return repository.confirmCustodyChallenge({ kind: "participant", id: runner, role: "runner" }, input, secret, now);
}

test("route revisions and photo-backed custody preserve manifest and stop integrity", async () => {
  const chargesBefore = (await resources.client`SELECT charge_snapshot FROM delivery_groups WHERE id = ANY(${groups}) ORDER BY id`).map((row) => row.charge_snapshot);
  await resources.client`UPDATE delivery_groups SET mode = 'collection' WHERE id = ANY(${[groups[1], groups[2], groups[3]]})`;
  const first = await automate(NOW);
  assert.equal(first.plannedTrips, 1);
  let tripRows = await rows(sql`SELECT * FROM fulfillment_trips WHERE id LIKE 'trip:last-mile:%route-revision-it%'`);
  const tripId = tripRows[0].id;
  assert.equal(tripRows[0].route_version, 1);
  assert.equal(tripRows[0].proposed_distance_meters, 10000);

  await resources.client`UPDATE delivery_groups SET mode = 'home' WHERE id = ${groups[1]}`;
  const second = await automate(NOW+1000);
  assert.equal(second.revisedTrips, 1);
  const revisions = await rows(sql`SELECT * FROM fulfillment_route_revisions WHERE trip_id = ${tripId}`);
  assert.equal(revisions.length, 1);
  assert.equal(revisions[0].revision, 2);
  assert.equal(revisions[0].added_delivery_group_id, groups[1]);
  assert.equal(revisions[0].old_route_version, 1);
  assert.equal(revisions[0].new_route_version, 2);
  assert.equal(Number(revisions[0].old_runner_payable_kobo), 2100);
  assert.equal(Number(revisions[0].new_runner_payable_kobo), 2411);
  assert.notDeepEqual(revisions[0].old_geometry, revisions[0].new_geometry);
  const revisedStops = await rows(sql`SELECT * FROM fulfillment_trip_stops WHERE trip_id = ${tripId} ORDER BY sequence`);
  assert.deepEqual(revisedStops.map((stop) => stop.delivery_group_id ?? stop.point_id), [point, groups[1], groups[0]]);
  const revisionEvents = await rows(sql`SELECT * FROM fulfillment_outbox WHERE dedupe_key LIKE 'logistics.last-mile-route.revised:%'`);
  assert.equal(revisionEvents.length, 1);

  const duplicate = await automate(NOW+2000);
  assert.equal(duplicate.revisedTrips, 0);
  assert.equal((await rows(sql`SELECT * FROM fulfillment_route_revisions WHERE trip_id = ${tripId}`)).length, 1);

  await resources.client`UPDATE delivery_groups SET mode = 'home' WHERE id = ${groups[2]}`;
  const beforeFailure = await rows(sql`SELECT * FROM fulfillment_trips WHERE id = ${tripId}`);
  const failed = await automate(NOW+3000);
  assert.equal(failed.revisedTrips, 0);
  assert.equal(failed.plannedTrips, 0);
  const afterFailure = await rows(sql`SELECT * FROM fulfillment_trips WHERE id = ${tripId}`);
  assert.deepEqual(afterFailure, beforeFailure);
  assert.equal((await rows(sql`SELECT * FROM fulfillment_route_revisions WHERE trip_id = ${tripId}`)).length, 1);
  await resources.client`UPDATE delivery_groups SET mode = 'collection' WHERE id = ${groups[2]}`;

  const offers = await rows(sql`SELECT * FROM dispatch_offers WHERE trip_id = ${tripId} ORDER BY offered_at, id`);
  assert.equal(offers.filter((offer) => offer.status === "open").length, 1);
  const currentOffer = offers.find((offer) => offer.status === "open");
  const assignment = await repository.acceptRunnerOffer({ kind: "runner", id: runner }, currentOffer.id, NOW+4000);
  assert.equal(assignment.runnerPayableKobo, 2411);

  const pickupBase = { action: "pickup", cartIds: [`cart:${groups[0]}`, `cart:${groups[1]}`], tripId, pointId: point };
  const scanMaterial = await issueCustodyChallenge(secret, NOW+5000);
  const scanChallenge = scanMaterial.id;
  challengeIds.push(scanChallenge);
  await repository.issueCustodyChallenge({ kind: "participant", id: runner, role: "runner" }, {
    id: scanChallenge, codeDigest: scanMaterial.codeDigest, action: "pickup", subjects: { cartIds: pickupBase.cartIds }, tripId, pointId: point,
    issuedBy: runner, issuedAt: NOW+5000, expiresAt: NOW+65000,
  });
  await repository.verifyCustodyChallenge({ kind: "participant", id: runner, role: "runner" }, { kind: "short-code", challengeId: scanChallenge, code: scanMaterial.code }, secret, NOW+6000);
  assert.equal((await rows(sql`SELECT status, started_at FROM fulfillment_trips WHERE id = ${tripId}`))[0].status, "assigned");

  const pending = await issueAndConfirm({ ...pickupBase, suffix: "offline-pickup", connectivity: "offline", now: NOW+7000 });
  assert.equal(pending.state, "pending");
  let currentTrip = (await rows(sql`SELECT status, started_at FROM fulfillment_trips WHERE id = ${tripId}`))[0];
  assert.equal(currentTrip.status, "assigned");
  assert.equal(currentTrip.started_at, null);

  const confirmed = await issueAndConfirm({ ...pickupBase, suffix: "online-pickup", now: NOW+8000 });
  assert.equal(confirmed.state, "confirmed");
  currentTrip = (await rows(sql`SELECT status, started_at FROM fulfillment_trips WHERE id = ${tripId}`))[0];
  assert.equal(currentTrip.status, "in-progress");
  assert.notEqual(currentTrip.started_at, null);
  const manifestEvents = await rows(sql`SELECT * FROM fulfillment_outbox WHERE event_type = 'logistics.trip.manifest-locked' AND aggregate_id = ${tripId}`);
  assert.equal(manifestEvents.length, 1);
  const manifest = typeof manifestEvents[0].payload === "string" ? JSON.parse(manifestEvents[0].payload) : manifestEvents[0].payload;
  assert.equal(manifest.manifest.deliveryGroupIds.length, 2);
  assert.equal(manifest.evidence.photoRefs[0], "r2://custody/route-revision-it-online-pickup.jpg");

  const lockedRoute = (await rows(sql`SELECT * FROM fulfillment_trips WHERE id = ${tripId}`))[0];
  await resources.client`UPDATE delivery_groups SET mode = 'home' WHERE id = ${groups[3]}`;
  const postLock = await automate(NOW+9000);
  assert.equal(postLock.plannedTrips, 1);
  assert.equal(postLock.revisedTrips, 0);
  assert.deepEqual((await rows(sql`SELECT * FROM fulfillment_trips WHERE id = ${tripId}`))[0], lockedRoute);
  assert.equal((await rows(sql`SELECT * FROM fulfillment_trips WHERE id LIKE 'trip:last-mile:%route-revision-it%'`)).length, 2);
  assert.equal((await rows(sql`SELECT * FROM fulfillment_route_revisions WHERE trip_id = ${tripId}`)).length, 1);

  await issueAndConfirm({ suffix: "delivery-a", action: "delivery", cartIds: [`cart:${groups[0]}`], tripId, now: NOW+10000 });
  currentTrip = (await rows(sql`SELECT status, completed_at FROM fulfillment_trips WHERE id = ${tripId}`))[0];
  assert.equal(currentTrip.status, "in-progress");
  assert.equal(currentTrip.completed_at, null);
  let stopStates = await rows(sql`SELECT delivery_group_id, completed_at FROM fulfillment_trip_stops WHERE trip_id = ${tripId} ORDER BY sequence`);
  assert.notEqual(stopStates.find((stop) => stop.delivery_group_id === groups[0]).completed_at, null);
  assert.equal(stopStates.find((stop) => stop.delivery_group_id === groups[1]).completed_at, null);

  await issueAndConfirm({ suffix: "delivery-b", action: "delivery", cartIds: [`cart:${groups[1]}`], tripId, now: NOW+11000 });
  currentTrip = (await rows(sql`SELECT status, completed_at FROM fulfillment_trips WHERE id = ${tripId}`))[0];
  assert.equal(currentTrip.status, "completed");
  assert.notEqual(currentTrip.completed_at, null);
  stopStates = await rows(sql`SELECT completed_at FROM fulfillment_trip_stops WHERE trip_id = ${tripId}`);
  assert.equal(stopStates.every((stop) => stop.completed_at !== null), true);
  assert.equal((await rows(sql`SELECT * FROM fulfillment_outbox WHERE event_type = 'logistics.trip.completed' AND aggregate_id = ${tripId}`)).length, 1);
  const chargesAfter = (await resources.client`SELECT charge_snapshot FROM delivery_groups WHERE id = ANY(${groups}) ORDER BY id`).map((row) => row.charge_snapshot);
  assert.deepEqual(chargesAfter, chargesBefore);
});
