import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { resolveIntegrationDatabase } from "../../../packages/test-db/src/integration-db.js";
import { createLogisticsDatabase } from "../src/logistics/db.js";
import { PostgresCheckoutRepository } from "../src/logistics/checkout-repository.js";
import { FulfillmentCheckoutService } from "../src/logistics/checkout-service.js";
import { PostgresLogisticsRouteCache } from "../src/logistics/postgres-route-cache.js";
import { PostgresLogisticsRepository } from "../src/logistics/repository.js";
import { LogisticsService } from "../src/logistics/service.js";
import { measureSortationCart } from "../src/logistics/second-mile.js";
import { planPendingSecondMileLoads } from "../src/logistics/second-mile-planner.js";
import { cleanupEligibleInternalRunner, seedEligibleInternalRunner } from "./logistics-runner-eligibility.js";
import { postgresRunnerPresenceReader, recordRunnerPresence } from "../src/logistics/runner-presence.js";
import { cleanupLinkedCaptures, seedLinkedCapture } from "./linked-capture-fixture.js";

const NOW = 1_800_000_000_000;
const PREFIX = "graph-checkout-it";
const markets = [`${PREFIX}-market-a`, `${PREFIX}-market-b`];
const points = [`${PREFIX}-sort-a`, `${PREFIX}-sort-b`, `${PREFIX}-consolidation`];
const routes = [`${PREFIX}-route-a-final`, `${PREFIX}-route-b-a`];
const carts = [`${PREFIX}-cart-a`, `${PREFIX}-cart-b`];
const products = [`${PREFIX}-product-a`, `${PREFIX}-product-b`];
const stores = [`${PREFIX}-store-a`, `${PREFIX}-store-b`];
const listings = [`${PREFIX}-listing-a`, `${PREFIX}-listing-b`];
const sellers = [`${PREFIX}-seller-a`, `${PREFIX}-seller-b`];
const paymentRefs = [`${PREFIX}-payment-a`, `${PREFIX}-payment-b`];
const buyer = `${PREFIX}-buyer`;
const organization = `${PREFIX}-organization`;
const user = `${PREFIX}-user`;
const member = `${PREFIX}-member`;
const operatorParticipant = `${PREFIX}-operator`;
const secret = `${PREFIX}-custody-secret`;
const iso = (value) => new Date(value).toISOString();
const textArray = (values) => `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
let resources;
let checkout;
let service;
let clock = NOW;
let quoteSequence = 0;
const liveCarts = new Map();
const holds = new Map();
let presence;
let presenceResources;
const challenges = [];

async function rows(query) {
  const result = await resources.db.execute(query);
  return Array.isArray(result) ? result : Array.from(result);
}

async function cleanup() {
  const client = resources.client;
  await client`DELETE FROM fulfillment_outbox WHERE aggregate_id LIKE ${`${PREFIX}%`} OR dedupe_key LIKE ${`${PREFIX}%`}`;
  const eventIds = (await client`SELECT id FROM custody_events WHERE id LIKE ${`${PREFIX}%`} OR id LIKE ${`custody-event:${PREFIX}%`}`).map((row) => row.id);
  if (eventIds.length) await client`DELETE FROM custody_event_subjects WHERE event_id = ANY(${eventIds})`;
  await client`DELETE FROM custody_events WHERE id LIKE ${`${PREFIX}%`} OR id LIKE ${`custody-event:${PREFIX}%`}`;
  if (challenges.length) await client`DELETE FROM custody_challenges WHERE id = ANY(${challenges})`;
  await client`DELETE FROM custody_challenges WHERE issued_by_actor_id = ${operatorParticipant}`;
  await client`DELETE FROM fulfillment_trip_stops WHERE trip_id LIKE ${`trip:%${PREFIX}%`}`;
  await client`DELETE FROM fulfillment_trips WHERE id LIKE ${`trip:%${PREFIX}%`}`;
  await client`DELETE FROM second_mile_load_carts WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM second_mile_loads WHERE sortation_point_id = ANY(${textArray(points)}::text[])`;
  await client`DELETE FROM fulfillment_cart_paths WHERE cart_id = ANY(${carts})`;
  await cleanupLinkedCaptures(client, PREFIX);
  await client`DELETE FROM sortation_cart_measurements WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM fulfillment_product_packaging WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM fulfillment_checkout_holds WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM fulfillment_checkout_quotes WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM fulfillment_plan_groups WHERE plan_id = ${`plan:${carts[0]}`}`;
  await client`DELETE FROM fulfillment_carts WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM delivery_groups WHERE id = ${`group:${carts[0]}`}`;
  await client`DELETE FROM fulfillment_plans WHERE id = ${`plan:${carts[0]}`}`;
  await client`DELETE FROM logistics_route_cache WHERE cache_key LIKE ${`${PREFIX}%`}`;
  await client`DELETE FROM logistics_routes WHERE id = ANY(${routes})`;
  await client`DELETE FROM seller_listings WHERE id = ANY(${listings})`;
  await client`DELETE FROM stores WHERE id = ANY(${stores})`;
  await client`DELETE FROM runner_contracts WHERE id LIKE ${`${PREFIX}-contract-%`}`;
  await client`DELETE FROM runner_presence WHERE runner_id = ${`${PREFIX}-runner-second`}`;
  await cleanupEligibleInternalRunner(client, `${PREFIX}-second-eligibility`, `${PREFIX}-runner-second`);
  await client`DELETE FROM dispatch_policies WHERE id LIKE ${`${PREFIX}-policy-%`}`;
  await client`DELETE FROM participant_auth_participant_link WHERE user_id = ${user}`;
  await client`DELETE FROM operator_member WHERE id = ${member}`;
  await client`DELETE FROM participant_auth_user WHERE id = ${user}`;
  await client`DELETE FROM operator_organization WHERE id = ${organization}`;
  await client`DELETE FROM logistics_network_points WHERE id = ANY(${points})`;
  await client`DELETE FROM markets WHERE id = ANY(${markets})`;
  liveCarts.clear();
  holds.clear();
  challenges.length = 0;
}

function osrmFetch() {
  return async (input) => {
    const count = new URL(String(input)).pathname.split("/").at(-1).split(";").length;
    return Response.json({
      code: "Ok",
      trips: [{
        distance: 10_000,
        duration: 600,
        geometry: { coordinates: Array.from({ length: count }, (_, index) => [3.3 + index / 100, 6.5 + index / 100]) },
      }],
      waypoints: Array.from({ length: count }, (_, waypoint_index) => ({ waypoint_index })),
    });
  };
}

function liveCart(index) {
  const packaging = {
    bagCategoryId: `${PREFIX}-bag-${index}`,
    bagCategoryVersion: 1,
    bagCount: index + 1,
    lengthCm: 10,
    widthCm: 10,
    heightCm: 10,
    maxWeightKg: 20,
    referenceWeightKg: 5 + index,
    svgRef: `${PREFIX}-bag.svg`,
  };
  return {
    id: carts[index],
    market: markets[index],
    products: [{
      id: products[index],
      intentId: `${PREFIX}-intent-${index}`,
      shopItem: "Produce",
      quantity: 1,
      unit: "crate",
      priceKobo: index === 0 ? 5_000 : 7_000,
      sellerName: `Seller ${index}`,
      storeId: stores[index],
      sellerParticipantId: sellers[index],
      sellerListingId: listings[index],
      bagCategoryId: packaging.bagCategoryId,
      bagCount: packaging.bagCount,
      packaging,
      fulfillment: index === 0 ? "runner-pickup" : "seller-self-submit",
      exchangePoint: `Pickup ${index}`,
      expiresAt: NOW + 3_600_000,
      status: "accepted",
    }],
    firstAcceptedAt: NOW - 60_000,
    acceptanceCount: 1,
    deadline: NOW + 3_600_000,
    status: "open",
    buyerId: buyer,
    paymentStatus: "unpaid",
  };
}

function createHold(index, amountKobo) {
  holds.set(paymentRefs[index], {
    id: `hold:${paymentRefs[index]}`,
    txRef: paymentRefs[index],
    providerTxId: `provider:${paymentRefs[index]}`,
    cartId: carts[index],
    runId: null,
    buyerId: buyer,
    amountKobo,
    paymentMethod: "card",
    status: "held",
    createdAt: NOW - 1_000,
    updatedAt: NOW - 1_000,
  });
}

async function measureCart(scope, pointId, cartId, actualWeightKg, actualVolumeCm3, key) {
  const evidence = { ref: `r2://archive/${PREFIX}-measurement-${key}.jpg`, capturedAt: clock };
  await seedLinkedCapture(resources.client, {
    id: `${PREFIX}-capture-measurement-${key}`, subjectKind: "cart", subjectId: cartId, pointId,
    userId: scope.userId, organizationId: scope.organizationId, participantId: scope.participantId, ...evidence,
  });
  return measureSortationCart(resources.db, scope, pointId, cartId, { actualWeightKg, actualVolumeCm3, evidence: [evidence] }, clock, undefined, presence);
}

