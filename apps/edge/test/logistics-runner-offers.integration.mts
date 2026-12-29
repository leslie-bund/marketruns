import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import { resolveIntegrationDatabase } from "../../../packages/test-db/src/integration-db.js";
import { createLogisticsDatabase } from "../src/logistics/db.js";
import { PostgresLogisticsAutomationRepository } from "../src/logistics/automation-repository.js";
import { PostgresLogisticsRepository } from "../src/logistics/repository.js";

const NOW = 1_800_000_000_000;
const market = "runner-offer-it-market";
const sortation = "runner-offer-it-sortation";
const consolidation = "runner-offer-it-consolidation";
const group = "runner-offer-it-group";
const otherGroup = "runner-offer-it-group-other";
const plan = "runner-offer-it-plan";
const cart = "runner-offer-it-cart";
const trip = "runner-offer-it-trip";
const offer = "runner-offer-it-offer";
const runner = "runner-offer-it-runner";
const iso = (value) => new Date(value).toISOString();
let resources;
let repository;

async function rows(query) {
  const result = await resources.db.execute(query);
  return Array.isArray(result) ? result : Array.from(result);
}

async function cleanup() {
  const client = resources.client;
  await client`DELETE FROM manual_payout_worksheets WHERE trip_id = ${trip}`;
  await client`DELETE FROM dispatch_assignments WHERE trip_id = ${trip}`;
  await client`DELETE FROM dispatch_offers WHERE trip_id = ${trip}`;
  await client`DELETE FROM fulfillment_outbox WHERE aggregate_id = ${trip}`;
  await client`DELETE FROM fulfillment_trip_stops WHERE trip_id = ${trip}`;
  await client`DELETE FROM fulfillment_trips WHERE id = ${trip}`;
  await client`DELETE FROM logistics_routes WHERE id LIKE 'runner-offer-it-route%'`;
  await client`DELETE FROM second_mile_load_carts WHERE load_id = 'runner-offer-it-load'`;
  await client`DELETE FROM second_mile_loads WHERE id = 'runner-offer-it-load'`;
  await client`DELETE FROM fulfillment_plan_groups WHERE delivery_group_id IN (${group}, ${otherGroup})`;
  await client`DELETE FROM fulfillment_checkout_quotes WHERE delivery_group_id IN (${group}, ${otherGroup})`;
  await client`DELETE FROM fulfillment_product_packaging WHERE cart_id LIKE 'runner-offer-it-cart%'`;
  await client`DELETE FROM seller_listings WHERE id LIKE 'runner-offer-it-listing-%'`;
  await client`DELETE FROM stores WHERE id LIKE 'runner-offer-it-store-%'`;
  await client`DELETE FROM participant_profiles WHERE participant_id LIKE 'runner-offer-it-seller-%'`;
  await client`DELETE FROM fulfillment_carts WHERE cart_id LIKE 'runner-offer-it-cart%'`;
  await client`DELETE FROM delivery_groups WHERE id IN (${group}, ${otherGroup})`;
  await client`DELETE FROM fulfillment_plans WHERE id = ${plan}`;
  await client`DELETE FROM runner_contracts WHERE runner_id = ${runner}`;
  await client`DELETE FROM dispatch_policies WHERE market_id = ${market}`;
  await client`DELETE FROM logistics_network_points WHERE id = ANY(${[sortation, consolidation]})`;
  await client`DELETE FROM markets WHERE id = ${market}`;
}

before(async () => {
  const databaseUrl = await resolveIntegrationDatabase({ envVar: "LOGISTICS_RUNNER_OFFERS_TEST_DATABASE_URL" });
  resources = createLogisticsDatabase({ DATABASE_URL: databaseUrl });
  repository = new PostgresLogisticsRepository(resources.db);
});

