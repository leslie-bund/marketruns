import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { resolveIntegrationDatabase } from "../../../packages/test-db/src/integration-db.js";
import { createLogisticsDatabase } from "../src/logistics/db.js";
import { issueCustodyChallenge } from "../src/logistics/custody-code.js";
import { PostgresLogisticsRepository } from "../src/logistics/repository.js";
import { secondMileOperatorRoutes } from "../src/logistics/second-mile.js";
import { completeLinkedCapture, linkedCaptureOperatorRoutes } from "../src/logistics/linked-captures.js";
import { cleanupLinkedCaptures, seedLinkedCapture } from "./linked-capture-fixture.js";

const NOW = 1_800_000_000_000;
const PREFIX = "second-mile-it";
const TOKEN = "second-mile-integration-token-with-32-characters";
const SECRET = "second-mile-integration-custody-secret";
const market = `${PREFIX}-market`;
const sortation = `${PREFIX}-sortation`;
const consolidation = `${PREFIX}-consolidation`;
const organization = `${PREFIX}-organization`;
const user = `${PREFIX}-user`;
const member = `${PREFIX}-member`;
const operatorParticipant = `${PREFIX}-operator`;
const runner = `${PREFIX}-runner`;
const group = `${PREFIX}-group`;
const plan = `${PREFIX}-plan`;
const load = `${PREFIX}-load`;
const pallet = `${PREFIX}-pallet`;
const trip = `${PREFIX}-trip`;
const offer = `${PREFIX}-offer`;
const contract = `${PREFIX}-contract`;
const carts = [`${PREFIX}-cart-a`, `${PREFIX}-cart-b`];
const products = [`${PREFIX}-product-a`, `${PREFIX}-product-b`];
const iso = (value) => new Date(value).toISOString();
let databaseUrl;
let resources;
let repository;
let challengeIds = [];

const sealInput = () => ({
  evidence: [{ ref: `r2://archive/${PREFIX}-seal.jpg`, capturedAt: NOW - 1000 }],
  discrepancies: [{
    id: `${PREFIX}-discrepancy`,
    productId: products[0],
    cartId: carts[0],
    observed: { bagCount: 3, verifiedWeightKg: 8.25 },
    evidenceRefs: [`r2://archive/${PREFIX}-seal.jpg`],
  }],
});

async function rows(query) {
  const result = await resources.db.execute(query);
  return Array.isArray(result) ? result : Array.from(result);
}

async function cleanup() {
  const client = resources.client;
  await client`DELETE FROM custody_event_subjects WHERE event_id LIKE ${PREFIX + "-event-%"}`;
  await client`DELETE FROM custody_events WHERE id LIKE ${PREFIX + "-event-%"}`;
  await client`DELETE FROM custody_challenges WHERE id LIKE ${PREFIX + "-challenge-%"} OR id = ANY(${challengeIds})`;
  await client`DELETE FROM fulfillment_outbox WHERE id LIKE ${PREFIX + "-%"} OR aggregate_id LIKE ${PREFIX + "-%"} OR aggregate_id = ${load} OR aggregate_id = ${trip}`;
  await client`DELETE FROM manual_payout_worksheets WHERE trip_id = ${trip}`;
  await client`DELETE FROM dispatch_assignments WHERE trip_id = ${trip}`;
  await client`DELETE FROM dispatch_offers WHERE trip_id = ${trip}`;
  await client`DELETE FROM fulfillment_trip_stops WHERE trip_id = ${trip}`;
  await client`DELETE FROM fulfillment_trips WHERE id = ${trip}`;
  await client`DELETE FROM logistics_routes WHERE id = ${PREFIX + "-route"}`;
  await client`DELETE FROM packaging_discrepancies WHERE id LIKE ${PREFIX + "-%"}`;
  await client`DELETE FROM second_mile_load_carts WHERE load_id = ${load}`;
  await client`DELETE FROM second_mile_loads WHERE id = ${load}`;
  await client`DELETE FROM sortation_cart_measurements WHERE cart_id = ANY(${carts})`;
  await cleanupLinkedCaptures(client, PREFIX);
  await client`DELETE FROM fulfillment_product_packaging WHERE product_id = ANY(${products})`;
  await client`DELETE FROM fulfillment_plan_groups WHERE plan_id = ${plan}`;
  await client`DELETE FROM fulfillment_carts WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM delivery_groups WHERE id = ${group}`;
  await client`DELETE FROM fulfillment_plans WHERE id = ${plan}`;
  await client`DELETE FROM runner_contracts WHERE id = ${contract}`;
  await client`DELETE FROM participant_auth_participant_link WHERE user_id = ${user}`;
  await client`DELETE FROM operator_member WHERE id = ${member}`;
  await client`DELETE FROM participant_auth_user WHERE id = ${user}`;
  await client`DELETE FROM operator_organization WHERE id = ${organization}`;
  await client`DELETE FROM logistics_network_points WHERE id = ANY(${[sortation, consolidation]})`;
  await client`DELETE FROM markets WHERE id = ${market}`;
}

