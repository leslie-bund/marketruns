import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { resolveIntegrationDatabase } from "../../../packages/test-db/src/integration-db.js";
import { createLogisticsDatabase } from "../src/logistics/db.js";
import { LogisticsService } from "../src/logistics/service.js";
import { PostgresLogisticsRepository } from "../src/logistics/repository.js";
import { MusterExecutionService } from "../src/logistics/muster-execution.js";
import { PostgresLogisticsRouteCache } from "../src/logistics/postgres-route-cache.js";
import { runSameDaySecondMilePayoutScheduler, DrizzleFulfillmentPayoutStore } from "../src/logistics/payouts.js";
import { freshRunnerPresence, seedEligibleInternalRunner, cleanupEligibleInternalRunner } from "./logistics-runner-eligibility.js";
import { cleanupLinkedCaptures, seedLinkedCapture } from "./linked-capture-fixture.js";

const NOW = 1_800_000_000_000;
const PREFIX = "multi-stop-execution-it";
const market = `${PREFIX}-market`;
const origin = `${PREFIX}-sortation`;
const destinations = [`${PREFIX}-consolidation-a`, `${PREFIX}-consolidation-b`];
const groups = [`${PREFIX}-group-a`, `${PREFIX}-group-b`];
const carts = [`${PREFIX}-cart-a`, `${PREFIX}-cart-b`];
const loads = [`${PREFIX}-load-a`, `${PREFIX}-load-b`];
const pallets = [`${PREFIX}-pallet-a`, `${PREFIX}-pallet-b`];
const runner = `${PREFIX}-runner`;
const organization = `${PREFIX}-organization`;
const user = `${PREFIX}-user`;
const operator = `${PREFIX}-operator`;
const plan = `${PREFIX}-plan`;
const iso = (value) => new Date(value).toISOString();
const participant = (id, role) => ({ id, role, source: "header" });
const points = [origin, ...destinations];
let resources;
let service;
let execution;
let clock = NOW;
let challenges = [];

async function rows(query) {
  const result = await resources.db.execute(query);
  return Array.isArray(result) ? result : Array.from(result);
}

function osrmFetch() {
  return async (input) => {
    const count = new URL(String(input)).pathname.split("/").at(-1).split(";").length;
    return Response.json({
      code: "Ok",
      trips: [{ distance: 20_000, duration: 1_200, geometry: { coordinates: Array.from({ length: count }, (_, index) => [3.3 + index / 100, 6.5 + index / 100]) } }],
      waypoints: Array.from({ length: count }, (_, waypoint_index) => ({ waypoint_index })),
    });
  };
}

async function confirm(actor, scope, pointId, action, tripId, key) {
  const issued = scope
    ? await service.issueOperatorCustodyChallenge(scope, pointId, { action, subjects: { palletIds: pallets }, tripId })
    : await service.issueParticipantCustodyChallenge(actor, { action, subjects: { palletIds: pallets }, tripId });
  challenges.push(issued.challengeId);
  clock += 1_000;
  const photo = { ref: `r2://archive/${PREFIX}-${key}.jpg`, capturedAt: clock };
  if (scope) await seedLinkedCapture(resources.client, {
    id: `${PREFIX}-capture-${key}`, subjectKind: "custody-challenge", subjectId: issued.challengeId, pointId,
    userId: user, organizationId: organization, participantId: operator, ...photo,
  });
  const result = scope
    ? await service.confirmOperatorCustody(scope, { proof: { kind: "short-code", challengeId: issued.challengeId, code: issued.code }, photos: [photo], connectivity: "online", idempotencyKey: `${PREFIX}-${key}` })
    : await service.confirmParticipantCustody(actor, { proof: { kind: "short-code", challengeId: issued.challengeId, code: issued.code }, photos: [photo], connectivity: "online", idempotencyKey: `${PREFIX}-${key}` });
  assert.equal(result.state, "confirmed");
}

