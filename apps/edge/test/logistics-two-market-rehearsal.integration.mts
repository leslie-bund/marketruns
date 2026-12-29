import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { SellerTripListSchema } from "@market-runs/proto";
import { resolveIntegrationDatabase } from "../../../packages/test-db/src/integration-db.js";
import { createLogisticsDatabase } from "../src/logistics/db.js";
import { LogisticsService } from "../src/logistics/service.js";
import { PostgresLogisticsRepository } from "../src/logistics/repository.js";
import { PostgresCheckoutRepository } from "../src/logistics/checkout-repository.js";
import { FulfillmentCheckoutService } from "../src/logistics/checkout-service.js";
import { PostgresLogisticsRouteCache } from "../src/logistics/postgres-route-cache.js";
import { runPostgresScheduledLogisticsAutomation } from "../src/logistics/automation.js";
import { measureSortationCart, secondMileOperatorRoutes } from "../src/logistics/second-mile.js";
import { MusterExecutionService } from "../src/logistics/muster-execution.js";
import { cleanupEligibleInternalRunner, freshRunnerPresence, seedEligibleInternalRunner } from "./logistics-runner-eligibility.js";
import { cleanupLinkedCaptures, seedLinkedCapture } from "./linked-capture-fixture.js";
import {
  FINAL_ORDER_DISPUTE_WINDOW_MS,
  DrizzleFinalOrderStore,
  openFinalOrderDispute,
  resolveFinalOrderDispute,
  runFinalOrderSettlementScheduler,
} from "../src/logistics/order-settlement.js";
import {
  DrizzleFulfillmentPayoutStore,
  runSameDaySecondMilePayoutScheduler,
  runWeeklyPayoutScheduler,
  settleCompletedRunnerAssignment,
} from "../src/logistics/payouts.js";

