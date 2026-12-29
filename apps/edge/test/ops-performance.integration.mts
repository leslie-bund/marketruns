import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import { VersionedCache } from "@market-runs/redis";
import { LocalRedis, ManualClock } from "@market-runs/redis/testing";
import { resolveIntegrationDatabase } from "../../../packages/test-db/src/integration-db.js";
import { createLogisticsDatabase } from "../src/logistics/db.js";
import { opsPerformanceRoutes } from "../src/logistics/performance.js";
import { getLogisticsPerformance } from "../../ops/src/lib/logistics-performance-api.js";

const NOW = Date.UTC(2027, 0, 15, 12);
const PREFIX = "ops-performance-it";
const marketA = `${PREFIX}-market-a`;
const marketB = `${PREFIX}-market-b`;
const sortA = `${PREFIX}-sort-a`;
const sortB = `${PREFIX}-sort-b`;
const consolidation = `${PREFIX}-consolidation`;
const otherPoint = `${PREFIX}-other-point`;
const transferRoute = `${PREFIX}-transfer`;
const directRoute = `${PREFIX}-direct`;
const otherRoute = `${PREFIX}-other-route`;
const lastRoute = `${PREFIX}-last-route`;
const group = `${PREFIX}-group`;
const plan = `${PREFIX}-plan`;
const cart = `${PREFIX}-cart`;
const product = `${PREFIX}-product`;
const load = `${PREFIX}-load`;
const incompleteLoad = `${PREFIX}-incomplete-load`;
const incompleteTrip = `${PREFIX}-incomplete-trip`;
const pallet = `${PREFIX}-pallet`;
const secondTrip = `${PREFIX}-second-trip`;
const successiveTrip = `${PREFIX}-successive-trip`;
const lastTrip = `${PREFIX}-last-trip`;
const secondWorksheet = `${PREFIX}-second-worksheet`;
const consolidationWorksheet = `${PREFIX}-consolidation-worksheet`;
const window = { from: new Date(NOW - 3600000).toISOString(), to: new Date(NOW + 3600000).toISOString() };
const iso = (value) => new Date(value).toISOString();
let databaseUrl;
let resources;

function geometry(a, b) {
  return { type: "LineString", coordinates: [[a.longitude, a.latitude], [(a.longitude + b.longitude) / 2, (a.latitude + b.latitude) / 2], [b.longitude, b.latitude]] };
}

async function cleanupOperations(client) {
  await client`DELETE FROM manual_payout_approvals WHERE worksheet_id IN (${secondWorksheet}, ${consolidationWorksheet})`;
  await client`DELETE FROM manual_payout_worksheets WHERE id IN (${secondWorksheet}, ${consolidationWorksheet})`;
  await client`DELETE FROM fulfillment_leg_settlements WHERE trip_id IN (${secondTrip}, ${successiveTrip}, ${lastTrip}, ${incompleteTrip})`;
  await client`DELETE FROM dispatch_assignments WHERE trip_id IN (${secondTrip}, ${successiveTrip}, ${lastTrip}, ${incompleteTrip})`;
  await client`DELETE FROM dispatch_offers WHERE trip_id IN (${secondTrip}, ${successiveTrip}, ${lastTrip}, ${incompleteTrip})`;
  await client`DELETE FROM fulfillment_route_revisions WHERE trip_id IN (${secondTrip}, ${successiveTrip}, ${lastTrip}, ${incompleteTrip})`;
  await client`DELETE FROM fulfillment_outbox WHERE id LIKE ${PREFIX + "-%"}`;
  await client`DELETE FROM custody_event_subjects WHERE event_id LIKE ${PREFIX + "-event-%"}`;
  await client`DELETE FROM custody_events WHERE id LIKE ${PREFIX + "-event-%"}`;
  await client`DELETE FROM custody_challenges WHERE id LIKE ${PREFIX + "-challenge-%"}`;
  await client`DELETE FROM packaging_discrepancies WHERE cart_id = ${cart}`;
  await client`DELETE FROM fulfillment_trip_stops WHERE trip_id IN (${secondTrip}, ${successiveTrip}, ${lastTrip}, ${incompleteTrip})`;
  await client`DELETE FROM fulfillment_trips WHERE id IN (${secondTrip}, ${successiveTrip}, ${lastTrip}, ${incompleteTrip})`;
  await client`DELETE FROM logistics_routes WHERE id = ${lastRoute}`;
  await client`DELETE FROM second_mile_load_carts WHERE load_id IN (${load}, ${incompleteLoad})`;
  await client`DELETE FROM second_mile_loads WHERE id IN (${load}, ${incompleteLoad})`;
  await client`DELETE FROM fulfillment_product_packaging WHERE product_id = ${product}`;
  await client`DELETE FROM fulfillment_checkout_quotes WHERE cart_id = ${cart}`;
  await client`DELETE FROM fulfillment_plan_groups WHERE plan_id = ${plan}`;
  await client`DELETE FROM fulfillment_carts WHERE cart_id = ${cart}`;
  await client`DELETE FROM delivery_groups WHERE id = ${group}`;
  await client`DELETE FROM fulfillment_plans WHERE id = ${plan}`;
  await client`DELETE FROM runner_contracts WHERE id = ${PREFIX + "-contract"}`;
}