beforeEach(async () => {
  await cleanup();
  const client = resources.client;
  await client`INSERT INTO markets (id,name,opens_at,closes_at,config,active,created_at,updated_at) VALUES (${market},'Runner offer integration market','00:00','23:59','{}'::jsonb,true,${iso(NOW-10000)},${iso(NOW-10000)})`;
  for (const point of [
    { id: sortation, kind: "sortation", lat: 6.5, lon: 3.3 },
    { id: consolidation, kind: "consolidation", lat: 6.51, lon: 3.31 },
  ]) await client`INSERT INTO logistics_network_points (id,market_id,kind,name,latitude,longitude,operational_state,bag_capacity,usable_volume_cm3,verification,verified_by,verified_at,verification_due_at,created_at,updated_at) VALUES (${point.id},${market},${point.kind},${point.id},${point.lat},${point.lon},'active',100,100000,'verified','ops:runner-offer-it',${iso(NOW-10000)},${iso(NOW+86400000)},${iso(NOW-10000)},${iso(NOW-10000)})`;
  const destination = { mode: "home", address: "Buyer home", location: { latitude: 6.52, longitude: 3.32 } };
  await client`INSERT INTO delivery_groups (id,buyer_id,consolidation_point_id,mode,destination,charge_snapshot,buyer_status,locked_at,created_at,updated_at) VALUES (${group},'buyer:runner-offer-it',${consolidation},'home',${JSON.stringify(destination)}::jsonb,${JSON.stringify({ serviceDay: "2027-01-15" })}::jsonb,'ready-for-collection',${iso(NOW-5000)},${iso(NOW-5000)},${iso(NOW-5000)})`;
  await client`INSERT INTO fulfillment_plans (id,status,created_at,updated_at) VALUES (${plan},'draft',${iso(NOW-5000)},${iso(NOW-5000)})`;
  await client`INSERT INTO fulfillment_plan_groups (plan_id,delivery_group_id,sequence) VALUES (${plan},${group},1)`;
  await client`INSERT INTO fulfillment_carts (cart_id,delivery_group_id,market_id,buyer_id,payment_status,preparation_status,bag_count,declared_bag_volume_cm3,paid_at,ready_at,created_at,updated_at) VALUES (${cart},${group},${market},'buyer:runner-offer-it','paid','ready-for-collection',2,2000,${iso(NOW-5000)},${iso(NOW-4000)},${iso(NOW-5000)},${iso(NOW-4000)})`;
  await client`INSERT INTO fulfillment_checkout_quotes (quote_id,cart_id,buyer_id,market_id,delivery_group_id,plan_id,service_day,destination,goods_kobo,delivery_kobo,total_kobo,status,payment_refs,snapshot,created_at,expires_at) VALUES ('runner-offer-it-quote',${cart},'buyer:runner-offer-it',${market},${group},${plan},'2027-01-15',${JSON.stringify(destination)}::jsonb,1000,2000,3000,'finalized','[]'::jsonb,'{}'::jsonb,${iso(NOW-5000)},${iso(NOW+3600000)})`;
  await client`INSERT INTO dispatch_policies (id,market_id,leg,preferred_channel,gig_enabled,preferred_window_ms,all_runner_window_ms,active,created_at,updated_at) VALUES ('runner-offer-it-policy',${market},'first-mile','internal',false,120000,480000,true,${iso(NOW-10000)},${iso(NOW-10000)})`;
});

afterEach(cleanup);
after(async () => resources.client.end());

function routeFor(leg) {
  const geometry = { type: "LineString", coordinates: [[3.3, 6.5], [3.31, 6.51]] };
  const stops = leg === "first-mile" ? [
    { id: "runner-offer-it-stop-1", sequence: 1, kind: "pickup", pointId: "store:runner-offer-it", location: { latitude: 6.5, longitude: 3.3 } },
    { id: "runner-offer-it-stop-2", sequence: 2, kind: "sortation", pointId: sortation, location: { latitude: 6.51, longitude: 3.31 } },
  ] : leg === "second-mile" ? [
    { id: "runner-offer-it-stop-1", sequence: 1, kind: "sortation", pointId: sortation, location: { latitude: 6.5, longitude: 3.3 } },
    { id: "runner-offer-it-stop-2", sequence: 2, kind: "consolidation", pointId: consolidation, location: { latitude: 6.51, longitude: 3.31 } },
  ] : [
    { id: "runner-offer-it-stop-1", sequence: 1, kind: "consolidation", pointId: consolidation, location: { latitude: 6.5, longitude: 3.3 } },
    { id: "runner-offer-it-stop-2", sequence: 2, kind: "delivery", deliveryGroupId: group, location: { latitude: 6.52, longitude: 3.32 } },
  ];
  return {
    id: `runner-offer-it-route-${leg}`, version: 1, leg,
    originPointId: leg === "first-mile" ? "store:runner-offer-it" : leg === "second-mile" ? sortation : consolidation,
    ...(leg === "first-mile" ? { destinationPointId: sortation } : leg === "second-mile" ? { destinationPointId: consolidation } : {}),
    geometry, distanceMeters: 12000, durationMs: 600000, stops, active: true,
  };
}