const NOW = 1_800_000_000_000;
const TEST_TIMEOUT_MS = Number(process.env.LOGISTICS_TEST_TIMEOUT_MS ?? 120_000);
const PREFIX = "logistics-two-market-rehearsal-it";
const SECRET = "logistics-two-market-rehearsal-custody-secret";
const TOKEN = "logistics-two-market-rehearsal-muster-token";
const markets = [`${PREFIX}-market-a`, `${PREFIX}-market-b`];
const emptyMarket = `${PREFIX}-empty-market`;
const buyer = `${PREFIX}-buyer`;
const sellers = [`${PREFIX}-seller-a`, `${PREFIX}-seller-b`];
const stores = [`${PREFIX}-store-a`, `${PREFIX}-store-b`];
const listings = [`${PREFIX}-listing-a`, `${PREFIX}-listing-b`];
const products = [`${PREFIX}-product-a`, `${PREFIX}-product-b`];
const carts = [`${PREFIX}-cart-a`, `${PREFIX}-cart-b`];
const paymentsRefs = [`${PREFIX}-payment-a`, `${PREFIX}-payment-b`];
const sortation = `${PREFIX}-shared-sortation`;
const consolidation = `${PREFIX}-consolidation`;
const replannedConsolidation = `${PREFIX}-replanned-consolidation`;
const secondMileRoute = `${PREFIX}-second-mile-route`;
const organization = `${PREFIX}-organization`;
const user = `${PREFIX}-user`;
const member = `${PREFIX}-member`;
const operatorParticipant = `${PREFIX}-operator`;
const runners = {
  first: `${PREFIX}-runner-first`,
  second: `${PREFIX}-runner-second`,
  last: `${PREFIX}-runner-last`,
};
const group = `group:${carts[0]}`;
const plan = `plan:${carts[0]}`;
const loads = [];
const pallets = [];
const secondTrips = [];
const iso = (value) => new Date(value).toISOString();
const textArray = (values) => `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
const participant = (id, role) => ({ id, role, source: "header" });
const ops = `${PREFIX}-ops`;

let databaseUrl;
let resources;
let repository;
let service;
let checkout;
let clock = NOW;
let quoteSequence = 0;
let challenges = [];
let lastMileTrip;
let paidCheckoutCompleted = false;
let secondMileCompleted = false;
let handoffCompleted = false;
let finalSettlementCompleted = false;
const liveCarts = new Map();
const holds = new Map();
const presence = freshRunnerPresence(NOW);
const cartFinalizations = [];
const holdBindings = [];

async function rows(query) {
  const result = await resources.db.execute(query);
  return Array.isArray(result) ? result : Array.from(result);
}

async function fixtureRows(table, column, values) {
  return resources.client.unsafe(`SELECT * FROM ${table} WHERE ${column} = ANY($1::text[])`, [values]);
}

async function cleanup() {
  const client = resources.client;
  const like = `%${PREFIX}%`;
  const eventLike = `custody-event:${PREFIX}%`;
  const payoutCycles = await client`SELECT id FROM fulfillment_payout_cycles WHERE market_id = ANY(${[...markets, emptyMarket]})`;
  const payoutCycleIds = payoutCycles.map((row) => row.id);
  if (payoutCycleIds.length) {
    await client`DELETE FROM fulfillment_payout_cycle_legs WHERE cycle_id = ANY(${payoutCycleIds})`;
    await client`DELETE FROM fulfillment_payout_cycles WHERE id = ANY(${payoutCycleIds})`;
  }
  const tripRows = await client`SELECT id FROM fulfillment_trips WHERE id LIKE ${like}`;
  const tripIds = tripRows.map((row) => row.id);
  const legSettlementIds = tripIds.length ? (await client`SELECT id FROM fulfillment_leg_settlements WHERE trip_id = ANY(${tripIds})`).map((row) => row.id) : [];
  if (legSettlementIds.length) {
    await client`DELETE FROM fulfillment_ledger_entries WHERE settlement_id = ANY(${legSettlementIds})`;
    await client`DELETE FROM fulfillment_leg_settlements WHERE id = ANY(${legSettlementIds})`;
  }
  const settlementIds = (await client`SELECT id FROM fulfillment_order_settlements WHERE cart_id = ANY(${carts})`).map((row) => row.id);
  if (settlementIds.length) await client`DELETE FROM fulfillment_order_ledger_entries WHERE settlement_id = ANY(${settlementIds})`;
  await client`DELETE FROM fulfillment_order_settlements WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM fulfillment_order_disputes WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM fulfillment_final_handoffs WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM fulfillment_outbox WHERE id LIKE ${like} OR aggregate_id LIKE ${like} OR dedupe_key LIKE ${like}`;
  await client`DELETE FROM custody_event_subjects WHERE event_id LIKE ${eventLike}`;
  await client`DELETE FROM custody_events WHERE id LIKE ${eventLike}`;
  if (challenges.length) await client`DELETE FROM custody_challenges WHERE id = ANY(${challenges})`;
  await client`DELETE FROM custody_challenges WHERE issued_by_actor_id = ANY(${[...Object.values(runners), ...sellers, operatorParticipant]})`;
  if (tripIds.length) {
    await client`DELETE FROM manual_payout_worksheets WHERE trip_id = ANY(${tripIds})`;
    await client`DELETE FROM dispatch_assignments WHERE trip_id = ANY(${tripIds})`;
    await client`DELETE FROM dispatch_offers WHERE trip_id = ANY(${tripIds})`;
    await client`DELETE FROM fulfillment_trip_pallets WHERE trip_id = ANY(${tripIds})`;
    await client`DELETE FROM fulfillment_trip_stops WHERE trip_id = ANY(${tripIds})`;
    await client`DELETE FROM fulfillment_route_revisions WHERE trip_id = ANY(${tripIds})`;
  }
  await client`DELETE FROM fulfillment_trips WHERE id LIKE ${like}`;
  await client`DELETE FROM execution_plan_approvals WHERE plan_id LIKE ${like} OR plan_id LIKE ${`execution:home-consolidation:group:${PREFIX}%`}`;
  await client`DELETE FROM execution_plans WHERE id LIKE ${like} OR id LIKE ${`execution:home-consolidation:group:${PREFIX}%`}`;
  await client`DELETE FROM logistics_routes WHERE id LIKE ${like}`;
  await client`DELETE FROM logistics_route_cache WHERE cache_key LIKE ${like}`;
  await client`DELETE FROM packaging_discrepancies WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM second_mile_load_carts WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM second_mile_loads WHERE id LIKE ${like}`;
  await client`DELETE FROM fulfillment_cart_paths WHERE cart_id = ANY(${carts})`;
  await cleanupLinkedCaptures(client, PREFIX);
  await client`DELETE FROM sortation_cart_measurements WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM fulfillment_product_packaging WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM fulfillment_checkout_holds WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM fulfillment_checkout_quotes WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM fulfillment_plan_groups WHERE delivery_group_id = ${group}`;
  await client`DELETE FROM fulfillment_carts WHERE cart_id = ANY(${carts})`;
  await client`DELETE FROM delivery_groups WHERE id = ${group}`;
  await client`DELETE FROM fulfillment_plans WHERE id = ${plan}`;
  await client`DELETE FROM archived_products WHERE id = ANY(${products})`;
  await client`DELETE FROM seller_listings WHERE id = ANY(${listings})`;
  await client`DELETE FROM stores WHERE id = ANY(${stores})`;
  await client`DELETE FROM runner_contract_history WHERE id LIKE ${PREFIX + "-contract-%"}`;
  await client`DELETE FROM runner_contracts WHERE id LIKE ${PREFIX + "-contract-%"}`;
  for (const [leg, runnerId] of Object.entries(runners).reverse()) {
    await cleanupEligibleInternalRunner(client, `${PREFIX}-${leg}-eligibility`, runnerId, { sharedPool: leg !== "first" });
  }
  await client`DELETE FROM dispatch_policies WHERE id LIKE ${PREFIX + "-policy-%"}`;
  await client`DELETE FROM fulfillment_payout_schedules WHERE market_id = ${emptyMarket}`;
  await client`DELETE FROM governance_audit WHERE actor_id = ${ops} OR entity_id LIKE ${like}`;
  await client`DELETE FROM participant_auth_participant_link WHERE user_id = ${user}`;
  await client`DELETE FROM operator_member WHERE id = ${member}`;
  await client`DELETE FROM participant_auth_user WHERE id = ${user}`;
  await client`DELETE FROM operator_organization WHERE id = ${organization}`;
  await client`DELETE FROM logistics_network_points WHERE id = ANY(${[sortation, consolidation, replannedConsolidation]})`;
  await client`DELETE FROM market_pallet_policies WHERE market_id = ANY(${[...markets, emptyMarket]})`;
  await client`DELETE FROM markets WHERE id = ANY(${[...markets, emptyMarket]})`;
  challenges = [];
  liveCarts.clear();
  holds.clear();
  cartFinalizations.length = 0;
  holdBindings.length = 0;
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

async function automate(now = clock) {
  return runPostgresScheduledLogisticsAutomation({
    db: resources.db,
    now,
    osrmBaseUrl: "https://osrm.test",
    fetchImpl: osrmFetch(),
    presence,
  });
}

function pointWrite(id, kind) {
  return {
    id,
    kind,
    name: id,
    location: { latitude: kind === "sortation" ? 6.5 : 6.51, longitude: kind === "sortation" ? 3.3 : 3.31 },
    operationalState: "active",
    bagCapacity: 100,
    usableVolumeCm3: 100_000,
    verification: "verified",
    verifiedBy: ops,
    verifiedAt: NOW - 20_000,
    verificationDueAt: NOW + 86_400_000,
    marketIds: [...markets],
    organizationId: organization,
  };
}

function routeWrite() {
  return {
    id: secondMileRoute,
    version: 1,
    leg: "second-mile",
    originPointId: sortation,
    destinationPointId: consolidation,
    geometry: { type: "LineString", coordinates: [[3.3, 6.5], [3.31, 6.51]] },
    distanceMeters: 10_000,
    durationMs: 600_000,
    stops: [
      { id: `${PREFIX}-route-stop-sortation`, sequence: 1, kind: "sortation", pointId: sortation, location: { latitude: 6.5, longitude: 3.3 } },
      { id: `${PREFIX}-route-stop-consolidation`, sequence: 2, kind: "consolidation", pointId: consolidation, location: { latitude: 6.51, longitude: 3.31 } },
    ],
    active: true,
    marketIds: [...markets],
  };
}

function packaging(index) {
  return {
    bagCategoryId: `${PREFIX}-bag-${index}`,
    bagCategoryVersion: 1,
    bagCount: index + 1,
    lengthCm: 10 + index,
    widthCm: 11 + index,
    heightCm: 12 + index,
    maxWeightKg: 20,
    referenceWeightKg: 5 + index,
    svgRef: `${PREFIX}-bag-${index}.svg`,
  };
}

function liveCart(index) {
  const pack = packaging(index);
  return {
    id: carts[index],
    market: markets[index],
    products: [{
      id: products[index],
      intentId: `${PREFIX}-intent-${index}`,
      shopItem: index === 0 ? "Tomatoes" : "Yams",
      quantity: 1,
      unit: index === 0 ? "crate" : "bag",
      priceKobo: index === 0 ? 5_000 : 7_000,
      sellerName: `Seller ${index}`,
      storeId: stores[index],
      sellerParticipantId: sellers[index],
      sellerListingId: listings[index],
      bagCategoryId: pack.bagCategoryId,
      bagCount: pack.bagCount,
      packaging: pack,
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
  holds.set(paymentsRefs[index], {
    id: `hold:${paymentsRefs[index]}`,
    txRef: paymentsRefs[index],
    providerTxId: `provider:${paymentsRefs[index]}`,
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

async function confirmCustody(actor, scope, input, key) {
  const issued = scope
    ? await service.issueOperatorCustodyChallenge(scope, input.pointId, input.challenge)
    : await service.issueParticipantCustodyChallenge(actor, input.challenge);
  challenges.push(issued.challengeId);
  clock += 1_000;
  const photo = { ref: `r2://archive/${PREFIX}-${key}.jpg`, capturedAt: clock };
  if (scope) await seedLinkedCapture(resources.client, {
    id: `${PREFIX}-capture-${key}`, subjectKind: "custody-challenge", subjectId: issued.challengeId, pointId: input.pointId,
    userId: scope.userId, organizationId: scope.organizationId, participantId: scope.participantId, ...photo,
  });
  const confirmation = {
    proof: { kind: "short-code", challengeId: issued.challengeId, code: issued.code },
    photos: [photo],
    connectivity: "online",
    idempotencyKey: `${PREFIX}-${key}`,
  };
  const result = scope
    ? await service.confirmOperatorCustody(scope, confirmation)
    : await service.confirmParticipantCustody(actor, confirmation);
  assert.equal(result.state, "confirmed");
  return { result, confirmation, actor, scope };
}