async function confirmOperator(scope, pointId, action, subjects, tripId, key) {
  const issued = await service.issueOperatorCustodyChallenge(scope, pointId, { action, subjects, tripId });
  challenges.push(issued.challengeId);
  clock += 1_000;
  const photo = { ref: `r2://archive/${PREFIX}-${key}.jpg`, capturedAt: clock };
  await seedLinkedCapture(resources.client, {
    id: `${PREFIX}-capture-${key}`, subjectKind: "custody-challenge", subjectId: issued.challengeId, pointId,
    userId: scope.userId, organizationId: scope.organizationId, participantId: scope.participantId, ...photo,
  });
  return service.confirmOperatorCustody(scope, {
    proof: { kind: "short-code", challengeId: issued.challengeId, code: issued.code },
    photos: [photo],
    connectivity: "online",
    idempotencyKey: `${PREFIX}-${key}`,
  });
}

before(async () => {
  const databaseUrl = await resolveIntegrationDatabase({ envVar: "LOGISTICS_GRAPH_CHECKOUT_TEST_DATABASE_URL" });
  resources = createLogisticsDatabase({ DATABASE_URL: databaseUrl });
  presenceResources = createLogisticsDatabase({ DATABASE_URL: databaseUrl });
  presence = postgresRunnerPresenceReader(presenceResources.db);
  const repository = new PostgresLogisticsRepository(resources.db, undefined, presence);
  service = new LogisticsService({ repository, custodySecret: secret, now: () => clock });
  checkout = new FulfillmentCheckoutService({
    repository: new PostgresCheckoutRepository(resources.db),
    carts: {
      read: async (cartId) => liveCarts.get(cartId),
      finalize: async (request) => {
        liveCarts.delete(request.cartId);
        return { cartId: request.cartId, status: "finalized", finalizedAt: clock };
      },
    },
    payments: {
      verifyHold: async (paymentRef) => holds.get(paymentRef),
      bindHold: async (paymentRef) => { holds.get(paymentRef).runId = `fulfillment-cart:${holds.get(paymentRef).cartId}`; },
    },
    routeCache: new PostgresLogisticsRouteCache(resources.db),
    osrmBaseUrl: "https://osrm.test",
    fetchImpl: osrmFetch(),
    now: () => clock,
    id: () => `${PREFIX}-quote-${++quoteSequence}`,
  });
  await cleanup();
  const client = resources.client;
  for (let index = 0; index < markets.length; index += 1) {
    await client`INSERT INTO markets (id,name,opens_at,closes_at,config,active,created_at,updated_at) VALUES (${markets[index]},${`Graph Market ${index}`},'00:00','23:59',${JSON.stringify({ closeAt: NOW + 28_800_000, bufferMs: 0, geo: { center: { latitude: 6.5, longitude: 3.3 }, radiusMeters: 100000 }, fulfillmentPricing: { sortationPerBagKobo: 100, deliveryMargin: { fixedKobo: 250, bps: 500 } } })}::jsonb,true,${iso(NOW-20000)},${iso(NOW-20000)})`;
    await client`INSERT INTO stores (id,seller_id,market_id,name,exchange_point,pickup_address,pickup_latitude,pickup_longitude,joined_at) VALUES (${stores[index]},${sellers[index]},${markets[index]},${`Store ${index}`},${`Exchange ${index}`},'Private',${6.49 + index/100},${3.29 + index/100},${iso(NOW-20000)})`;
    await client`INSERT INTO seller_listings (id,seller_id,store_id,market_id,name,fulfillment,bag_category_id,bag_category_version,state,created_at,updated_at) VALUES (${listings[index]},${sellers[index]},${stores[index]},${markets[index]},${`Listing ${index}`},${index === 0 ? "runner-pickup" : "seller-self-submit"},${`${PREFIX}-bag-${index}`},1,'active',${iso(NOW-20000)},${iso(NOW-20000)})`;
    for (const leg of ["first-mile", "second-mile"]) {
      await client`INSERT INTO dispatch_policies (id,market_id,leg,preferred_channel,gig_enabled,preferred_window_ms,all_runner_window_ms,active,created_at,updated_at) VALUES (${`${PREFIX}-policy-${index}-${leg}`},${markets[index]},${leg},'internal',false,120000,480000,true,${iso(NOW-20000)},${iso(NOW-20000)})`;
    }
  }
  await seedEligibleInternalRunner(client, { prefix: `${PREFIX}-second-eligibility`, runnerId: `${PREFIX}-runner-second`, marketIds: markets, now: NOW - 20000 });
  for (const marketId of markets) await recordRunnerPresence(resources.db, marketId, `${PREFIX}-runner-second`, {
    heartbeatAt: NOW, location: { latitude: 6.5, longitude: 3.3, accuracyMeters: 1, observedAt: NOW },
    batteryLevel: 100, batteryObservedAt: NOW,
  }, NOW);
  await client`INSERT INTO runner_contracts (id,runner_id,leg,channel,active,fixed_consignment_fee_kobo,effective_from,created_at) VALUES (${`${PREFIX}-contract-first`},${`${PREFIX}-runner-first`},'first-mile','internal',true,1000,${iso(NOW-20000)},${iso(NOW-20000)})`;
  await client`INSERT INTO runner_contracts (id,runner_id,leg,channel,active,rate_amount_kobo,rate_weight_amount,rate_weight_unit_kg,rate_distance_km,weight_capacity_kg,effective_from,created_at) VALUES (${`${PREFIX}-contract-second`},${`${PREFIX}-runner-second`},'second-mile','internal',true,100,2,1,2,20,${iso(NOW-20000)},${iso(NOW-20000)})`;
  await client`INSERT INTO participant_auth_user (id,name,email,email_verified,created_at,updated_at) VALUES (${user},'Graph Operator',${`${PREFIX}@example.test`},true,${iso(NOW-20000)},${iso(NOW-20000)})`;
  await client`INSERT INTO operator_organization (id,name,slug,created_at,updated_at) VALUES (${organization},'Graph Operators',${PREFIX},${iso(NOW-20000)},${iso(NOW-20000)})`;
  await client`INSERT INTO operator_member (id,organization_id,user_id,role,created_at) VALUES (${member},${organization},${user},'owner',${iso(NOW-20000)})`;
  await client`INSERT INTO participant_auth_participant_link (user_id,participant_id,linked_at,created_at) VALUES (${user},${operatorParticipant},${iso(NOW-20000)},${iso(NOW-20000)})`;
  for (let index = 0; index < points.length; index += 1) {
    const kind = index === 2 ? "consolidation" : "sortation";
    await client`INSERT INTO logistics_network_points (id,market_id,organization_id,kind,name,latitude,longitude,operational_state,bag_capacity,usable_volume_cm3,daily_rent_kobo,minimum_storage_kobo,storage_margin_snapshot,verification,verified_by,verified_at,verification_due_at,created_at,updated_at) VALUES (${points[index]},${markets[index] ?? markets[0]},${organization},${kind},${points[index]},${6.5 + index/100},${3.3 + index/100},'active',100,100000,1000,500,${JSON.stringify({ fixedKobo: 50, bps: 100 })}::jsonb,'verified','ops:graph-it',${iso(NOW-20000)},${iso(NOW+86400000)},${iso(NOW-20000)},${iso(NOW-20000)})`;
    const mappedMarkets = index === 2 ? markets : [markets[index]];
    for (const marketId of mappedMarkets) await client`INSERT INTO logistics_market_points (point_id,market_id) VALUES (${points[index]},${marketId})`;
  }
  const geometry = { type: "LineString", coordinates: [[3.3, 6.5], [3.31, 6.51]] };
  for (const [index, origin, destination] of [[0, points[0], points[2]], [1, points[1], points[0]]]) {
    await client`INSERT INTO logistics_routes (id,version,leg,origin_point_id,destination_point_id,geometry,distance_meters,duration_ms,stops,active,created_at) VALUES (${routes[index]},1,'second-mile',${origin},${destination},${JSON.stringify(geometry)}::jsonb,10000,600000,'[]'::jsonb,true,${iso(NOW-10000)})`;
  }
});