async function insertContract(id, leg, fee, effectiveFrom, active = true) {
  const client = resources.client;
  if (leg === "first-mile") {
    await client`INSERT INTO runner_contracts (id,runner_id,leg,channel,active,fixed_consignment_fee_kobo,effective_from,created_at) VALUES (${id},${runner},${leg},'internal',${active},${fee},${iso(effectiveFrom)},${iso(NOW-10000)})`;
  } else if (leg === "second-mile") {
    await client`INSERT INTO runner_contracts (id,runner_id,leg,channel,active,rate_amount_kobo,rate_weight_amount,rate_weight_unit_kg,rate_distance_km,weight_capacity_kg,volume_capacity_cm3,effective_from,created_at) VALUES (${id},${runner},${leg},'internal',${active},${fee},2,1,2,20,100000,${iso(effectiveFrom)},${iso(NOW-10000)})`;
  } else {
    await client`INSERT INTO runner_contracts (id,runner_id,leg,channel,active,floor_rate,effective_from,created_at) VALUES (${id},${runner},${leg},'internal',${active},${JSON.stringify({ baseKobo: fee, perKilometerKobo: 100, perMinuteKobo: 10, bagCapacity: 5 })}::jsonb,${iso(effectiveFrom)},${iso(NOW-10000)})`;
  }
}