async function retryCustody(call) {
  const result = call.scope
    ? await service.confirmOperatorCustody(call.scope, call.confirmation)
    : await service.confirmParticipantCustody(call.actor, call.confirmation);
  assert.equal(result.eventId, call.result.eventId);
  assert.equal(result.idempotent, true);
}

async function seal(loadId, suffix) {
  const evidence = { ref: `r2://archive/${PREFIX}-seal-${suffix}.jpg`, capturedAt: clock };
  await seedLinkedCapture(resources.client, {
    id: `${PREFIX}-capture-seal-${suffix}`, subjectKind: "load", subjectId: loadId, pointId: sortation,
    userId: user, organizationId: organization, participantId: operatorParticipant, ...evidence,
  });
  const edge = new Hono();
  edge.route("/operator/logistics", secondMileOperatorRoutes({ musterInternalToken: TOKEN, now: () => clock }));
  const response = await edge.fetch(new Request(`http://edge/operator/logistics/points/${sortation}/loads/${loadId}/seal`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
      "x-muster-user-id": user,
      "x-muster-organization-id": organization,
      "x-muster-point-id": sortation,
    },
    body: JSON.stringify({
      evidence: [evidence],
      discrepancies: [],
    }),
  }), { DATABASE_URL: databaseUrl });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