before(async () => {
  databaseUrl = await resolveIntegrationDatabase({ envVar: "SECOND_MILE_TEST_DATABASE_URL" });
  resources = createLogisticsDatabase({ DATABASE_URL: databaseUrl });
  repository = new PostgresLogisticsRepository(resources.db);
});

beforeEach(async () => {
  challengeIds = [];
  await cleanup();
  const client = resources.client;
  await client`INSERT INTO markets (id,name,opens_at,closes_at,config,active,created_at,updated_at) VALUES (${market},'Second mile integration','00:00','23:59','{}'::jsonb,true,${iso(NOW-20000)},${iso(NOW-20000)})`;
  await client`INSERT INTO participant_auth_user (id,name,email,email_verified,created_at,updated_at) VALUES (${user},'Second Mile Operator',${PREFIX + "@example.test"},true,${iso(NOW-20000)},${iso(NOW-20000)})`;
  await client`INSERT INTO operator_organization (id,name,slug,created_at,updated_at) VALUES (${organization},'Second Mile Operators',${PREFIX},${iso(NOW-20000)},${iso(NOW-20000)})`;
  await client`INSERT INTO operator_member (id,organization_id,user_id,role,created_at) VALUES (${member},${organization},${user},'owner',${iso(NOW-20000)})`;
  await client`INSERT INTO participant_auth_participant_link (user_id,participant_id,linked_at,created_at) VALUES (${user},${operatorParticipant},${iso(NOW-20000)},${iso(NOW-20000)})`;
  for (const point of [
    { id: sortation, kind: "sortation", latitude: 6.5, longitude: 3.3 },
    { id: consolidation, kind: "consolidation", latitude: 6.51, longitude: 3.31 },
  ]) {
    await client`INSERT INTO logistics_network_points (id,market_id,organization_id,kind,name,latitude,longitude,operational_state,bag_capacity,usable_volume_cm3,verification,verified_by,verified_at,verification_due_at,created_at,updated_at) VALUES (${point.id},${market},${organization},${point.kind},${point.id},${point.latitude},${point.longitude},'active',100,100000,'verified','ops:second-mile-it',${iso(NOW-20000)},${iso(NOW+86400000)},${iso(NOW-20000)},${iso(NOW-20000)})`;
  }
  const destination = { label: "Collection", instructions: "Bring your code" };
  const charges = { goodsKobo: 5000, deliveryKobo: 2000, totalKobo: 7000 };
  await client`INSERT INTO delivery_groups (id,buyer_id,consolidation_point_id,mode,destination,charge_snapshot,buyer_status,locked_at,created_at,updated_at) VALUES (${group},${PREFIX + "-buyer"},${consolidation},'collection',${JSON.stringify(destination)}::jsonb,${JSON.stringify(charges)}::jsonb,'being-prepared',NULL,${iso(NOW-20000)},${iso(NOW-20000)})`;
  await client`INSERT INTO fulfillment_plans (id,status,created_at,updated_at) VALUES (${plan},'draft',${iso(NOW-20000)},${iso(NOW-20000)})`;
  await client`INSERT INTO fulfillment_plan_groups (plan_id,delivery_group_id,sequence) VALUES (${plan},${group},1)`;
  for (let index = 0; index < carts.length; index += 1) {
    const bagCount = index === 0 ? 2 : 1;
    await client`INSERT INTO fulfillment_carts (cart_id,delivery_group_id,market_id,buyer_id,payment_status,preparation_status,bag_count,declared_bag_volume_cm3,paid_at,ready_at,created_at,updated_at) VALUES (${carts[index]},${group},${market},${PREFIX + "-buyer"},'paid','being-prepared',${bagCount},${bagCount*1000},${iso(NOW-15000)},NULL,${iso(NOW-15000)},${iso(NOW-15000)})`;
    await client`INSERT INTO fulfillment_product_packaging (product_id,cart_id,bag_category_id,bag_category_version,bag_count,length_cm,width_cm,height_cm,max_weight_kg,reference_weight_kg,svg_ref,accepted_at) VALUES (${products[index]},${carts[index]},${PREFIX + "-bag"},1,${bagCount},10,10,10,20,5,'bag.svg',${iso(NOW-15000)})`;
  }
  await client`INSERT INTO second_mile_loads (id,pallet_id,sortation_point_id,consolidation_point_id,status,weight_capacity_kg,volume_capacity_cm3,declared_bag_count,created_at) VALUES (${load},${pallet},${sortation},${consolidation},'building',20,100000,3,${iso(NOW-10000)})`;
  for (let index = 0; index < carts.length; index += 1) {
    await client`INSERT INTO second_mile_load_carts (load_id,cart_id,sequence,added_at) VALUES (${load},${carts[index]},${index+1},${iso(NOW-10000)})`;
    const actualWeightKg = index === 0 ? 8 : 4.5;
    const actualVolumeCm3 = index === 0 ? 1500 : 1000;
    const measurementInput = { actualWeightKg, actualVolumeCm3, evidence: [{ ref: `r2://archive/${carts[index]}-measurement.jpg`, capturedAt: NOW - 4000 }] };
    await client`INSERT INTO sortation_cart_measurements (cart_id,point_id,actual_weight_kg,actual_volume_cm3,evidence_snapshot,measured_by,measured_at,created_at) VALUES (${carts[index]},${sortation},${actualWeightKg},${actualVolumeCm3},${JSON.stringify({ command: measurementInput, evidence: measurementInput.evidence })}::jsonb,${operatorParticipant},${iso(NOW-3500)},${iso(NOW-3500)})`;
  }
  const geometry = { type: "LineString", coordinates: [[3.3, 6.5], [3.31, 6.51]] };
  const routeStops = [
    { id: `${PREFIX}-stop-origin`, sequence: 1, kind: "sortation", pointId: sortation, location: { latitude: 6.5, longitude: 3.3 } },
    { id: `${PREFIX}-stop-destination`, sequence: 2, kind: "consolidation", pointId: consolidation, location: { latitude: 6.51, longitude: 3.31 } },
  ];
  await client`INSERT INTO logistics_routes (id,version,leg,origin_point_id,destination_point_id,geometry,distance_meters,duration_ms,stops,active,created_at) VALUES (${PREFIX + "-route"},1,'second-mile',${sortation},${consolidation},${JSON.stringify(geometry)}::jsonb,12000,600000,${JSON.stringify(routeStops)}::jsonb,true,${iso(NOW-10000)})`;
  await client`INSERT INTO fulfillment_trips (id,plan_id,leg,route_id,route_version,proposed_geometry,proposed_distance_meters,proposed_duration_ms,second_mile_load_id,status,created_at) VALUES (${trip},${plan},'second-mile',${PREFIX + "-route"},1,${JSON.stringify(geometry)}::jsonb,12000,600000,${load},'assigned',${iso(NOW-10000)})`;
  for (const stop of routeStops) {
    await client`INSERT INTO fulfillment_trip_stops (id,trip_id,sequence,kind,point_id,latitude,longitude) VALUES (${stop.id},${trip},${stop.sequence},${stop.kind},${stop.pointId},${stop.location.latitude},${stop.location.longitude})`;
  }
  await client`INSERT INTO runner_contracts (id,runner_id,leg,channel,active,rate_amount_kobo,rate_weight_amount,rate_weight_unit_kg,rate_distance_km,weight_capacity_kg,volume_capacity_cm3,effective_from,created_at) VALUES (${contract},${runner},'second-mile','internal',true,100,2,1,2,20,100000,${iso(NOW-10000)},${iso(NOW-10000)})`;
  const acceptedSnapshot = { earningSnapshot: { runnerPayableKobo: 3000, contractId: contract }, acceptedAt: NOW - 8000 };
  await client`UPDATE fulfillment_trips SET fixed_runner_payable_kobo = 3000, payable_snapshot = ${JSON.stringify(acceptedSnapshot)}::jsonb WHERE id = ${trip}`;
  await client`INSERT INTO dispatch_offers (id,trip_id,runner_id,runner_channel,channel_preference,route_snapshot,status,offered_at,expires_at) VALUES (${offer},${trip},${runner},'internal','any',${JSON.stringify(acceptedSnapshot)}::jsonb,'accepted',${iso(NOW-9000)},${iso(NOW+600000)})`;
  await client`INSERT INTO dispatch_assignments (id,trip_id,offer_id,contract_id,runner_id,runner_channel,runner_payable_kobo,accepted_at) VALUES (${PREFIX + "-assignment"},${trip},${offer},${contract},${runner},'internal',3000,${iso(NOW-8000)})`;
});