async function seedOffer(leg, { replacement = false, originalInvalid = false } = {}) {
  const client = resources.client;
  const route = routeFor(leg);
  const oldContract = `runner-offer-it-contract-old-${leg}`;
  const newContract = `runner-offer-it-contract-new-${leg}`;
  await insertContract(oldContract, leg, leg === "first-mile" ? 1000 : leg === "second-mile" ? 100 : 1000, NOW-10000, !originalInvalid);
  if (replacement) await insertContract(newContract, leg, 9000, NOW-5000);
  if (leg === "first-mile") {
    await client`UPDATE fulfillment_carts SET preparation_status = 'being-prepared', ready_at = NULL WHERE cart_id = ${cart}`;
    await client`UPDATE delivery_groups SET locked_at = NULL WHERE id = ${group}`;
    await client`UPDATE fulfillment_checkout_quotes SET snapshot = ${JSON.stringify({ firstMileRoute: route })}::jsonb WHERE cart_id = ${cart}`;
  }
  if (leg === "second-mile") {
    await client`UPDATE fulfillment_carts SET preparation_status = 'being-prepared', ready_at = NULL WHERE cart_id = ${cart}`;
    await client`UPDATE delivery_groups SET locked_at = NULL, buyer_status = 'being-prepared' WHERE id = ${group}`;
    await client`UPDATE fulfillment_checkout_quotes SET snapshot = ${JSON.stringify({ secondMileRoute: route })}::jsonb WHERE cart_id = ${cart}`;
    await client`INSERT INTO second_mile_loads (id,pallet_id,sortation_point_id,consolidation_point_id,status,weight_capacity_kg,volume_capacity_cm3,declared_bag_count,actual_weight_kg,actual_volume_cm3,sortation_evidence_snapshot,sortation_verified_by,sortation_verified_at,created_at,sealed_at) VALUES ('runner-offer-it-load','runner-offer-it-pallet',${sortation},${consolidation},'sealed',20,100000,2,8,1800,'{"evidence":[]}'::jsonb,'participant:operator',${iso(NOW-2500)},${iso(NOW-3000)},${iso(NOW-2500)})`;
    await client`INSERT INTO second_mile_load_carts (load_id,cart_id,sequence,added_at) VALUES ('runner-offer-it-load',${cart},1,${iso(NOW-3000)})`;
    await client`INSERT INTO fulfillment_product_packaging (product_id,cart_id,bag_category_id,bag_category_version,bag_count,length_cm,width_cm,height_cm,max_weight_kg,reference_weight_kg,svg_ref,accepted_at) VALUES ('runner-offer-it-product',${cart},'bag:runner-offer-it',1,2,10,10,10,20,5,'bag.svg',${iso(NOW-3000)})`;
  }
  if (leg === "last-mile") {
    await client`INSERT INTO logistics_routes (id,version,leg,origin_point_id,destination_point_id,geometry,distance_meters,duration_ms,stops,active,created_at) VALUES (${route.id},1,${leg},${consolidation},NULL,${JSON.stringify(route.geometry)}::jsonb,12000,600000,${JSON.stringify(route.stops)}::jsonb,true,${iso(NOW-3000)})`;
  }
  await client`INSERT INTO fulfillment_trips (id,plan_id,leg,route_id,route_version,proposed_geometry,proposed_distance_meters,proposed_duration_ms,second_mile_load_id,status,created_at) VALUES (${trip},${plan},${leg},${route.id},1,${JSON.stringify(route.geometry)}::jsonb,12000,600000,${leg === "second-mile" ? "runner-offer-it-load" : null},'dispatching',${iso(NOW-3000)})`;
  for (const stop of route.stops) await client`INSERT INTO fulfillment_trip_stops (id,trip_id,sequence,kind,point_id,delivery_group_id,latitude,longitude) VALUES (${stop.id},${trip},${stop.sequence},${stop.kind},${stop.pointId ?? null},${stop.deliveryGroupId ?? null},${stop.location.latitude},${stop.location.longitude})`;
  const runnerPayableKobo = leg === "first-mile" ? 1000 : leg === "second-mile" ? 3000 : 2300;
  const load = leg === "first-mile"
    ? { consignmentCount: 1, deliveryGroupIds: [group], cartIds: [cart], bagCount: 2, declaredVolumeCm3: 2000 }
    : leg === "second-mile"
      ? { secondMileLoadId: "runner-offer-it-load", palletId: "runner-offer-it-pallet", cartIds: [cart], bagCount: 2, declaredVolumeCm3: 2000, actualWeightKg: 8, actualVolumeCm3: 1800, referenceWeightKg: 10 }
      : { deliveryGroupIds: [group], cartIds: [cart], bagCount: 2, declaredVolumeCm3: 2000 };
  const capacity = leg === "first-mile" ? { used: 1, limit: 1, unit: "consignments" } : leg === "second-mile" ? { used: 8, limit: 20, unit: "kg" } : { used: 2, limit: 5, unit: "bags" };
  const calculation = leg === "first-mile"
    ? { fixedConsignmentFeeKobo: 1000, consignmentCount: 1 }
    : leg === "second-mile"
      ? { referenceWeightKg: 10, routeKm: 12, rate: { amountKobo: 100, weightAmount: 2, weightUnitKg: 1, distanceKm: 2 } }
      : { optimizedTrip: true, groupCount: 1, distanceMeters: 12000, durationMs: 600000, floorRate: { baseKobo: 1000, perKilometerKobo: 100, perMinuteKobo: 10 } };
  const routeSnapshot = {
    route,
    policySnapshot: { preferredChannel: "internal", gigEnabled: false, advantageWindowMs: 120000, openWindowMs: 480000 },
    load, capacity,
    earningSnapshot: { contractId: oldContract, runnerPayableKobo, amountKobo: runnerPayableKobo, calculation },
  };
  await client`INSERT INTO dispatch_offers (id,trip_id,runner_id,runner_channel,channel_preference,route_snapshot,status,offered_at,expires_at) VALUES (${offer},${trip},${runner},'internal','internal',${JSON.stringify(routeSnapshot)}::jsonb,'open',${iso(NOW)},${iso(NOW+600000)})`;
  return { oldContract, newContract, runnerPayableKobo };
}