async function cleanup() {
  if (!resources) return;
  const client = resources.client;
  const like = `%${PREFIX}%`;
  const tripIds = (await client`SELECT id FROM fulfillment_trips WHERE id LIKE ${like}`).map((row) => row.id);
  const cycleIds = (await client`SELECT id FROM fulfillment_payout_cycles WHERE market_id = ${market}`).map((row) => row.id);
  if (cycleIds.length) {
    await client`DELETE FROM fulfillment_payout_cycle_legs WHERE cycle_id = ANY(${cycleIds})`;
    await client`DELETE FROM fulfillment_payout_cycles WHERE id = ANY(${cycleIds})`;
  }
  const settlementIds = tripIds.length ? (await client`SELECT id FROM fulfillment_leg_settlements WHERE trip_id = ANY(${tripIds})`).map((row) => row.id) : [];
  if (settlementIds.length) {
    await client`DELETE FROM fulfillment_ledger_entries WHERE settlement_id = ANY(${settlementIds})`;
    await client`DELETE FROM fulfillment_leg_settlements WHERE id = ANY(${settlementIds})`;
  }
  await client`DELETE FROM fulfillment_outbox WHERE id LIKE ${like} OR aggregate_id LIKE ${like} OR dedupe_key LIKE ${like}`;
  await client`DELETE FROM manual_payout_approvals WHERE worksheet_id LIKE ${like}`;
  if (tripIds.length) await client`DELETE FROM manual_payout_worksheets WHERE trip_id = ANY(${tripIds})`;
  await client`DELETE FROM custody_event_subjects WHERE event_id LIKE ${like}`;
  await client`DELETE FROM custody_events WHERE id LIKE ${like}`;
  if (tripIds.length) await client`DELETE FROM custody_challenges WHERE trip_id = ANY(${tripIds})`;
  if (challenges.length) await client`DELETE FROM custody_challenges WHERE id = ANY(${challenges})`;
  if (tripIds.length) {
    await client`DELETE FROM dispatch_assignments WHERE trip_id = ANY(${tripIds})`;
    await client`DELETE FROM dispatch_offers WHERE trip_id = ANY(${tripIds})`;
    await client`DELETE FROM fulfillment_trip_pallets WHERE trip_id = ANY(${tripIds})`;
    await client`DELETE FROM fulfillment_trip_stops WHERE trip_id = ANY(${tripIds})`;
    await client`DELETE FROM fulfillment_trips WHERE id = ANY(${tripIds})`;
  }
  await client`DELETE FROM execution_plan_approvals WHERE plan_id LIKE ${like}`;
  await client`DELETE FROM execution_plans WHERE id LIKE ${like}`;
  await client`DELETE FROM governance_audit WHERE id LIKE ${like} OR entity_id LIKE ${like}`;
  await client`DELETE FROM packaging_discrepancies WHERE id LIKE ${like}`;
  await client`DELETE FROM second_mile_loads WHERE id = ANY(${loads})`;
  await client`DELETE FROM fulfillment_product_packaging WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM fulfillment_plan_groups WHERE plan_id = ${plan}`;
  await client`DELETE FROM fulfillment_carts WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM delivery_groups WHERE id = ANY(${groups})`;
  await client`DELETE FROM fulfillment_plans WHERE id = ${plan}`;
  await client`DELETE FROM runner_contract_history WHERE id LIKE ${like}`;
  await client`DELETE FROM runner_contracts WHERE id LIKE ${like}`;
  await client`DELETE FROM dispatch_policies WHERE id LIKE ${like}`;
  await cleanupEligibleInternalRunner(client, `${PREFIX}-eligibility`, runner);
  await cleanupLinkedCaptures(client, PREFIX);
  await client`DELETE FROM participant_auth_participant_link WHERE user_id = ${user}`;
  await client`DELETE FROM operator_member WHERE organization_id = ${organization}`;
  await client`DELETE FROM participant_auth_user WHERE id = ${user}`;
  await client`DELETE FROM operator_organization WHERE id = ${organization}`;
  await client`DELETE FROM logistics_network_points WHERE id = ANY(${points})`;
  await client`DELETE FROM market_pallet_policies WHERE market_id = ${market}`;
  await client`DELETE FROM markets WHERE id = ${market}`;
  challenges = [];
}