afterEach(cleanup);
after(async () => resources.client.end());

async function addSortationCustody(cartId, suffix = cartId) {
  const client = resources.client;
  const challenge = `${PREFIX}-challenge-sortation-${suffix}`;
  const event = `${PREFIX}-event-sortation-${suffix}`;
  await client`INSERT INTO custody_challenges (id,kind,challenge_digest,subjects,issued_to_actor_id,issued_by_actor_id,issued_at,expires_at,consumed_at) VALUES (${challenge},'short-code',${challenge + "-digest"},${JSON.stringify({ action: "sortation-receipt", pointId: sortation, cartIds: [cartId] })}::jsonb,${operatorParticipant},${operatorParticipant},${iso(NOW-6000)},${iso(NOW+60000)},${iso(NOW-5000)})`;
  await client`INSERT INTO custody_events (id,challenge_id,actor_id,action,photo_refs,connectivity,confirmation_state,occurred_at,recorded_at) VALUES (${event},${challenge},${operatorParticipant},'sortation-receipt',${[`r2://archive/${event}.jpg`]},'online','confirmed',${iso(NOW-5000)},${iso(NOW-4500)})`;
  await client`INSERT INTO custody_event_subjects (event_id,subject_type,subject_id) VALUES (${event},'cart',${cartId})`;
}