async function seedSellerContacts() {
  const client = resources.client;
  for (const suffix of ["a", "b"]) {
    const seller = `runner-offer-it-seller-${suffix}`;
    const store = `runner-offer-it-store-${suffix}`;
    await client`INSERT INTO participant_profiles (
      participant_id,role,email,display_name,verified_legal_name,kyc_status,id_document_type,id_document_hash,facial_capture_ref
    ) VALUES (
      ${seller},'seller',${`seller-${suffix}@example.test`},${`Seller ${suffix.toUpperCase()}`},${`Private legal name ${suffix}`},
      'verified','nin',${`private-document-hash-${suffix}`},${`private-face-${suffix}`}
    )`;
    await client`INSERT INTO stores (
      id,seller_id,market_id,name,exchange_point,pickup_address,pickup_instructions,joined_at
    ) VALUES (
      ${store},${seller},${market},${`Store ${suffix.toUpperCase()}`},${`Exchange ${suffix.toUpperCase()}`},
      ${`Pickup address ${suffix.toUpperCase()}`},${`Pickup instructions ${suffix.toUpperCase()}`},${iso(NOW-5000)}
    )`;
    const listingCount = suffix === "a" ? 2 : 1;
    for (let index = 1; index <= listingCount; index += 1) {
      const listing = `runner-offer-it-listing-${suffix}-${index}`;
      const product = `runner-offer-it-product-${suffix}-${index}`;
      await client`INSERT INTO seller_listings (
        id,seller_id,store_id,market_id,name,fulfillment,bag_category_id,bag_category_version,state,created_at,updated_at
      ) VALUES (
        ${listing},${seller},${store},${market},${`Listing ${suffix}-${index}`},'runner-pickup','bag:runner-offer-it',1,'active',${iso(NOW-5000)},${iso(NOW-5000)}
      )`;
      await client`INSERT INTO fulfillment_product_packaging (
        product_id,cart_id,seller_listing_id,bag_category_id,bag_category_version,bag_count,length_cm,width_cm,height_cm,max_weight_kg,reference_weight_kg,svg_ref,accepted_at
      ) VALUES (
        ${product},${cart},${listing},'bag:runner-offer-it',1,1,10,10,10,20,5,'bag.svg',${iso(NOW-3000)}
      )`;
    }
  }
}

test("First-Mile list, review, and acceptance use paid groups and freeze the offered contract", async () => {
  const seeded = await seedOffer("first-mile", { replacement: true });
  const actor = { kind: "runner", id: runner };
  const listed = await repository.listRunnerOffers(actor, NOW+1000, "first-mile");
  assert.equal(listed.length, 1);
  assert.equal(listed[0].route.stops[0].kind, "pickup");
  assert.equal(listed[0].route.stops.at(-1).kind, "sortation");
  assert.equal(listed[0].load.consignmentCount, 1);
  assert.deepEqual(listed[0].capacity, { used: 1, limit: 1, unit: "consignments" });
  assert.equal(JSON.stringify(listed[0]).includes("sellerContact"), false);
  const reviewed = await repository.runnerOffer(actor, offer, NOW+1000);
  assert.equal(reviewed.earningSnapshot.contractId, seeded.oldContract);
  const assignment = await repository.acceptRunnerOffer(actor, offer, NOW+2000);
  assert.equal(assignment.contractId, seeded.oldContract);
  assert.equal(assignment.runnerPayableKobo, 1000);
  const stored = await rows(sql`SELECT status FROM fulfillment_trips WHERE id = ${trip}`);
  assert.equal(stored[0].status, "assigned");
});

test("First-Mile manifests and seller contacts include only the route-linked Cart after plan consolidation", async () => {
  await seedOffer("first-mile");
  await seedSellerContacts();
  const client = resources.client;
  const otherCart = "runner-offer-it-cart-other";
  await client`INSERT INTO delivery_groups (id,buyer_id,consolidation_point_id,mode,destination,charge_snapshot,buyer_status,locked_at,created_at,updated_at) SELECT ${otherGroup},buyer_id,consolidation_point_id,mode,destination,charge_snapshot,buyer_status,locked_at,created_at,updated_at FROM delivery_groups WHERE id = ${group}`;
  await client`INSERT INTO fulfillment_plan_groups (plan_id,delivery_group_id,sequence) VALUES (${plan},${otherGroup},2)`;
  await client`INSERT INTO fulfillment_carts (cart_id,delivery_group_id,market_id,buyer_id,payment_status,preparation_status,bag_count,declared_bag_volume_cm3,paid_at,ready_at,created_at,updated_at) VALUES (${otherCart},${otherGroup},${market},'buyer:runner-offer-it','paid','ready-for-collection',3,3000,${iso(NOW-5000)},${iso(NOW-4000)},${iso(NOW-5000)},${iso(NOW-4000)})`;
  await client`INSERT INTO fulfillment_checkout_quotes (quote_id,cart_id,buyer_id,market_id,delivery_group_id,plan_id,service_day,destination,goods_kobo,delivery_kobo,total_kobo,status,payment_refs,snapshot,created_at,expires_at) SELECT 'runner-offer-it-quote-other',${otherCart},buyer_id,market_id,${otherGroup},plan_id,service_day,destination,goods_kobo,delivery_kobo,total_kobo,status,payment_refs,'{}'::jsonb,${iso(NOW-5000)},${iso(NOW+3600000)} FROM fulfillment_checkout_quotes WHERE cart_id = ${cart}`;
  await client`UPDATE fulfillment_product_packaging SET cart_id = ${otherCart} WHERE product_id = 'runner-offer-it-product-b-1'`;

  const snapshots = await new PostgresLogisticsAutomationRepository(resources.db).dispatchTrips(NOW+1000);
  const snapshot = snapshots.find((candidate) => candidate.id === trip);
  assert.deepEqual(snapshot.groups.map((entry) => entry.carts.map((item) => item.cartId)), [[cart]]);

  const actor = { kind: "runner", id: runner };
  await repository.acceptRunnerOffer(actor, offer, NOW+2000);
  const assigned = await repository.listFirstMileRunnerAssignments(actor, NOW+3000);
  assert.deepEqual(assigned[0].offer.load.cartIds, [cart]);
  assert.deepEqual(assigned[0].offer.deliveryGroups.map((entry) => entry.id), [group]);
  assert.deepEqual(assigned[0].offer.deliveryGroups[0].cartIds, [cart]);
  const contacts = await repository.runnerTripSellerContacts(actor, trip);
  assert.deepEqual(contacts.sellers.map((seller) => seller.storeId), ["runner-offer-it-store-a"]);
});