async function cleanup() {
  const client = resources.client;
  await cleanupOperations(client);
  await client`DELETE FROM logistics_routes WHERE id IN (${transferRoute}, ${directRoute}, ${otherRoute}, ${lastRoute})`;
  await client`DELETE FROM logistics_market_points WHERE point_id IN (${sortA}, ${sortB}, ${consolidation}, ${otherPoint})`;
  await client`DELETE FROM logistics_network_points WHERE id IN (${sortA}, ${sortB}, ${consolidation}, ${otherPoint})`;
  await client`DELETE FROM markets WHERE id IN (${marketA}, ${marketB})`;
}

function performanceCache() {
  const store = new LocalRedis(new ManualClock(NOW));
  const originFillBudget = { capacity: 20, refillTokens: 20, intervalMs: 1000 };
  const cache = new VersionedCache({
    store,
    namespace: "ops-performance-integration:v1",
    endpoints: {
      "ops-performance": {
        freshTtlMs: 60000,
        staleTtlMs: 120000,
        leaseMs: 5000,
        followerWaitMs: 20,
        followerPollMs: 1,
        retryAfterMs: 500,
        originFillBudget,
        redisOutage: { policy: "origin", originBudget: originFillBudget },
      },
    },
    random: () => 0.5,
    token: () => crypto.randomUUID(),
  });
  return { cache, store };
}