async function seal(input = sealInput(), pointId = sortation) {
  for (const [index, evidence] of (input.evidence ?? []).entries()) await seedLinkedCapture(resources.client, {
    id: `${PREFIX}-capture-seal-${index}-${crypto.randomUUID()}`, subjectKind: "load", subjectId: load, pointId,
    userId: user, organizationId: organization, participantId: operatorParticipant, ...evidence,
  });
  const edge = new Hono();
  edge.route("/operator/logistics", secondMileOperatorRoutes({ musterInternalToken: TOKEN, now: () => NOW }));
  return edge.fetch(new Request(`http://edge/operator/logistics/points/${pointId}/loads/${load}/seal`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
      "x-muster-user-id": user,
      "x-muster-organization-id": organization,
      "x-muster-point-id": pointId,
    },
    body: JSON.stringify(input),
  }), { DATABASE_URL: databaseUrl });
}

async function operatorScope(pointId = consolidation) {
  return repository.resolveOperatorScope(user, organization, pointId);
}

async function createChallenge(actor, { suffix, action, subjects, pointId, occurredAt }) {
  const material = await issueCustodyChallenge(SECRET, occurredAt - 1000);
  challengeIds.push(material.id);
  await repository.issueCustodyChallenge(actor, {
    id: material.id,
    codeDigest: material.codeDigest,
    action,
    subjects,
    tripId: trip,
    pointId,
    issuedBy: actor.kind === "operator" ? actor.participantId : actor.id,
    issuedAt: occurredAt - 1000,
    expiresAt: occurredAt + 60000,
  });
  return { material, occurredAt, pointId };
}