test("First-Mile seller contacts require the actual assignment and expose only deduplicated pickup fields", async () => {
  await seedOffer("first-mile");
  await seedSellerContacts();
  const actor = { kind: "runner", id: runner };
  await assert.rejects(
    repository.runnerTripSellerContacts(actor, trip),
    (error) => error.status === 403 && error.code === "first-mile-assignment-required",
  );
  await repository.acceptRunnerOffer(actor, offer, NOW+2000);
  await assert.rejects(
    repository.runnerTripSellerContacts({ kind: "runner", id: "runner:other" }, trip),
    (error) => error.status === 403 && error.code === "first-mile-assignment-required",
  );
  const result = await repository.runnerTripSellerContacts(actor, trip);
  assert.equal(result.tripId, trip);
  assert.equal(result.sellers.length, 2);
  assert.deepEqual(result.sellers.map((seller) => seller.storeId), ["runner-offer-it-store-a", "runner-offer-it-store-b"]);
  for (const seller of result.sellers) {
    assert.deepEqual(Object.keys(seller), ["storeId", "displayName", "email", "pickupAddress", "exchangePoint", "pickupInstructions"]);
  }
  const serialized = JSON.stringify(result);
  for (const forbidden of ["Private legal name", "private-document-hash", "private-face", "buyer:runner-offer-it", "seller_id"]) {
    assert.equal(serialized.includes(forbidden), false);
  }

  const assigned = await repository.listFirstMileRunnerAssignments(actor, NOW+3000);
  assert.equal(assigned.length, 1);
  assert.equal(assigned[0].assignment.status, "assigned");
  assert.equal(assigned[0].offer.earningSnapshot.amountKobo, 1000);
  assert.equal(assigned[0].offer.load.consignmentCount, 1);
});

test("seller contacts report missing trips, missing contacts, and non-First-Mile assignments explicitly", async () => {
  await assert.rejects(
    repository.runnerTripSellerContacts({ kind: "runner", id: runner }, "runner-offer-it-missing"),
    (error) => error.status === 404 && error.code === "trip-not-found",
  );
  await seedOffer("first-mile");
  const actor = { kind: "runner", id: runner };
  await repository.acceptRunnerOffer(actor, offer, NOW+2000);
  await assert.rejects(
    repository.runnerTripSellerContacts(actor, trip),
    (error) => error.status === 404 && error.code === "seller-contacts-not-found",
  );
});

for (const leg of ["second-mile", "last-mile"]) {
  test(`${leg} assignments never expose seller contacts`, async () => {
    await seedOffer(leg);
    const actor = { kind: "runner", id: runner };
    await repository.acceptRunnerOffer(actor, offer, NOW+1000);
    const assigned = await repository.listRunnerAssignments(actor, NOW+2000, leg);
    assert.equal(assigned.length, 1);
    assert.equal(assigned[0].offer.tripId, trip);
    assert.equal(assigned[0].assignment.status, "assigned");
    assert.equal(assigned[0].offer.tripStatus, "assigned");
    await repository.assertRunnerCustodyCapture(actor, trip);
    await assert.rejects(
      repository.assertRunnerCustodyCapture({ kind: "runner", id: "runner:other" }, trip),
      (error) => error.status === 403 && error.code === "forbidden",
    );
    await assert.rejects(
      repository.runnerTripSellerContacts(actor, trip),
      (error) => error.status === 403 && error.code === "first-mile-assignment-required",
    );
  });
}