after(async () => {
  await cleanup();
  await presenceResources.client.end();
  await resources.client.end();
});

test("real Postgres assigns pallets after sortation and preserves multi-hop history", { timeout: 120_000 }, async () => {
  liveCarts.set(carts[0], liveCart(0));
  liveCarts.set(carts[1], liveCart(1));
  const destination = { mode: "collection", collectionPointId: points[2] };
  const quoteA = await checkout.quote(buyer, { cartId: carts[0], destination });
  createHold(0, quoteA.totalKobo);
  const commandA = { cartId: carts[0], quoteId: quoteA.quoteId, paymentRefs: [paymentRefs[0]] };
  await resources.client`UPDATE logistics_routes SET active = false WHERE id = ${routes[0]}`;
  await assert.rejects(checkout.checkout(buyer, commandA), (error) => error.code === "route-version-changed");
  assert.equal(holds.get(paymentRefs[0]).runId, null);
  assert.equal(liveCarts.has(carts[0]), true);
  await resources.client`UPDATE logistics_routes SET active = true WHERE id = ${routes[0]}`;
  await checkout.checkout(buyer, commandA);
  const quoteB = await checkout.quote(buyer, { cartId: carts[1], destination, deliveryGroupId: quoteA.deliveryGroupId });
  createHold(1, quoteB.totalKobo);
  const commandB = { cartId: carts[1], quoteId: quoteB.quoteId, paymentRefs: [paymentRefs[1]] };
  await checkout.checkout(buyer, commandB);
  await checkout.checkout(buyer, commandB);

  const repository = new PostgresCheckoutRepository(resources.db);
  const storedA = await repository.quoteByCart(carts[0]);
  const storedB = await repository.quoteByCart(carts[1]);
  assert.deepEqual(storedA.snapshot.cartPath.pointIds, [markets[0], points[0], points[2]]);
  assert.deepEqual(storedB.snapshot.cartPath.pointIds, [markets[1], points[1], points[0], points[2]]);
  assert.equal(storedB.snapshot.firstMileRoute, null);
  assert.equal(storedB.snapshot.sortationPoint.id, points[1]);
  assert.equal(storedB.snapshot.pricing.charges.secondMileKobo, storedB.snapshot.cartPath.secondMileLegs.reduce((sum, leg) => sum + leg.transportEstimateKobo, 0));
  const pathRows = await rows(sql`SELECT * FROM fulfillment_cart_paths WHERE cart_id = ANY(${textArray(carts)}::text[]) ORDER BY cart_id`);
  assert.equal(pathRows.length, 2);
  assert.deepEqual(pathRows[1].point_ids, [markets[1], points[1], points[0], points[2]]);
  assert.equal(pathRows[1].path_snapshot.secondMileLegs.length, 2);

  const trips = await rows(sql`SELECT id,leg,second_mile_load_id FROM fulfillment_trips WHERE id LIKE ${`trip:%${PREFIX}%`} ORDER BY id`);
  assert.equal(trips.filter((trip) => trip.leg === "second-mile").length, 0);
  assert.equal((await rows(sql`SELECT id FROM second_mile_loads WHERE id = ANY(${textArray(carts.map((cart) => `load:${cart}`))}::text[])`)).length, 0);
  assert.equal(trips.filter((trip) => trip.leg === "first-mile").length, 1);
  assert.equal(trips.filter((trip) => trip.leg === "last-mile").length, 0);

  const prematureScope = await service.operatorScope(user, organization, points[0]);
  await assert.rejects(
    confirmOperator(prematureScope, points[0], "sortation-receipt", { cartIds: [carts[1]] }, undefined, "premature-transfer"),
    (error) => error.code === "custody-subject-mismatch",
  );
  const scopeB = await service.operatorScope(user, organization, points[1]);
  await confirmOperator(scopeB, points[1], "sortation-receipt", { cartIds: [carts[1]] }, undefined, "initial-b");
  assert.equal((await rows(sql`SELECT id FROM second_mile_loads WHERE sortation_point_id = ${points[1]}`)).length, 0);
  await resources.client`UPDATE logistics_route_cache SET expires_at = ${iso(clock-1)} WHERE cache_key LIKE ${`%${PREFIX}%`}`;
  const staleMeasurement = await measureCart(scopeB, points[1], carts[1], 4.5, 1000, "initial-b");
  assert.equal(staleMeasurement.idempotent, false);
  assert.deepEqual(staleMeasurement.plannedLoadIds, []);
  assert.equal((await rows(sql`SELECT id FROM second_mile_loads WHERE sortation_point_id = ${points[1]}`)).length, 0);
  await resources.client`UPDATE logistics_route_cache SET calculated_at = ${iso(clock)}, expires_at = ${iso(clock+86400000)} WHERE cache_key LIKE ${`%${PREFIX}%`}`;
  await planPendingSecondMileLoads(resources.db, clock, presence);
  const firstHopLoad = (await rows(sql`SELECT * FROM second_mile_loads WHERE sortation_point_id = ${points[1]}`))[0];
  assert.equal(firstHopLoad.consolidation_point_id, points[0]);
  assert.equal(firstHopLoad.status, "building");
  assert.equal(firstHopLoad.declared_bag_count, 2);
  const firstHopTrip = (await rows(sql`SELECT * FROM fulfillment_trips WHERE second_mile_load_id = ${firstHopLoad.id}`))[0];
  assert.equal(firstHopTrip.route_id, routes[1]);

  const scopeA = await service.operatorScope(user, organization, points[0]);
  const firstMileTrip = trips.find((trip) => trip.leg === "first-mile");
  await resources.client`UPDATE fulfillment_trips SET status = 'in-progress',started_at = ${iso(clock)} WHERE id = ${firstMileTrip.id}`;
  await resources.client`UPDATE fulfillment_trip_stops SET completed_at = ${iso(clock)} WHERE trip_id = ${firstMileTrip.id} AND sequence = 1`;
  await confirmOperator(scopeA, points[0], "sortation-receipt", { cartIds: [carts[0]] }, firstMileTrip.id, "initial-a");
  assert.equal((await rows(sql`SELECT id FROM second_mile_loads WHERE sortation_point_id = ${points[0]}`)).length, 0);
  await measureCart(scopeA, points[0], carts[0], 8, 1500, "initial-a");
  const directLoad = (await rows(sql`SELECT * FROM second_mile_loads WHERE sortation_point_id = ${points[0]} AND consolidation_point_id = ${points[2]}`))[0];
  assert.equal(directLoad.declared_bag_count, 1);
  assert.equal((await rows(sql`SELECT status FROM fulfillment_trips WHERE id = ${firstMileTrip.id}`))[0].status, "completed");

  await resources.client`UPDATE second_mile_loads SET status = 'sealed',actual_weight_kg = 4.5,actual_volume_cm3 = 1000,sortation_evidence_snapshot = ${JSON.stringify({ evidence: [{ ref: `r2://archive/${PREFIX}-seal.jpg`, capturedAt: clock }] })}::jsonb,sortation_verified_by = ${operatorParticipant},sortation_verified_at = ${iso(clock)},sealed_at = ${iso(clock)} WHERE id = ${firstHopLoad.id}`;
  await resources.client`UPDATE fulfillment_trips SET status = 'in-progress',started_at = ${iso(clock)} WHERE id = ${firstHopTrip.id}`;
  await resources.client`UPDATE fulfillment_trip_stops SET completed_at = ${iso(clock)} WHERE trip_id = ${firstHopTrip.id} AND sequence = 1`;
  await confirmOperator(scopeA, points[0], "sortation-receipt", { cartIds: [carts[1]] }, firstHopTrip.id, "intermediate");
  assert.equal((await rows(sql`SELECT declared_bag_count FROM second_mile_loads WHERE id = ${directLoad.id}`))[0].declared_bag_count, 1);
  await measureCart(scopeA, points[0], carts[1], 4.5, 1000, "intermediate-b");

  const sharedLoad = (await rows(sql`SELECT * FROM second_mile_loads WHERE id = ${directLoad.id}`))[0];
  assert.equal(sharedLoad.status, "building");
  assert.equal(sharedLoad.declared_bag_count, 3);
  const sharedCarts = await rows(sql`SELECT cart_id FROM second_mile_load_carts WHERE load_id = ${sharedLoad.id} ORDER BY sequence`);
  assert.deepEqual(sharedCarts.map((cart) => cart.cart_id), carts);
  assert.equal((await rows(sql`SELECT status FROM second_mile_loads WHERE id = ${firstHopLoad.id}`))[0].status, "received");
  assert.equal((await rows(sql`SELECT cart_id FROM second_mile_load_carts WHERE load_id = ${firstHopLoad.id}`))[0].cart_id, carts[1]);
  const sharedTrip = (await rows(sql`SELECT * FROM fulfillment_trips WHERE second_mile_load_id = ${sharedLoad.id}`))[0];
  assert.equal(sharedTrip.route_id, routes[0]);
  assert.equal((await rows(sql`SELECT id FROM fulfillment_trips WHERE leg = 'second-mile' AND id LIKE ${`trip:%${PREFIX}%`}`)).length, 2);

  await resources.client`UPDATE second_mile_loads SET status = 'sealed',actual_weight_kg = 12.5,actual_volume_cm3 = 2500,sortation_evidence_snapshot = ${JSON.stringify({ evidence: [{ ref: `r2://archive/${PREFIX}-seal-final.jpg`, capturedAt: clock }] })}::jsonb,sortation_verified_by = ${operatorParticipant},sortation_verified_at = ${iso(clock)},sealed_at = ${iso(clock)} WHERE id = ${sharedLoad.id}`;
  await resources.client`UPDATE fulfillment_trips SET status = 'in-progress',started_at = ${iso(clock)} WHERE id = ${sharedTrip.id}`;
  await resources.client`UPDATE fulfillment_trip_stops SET completed_at = ${iso(clock)} WHERE trip_id = ${sharedTrip.id} AND sequence = 1`;
  const scopeFinal = await service.operatorScope(user, organization, points[2]);
  await confirmOperator(scopeFinal, points[2], "consolidation-receipt", { palletIds: [sharedLoad.pallet_id] }, sharedTrip.id, "final-receipt");

  const storedCarts = await rows(sql`SELECT preparation_status,ready_at FROM fulfillment_carts WHERE cart_id = ANY(${textArray(carts)}::text[])`);
  assert.equal(storedCarts.every((cart) => cart.preparation_status === "ready-for-collection" && cart.ready_at !== null), true);
  assert.equal((await rows(sql`SELECT status FROM fulfillment_trips WHERE id = ${sharedTrip.id}`))[0].status, "completed");
  assert.equal((await rows(sql`SELECT status FROM second_mile_loads WHERE id = ${sharedLoad.id}`))[0].status, "received");
  assert.equal((await rows(sql`SELECT cart_id FROM fulfillment_final_handoffs WHERE cart_id = ANY(${textArray(carts)}::text[])`)).length, 0);
  assert.equal((await rows(sql`SELECT id FROM fulfillment_trips WHERE id LIKE ${`trip:%${PREFIX}%`}`)).length, trips.length + 2);
});