async function confirm(actor, challenge, { suffix, connectivity = "online", eventId = `${PREFIX}-event-${suffix}` } = {}) {
  const input = {
    proof: { kind: "short-code", challengeId: challenge.material.id, code: challenge.material.code },
    code: challenge.material.code,
    challengeId: challenge.material.id,
    photos: [{ ref: `r2://archive/${PREFIX}-${suffix}.jpg`, capturedAt: challenge.occurredAt }],
    eventId,
    outboxId: `${PREFIX}-outbox-${suffix}`,
    connectivity,
    occurredAt: challenge.occurredAt,
  };
  if (actor.kind === "operator") await seedLinkedCapture(resources.client, {
    id: `${PREFIX}-capture-${suffix}`, subjectKind: "custody-challenge", subjectId: challenge.material.id,
    pointId: challenge.pointId,
    userId: actor.userId, organizationId: actor.organizationId, participantId: actor.participantId,
    ref: input.photos[0].ref, capturedAt: input.photos[0].capturedAt,
  });
  const result = await repository.confirmCustodyChallenge(actor, input, SECRET, challenge.occurredAt + 1000);
  return { result, input };
}

async function markSealed() {
  await resources.client`UPDATE second_mile_loads SET status = 'sealed',actual_weight_kg = 12.5,actual_volume_cm3 = 2500,sortation_evidence_snapshot = ${JSON.stringify({ evidence: [{ ref: `r2://archive/${PREFIX}-fixture.jpg`, capturedAt: NOW-1000 }] })}::jsonb,sortation_verified_by = ${operatorParticipant},sortation_verified_at = ${iso(NOW)},sealed_at = ${iso(NOW)} WHERE id = ${load}`;
}

async function startTrip() {
  await resources.client`UPDATE fulfillment_trips SET status = 'in-progress',started_at = ${iso(NOW+1000)} WHERE id = ${trip}`;
  await resources.client`UPDATE fulfillment_trip_stops SET completed_at = ${iso(NOW+1000)} WHERE id = ${PREFIX + "-stop-origin"}`;
}

async function assertNoReceiptSideEffects(expectedLoadStatus = "sealed") {
  const storedLoad = (await rows(sql`SELECT status,received_at FROM second_mile_loads WHERE id = ${load}`))[0];
  assert.equal(storedLoad.status, expectedLoadStatus);
  assert.equal(storedLoad.received_at, null);
  const storedCarts = await rows(sql`SELECT preparation_status,ready_at FROM fulfillment_carts WHERE cart_id = ANY(${textArray(carts)}::text[])`);
  assert.equal(storedCarts.every((cart) => cart.preparation_status === "being-prepared" && cart.ready_at === null), true);
  const destination = (await rows(sql`SELECT completed_at FROM fulfillment_trip_stops WHERE id = ${`${PREFIX}-stop-destination`}`))[0];
  assert.equal(destination.completed_at, null);
  const currentTrip = (await rows(sql`SELECT status,completed_at FROM fulfillment_trips WHERE id = ${trip}`))[0];
  assert.equal(currentTrip.status, "in-progress");
  assert.equal(currentTrip.completed_at, null);
  const operationalEvents = await rows(sql`SELECT id FROM fulfillment_outbox WHERE event_type IN ('logistics.second-mile-load.received','logistics.cart.ready-for-collection','logistics.trip.completed') AND (aggregate_id = ${load} OR aggregate_id = ${trip} OR aggregate_id = ANY(${textArray(carts)}::text[]))`);
  assert.equal(operationalEvents.length, 0);
}

function textArray(values) {
  return `{${values.map((value) => `"${value}"`).join(",")}}`;
}