test("First-Mile acceptance rejects an over-capacity consignment snapshot", async () => {
  await seedOffer("first-mile");
  const client = resources.client;
  await client`UPDATE fulfillment_trip_stops SET sequence = 3 WHERE id = 'runner-offer-it-stop-2'`;
  await client`INSERT INTO fulfillment_trip_stops (id,trip_id,sequence,kind,point_id,latitude,longitude) VALUES ('runner-offer-it-stop-extra',${trip},2,'pickup','store:runner-offer-it-two',6.505,3.305)`;
  const stored = await client`SELECT route_snapshot FROM dispatch_offers WHERE id = ${offer}`;
  const snapshot = typeof stored[0].route_snapshot === "string" ? JSON.parse(stored[0].route_snapshot) : stored[0].route_snapshot;
  snapshot.load.consignmentCount = 2;
  snapshot.capacity = { used: 2, limit: 1, unit: "consignments" };
  snapshot.earningSnapshot.runnerPayableKobo = 2000;
  snapshot.earningSnapshot.amountKobo = 2000;
  snapshot.earningSnapshot.calculation.consignmentCount = 2;
  await client`UPDATE dispatch_offers SET route_snapshot = ${JSON.stringify(snapshot)}::jsonb WHERE id = ${offer}`;
  await assert.rejects(
    repository.acceptRunnerOffer({ kind: "runner", id: runner }, offer, NOW+1000),
    (error) => error.code === "capacity-exceeded",
  );
});

test("First-Mile decline remains canonical and idempotent", async () => {
  await seedOffer("first-mile");
  const actor = { kind: "runner", id: runner };
  assert.equal((await repository.declineRunnerOffer(actor, offer, NOW+1000)).status, "rejected");
  assert.equal((await repository.declineRunnerOffer(actor, offer, NOW+2000)).idempotent, true);
});

for (const leg of ["second-mile", "last-mile"]) {
  test(`${leg} acceptance retains the original contract and payable after replacement`, async () => {
    const seeded = await seedOffer(leg, { replacement: true });
    const assignment = await repository.acceptRunnerOffer({ kind: "runner", id: runner }, offer, NOW+1000);
    assert.equal(assignment.contractId, seeded.oldContract);
    assert.equal(assignment.runnerPayableKobo, seeded.runnerPayableKobo);
  });
}

for (const leg of ["first-mile", "second-mile", "last-mile"]) {
  test(`${leg} preserves the original published contract after inactivation`, async () => {
    const seeded = await seedOffer(leg, { replacement: true, originalInvalid: true });
    const assignment = await repository.acceptRunnerOffer({ kind: "runner", id: runner }, offer, NOW+1000);
    assert.equal(assignment.contractId, seeded.oldContract);
    assert.equal(assignment.runnerPayableKobo, seeded.runnerPayableKobo);
    const assignments = await rows(sql`SELECT id FROM dispatch_assignments WHERE trip_id = ${trip}`);
    assert.equal(assignments.length, 1);
  });
}

test("Second-Mile rejects in-place commercial mutation of the offered contract", async () => {
  const seeded = await seedOffer("second-mile");
  await resources.client`UPDATE runner_contracts SET rate_amount_kobo = 9000 WHERE id = ${seeded.oldContract}`;
  await assert.rejects(
    repository.acceptRunnerOffer({ kind: "runner", id: runner }, offer, NOW+1000),
    (error) => error.code === "offer-not-eligible",
  );
});

test("acceptance rejects an offer with no immutable commercial snapshot", async () => {
  await seedOffer("last-mile", { replacement: true });
  const stored = await resources.client`SELECT route_snapshot FROM dispatch_offers WHERE id = ${offer}`;
  const snapshot = typeof stored[0].route_snapshot === "string" ? JSON.parse(stored[0].route_snapshot) : stored[0].route_snapshot;
  delete snapshot.earningSnapshot;
  await resources.client`UPDATE dispatch_offers SET route_snapshot = ${JSON.stringify(snapshot)}::jsonb WHERE id = ${offer}`;
  await assert.rejects(
    repository.acceptRunnerOffer({ kind: "runner", id: runner }, offer, NOW+1000),
    (error) => error.code === "offer-not-eligible",
  );
});