async function performance(query = "", cache = null) {
  const edge = new Hono();
  edge.use("*", async (c, next) => {
    c.set("opsIdentity", { id: "ops:viewer", email: "viewer@example.test", name: "Viewer", role: "viewer", mustChangePassword: false });
    await next();
  });
  edge.route("/ops/api/logistics", opsPerformanceRoutes({ now: () => NOW, cache }));
  const separator = query ? "&" : "";
  const response = await edge.fetch(new Request(`http://edge/ops/api/logistics/performance?from=${encodeURIComponent(window.from)}&to=${encodeURIComponent(window.to)}${separator}${query}`), { DATABASE_URL: databaseUrl });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

async function custody(client, suffix, pointId, action, occurredAt, confirmed = true) {
  const challenge = `${PREFIX}-challenge-${suffix}`;
  const event = `${PREFIX}-event-${suffix}`;
  await client`INSERT INTO custody_challenges (id,kind,challenge_digest,subjects,issued_to_actor_id,issued_by_actor_id,issued_at,expires_at,consumed_at)
    VALUES (${challenge},'short-code',${challenge + "-digest"},${JSON.stringify({ pointId, action, cartIds: [cart] })}::jsonb,${PREFIX + "-operator"},${PREFIX + "-operator"},${iso(occurredAt - 1000)},${iso(occurredAt + 60000)},${confirmed ? iso(occurredAt) : null})`;
  await client`INSERT INTO custody_events (id,challenge_id,actor_id,action,photo_refs,connectivity,confirmation_state,occurred_at,recorded_at)
    VALUES (${event},${challenge},${PREFIX + "-operator"},${action},${[`r2://archive/private-${suffix}.jpg`]},${confirmed ? "online" : "offline"},${confirmed ? "confirmed" : "pending"},${iso(occurredAt)},${iso(occurredAt)})`;
  await client`INSERT INTO custody_event_subjects (event_id,subject_type,subject_id) VALUES (${event},'cart',${cart})`;
}

async function seedOperations() {
  const client = resources.client;
  await client`INSERT INTO delivery_groups (id,buyer_id,consolidation_point_id,mode,destination,charge_snapshot,buyer_status,outstanding_demurrage_kobo,created_at,updated_at)
    VALUES (${group},${PREFIX + "-buyer"},${consolidation},'collection','{}'::jsonb,'{}'::jsonb,'being-prepared',400,${iso(NOW - 3500000)},${iso(NOW - 600000)})`;
  await client`INSERT INTO fulfillment_plans (id,status,created_at,updated_at) VALUES (${plan},'in-progress',${iso(NOW - 3500000)},${iso(NOW - 600000)})`;
  await client`INSERT INTO fulfillment_plan_groups (plan_id,delivery_group_id,sequence) VALUES (${plan},${group},1)`;
  await client`INSERT INTO fulfillment_carts (cart_id,delivery_group_id,market_id,buyer_id,payment_status,preparation_status,bag_count,declared_bag_volume_cm3,paid_at,created_at,updated_at)
    VALUES (${cart},${group},${marketA},${PREFIX + "-buyer"},'paid','being-prepared',2,2000,${iso(NOW - 3500000)},${iso(NOW - 3500000)},${iso(NOW - 600000)})`;
  await client`INSERT INTO fulfillment_product_packaging (product_id,cart_id,bag_category_id,bag_category_version,bag_count,length_cm,width_cm,height_cm,max_weight_kg,reference_weight_kg,svg_ref,accepted_at)
    VALUES (${product},${cart},'bag',1,2,10,10,10,20,5,'bag.svg',${iso(NOW - 3500000)})`;
  const quote = {
    cutoffAt: NOW - 900000,
    pricing: { charges: { firstMileKobo: 200, sortationKobo: 100, secondMileKobo: 1500, storageKobo: 1000, lastMileStandaloneKobo: 1500, deliveryMarginKobo: 100 } },
  };
  await client`INSERT INTO fulfillment_checkout_quotes (quote_id,cart_id,buyer_id,market_id,delivery_group_id,plan_id,service_day,destination,goods_kobo,delivery_kobo,total_kobo,status,payment_refs,snapshot,created_at,expires_at)
    VALUES (${PREFIX + "-quote"},${cart},${PREFIX + "-buyer"},${marketA},${group},${plan},'2027-01-15','{}'::jsonb,1000,4400,5400,'committed','[]'::jsonb,${JSON.stringify(quote)}::jsonb,${iso(NOW - 3500000)},${iso(NOW + 3500000)})`;
  await client`INSERT INTO second_mile_loads (id,pallet_id,sortation_point_id,consolidation_point_id,status,weight_capacity_kg,volume_capacity_cm3,declared_bag_count,actual_weight_kg,actual_volume_cm3,sortation_evidence_snapshot,sortation_verified_by,sortation_verified_at,created_at,sealed_at)
    VALUES (${load},${pallet},${sortA},${consolidation},'in-transit',20,100000,2,12,2000,'{}'::jsonb,${PREFIX + "-operator"},${iso(NOW - 3100000)},${iso(NOW - 3200000)},${iso(NOW - 3100000)})`;
  await client`INSERT INTO second_mile_load_carts (load_id,cart_id,sequence,added_at) VALUES (${load},${cart},1,${iso(NOW - 3200000)})`;
  const transferGeometry = geometry({ latitude: 6.5, longitude: 3.3 }, { latitude: 6.51, longitude: 3.31 });
  await client`INSERT INTO fulfillment_trips (id,plan_id,leg,route_id,route_version,proposed_geometry,proposed_distance_meters,proposed_duration_ms,second_mile_load_id,status,created_at,started_at)
    VALUES (${secondTrip},${plan},'second-mile',${transferRoute},1,${JSON.stringify(transferGeometry)}::jsonb,10000,300000,${load},'in-progress',${iso(NOW - 2500000)},${iso(NOW - 2340000)})`;
  await client`INSERT INTO fulfillment_trip_stops (id,trip_id,sequence,kind,point_id,latitude,longitude,completed_at)
    VALUES (${PREFIX + "-second-stop-a"},${secondTrip},1,'sortation',${sortA},6.5,3.3,${iso(NOW - 2400000)}),
      (${PREFIX + "-second-stop-b"},${secondTrip},2,'sortation',${sortB},6.51,3.31,${iso(NOW - 1800000)})`;
  await custody(client, "sort-a-receipt", sortA, "sortation-receipt", NOW - 3000000);
  await custody(client, "sort-a-load", sortA, "load", NOW - 2400000);
  await custody(client, "sort-b-receipt", sortB, "sortation-receipt", NOW - 1800000);
  await custody(client, "sort-b-load", sortB, "load", NOW - 1200000);
  await custody(client, "sort-b-pending", sortB, "load", NOW - 1100000, false);
  await custody(client, "consolidation-receipt", consolidation, "consolidation-receipt", NOW - 600000);
  await client`INSERT INTO packaging_discrepancies (id,product_id,cart_id,expected_snapshot,observed_snapshot,evidence_refs,status,recorded_by,recorded_at)
    VALUES (${PREFIX + "-discrepancy"},${product},${cart},'{}'::jsonb,${JSON.stringify({ bagCount: 3 })}::jsonb,${["r2://archive/private-discrepancy.jpg"]},'open',${PREFIX + "-operator"},${iso(NOW - 2700000)})`;
  await client`INSERT INTO runner_contracts (id,runner_id,leg,channel,active,rate_amount_kobo,rate_weight_amount,rate_weight_unit_kg,rate_distance_km,weight_capacity_kg,volume_capacity_cm3,effective_from,created_at)
    VALUES (${PREFIX + "-contract"},${PREFIX + "-runner"},'second-mile','internal',true,100,2,1,2,20,100000,${iso(NOW - 3500000)},${iso(NOW - 3500000)})`;
  await client`INSERT INTO manual_payout_worksheets (id,worksheet_type,trip_id,runner_id,contract_id,actual_weight_kg,actual_distance_km,normalized_rate,period_start,period_end,calculation_snapshot,calculated_amount_kobo,proposed_amount_kobo,status,created_by,created_at)
    VALUES (${secondWorksheet},'second-mile',${secondTrip},${PREFIX + "-runner"},${PREFIX + "-contract"},12,10,'{}'::jsonb,${window.from},${window.to},'{}'::jsonb,3000,3000,'approved','ops:finance',${iso(NOW - 500000)})`;
  await client`INSERT INTO manual_payout_worksheets (id,worksheet_type,point_id,organization_id,actual_volume_days,daily_rent_kobo,period_start,period_end,calculation_snapshot,calculated_amount_kobo,proposed_amount_kobo,status,created_by,created_at)
    VALUES (${consolidationWorksheet},'consolidation',${consolidation},${PREFIX + "-organization"},12.5,100,${window.from},${window.to},'{}'::jsonb,2000,2000,'paid','ops:finance',${iso(NOW - 500000)})`;
  for (const worksheet of [secondWorksheet, consolidationWorksheet]) {
    await client`INSERT INTO manual_payout_approvals (worksheet_id,decision,evidence_ref,note,decided_by,decided_at)
      VALUES (${worksheet},'approved',${PREFIX + "-approval-evidence"},'Reviewed integration fixture','ops:finance',${iso(NOW - 500000)})`;
  }
  const lastGeometry = geometry({ latitude: 6.52, longitude: 3.32 }, { latitude: 6.53, longitude: 3.33 });
  await client`INSERT INTO logistics_routes (id,version,leg,origin_point_id,destination_point_id,geometry,distance_meters,duration_ms,stops,active,created_at)
    VALUES (${lastRoute},1,'last-mile',${consolidation},NULL,${JSON.stringify(lastGeometry)}::jsonb,5000,600000,'[]'::jsonb,true,${iso(NOW - 400000)})`;
  await client`INSERT INTO fulfillment_trips (id,plan_id,leg,route_id,route_version,proposed_geometry,proposed_distance_meters,proposed_duration_ms,second_mile_load_id,status,created_at)
    VALUES (${lastTrip},${plan},'last-mile',${lastRoute},1,${JSON.stringify(lastGeometry)}::jsonb,5000,600000,NULL,'proposed',${iso(NOW - 400000)})`;
  await client`INSERT INTO fulfillment_trip_stops (id,trip_id,sequence,kind,delivery_group_id,latitude,longitude)
    VALUES (${PREFIX + "-last-stop"},${lastTrip},1,'delivery',${group},6.53,3.33)`;
  const earning = {
    optimizedTrip: true, runnerPayableKobo: 1000, amountKobo: 1000, customerChargesKobo: 1500, platformGainLossKobo: 500,
    groupCharges: [{ deliveryGroupId: group, standaloneFloorRateKobo: 1500 }],
  };
  await client`INSERT INTO fulfillment_outbox (id,aggregate_type,aggregate_id,event_type,dedupe_key,payload,status,created_at,published_at)
    VALUES (${PREFIX + "-last-outbox"},'fulfillment-trip',${lastTrip},'logistics.last-mile-trip.planned',${PREFIX + "-last-outbox"},${JSON.stringify({
      groupIds: [group], route: { id: lastRoute, version: 1 }, load: { deliveryGroupIds: [group] }, earningSnapshot: earning,
      capacity: { used: 2, limit: 5, unit: "bags" }, cutoffAt: NOW + 1800000,
    })}::jsonb,'published',${iso(NOW - 400000)},${iso(NOW - 400000)})`;
}

before(async () => {
  databaseUrl = await resolveIntegrationDatabase({ envVar: "OPS_PERFORMANCE_TEST_DATABASE_URL" });
  resources = createLogisticsDatabase({ DATABASE_URL: databaseUrl });
}, { timeout: 6 * 60000 });

beforeEach(async () => {
  await cleanup();
  const client = resources.client;
  for (const [id, name, latitude] of [[marketA, "Performance A", 6.45], [marketB, "Performance B", 6.55]]) {
    await client`INSERT INTO markets (id,name,opens_at,closes_at,config,active,center_latitude,center_longitude,created_at,updated_at)
      VALUES (${id},${name},'00:00','23:59','{}'::jsonb,true,${latitude},3.3,${iso(NOW - 4000000)},${iso(NOW - 4000000)})`;
  }
  for (const point of [
    { id: sortA, market: marketA, kind: "sortation", latitude: 6.5, longitude: 3.3, state: "active", due: NOW + 86400000 },
    { id: sortB, market: marketB, kind: "sortation", latitude: 6.51, longitude: 3.31, state: "paused", due: NOW - 1000 },
    { id: consolidation, market: marketA, kind: "consolidation", latitude: 6.52, longitude: 3.32, state: "active", due: NOW + 86400000 },
    { id: otherPoint, market: marketB, kind: "consolidation", latitude: 6.56, longitude: 3.36, state: "closed", due: NOW + 86400000 },
  ]) {
    await client`INSERT INTO logistics_network_points (id,market_id,kind,name,latitude,longitude,operational_state,bag_capacity,usable_volume_cm3,verification,verified_by,verified_at,verification_due_at,created_at,updated_at)
      VALUES (${point.id},${point.market},${point.kind},${point.id},${point.latitude},${point.longitude},${point.state},100,100000,'verified','ops:verification',${iso(NOW - 4000000)},${iso(point.due)},${iso(NOW - 4000000)},${iso(NOW - 4000000)})`;
  }
  const routeRows = [
    { id: transferRoute, origin: sortA, destination: sortB, active: true },
    { id: directRoute, origin: sortA, destination: consolidation, active: false },
    { id: otherRoute, origin: otherPoint, destination: sortB, active: true },
  ];
  for (const route of routeRows) {
    const origin = await client`SELECT latitude,longitude FROM logistics_network_points WHERE id = ${route.origin}`;
    const destination = await client`SELECT latitude,longitude FROM logistics_network_points WHERE id = ${route.destination}`;
    await client`INSERT INTO logistics_routes (id,version,leg,origin_point_id,destination_point_id,geometry,distance_meters,duration_ms,stops,active,created_at,retired_at)
      VALUES (${route.id},1,'second-mile',${route.origin},${route.destination},${JSON.stringify(geometry(origin[0], destination[0]))}::jsonb,10000,600000,'[]'::jsonb,${route.active},${iso(NOW - 4000000)},${route.active ? null : iso(NOW - 3000000)})`;
  }
});

afterEach(cleanup);
after(async () => resources.client.end());

test("empty durable records retain all topology and null metrics without fabricated scores", async () => {
  const body = await performance(`marketId=${encodeURIComponent(marketA)}`);
  assert.equal(body.points.length, 3);
  assert.equal(body.routes.length, 2);
  assert.deepEqual(body.observationWindow, window);
  const transfer = body.routes.find((route) => route.id === `${transferRoute}:1`);
  assert.equal(transfer.kind, "sortation-transfer");
  assert.equal(transfer.originPointId, sortA);
  assert.equal(transfer.destinationPointId, sortB);
  assert.equal(transfer.operationalState, "paused");
  assert.equal(transfer.geometry.length, 3);
  assert.equal(body.routes.find((route) => route.id === `${directRoute}:1`).operationalState, "closed");
  const metric = body.metrics.find((item) => item.pointId === sortA);
  assert.equal(metric.inboundCarts, null);
  assert.deepEqual(metric.averageDwellMinutes, { value: null, sampleCount: 0 });
  assert.deepEqual(metric.onTimeDispatchPct, { value: null, sampleCount: 0 });
  assert.equal(metric.damageRatePct, null);
  assert.equal(metric.volumeDays, null);
  assert.equal(metric.costPerCartKobo, null);
  assert.equal(JSON.stringify(body).includes("r2://"), false);
});

test("cached null metrics survive a fresh hit and Redis outages fall back to current Postgres records", async () => {
  const { cache, store } = performanceCache();
  const filter = `marketId=${encodeURIComponent(marketA)}`;
  const first = await performance(filter, cache);
  const originalMetric = first.metrics.find((metric) => metric.pointId === sortA);
  assert.deepEqual(originalMetric.averageDwellMinutes, { value: null, sampleCount: 0 });
  assert.equal(originalMetric.damageRatePct, null);
  assert.equal(originalMetric.costPerCartKobo, null);

  const renamed = `${sortA}-renamed`;
  await resources.client`UPDATE logistics_network_points SET name = ${renamed} WHERE id = ${sortA}`;
  const hit = await performance(filter, cache);
  assert.deepEqual(hit, first);

  store.failNext("readEpochs", new Error("Redis unavailable"));
  const fallback = await performance(filter, cache);
  assert.equal(fallback.points.find((point) => point.id === sortA).name, renamed);
  assert.deepEqual(fallback.metrics.find((metric) => metric.pointId === sortA).averageDwellMinutes, { value: null, sampleCount: 0 });
});

test("Market filtering preserves direction and active/inactive routes without leaking unrelated records", async () => {
  const body = await performance(`marketId=${encodeURIComponent(marketB)}`);
  assert.deepEqual(body.points.filter((point) => point.kind === "market").map((point) => point.id), [marketB]);
  assert.deepEqual(body.routes.map((route) => route.id).sort(), [`${otherRoute}:1`, `${transferRoute}:1`]);
  assert.equal(body.routes.find((route) => route.id === `${transferRoute}:1`).originPointId, sortA);
  assert.equal(body.points.find((point) => point.id === sortB).overdue, true);
  assert.equal(body.metrics.every((metric) => metric.pointId !== sortA && metric.pointId !== consolidation), true);
});

test("real custody, transport, worksheet, and Last-Mile snapshots populate denominators and economics", async () => {
  await seedOperations();
  const body = await performance();
  const a = body.metrics.find((metric) => metric.pointId === sortA);
  assert.equal(a.inboundCarts, 1);
  assert.equal(a.outboundCarts, 1);
  assert.equal(a.inboundBags, 2);
  assert.equal(a.outboundBags, 2);
  assert.equal(a.averageDwellMinutes.value, 10);
  assert.equal(a.p95DwellMinutes.value, 10);
  assert.equal(a.averageDwellMinutes.sampleCount, 1);
  assert.equal(a.onTimeDispatchPct.value, 100);
  assert.equal(a.discrepancyRatePct.value, 100);
  assert.equal(a.damageRatePct, null);
  assert.equal(a.evidenceCompliancePct.value, 100);
  assert.equal(a.costPerCartKobo, 3000);
  assert.equal(a.costPerBagKobo, 1500);
  assert.equal(a.platformVarianceKobo, -1500);
  const b = body.metrics.find((metric) => metric.pointId === sortB);
  assert.equal(b.evidenceCompliancePct.sampleCount, 3);
  assert.equal(Math.round(b.evidenceCompliancePct.value * 100) / 100, 66.67);
  const final = body.metrics.find((metric) => metric.pointId === consolidation);
  assert.equal(final.volumeDays, 12.5);
  assert.equal(final.demurrageKobo, 400);
  assert.equal(final.costPerCartKobo, 2000);
  assert.equal(final.platformVarianceKobo, -1000);
  assert.equal(body.points.find((point) => point.id === consolidation).capacity.used, 2);
  assert.deepEqual(body.routes.find((route) => route.id === `${transferRoute}:1`).capacity, { used: 12, limit: 20, unit: "kg" });
  assert.equal(body.lastMileEconomics.length, 1);
  assert.deepEqual(body.lastMileEconomics[0], {
    id: lastTrip, routeId: `${lastRoute}:1`, label: `Optimized Last-Mile ${lastTrip}`, deliveryGroupIds: [group],
    standaloneCustomerTotalKobo: 1500, standaloneRunnerTotalKobo: 1500,
    optimizedCustomerTotalKobo: 1500, optimizedRunnerPayableKobo: 1000, platformVarianceKobo: 500,
  });
  const serialized = JSON.stringify(body);
  for (const forbidden of ["r2://", "photoRefs", "buyer_id", "actor_id", "challengeDigest", "private-discrepancy"]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json(body);
    const clientData = await getLogisticsPerformance();
    assert.equal(clientData.metrics.find((metric) => metric.pointId === sortA).averageDwellMinutes.value, 10);
    assert.equal(clientData.routes.find((route) => route.id === `${transferRoute}:1`).geometry.length, 3);
    assert.equal(clientData.lastMileEconomics[0].optimizedRunnerPayableKobo, 1000);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mixed sealed and unmeasured loads return null route capacity instead of a partial aggregate", async () => {
  await seedOperations();
  const client = resources.client;
  await client`INSERT INTO second_mile_loads (id,pallet_id,sortation_point_id,consolidation_point_id,status,weight_capacity_kg,declared_bag_count,created_at)
    VALUES (${incompleteLoad},${`${incompleteLoad}-pallet`},${sortA},${consolidation},'building',20,1,${iso(NOW - 300000)})`;
  await client`INSERT INTO fulfillment_trips (id,plan_id,leg,route_id,route_version,proposed_geometry,proposed_distance_meters,proposed_duration_ms,second_mile_load_id,status,created_at)
    VALUES (${incompleteTrip},${plan},'second-mile',${transferRoute},1,${JSON.stringify(geometry({ latitude: 6.5, longitude: 3.3 }, { latitude: 6.51, longitude: 3.31 }))}::jsonb,10000,300000,${incompleteLoad},'proposed',${iso(NOW - 300000)})`;
  const body = await performance();
  assert.equal(body.routes.find((route) => route.id === `${transferRoute}:1`).capacity, null);
});

test("real Postgres accepts one Pallet on successive Trips only with the nonunique compatibility index", async () => {
  await seedOperations();
  const existing = await resources.client`SELECT COUNT(*)::int AS count FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'fulfillment_trips_second_mile_load_unique'`;
  const hadUniqueIndex = existing[0].count === 1;
  const rollback = new Error("rollback multi-hop compatibility fixture");
  await assert.rejects(resources.client.begin(async (transaction) => {
    await transaction.unsafe("DROP INDEX IF EXISTS fulfillment_trips_second_mile_load_unique");
    await transaction.unsafe("CREATE INDEX IF NOT EXISTS fulfillment_trips_second_mile_load_idx ON fulfillment_trips (second_mile_load_id) WHERE second_mile_load_id IS NOT NULL");
    await transaction`INSERT INTO fulfillment_trips (id,plan_id,leg,route_id,route_version,proposed_geometry,proposed_distance_meters,proposed_duration_ms,second_mile_load_id,status,created_at)
      SELECT ${successiveTrip},plan_id,leg,${directRoute},1,proposed_geometry,proposed_distance_meters,proposed_duration_ms,second_mile_load_id,'proposed',${iso(NOW)}
      FROM fulfillment_trips WHERE id = ${secondTrip}`;
    const trips = await transaction`SELECT id FROM fulfillment_trips WHERE second_mile_load_id = ${load} ORDER BY id`;
    assert.deepEqual(trips.map((trip) => trip.id), [secondTrip, successiveTrip]);
    const carts = await transaction`SELECT cart_id FROM second_mile_load_carts WHERE load_id = ${load}`;
    assert.equal(carts.length, 1);
    throw rollback;
  }), (error) => error === rollback);
  const persisted = await resources.client`SELECT id FROM fulfillment_trips WHERE id = ${successiveTrip}`;
  assert.equal(persisted.length, 0);
  if (hadUniqueIndex) {
    await assert.rejects(resources.client`INSERT INTO fulfillment_trips (id,plan_id,leg,route_id,route_version,proposed_geometry,proposed_distance_meters,proposed_duration_ms,second_mile_load_id,status,created_at)
      SELECT ${successiveTrip},plan_id,leg,${directRoute},1,proposed_geometry,proposed_distance_meters,proposed_duration_ms,second_mile_load_id,'proposed',${iso(NOW)}
      FROM fulfillment_trips WHERE id = ${secondTrip}`, (error) => error.code === "23505");
  }
});

test("Execution Plan routes appear without a preconfigured route row", async () => {
  await seedOperations();
  const derivedRoute = `${PREFIX}-derived-route`;
  await resources.client`INSERT INTO fulfillment_trips (id,plan_id,leg,route_id,route_version,proposed_geometry,proposed_distance_meters,proposed_duration_ms,second_mile_load_id,status,created_at)
    VALUES (${successiveTrip},${plan},'second-mile',${derivedRoute},1,${JSON.stringify(geometry({ latitude: 6.5, longitude: 3.3 }, { latitude: 6.51, longitude: 3.31 }))}::jsonb,10000,300000,${load},'proposed',${iso(NOW - 300000)})`;
  await resources.client`INSERT INTO fulfillment_trip_stops (id,trip_id,sequence,kind,point_id,latitude,longitude) VALUES
    (${successiveTrip + "-origin"},${successiveTrip},1,'sortation',${sortA},6.5,3.3),
    (${successiveTrip + "-destination"},${successiveTrip},2,'consolidation',${consolidation},6.51,3.31)`;
  const body = await performance();
  assert.ok(body.routes.some((route) => route.id === `${derivedRoute}:1` && route.kind === "second-mile"));
});