test("real Postgres seal, pickup, consolidation receipt, readiness, lock, and idempotent retries", async () => {
  for (const cart of carts) await addSortationCustody(cart);
  const chargesBefore = (await rows(sql`SELECT charge_snapshot FROM delivery_groups WHERE id = ${group}`))[0].charge_snapshot;
  const sealed = await seal();
  assert.equal(sealed.status, 200);
  const sealedBody = await sealed.json();
  assert.equal(sealedBody.status, "sealed");
  assert.equal(sealedBody.measuredBy, operatorParticipant);
  assert.equal(sealedBody.idempotent, false);
  assert.deepEqual(sealedBody.discrepancyIds, [`${PREFIX}-discrepancy`]);
  const discrepancy = (await rows(sql`SELECT status,recorded_by FROM packaging_discrepancies WHERE id = ${`${PREFIX}-discrepancy`}`))[0];
  assert.deepEqual(discrepancy, { status: "open", recorded_by: operatorParticipant });
  let storedCarts = await rows(sql`SELECT preparation_status,ready_at FROM fulfillment_carts WHERE cart_id = ANY(${textArray(carts)}::text[])`);
  assert.equal(storedCarts.every((cart) => cart.preparation_status === "being-prepared" && cart.ready_at === null), true);

  const retry = await seal();
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).idempotent, true);
  const conflict = await seal({ ...sealInput(), evidence: [{ ref: `r2://archive/${PREFIX}-different-seal.jpg`, capturedAt: NOW - 1000 }], discrepancies: [] });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error, "idempotency-conflict");
  assert.equal((await rows(sql`SELECT id FROM fulfillment_outbox WHERE event_type = 'logistics.second-mile-load.sealed' AND aggregate_id = ${load}`)).length, 1);
  assert.equal(Number((await rows(sql`SELECT actual_weight_kg FROM second_mile_loads WHERE id = ${load}`))[0].actual_weight_kg), 12.5);

  const runnerActor = { kind: "participant", id: runner, role: "runner" };
  const pickupChallenge = await createChallenge(runnerActor, {
    suffix: "pickup", action: "load", subjects: { palletIds: [pallet] }, pointId: sortation, occurredAt: NOW + 2000,
  });
  const pickup = await confirm(runnerActor, pickupChallenge, { suffix: "pickup" });
  assert.equal(pickup.result.state, "confirmed");
  assert.equal((await rows(sql`SELECT status FROM fulfillment_trips WHERE id = ${trip}`))[0].status, "in-progress");
  assert.equal((await rows(sql`SELECT status FROM second_mile_loads WHERE id = ${load}`))[0].status, "sealed");

  const occurredAt = NOW + 5000;
  const receivingOperator = await operatorScope();
  const receiptChallenge = await createChallenge(receivingOperator, {
    suffix: "receipt", action: "consolidation-receipt", subjects: { palletIds: [pallet] }, pointId: consolidation, occurredAt,
  });
  const receipt = await confirm(receivingOperator, receiptChallenge, { suffix: "receipt" });
  assert.equal(receipt.result.state, "confirmed");
  assert.equal(receipt.result.idempotent, false);
  const duplicate = await repository.confirmCustodyChallenge(receivingOperator, receipt.input, SECRET, occurredAt + 2000);
  assert.equal(duplicate.eventId, receipt.result.eventId);
  assert.equal(duplicate.idempotent, true);

  const storedLoad = (await rows(sql`SELECT status,received_at FROM second_mile_loads WHERE id = ${load}`))[0];
  assert.equal(storedLoad.status, "received");
  assert.equal(new Date(storedLoad.received_at).getTime(), occurredAt);
  storedCarts = await rows(sql`SELECT cart_id,preparation_status,ready_at FROM fulfillment_carts WHERE cart_id = ANY(${textArray(carts)}::text[]) ORDER BY cart_id`);
  assert.equal(storedCarts.length, 2);
  for (const cart of storedCarts) {
    assert.equal(cart.preparation_status, "ready-for-collection");
    assert.equal(new Date(cart.ready_at).getTime(), occurredAt);
  }
  const currentTrip = (await rows(sql`SELECT status,completed_at FROM fulfillment_trips WHERE id = ${trip}`))[0];
  assert.equal(currentTrip.status, "completed");
  assert.equal(new Date(currentTrip.completed_at).getTime(), occurredAt);
  const stops = await rows(sql`SELECT completed_at FROM fulfillment_trip_stops WHERE trip_id = ${trip}`);
  assert.equal(stops.every((stop) => stop.completed_at !== null), true);
  assert.equal((await rows(sql`SELECT id FROM fulfillment_outbox WHERE event_type = 'logistics.second-mile-load.received' AND aggregate_id = ${load}`)).length, 1);
  assert.equal((await rows(sql`SELECT id FROM fulfillment_outbox WHERE event_type = 'logistics.cart.ready-for-collection' AND aggregate_id = ANY(${textArray(carts)}::text[])`)).length, 2);
  assert.equal((await rows(sql`SELECT id FROM fulfillment_outbox WHERE event_type = 'logistics.trip.completed' AND aggregate_id = ${trip}`)).length, 1);

  const locked = await repository.lockDeliveryGroup(receivingOperator, group, consolidation, NOW + 7000);
  assert.equal(locked.status, "locked");
  assert.equal(locked.carts.every((cart) => cart.preparationStatus === "ready-for-collection"), true);
  assert.deepEqual((await rows(sql`SELECT charge_snapshot FROM delivery_groups WHERE id = ${group}`))[0].charge_snapshot, chargesBefore);
  assert.equal((await rows(sql`SELECT cart_id FROM fulfillment_final_handoffs WHERE cart_id = ANY(${textArray(carts)}::text[])`)).length, 0);
  assert.equal((await rows(sql`SELECT cart_id FROM fulfillment_order_settlements WHERE cart_id = ANY(${textArray(carts)}::text[])`)).length, 0);
});