before(async () => {
  databaseUrl = await resolveIntegrationDatabase({ envVar: "LOGISTICS_TWO_MARKET_TEST_DATABASE_URL" });
  resources = createLogisticsDatabase({ DATABASE_URL: databaseUrl });
  repository = new PostgresLogisticsRepository(resources.db, undefined, presence);
  service = new LogisticsService({ repository, custodySecret: SECRET, now: () => clock });
  const checkoutRepository = new PostgresCheckoutRepository(resources.db);
  checkout = new FulfillmentCheckoutService({
    repository: checkoutRepository,
    carts: {
      read: async (cartId) => liveCarts.get(cartId),
      finalize: async (request) => {
        cartFinalizations.push(request.cartId);
        liveCarts.delete(request.cartId);
        return { cartId: request.cartId, status: "finalized", finalizedAt: clock };
      },
    },
    payments: {
      verifyHold: async (paymentRef) => holds.get(paymentRef),
      bindHold: async (paymentRef, input) => {
        holdBindings.push(input.cartId);
        holds.get(paymentRef).runId = `fulfillment-cart:${input.cartId}`;
      },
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
    await client`INSERT INTO markets (id,name,opens_at,closes_at,config,active,created_at,updated_at) VALUES (${markets[index]},${"Rehearsal Market " + index},${"00:00"},${"23:59"},${JSON.stringify({ closeAt: NOW + 28_800_000, bufferMs: 0, geo: { center: { latitude: 6.5, longitude: 3.3 }, radiusMeters: 100000 }, fulfillmentPricing: { sortationPerBagKobo: 100, deliveryMargin: { fixedKobo: 250, bps: 500 } } })}::jsonb,true,${iso(NOW-20000)},${iso(NOW-20000)})`;
    await client`INSERT INTO stores (id,seller_id,market_id,name,exchange_point,pickup_address,pickup_latitude,pickup_longitude,pickup_instructions,joined_at) VALUES (${stores[index]},${sellers[index]},${markets[index]},${"Store " + index},${"Exchange " + index},${"Private seller contact " + index},${6.49 + index/100},${3.29 + index/100},${"Private pickup instructions"},${iso(NOW-20000)})`;
    await client`INSERT INTO seller_listings (id,seller_id,store_id,market_id,name,fulfillment,bag_category_id,bag_category_version,state,created_at,updated_at) VALUES (${listings[index]},${sellers[index]},${stores[index]},${markets[index]},${"Listing " + index},${index === 0 ? "runner-pickup" : "seller-self-submit"},${PREFIX + "-bag-" + index},1,'active',${iso(NOW-20000)},${iso(NOW-20000)})`;
    await client`INSERT INTO archived_products (id,intent_id,cart_id,store_id,market_id,buyer_id,seller_participant_id,final_price_kobo,quantity,retirement_reason,final_state,retired_at) VALUES (${products[index]},${PREFIX + "-intent-" + index},${carts[index]},${stores[index]},${markets[index]},${buyer},${sellers[index]},${index === 0 ? 5000 : 7000},1,'accepted',${JSON.stringify({ id: products[index], status: "accepted" })}::jsonb,${iso(NOW-10000)})`;
  }
  await client`INSERT INTO participant_auth_user (id,name,email,email_verified,created_at,updated_at) VALUES (${user},'Rehearsal Operator',${PREFIX + "@example.test"},true,${iso(NOW-20000)},${iso(NOW-20000)})`;
  await client`INSERT INTO operator_organization (id,name,slug,created_at,updated_at) VALUES (${organization},'Rehearsal Operators',${PREFIX},${iso(NOW-20000)},${iso(NOW-20000)})`;
  await client`INSERT INTO operator_member (id,organization_id,user_id,role,created_at) VALUES (${member},${organization},${user},'owner',${iso(NOW-20000)})`;
  await client`INSERT INTO participant_auth_participant_link (user_id,participant_id,linked_at,created_at) VALUES (${user},${operatorParticipant},${iso(NOW-20000)},${iso(NOW-20000)})`;
  for (const market of markets) {
    for (const leg of ["first-mile", "second-mile", "last-mile"]) {
      await service.saveDispatchPolicy(ops, { id: `${PREFIX}-policy-${market}-${leg}`, marketId: market, leg, preferredChannel: "internal", gigEnabled: false });
    }
  }
  for (const marketId of markets) {
    await service.saveMarketPalletPolicy(ops, { marketId, maxWeightKg: 20, maxVolumeCm3: 100_000, maxCartCount: null, maxBagCount: null });
  }
  for (const [leg, runnerId] of Object.entries(runners)) {
    await seedEligibleInternalRunner(client, {
      prefix: `${PREFIX}-${leg}-eligibility`, runnerId, marketIds: markets, now: NOW - 20_000,
      ...(leg === "first" ? {} : { sharePoolFrom: `${PREFIX}-first-eligibility` }),
    });
  }
  await service.saveRunnerContract(ops, { id: `${PREFIX}-contract-first`, runnerId: runners.first, leg: "first-mile", channel: "internal", fixedConsignmentFeeKobo: 1_000, effectiveFrom: NOW - 20_000 });
  await service.saveRunnerContract(ops, { id: `${PREFIX}-contract-second`, runnerId: runners.second, leg: "second-mile", channel: "internal", rate: { amountKobo: 100, weightAmount: 2, weightUnitKg: 1, distanceKm: 2 }, weightCapacityKg: 20, volumeCapacityCm3: 100_000, effectiveFrom: NOW - 20_000 });
  await service.saveRunnerContract(ops, { id: `${PREFIX}-contract-last`, runnerId: runners.last, leg: "last-mile", channel: "internal", floorRate: { baseKobo: 1_000, perKilometerKobo: 100, perMinuteKobo: 10 }, bagCapacity: 10, effectiveFrom: NOW - 20_000 });
});

after(async () => {
  await cleanup();
  await cleanup();
  const remaining = await resources.client`SELECT COUNT(*)::int AS count FROM fulfillment_carts WHERE cart_id = ANY(${carts})`;
  assert.equal(remaining[0].count, 0);
  await resources.client.end();
});

test("connected two-Market replacement rehearsal", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  await t.test("1 provisioning gate and explicit shared infrastructure", async () => {
    const gate = { marketIds: markets, expectedSharedSortationPointId: sortation };
    const before = await service.checkRehearsalProvisioning(gate);
    assert.equal(before.ready, false);
    for (const code of ["missing-consolidation", "missing-route", "missing-sortation"]) {
      assert.equal(before.failureCodes.includes(code), true, code);
    }
    const provisioned = await service.provisionRehearsalFixture(ops, {
      ...gate,
      sharedSortationPoint: pointWrite(sortation, "sortation"),
      consolidationPoint: pointWrite(consolidation, "consolidation"),
      palletPolicies: markets.map((marketId) => ({ marketId, maxWeightKg: 20, maxVolumeCm3: 100_000, maxCartCount: null, maxBagCount: null })) as never,
    });
    assert.equal(provisioned.provisioning.ready, true);
    assert.deepEqual(provisioned.sharedSortationPoint.marketIds, markets);
    assert.deepEqual(provisioned.provisioning.marketIds, markets);
    await resources.client`UPDATE logistics_network_points SET daily_rent_kobo = 1000, minimum_storage_kobo = 500, storage_margin_snapshot = ${JSON.stringify({ fixedKobo: 50, bps: 100 })}::jsonb WHERE id = ${consolidation}`;
    console.log(`REHEARSAL 1 PASS ready=false (${before.failureCodes.join(",")}) then ready=true; shared Sortation=${sortation}`);
  });

  await t.test("2 independent paid Market Carts and mixed submission", async () => {
    liveCarts.set(carts[0], liveCart(0));
    liveCarts.set(carts[1], liveCart(1));
    const destination = { mode: "home", address: "Buyer home", location: { latitude: 6.52, longitude: 3.32 } };
    let quoteA;
    try {
      quoteA = await checkout.quote(buyer, { cartId: carts[0], destination });
    } catch (error) {
      if (error instanceof TypeError && error.message.includes("BigInt")) {
        console.error("REHEARSAL 2 FAIL Postgres quote persistence rejected pricing.secondMile.normalizedAverageRate BigInt numerator/denominator");
      }
      throw error;
    }
    createHold(0, quoteA.totalKobo);
    const commandA = { cartId: carts[0], quoteId: quoteA.quoteId, paymentRefs: [paymentsRefs[0]] };
    await checkout.checkout(buyer, commandA);
    const quoteB = await checkout.quote(buyer, { cartId: carts[1], destination: { ...destination, sortationPointId: sortation }, deliveryGroupId: quoteA.deliveryGroupId });
    createHold(1, quoteB.totalKobo);
    const commandB = { cartId: carts[1], quoteId: quoteB.quoteId, paymentRefs: [paymentsRefs[1]] };
    await checkout.checkout(buyer, commandB);
    assert.equal(quoteB.deliveryGroupId, quoteA.deliveryGroupId);
    assert.notEqual(quoteA.totalKobo, quoteB.totalKobo);
    const retryA = await checkout.checkout(buyer, commandA);
    assert.deepEqual(retryA, { deliveryGroupId: group, status: "confirmed", goodsKobo: quoteA.goodsKobo, deliveryKobo: quoteA.deliveryKobo, totalKobo: quoteA.totalKobo });
    const retryB = await checkout.checkout(buyer, commandB);
    assert.deepEqual(retryB, { deliveryGroupId: group, status: "confirmed", goodsKobo: quoteB.goodsKobo, deliveryKobo: quoteB.deliveryKobo, totalKobo: quoteB.totalKobo });
    const storedCarts = await rows(sql`SELECT * FROM fulfillment_carts WHERE delivery_group_id = ${group} ORDER BY cart_id`);
    assert.deepEqual(storedCarts.map((cart) => cart.market_id), markets);
    assert.equal(storedCarts.every((cart) => cart.payment_status === "paid"), true);
    const storedHolds = await rows(sql`SELECT * FROM fulfillment_checkout_holds WHERE cart_id = ANY(${textArray(carts)}::text[]) ORDER BY cart_id`);
    assert.deepEqual(storedHolds.map((hold) => [hold.cart_id, hold.payment_ref]), [[carts[0], paymentsRefs[0]], [carts[1], paymentsRefs[1]]]);
    const quotes = await Promise.all(carts.map((cart) => new PostgresCheckoutRepository(resources.db).quoteByCart(cart)));
    assert.equal(quotes[0].snapshot.runnerPickupStoreIds.length, 1);
    assert.equal(quotes[0].snapshot.pricingInput.firstMile.consignmentCount, 1);
    assert.equal(quotes[1].snapshot.firstMileRoute, null);
    assert.equal(quotes[1].snapshot.pricingInput.firstMile.consignmentCount, 0);
    assert.equal(quotes[1].snapshot.pricingInput.firstMile.fixedFeePerConsignmentKobo, 0);
    const trips = await rows(sql`SELECT id,leg FROM fulfillment_trips WHERE id LIKE ${`trip:%${PREFIX}%`} ORDER BY id`);
    assert.equal(trips.some((trip) => trip.id === `trip:first-mile:${carts[0]}`), true);
    assert.equal(trips.some((trip) => trip.id === `trip:first-mile:${carts[1]}`), false);
    assert.equal(cartFinalizations.filter((cart) => cart === carts[0]).length, 1);
    assert.equal(cartFinalizations.filter((cart) => cart === carts[1]).length, 1);
    assert.deepEqual(holdBindings.sort(), [...carts].sort());
    paidCheckoutCompleted = true;
    console.log(`REHEARSAL 2 PASS group=${group}; Markets=${markets.join(",")}; holds=${paymentsRefs.join(",")}; self-submit first-mile fee/job=0/none`);
  });

  await t.test("3 real custody, seal, consolidation receipt, and buyer safety", async () => {
    if (!paidCheckoutCompleted) {
      console.log("REHEARSAL 3 BLOCKED real paid checkout failed; no custody/seal/receipt/readiness assertion executed");
      t.skip("BLOCKED: real paid checkout failed before Custody/Second-Mile commands; see item 2 BigInt serialization error");
      return;
    }
    await assert.rejects(service.lockDeliveryGroup(ops, group), (error) => error.code === "group-not-ready");
    await automate();
    const firstOffers = await service.runnerOffers(participant(runners.first, "runner"), "first-mile");
    assert.equal(firstOffers.length, 1);
    await service.acceptRunnerOffer(participant(runners.first, "runner"), firstOffers[0].id);
    const sellerTrips = SellerTripListSchema.parse({ trips: await service.sellerTrips(participant(sellers[0], "seller")) });
    assert.deepEqual(sellerTrips.trips.map((trip) => ({ tripId: trip.tripId, productIds: trip.productIds })), [{
      tripId: `trip:first-mile:${carts[0]}`, productIds: [products[0]],
    }]);
    const sellerChallenge = await service.issueParticipantCustodyChallenge(participant(sellers[0], "seller"), {
      action: "pickup", subjects: { productIds: [products[0]] }, tripId: `trip:first-mile:${carts[0]}`,
    });
    assert.ok(sellerChallenge.qrPayload.length > 0);
    assert.deepEqual(await service.sellerTrips(participant(sellers[1], "seller")), []);
    const runner = participant(runners.first, "runner");
    await confirmCustody(runner, null, { challenge: { action: "pickup", subjects: { cartIds: [carts[0]] }, tripId: `trip:first-mile:${carts[0]}` } }, "first-pickup");
    const seller = participant(sellers[1], "seller");
    await confirmCustody(seller, null, { challenge: { action: "pickup", subjects: { cartIds: [carts[1]] } } }, "self-submit");
    const sortationScope = await service.operatorScope(user, organization, sortation);
    for (let index = 0; index < carts.length; index += 1) {
      const receipt = await confirmCustody(null, sortationScope, {
        pointId: sortation,
        challenge: {
          action: "sortation-receipt", subjects: { cartIds: [carts[index]] },
          ...(index === 0 ? { tripId: `trip:first-mile:${carts[0]}` } : {}),
        },
      }, `sortation-receipt-${index}`);
      if (index === 0) await retryCustody(receipt);
    }
    assert.equal((await rows(sql`SELECT id FROM second_mile_loads WHERE sortation_point_id = ${sortation}`)).length, 0);
    for (let index = 0; index < carts.length; index += 1) {
      const evidence = { ref: `r2://archive/${PREFIX}-measurement-${index}.jpg`, capturedAt: clock };
      await seedLinkedCapture(resources.client, {
        id: `${PREFIX}-capture-measurement-${index}`, subjectKind: "cart", subjectId: carts[index], pointId: sortation,
        userId: user, organizationId: organization, participantId: operatorParticipant, ...evidence,
      });
      const measurement = await measureSortationCart(resources.db, sortationScope, sortation, carts[index], {
        actualWeightKg: index === 0 ? 8 : 4.5,
        actualVolumeCm3: index === 0 ? 1500 : 1000,
        evidence: [evidence],
      }, clock, undefined, presence);
      assert.equal(measurement.idempotent, false);
    }
    const assignedLoads = await rows(sql`SELECT id,pallet_id,declared_bag_count FROM second_mile_loads WHERE sortation_point_id = ${sortation} ORDER BY created_at,id`);
    assert.equal(assignedLoads.length, 1);
    assert.equal(assignedLoads[0].declared_bag_count, 3);
    loads.push(...assignedLoads.map((load) => load.id));
    pallets.push(...assignedLoads.map((load) => load.pallet_id));
    const assignedTrips = await rows(sql`SELECT id FROM fulfillment_trips WHERE second_mile_load_id = ${loads[0]}`);
    assert.equal(assignedTrips.length, 1);
    const sealed = await seal(loads[0], "shared");
    assert.equal(sealed.status, "sealed");
    assert.equal(sealed.actualWeightKg, 12.5);
    assert.equal(sealed.actualVolumeCm3, 2500);
    const retry = await seal(loads[0], "shared");
    assert.equal(retry.idempotent, true);
    await automate();
    const execution = new MusterExecutionService(resources.db, {
      osrmBaseUrl: "https://osrm.test",
      routeCache: new PostgresLogisticsRouteCache(resources.db),
      fetchImpl: osrmFetch(),
      presence,
    });
    const draft = await execution.create(sortationScope, {
      id: `${PREFIX}-execution-shared`,
      originPointId: sortation,
      palletIds: [pallets[0]],
      stops: [{ pointId: consolidation, kind: "consolidation", loadPalletIds: [], unloadPalletIds: [pallets[0]] }],
      runnerId: runners.second,
      reason: "Underfilled Pallet coordinated by Muster",
    }, clock);
    const published = await execution.publish(sortationScope, draft.executionPlanId, draft.version, clock);
    assert.equal(published.offer.runnerId, runners.second);
    secondTrips.push(published.tripId);
    const runnerActor = participant(runners.second, "runner");
    const secondOffers = await service.runnerOffers(runnerActor, "second-mile");
    assert.equal(secondOffers.length, 1);
    assert.deepEqual(secondOffers[0].capacity, { used: 12.5, limit: 20, unit: "kg" });
    await service.acceptRunnerOffer(runnerActor, secondOffers[0].id);
    await confirmCustody(runnerActor, null, { challenge: { action: "load", subjects: { palletIds: [pallets[0]] }, tripId: secondTrips[0] } }, "second-load-shared");
    const consolidationScope = await service.operatorScope(user, organization, consolidation);
    await confirmCustody(null, consolidationScope, { pointId: consolidation, challenge: { action: "consolidation-receipt", subjects: { palletIds: [pallets[0]] }, tripId: secondTrips[0] } }, "second-receipt-shared");
    const received = await rows(sql`SELECT id,status,received_at FROM second_mile_loads WHERE id = ANY(${textArray(loads)}::text[]) ORDER BY id`);
    assert.equal(received.length, 1);
    assert.equal(received.every((load) => load.status === "received" && load.received_at !== null), true);
    const ready = await rows(sql`SELECT cart_id,preparation_status,ready_at FROM fulfillment_carts WHERE cart_id = ANY(${textArray(carts)}::text[])`);
    assert.equal(ready.every((cart) => cart.preparation_status === "ready-for-collection" && cart.ready_at !== null), true);
    const beforeReplan = await service.buyerDeliveryGroup(participant(buyer, "buyer"), group);
    await service.savePoint(ops, pointWrite(replannedConsolidation, "consolidation"));
    const replanned = await execution.changeHomeConsolidation(consolidationScope, group, replannedConsolidation, clock);
    assert.equal(replanned.chargeChanged, false);
    assert.equal(replanned.consolidationPointId, replannedConsolidation);
    assert.ok(replanned.arrivalAt <= beforeReplan.etaRange.latestAt);
    await assert.rejects(execution.changeHomeConsolidation(consolidationScope, group, replannedConsolidation, clock), (error) => error.code === "not-found");
    const projection = await service.buyerDeliveryGroup(participant(buyer, "buyer"), group);
    assert.deepEqual(projection.charges, beforeReplan.charges);
    assert.deepEqual(projection.etaRange, { earliestAt: replanned.arrivalAt, latestAt: replanned.arrivalAt });
    const serialized = JSON.stringify(projection);
    assert.deepEqual(Object.keys(projection), ["deliveryGroupId", "status", "destination", "charges", "etaRange", "collectionAvailableFrom", "prepaidStorageEndsAt", "actionRequired", "updatedAt"]);
    for (const forbidden of ["pallet", "route", "geometry", "seller", "contact", "margin", "runner", "sortation", "worksheet", "Private"]) {
      assert.equal(serialized.toLowerCase().includes(forbidden.toLowerCase()), false, forbidden);
    }
    const cancelledDraft = await execution.create(consolidationScope, {
      id: `${PREFIX}-execution-cancelled-transfer`,
      originPointId: consolidation,
      palletIds: pallets,
      stops: [{ pointId: replannedConsolidation, kind: "consolidation", loadPalletIds: [], unloadPalletIds: pallets }],
      runnerId: runners.second,
      reason: "Accepted transfer cancelled before work",
      cancellationAmountKobo: 250,
    }, clock);
    const cancelledPublication = await execution.publish(consolidationScope, cancelledDraft.executionPlanId, cancelledDraft.version, clock);
    const cancelledOffer = (await service.runnerOffers(runnerActor, "second-mile")).find((offer) => offer.tripId === cancelledPublication.tripId);
    assert.ok(cancelledOffer);
    await service.acceptRunnerOffer(runnerActor, cancelledOffer.id);
    const cancelled = await execution.cancel(consolidationScope, cancelledDraft.executionPlanId, cancelledDraft.version, clock);
    assert.equal(cancelled.cancellationAmountKobo, 250);
    const cancellationSettlement = await rows(sql`SELECT id,accepted_runner_payable_kobo FROM fulfillment_leg_settlements WHERE id = ${cancelled.cancellationSettlementId}`);
    assert.deepEqual(cancellationSettlement.map((row) => Number(row.accepted_runner_payable_kobo)), [250]);
    const transferDraft = await execution.create(consolidationScope, {
      id: `${PREFIX}-execution-home-transfer`,
      originPointId: consolidation,
      palletIds: pallets,
      stops: [{ pointId: replannedConsolidation, kind: "consolidation", loadPalletIds: [], unloadPalletIds: pallets }],
      runnerId: runners.second,
      reason: "Physical transfer after approved home Consolidation replan",
    }, clock);
    const transferPublished = await execution.publish(consolidationScope, transferDraft.executionPlanId, transferDraft.version, clock);
    const dynamicDispatch = await automate();
    assert.equal(dynamicDispatch.dispatchTriages, 0);
    const transferOffers = await service.runnerOffers(runnerActor, "second-mile");
    const transferOffer = transferOffers.find((offer) => offer.tripId === transferPublished.tripId);
    assert.ok(transferOffer);
    await service.acceptRunnerOffer(runnerActor, transferOffer.id);
    await confirmCustody(runnerActor, null, { challenge: { action: "load", subjects: { palletIds: pallets }, tripId: transferPublished.tripId } }, "home-transfer-load");
    const replannedScope = await service.operatorScope(user, organization, replannedConsolidation);
    await confirmCustody(null, replannedScope, { pointId: replannedConsolidation, challenge: { action: "consolidation-receipt", subjects: { palletIds: pallets }, tripId: transferPublished.tripId } }, "home-transfer-receipt");
    assert.equal((await rows(sql`SELECT status FROM fulfillment_trips WHERE id = ${transferPublished.tripId}`))[0].status, "completed");
    assert.equal((await rows(sql`SELECT COUNT(*)::int AS count FROM fulfillment_carts WHERE delivery_group_id = ${group} AND preparation_status = 'ready-for-collection'`))[0].count, 2);
    const payoutStore = new DrizzleFulfillmentPayoutStore(resources.db);
    const payoutMessages = [];
    const payoutQueue = { send: async (body) => { payoutMessages.push(JSON.parse(body)); } };
    const payout = await runSameDaySecondMilePayoutScheduler(payoutStore, payoutQueue, new Date(clock + 8 * 86_400_000));
    assert.ok(payout.cyclesCommitted >= 1);
    const secondSettlement = await rows(sql`SELECT * FROM fulfillment_leg_settlements WHERE trip_id = ${secondTrips[0]} AND leg = 'second-mile'`);
    assert.equal(secondSettlement.length, 1, JSON.stringify(secondSettlement));
    const secondCycle = await rows(sql`SELECT cycle.id FROM fulfillment_payout_cycles cycle JOIN fulfillment_payout_cycle_legs leg ON leg.cycle_id = cycle.id WHERE leg.settlement_id = ${secondSettlement[0].id} AND leg.status = 'pending' AND cycle.status = 'enqueued'`);
    assert.equal(secondCycle.length, 1, JSON.stringify({ secondSettlement, payout, cycles: await rows(sql`SELECT cycle.id,cycle.status,leg.settlement_id,leg.status AS leg_status FROM fulfillment_payout_cycles cycle JOIN fulfillment_payout_cycle_legs leg ON leg.cycle_id = cycle.id WHERE cycle.market_id = ANY(${textArray(markets)}::text[])`) }));
    assert.equal(payoutMessages.filter((message) => message.runId === secondTrips[0]).length, 1);
    console.log(`REHEARSAL 3 PASS Muster publication; custody and readiness; home Consolidation replan kept charges and improved ETA; Second-Mile same-day Settlement=${secondSettlement[0].id}; buyer projection safe`);
    secondMileCompleted = true;
  });

  await t.test("4 readiness-gated lock and Last-Mile handoff", async () => {
    if (!secondMileCompleted) {
      console.log("REHEARSAL 4 BLOCKED no real readiness/handoff; premature and valid lock sequence not executed");
      t.skip("BLOCKED: paid checkout or real Second-Mile receipt/readiness did not complete");
      return;
    }
    const planned = await automate();
    assert.equal(planned.plannedTrips, 0);
    const consolidationScope = await service.operatorScope(user, organization, replannedConsolidation);
    const locked = await service.operatorLockDeliveryGroup(consolidationScope, replannedConsolidation, group);
    assert.equal(locked.status, "locked");
    assert.equal(locked.carts.length, 2);
    await service.operatorLockDeliveryGroup(consolidationScope, replannedConsolidation, group);
    assert.equal((await rows(sql`SELECT id FROM fulfillment_outbox WHERE event_type = 'logistics.delivery-group.locked' AND aggregate_id = ${group}`)).length, 1);
    const automation = await automate();
    assert.equal(automation.plannedTrips, 1);
    const duplicate = await automate();
    assert.equal(duplicate.plannedTrips, 0);
    assert.equal(duplicate.revisedTrips, 0);
    const offers = await service.runnerOffers(participant(runners.last, "runner"), "last-mile");
    assert.equal(offers.length, 1);
    lastMileTrip = offers[0].tripId;
    await service.acceptRunnerOffer(participant(runners.last, "runner"), offers[0].id);
    const runner = participant(runners.last, "runner");
    await confirmCustody(runner, null, { challenge: { action: "pickup", subjects: { cartIds: carts }, tripId: lastMileTrip } }, "last-pickup");
    assert.equal((await rows(sql`SELECT id FROM fulfillment_outbox WHERE event_type = 'logistics.trip.manifest-locked' AND aggregate_id = ${lastMileTrip}`)).length, 1);
    await confirmCustody(runner, null, { challenge: { action: "delivery", subjects: { cartIds: carts }, tripId: lastMileTrip } }, "final-delivery");
    const trip = (await rows(sql`SELECT status,completed_at FROM fulfillment_trips WHERE id = ${lastMileTrip}`))[0];
    assert.equal(trip.status, "completed");
    assert.notEqual(trip.completed_at, null);
    console.log(`REHEARSAL 4 PASS readiness lock after both receipts; Last-Mile=${lastMileTrip} manifest locked and completed`);
    handoffCompleted = true;
  });

  await t.test("5 independent final clocks, disputes, canonical Settlement, and outbox", async () => {
    if (!handoffCompleted) {
      console.log("REHEARSAL 5 BLOCKED no Final Handoff; clocks, disputes, Settlement, and outbox not executed");
      t.skip("BLOCKED: real Final Handoff did not complete; no clock or Settlement result is claimed");
      return;
    }
    const store = new DrizzleFinalOrderStore(resources.db);
    const sent = [];
    const paymentQueue = { send: async (body) => { sent.push(JSON.parse(body)); } };
    const handoffAt = clock;
    await openFinalOrderDispute(store, { id: `${PREFIX}-dispute-a`, cartId: carts[0], openedBy: buyer, reason: "Market A Cart issue", evidenceRefs: [`r2://archive/${PREFIX}-dispute.jpg`], openedAt: handoffAt + 1_000 });
    const early = await runFinalOrderSettlementScheduler(store, paymentQueue, new Date(handoffAt + FINAL_ORDER_DISPUTE_WINDOW_MS - 1));
    assert.equal(early.clocksStarted, 2);
    assert.equal(early.settlementsCommitted, 0);
    assert.equal(sent.length, 0);
    const handoffs = await rows(sql`SELECT cart_id,market_id,occurred_at,dispute_at FROM fulfillment_final_handoffs WHERE cart_id = ANY(${textArray(carts)}::text[]) ORDER BY cart_id`);
    assert.equal(handoffs.length, 2);
    for (const handoff of handoffs) assert.equal(new Date(handoff.dispute_at).getTime() - new Date(handoff.occurred_at).getTime(), FINAL_ORDER_DISPUTE_WINDOW_MS);
    const due = handoffAt + FINAL_ORDER_DISPUTE_WINDOW_MS;
    await runFinalOrderSettlementScheduler(store, paymentQueue, new Date(due));
    let settlements = await rows(sql`SELECT cart_id,dispute_id FROM fulfillment_order_settlements WHERE cart_id = ANY(${textArray(carts)}::text[])`);
    assert.deepEqual(settlements.map((settlement) => settlement.cart_id), [carts[1]]);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].runId, `fulfillment-cart:${carts[1]}`);
    await resolveFinalOrderDispute(store, { disputeId: `${PREFIX}-dispute-a`, resolution: { mode: "completed", reason: "Evidence confirms completion" }, resolvedBy: ops, resolvedAt: due + 1_000, resolutionEvidenceRefs: [`r2://archive/${PREFIX}-resolution.jpg`] });
    await runFinalOrderSettlementScheduler(store, paymentQueue, new Date(due + 2_000));
    settlements = await rows(sql`SELECT cart_id,dispute_id FROM fulfillment_order_settlements WHERE cart_id = ANY(${textArray(carts)}::text[]) ORDER BY cart_id`);
    assert.equal(settlements.length, 2);
    assert.equal(settlements.find((settlement) => settlement.cart_id === carts[0]).dispute_id, `${PREFIX}-dispute-a`);
    assert.equal(settlements.find((settlement) => settlement.cart_id === carts[1]).dispute_id, null);
    assert.equal(sent.length, 2);
    await runFinalOrderSettlementScheduler(store, paymentQueue, new Date(due + 3_000));
    assert.equal(sent.length, 2);
    assert.equal((await rows(sql`SELECT id FROM fulfillment_outbox WHERE event_type = 'fulfillment-order.payment.dispatch-requested' AND aggregate_id LIKE ${`%${PREFIX}%`}`)).length, 2);
    console.log("REHEARSAL 5 PASS two per-Cart 30-minute clocks; zero early Settlement; Market A open dispute did not block Market B; two canonical decisions/outbox messages (queue enqueue only, no external provider execution)");
    finalSettlementCompleted = true;
  });

  await t.test("6 empty Market adds no payout work and a drained scheduler is idempotent", async () => {
    if (!handoffCompleted) {
      t.skip("BLOCKED: First/Last-Mile payouts require completed custody");
      return;
    }
    await resources.client`INSERT INTO markets (id,name,opens_at,closes_at,config,active,created_at,updated_at) VALUES (${emptyMarket},'Empty payout rehearsal','00:00','23:59','{}'::jsonb,true,${iso(clock)},${iso(clock)})`;
    const sent = [];
    const store = new DrizzleFulfillmentPayoutStore(resources.db);
    const queue = { send: async (body) => { sent.push(body); } };
    const now = new Date(clock + 8 * 86_400_000);
    const firstMileTrip = `trip:first-mile:${carts[0]}`;
    for (const tripId of [firstMileTrip, lastMileTrip]) {
      const assignment = (await rows(sql`SELECT id FROM dispatch_assignments WHERE trip_id = ${tripId}`))[0];
      assert.ok(assignment);
      await settleCompletedRunnerAssignment(store, assignment.id);
    }
    const first = await runWeeklyPayoutScheduler(store, queue, now);
    const second = await runWeeklyPayoutScheduler(store, queue, now);
    assert.ok(first.cyclesCommitted >= 1);
    assert.ok(sent.some((body) => JSON.parse(body).runId === lastMileTrip));
    assert.ok(sent.some((body) => JSON.parse(body).runId === firstMileTrip));
    assert.equal((await resources.client`SELECT COUNT(*)::int AS count FROM fulfillment_leg_settlements WHERE trip_id = ${lastMileTrip} AND leg = 'last-mile'`)[0].count, 1);
    assert.equal((await resources.client`SELECT COUNT(*)::int AS count FROM fulfillment_leg_settlements WHERE trip_id = ${firstMileTrip} AND leg = 'first-mile'`)[0].count, 1);
    assert.deepEqual(second, { cyclesCommitted: 0, outboxAttempted: 0, published: 0, failed: 0, failures: [] });
    assert.equal(sent.some((body) => JSON.parse(body).market === emptyMarket), false);
    assert.equal((await resources.client`SELECT COUNT(*)::int AS count FROM fulfillment_payout_cycles WHERE market_id = ${emptyMarket}`)[0].count, 0);
    console.log(`REHEARSAL 6 PASS empty Market=${emptyMarket} created no cycles/outbox; drained rerun committed=0 published=0`);
  });

  await t.test("7 rerun idempotency, no legacy records, and cleanup scope", async () => {
    if (!finalSettlementCompleted) {
      console.log("REHEARSAL 7 BLOCKED connected reruns not executed; independent idempotent cleanup still ran");
      t.skip("BLOCKED: connected reruns did not complete; only the independent after-hook cleanup ran");
      return;
    }
    assert.equal((await rows(sql`SELECT id FROM delivery_groups WHERE id = ${group}`)).length, 1);
    assert.equal((await rows(sql`SELECT cart_id FROM fulfillment_carts WHERE delivery_group_id = ${group}`)).length, 2);
    assert.equal((await rows(sql`SELECT id FROM second_mile_loads WHERE id = ANY(${textArray(loads)}::text[])`)).length, 1);
    assert.equal((await rows(sql`SELECT id FROM fulfillment_trips WHERE id = ANY(${textArray(secondTrips)}::text[])`)).length, 1);
    assert.equal((await rows(sql`SELECT id FROM fulfillment_trips WHERE id = ${lastMileTrip}`)).length, 1);
    assert.equal((await rows(sql`SELECT payment_ref FROM fulfillment_checkout_holds WHERE cart_id = ANY(${textArray(carts)}::text[])`)).length, 2);
    const duplicates = await rows(sql`SELECT dedupe_key,COUNT(*)::int AS count FROM fulfillment_outbox WHERE id LIKE ${`%${PREFIX}%`} OR aggregate_id LIKE ${`%${PREFIX}%`} GROUP BY dedupe_key HAVING COUNT(*) > 1`);
    assert.equal(duplicates.length, 0);
    assert.equal((await fixtureRows("runs_archive", "cart_id", carts)).length, 0);
    const auctionOffers = await resources.client`SELECT id FROM trip_auction_offers WHERE run_id LIKE ${`%${PREFIX}%`}`;
    const auctionSelections = await resources.client`SELECT run_id FROM trip_auction_selections WHERE run_id LIKE ${`%${PREFIX}%`}`;
    assert.equal(auctionOffers.length + auctionSelections.length, 0);
    const legacyDisputes = await resources.client`SELECT id FROM disputes WHERE run_id LIKE ${`%${PREFIX}%`}`;
    assert.equal(legacyDisputes.length, 0);
    console.log("REHEARSAL 7 PASS retry counts stable: 1 group/2 Carts/1 shared load/1 Second-Mile Trip/1 Last-Mile Trip/2 holds; no duplicate outbox or legacy Run/archive/auction records; after-hook cleanup runs twice");
  });
});