before(async () => {
  const databaseUrl = await resolveIntegrationDatabase({ envVar: "MULTI_STOP_EXECUTION_TEST_DATABASE_URL" });
  resources = createLogisticsDatabase({ DATABASE_URL: databaseUrl });
  const repository = new PostgresLogisticsRepository(resources.db, undefined, freshRunnerPresence(NOW));
  service = new LogisticsService({ repository, custodySecret: `${PREFIX}-custody-secret`, now: () => clock });
  execution = new MusterExecutionService(resources.db, {
    osrmBaseUrl: "https://osrm.test", routeCache: new PostgresLogisticsRouteCache(resources.db),
    fetchImpl: osrmFetch(), presence: freshRunnerPresence(NOW),
  });
  await cleanup();
  const client = resources.client;
  await client`INSERT INTO markets (id,name,opens_at,closes_at,config,active,created_at,updated_at) VALUES (${market},${PREFIX},'00:00','23:59',${JSON.stringify({ geo: { center: { latitude: 6.5, longitude: 3.3 }, radiusMeters: 100000 } })}::jsonb,true,${iso(NOW)},${iso(NOW)})`;
  await client`INSERT INTO market_pallet_policies (market_id,max_weight_kg,max_volume_cm3,updated_by,updated_at) VALUES (${market},100,100000,'ops:test',${iso(NOW)})`;
  await client`INSERT INTO participant_auth_user (id,name,email,email_verified,created_at,updated_at) VALUES (${user},${PREFIX},${PREFIX + "@example.test"},true,${iso(NOW)},${iso(NOW)})`;
  await client`INSERT INTO operator_organization (id,name,slug,created_at,updated_at) VALUES (${organization},${PREFIX},${PREFIX},${iso(NOW)},${iso(NOW)})`;
  await client`INSERT INTO operator_member (id,organization_id,user_id,role,created_at) VALUES (${`${PREFIX}-member`},${organization},${user},'owner',${iso(NOW)})`;
  await client`INSERT INTO participant_auth_participant_link (user_id,participant_id,linked_at,created_at) VALUES (${user},${operator},${iso(NOW)},${iso(NOW)})`;
  for (const [index, pointId] of points.entries()) await client`INSERT INTO logistics_network_points (id,market_id,organization_id,kind,name,latitude,longitude,operational_state,bag_capacity,usable_volume_cm3,verification,verified_by,verified_at,verification_due_at,created_at,updated_at) VALUES (${pointId},${market},${organization},${index === 0 ? "sortation" : "consolidation"},${pointId},${6.5 + index / 100},${3.3 + index / 100},'active',100,100000,'verified','ops:test',${iso(NOW)},${iso(NOW + 86_400_000)},${iso(NOW)},${iso(NOW)})`;
  for (const pointId of points) await client`INSERT INTO logistics_market_points (point_id,market_id) VALUES (${pointId},${market})`;
  await client`INSERT INTO dispatch_policies (id,market_id,leg,preferred_channel,gig_enabled,preferred_window_ms,all_runner_window_ms,active,created_at,updated_at) VALUES (${`${PREFIX}-policy`},${market},'second-mile','internal',false,120000,480000,true,${iso(NOW)},${iso(NOW)})`;
  await seedEligibleInternalRunner(client, { prefix: `${PREFIX}-eligibility`, runnerId: runner, marketIds: [market], now: NOW });
  await client`INSERT INTO runner_contracts (id,runner_id,leg,channel,active,rate_amount_kobo,rate_weight_amount,rate_weight_unit_kg,rate_distance_km,weight_capacity_kg,volume_capacity_cm3,effective_from,created_at) VALUES (${`${PREFIX}-contract`},${runner},'second-mile','internal',true,100,2,1,2,100,100000,${iso(NOW)},${iso(NOW)})`;
  await client`INSERT INTO fulfillment_plans (id,status,created_at,updated_at) VALUES (${plan},'draft',${iso(NOW)},${iso(NOW)})`;
  for (let index = 0; index < 2; index += 1) {
    await client`INSERT INTO delivery_groups (id,buyer_id,consolidation_point_id,mode,destination,buyer_status,created_at,updated_at) VALUES (${groups[index]},${`${PREFIX}-buyer-${index}`},${destinations[index]},'collection','{"mode":"collection","address":"Public collection"}'::jsonb,'confirmed',${iso(NOW)},${iso(NOW)})`;
    await client`INSERT INTO fulfillment_plan_groups (plan_id,delivery_group_id,sequence) VALUES (${plan},${groups[index]},${index + 1})`;
    await client`INSERT INTO fulfillment_carts (cart_id,delivery_group_id,market_id,buyer_id,payment_status,preparation_status,bag_count,declared_bag_volume_cm3,paid_at,created_at,updated_at) VALUES (${carts[index]},${groups[index]},${market},${`${PREFIX}-buyer-${index}`},'paid','being-prepared',1,1000,${iso(NOW)},${iso(NOW)},${iso(NOW)})`;
    await client`INSERT INTO fulfillment_product_packaging (product_id,cart_id,bag_category_id,bag_category_version,bag_count,length_cm,width_cm,height_cm,max_weight_kg,reference_weight_kg,svg_ref,accepted_at) VALUES (${`${PREFIX}-product-${index}`},${carts[index]},'bag:test',1,1,10,10,10,20,10,'bag.svg',${iso(NOW)})`;
    await client`INSERT INTO second_mile_loads (id,pallet_id,sortation_point_id,consolidation_point_id,market_id,status,weight_capacity_kg,volume_capacity_cm3,declared_bag_count,actual_weight_kg,actual_volume_cm3,sortation_evidence_snapshot,sortation_verified_by,sortation_verified_at,created_at,sealed_at) VALUES (${loads[index]},${pallets[index]},${origin},${destinations[index]},${market},'sealed',100,100000,1,10,1000,'{"evidence":[{"ref":"r2://archive/sealed.jpg"}]}'::jsonb,${operator},${iso(NOW)},${iso(NOW)},${iso(NOW)})`;
    await client`INSERT INTO second_mile_load_carts (load_id,cart_id,sequence,added_at) VALUES (${loads[index]},${carts[index]},1,${iso(NOW)})`;
  }
});