test("seal refuses a partial/missing sortation custody chain without readiness side effects", async () => {
  await addSortationCustody(carts[0], "only-a");
  const response = await seal();
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "sortation-custody-required");
  assert.equal((await rows(sql`SELECT status FROM second_mile_loads WHERE id = ${load}`))[0].status, "building");
  const storedCarts = await rows(sql`SELECT preparation_status,ready_at FROM fulfillment_carts WHERE cart_id = ANY(${textArray(carts)}::text[])`);
  assert.equal(storedCarts.every((cart) => cart.preparation_status === "being-prepared" && cart.ready_at === null), true);
});

test("seal requires every member Cart's evidence-backed measurement", async () => {
  for (const cart of carts) await addSortationCustody(cart);
  await resources.client`DELETE FROM sortation_cart_measurements WHERE cart_id = ${carts[1]} AND point_id = ${sortation}`;
  const response = await seal();
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "cart-measurement-required");
  assert.equal((await rows(sql`SELECT status FROM second_mile_loads WHERE id = ${load}`))[0].status, "building");
});

test("seal denies the wrong Point Role and a valid role at the wrong actual load Point", async () => {
  for (const cart of carts) await addSortationCustody(cart);
  await resources.client`UPDATE operator_member SET role = 'viewer' WHERE id = ${member}`;
  const wrongRole = await seal();
  assert.equal(wrongRole.status, 403);
  await resources.client`UPDATE operator_member SET role = 'owner' WHERE id = ${member}`;
  const wrongPoint = await seal(sealInput(), consolidation);
  assert.equal(wrongPoint.status, 403);
  assert.equal((await wrongPoint.json()).error, "point-scope-required");
  assert.equal((await rows(sql`SELECT status FROM second_mile_loads WHERE id = ${load}`))[0].status, "building");
});

test("unsealed consolidation receipt rolls back custody and operational side effects", async () => {
  await startTrip();
  const actor = await operatorScope();
  const challenge = await createChallenge(actor, {
    suffix: "unsealed", action: "consolidation-receipt", subjects: { palletIds: [pallet] }, pointId: consolidation, occurredAt: NOW + 2000,
  });
  await assert.rejects(confirm(actor, challenge, { suffix: "unsealed" }), (error) => error.code === "load-not-sealed");
  await assertNoReceiptSideEffects("building");
  assert.equal((await rows(sql`SELECT id FROM custody_events WHERE id = ${`${PREFIX}-event-unsealed`}`)).length, 0);
});

test("scan-only and offline pending consolidation receipt have no operational side effects", async () => {
  await markSealed();
  await startTrip();
  const actor = await operatorScope();
  const challenge = await createChallenge(actor, {
    suffix: "offline", action: "consolidation-receipt", subjects: { palletIds: [pallet] }, pointId: consolidation, occurredAt: NOW + 2000,
  });
  const scanned = await repository.verifyCustodyChallenge(actor, { kind: "short-code", challengeId: challenge.material.id, code: challenge.material.code }, SECRET, NOW + 2000);
  assert.equal(scanned.valid, true);
  await assertNoReceiptSideEffects();
  const pending = await confirm(actor, challenge, { suffix: "offline", connectivity: "offline" });
  assert.equal(pending.result.state, "pending");
  await assertNoReceiptSideEffects();
});