after(async () => {
  try {
    await cleanup();
  } finally {
    await resources.client.end();
  }
});

test("two Pallets unload at different Points and complete one fixed-payable Trip", { timeout: 120_000 }, async () => {
  const scope = await service.operatorScope(user, organization, origin);
  const draft = await execution.create(scope, {
    id: `${PREFIX}-execution`, originPointId: origin, palletIds: pallets,
    stops: destinations.map((pointId, index) => ({ pointId, kind: "consolidation", loadPalletIds: [], unloadPalletIds: [pallets[index]] })),
    runnerId: runner, reason: "Multi-stop manifest verification",
  }, clock);
  const published = await execution.publish(scope, draft.executionPlanId, draft.version, clock);
  const offers = await service.runnerOffers(participant(runner, "runner"), "second-mile");
  const offer = offers.find((candidate) => candidate.tripId === published.tripId);
  assert.ok(offer);
  assert.deepEqual(offer.load.palletIds, pallets);
  await service.acceptRunnerOffer(participant(runner, "runner"), offer.id);
  await confirm(participant(runner, "runner"), null, origin, "load", published.tripId, "load");
  const discrepancy = await service.operatorRecordDiscrepancy(scope, origin, {
    id: `${PREFIX}-discrepancy`, productId: `${PREFIX}-product-0`, cartId: carts[0],
    observed: { bagCount: 1, verifiedWeightKg: 11 }, evidenceRefs: ["r2://archive/multi-stop-discrepancy.jpg"],
  });
  for (let index = 0; index < destinations.length; index += 1) {
    const destinationScope = await service.operatorScope(user, organization, destinations[index]);
    const scopedPallets = [pallets[index]];
    const issued = await service.issueOperatorCustodyChallenge(destinationScope, destinations[index], { action: "consolidation-receipt", subjects: { palletIds: scopedPallets }, tripId: published.tripId });
    challenges.push(issued.challengeId);
    clock += 1_000;
    const photo = { ref: `r2://archive/${PREFIX}-receipt-${index}.jpg`, capturedAt: clock };
    await seedLinkedCapture(resources.client, { id: `${PREFIX}-capture-receipt-${index}`, subjectKind: "custody-challenge", subjectId: issued.challengeId, pointId: destinations[index], userId: user, organizationId: organization, participantId: operator, ...photo });
    await service.confirmOperatorCustody(destinationScope, { proof: { kind: "short-code", challengeId: issued.challengeId, code: issued.code }, photos: [photo], connectivity: "online", idempotencyKey: `${PREFIX}-receipt-${index}` });
    assert.equal((await rows(sql`SELECT COUNT(*)::int AS count FROM fulfillment_carts WHERE cart_id = ${carts[index]} AND preparation_status = 'ready-for-collection'`))[0].count, 1);
    assert.equal((await rows(sql`SELECT status FROM fulfillment_trips WHERE id = ${published.tripId}`))[0].status, index === 0 ? "in-progress" : "completed");
  }
  const worksheetRows = await rows(sql`SELECT * FROM manual_payout_worksheets WHERE trip_id = ${published.tripId}`);
  assert.equal(worksheetRows.length, 1);
  assert.equal(Number(worksheetRows[0].calculated_amount_kobo), offer.fixedRunnerPayableKobo);
  assert.equal(Number(worksheetRows[0].actual_weight_kg), 20);
  assert.equal(worksheetRows[0].actual_distance_km, null);
  assert.equal(worksheetRows[0].status, "pending");
  assert.equal(worksheetRows[0].calculation_snapshot.formula, "accepted fixed whole-trip Runner payable; actuals are reconciliation facts");
  assert.equal((await rows(sql`SELECT COUNT(*)::int AS count FROM fulfillment_leg_settlements WHERE trip_id = ${published.tripId}`))[0].count, 0);
  await service.reviewDiscrepancy("ops:finance", discrepancy.id, "accepted");
  clock += 1_000;
  const review = await service.reviewManualWorksheet("ops:finance", worksheetRows[0].id, {
    category: "second-mile", calculatedAmountKobo: offer.fixedRunnerPayableKobo,
    adjustmentReason: "Reviewed actual variance; accepted whole-trip payable remains due",
    approvalReference: `${PREFIX}-approval`, approvalEvidenceRef: "r2://archive/multi-stop-approval.jpg",
    externalReference: null, externalEvidenceRef: null,
  });
  const assignment = (await rows(sql`SELECT id FROM dispatch_assignments WHERE trip_id = ${published.tripId}`))[0];
  assert.equal(review.settlementId, `fulfillment-settlement:${assignment.id}`);
  assert.equal(review.providerDispatchCreated, false);
  const approval = (await rows(sql`SELECT * FROM manual_payout_approvals WHERE worksheet_id = ${worksheetRows[0].id}`))[0];
  assert.equal(approval.external_payment_reference, null);
  assert.equal(approval.external_payment_evidence_ref, null);
  assert.equal(approval.paid_at, null);
  const messages = [];
  const payout = await runSameDaySecondMilePayoutScheduler(new DrizzleFulfillmentPayoutStore(resources.db), { send: async (body) => { messages.push(JSON.parse(body)); } }, new Date(clock + 1_000));
  assert.equal(payout.cyclesCommitted, 1);
  assert.equal(messages.filter((message) => message.runId === published.tripId).length, 1);
});