test("partial, missing, and wrong-Point receipt subjects cannot receive a sealed load", async () => {
  await markSealed();
  await startTrip();
  const actor = await operatorScope();
  const partial = await createChallenge(actor, {
    suffix: "partial", action: "consolidation-receipt", subjects: { cartIds: [carts[0]] }, pointId: consolidation, occurredAt: NOW + 2000,
  });
  await assert.rejects(confirm(actor, partial, { suffix: "partial" }), (error) => error.code === "partial-load-receipt");
  await assertNoReceiptSideEffects();

  const wrongPointActor = await operatorScope(sortation);
  const wrongPoint = await createChallenge(wrongPointActor, {
    suffix: "wrong-point", action: "consolidation-receipt", subjects: { palletIds: [pallet] }, pointId: sortation, occurredAt: NOW + 4000,
  });
  await assert.rejects(confirm(wrongPointActor, wrongPoint, { suffix: "wrong-point" }), (error) => error.code === "custody-stop-mismatch");
  await assertNoReceiptSideEffects();

  await assert.rejects(createChallenge(actor, {
    suffix: "missing", action: "consolidation-receipt", subjects: { cartIds: [`${PREFIX}-missing-cart`] }, pointId: consolidation, occurredAt: NOW + 6000,
  }), (error) => error.code === "custody-subject-mismatch");
  await assertNoReceiptSideEffects();
});


test("linked mobile capture is one-time, Point-bound, and accepted for sealing", async () => {
  for (const cart of carts) await addSortationCustody(cart);
  const edge = new Hono();
  edge.route("/operator/logistics", linkedCaptureOperatorRoutes({ musterInternalToken: TOKEN, now: () => NOW }));
  const headers = {
    authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "x-muster-user-id": user,
    "x-muster-organization-id": organization, "x-muster-point-id": sortation,
  };
  const createdResponse = await edge.fetch(new Request(`http://edge/operator/logistics/points/${sortation}/capture-links`, {
    method: "POST", headers, body: JSON.stringify({ subjectKind: "load", subjectId: load }),
  }), { DATABASE_URL: databaseUrl });
  const created = await createdResponse.json();
  assert.equal(createdResponse.status, 201, JSON.stringify(created));
  assert.equal(created.status, "pending");
  const link = new URL(created.captureUrl);
  const token = link.searchParams.get("token");
  assert.equal(link.searchParams.get("captureId"), created.captureId);
  assert.ok(token);

  const objects = new Map();
  const bucket = {
    put: async (key, value, metadata) => { objects.set(key, { value, metadata }); },
    delete: async (key) => { objects.delete(key); },
  };
  const mobile = new Hono();
  mobile.use("*", async (c, next) => {
    c.set("participant", { id: operatorParticipant, role: "ops", source: "session" });
    await next();
  });
  mobile.post("/captures/linked/:captureId", (c) => completeLinkedCapture(c, () => NOW));
  const upload = await mobile.fetch(new Request(`http://edge/captures/linked/${created.captureId}`, {
    method: "POST",
    headers: { authorization: "Bearer participant-session", "content-type": "image/jpeg", "x-capture-token": token },
    body: new Uint8Array([255, 216, 255, 217]),
  }), { DATABASE_URL: databaseUrl, ARCHIVE_BUCKET: bucket });
  const uploaded = await upload.json();
  assert.equal(upload.status, 200, JSON.stringify(uploaded));
  assert.equal(objects.size, 1);
  const consumed = await mobile.fetch(new Request(`http://edge/captures/linked/${created.captureId}`, {
    method: "POST",
    headers: { authorization: "Bearer participant-session", "content-type": "image/jpeg", "x-capture-token": token },
    body: new Uint8Array([255, 216, 255, 217]),
  }), { DATABASE_URL: databaseUrl, ARCHIVE_BUCKET: bucket });
  assert.equal(consumed.status, 409);
  assert.equal(objects.size, 1);

  const statusResponse = await edge.fetch(new Request(`http://edge/operator/logistics/points/${sortation}/capture-links/${created.captureId}`, { headers }), { DATABASE_URL: databaseUrl });
  const status = await statusResponse.json();
  assert.equal(statusResponse.status, 200);
  assert.equal(status.status, "captured");
  assert.equal(status.captureRef, uploaded.ref);
  assert.equal(status.captureUrl, null);
  const sealed = await seal({ evidence: [{ ref: uploaded.ref, capturedAt: uploaded.capturedAt }], discrepancies: [] });
  assert.equal(sealed.status, 200, await sealed.text());
});
