import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resolveIntegrationDatabase } from "../../../packages/test-db/src/integration-db.js";
import { createLogisticsDatabase } from "../src/logistics/db.js";
import {
  LogisticsGovernanceService,
  PostgresGovernanceStore,
  runDemurrageScheduler,
} from "../src/logistics/governance.js";

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const market = "governance-it-market";
const point = "governance-it-point";
const group = "governance-it-group";
const cart = "governance-it-cart";
const quote = "governance-it-quote";
const iso = (value) => new Date(value).toISOString();
let resources;
let store;

async function cleanup() {
  await resources.client`DELETE FROM seller_penalties WHERE id LIKE 'governance-it-penalty-%'`;
  await resources.client`DELETE FROM demurrage_assessments WHERE delivery_group_id = ${group}`;
  await resources.client`DELETE FROM fulfillment_outbox WHERE aggregate_id = ${group}`;
  await resources.client`DELETE FROM fulfillment_checkout_quotes WHERE quote_id = ${quote}`;
  await resources.client`DELETE FROM fulfillment_carts WHERE cart_id = ${cart}`;
  await resources.client`DELETE FROM delivery_groups WHERE id = ${group}`;
  await resources.client`DELETE FROM logistics_network_points WHERE id = ${point}`;
  await resources.client`DELETE FROM markets WHERE id = ${market}`;
}

before(async () => {
  const databaseUrl = await resolveIntegrationDatabase({ envVar: "LOGISTICS_GOVERNANCE_TEST_DATABASE_URL" });
  resources = createLogisticsDatabase({ DATABASE_URL: databaseUrl });
  store = new PostgresGovernanceStore(resources.db);
  await cleanup();
  await resources.client`INSERT INTO markets (id,name,opens_at,closes_at,config,active,created_at,updated_at) VALUES (${market},'Governance integration market','00:00','23:59','{}'::jsonb,true,${iso(NOW)},${iso(NOW)})`;
  await resources.client`INSERT INTO logistics_network_points (id,market_id,kind,name,latitude,longitude,operational_state,bag_capacity,usable_volume_cm3,verification,verified_by,verified_at,verification_due_at,created_at,updated_at) VALUES (${point},${market},'consolidation','Governance integration point',6.5,3.3,'active',100,10000,'verified','ops:it',${iso(NOW)},${iso(NOW + 90 * DAY)},${iso(NOW)},${iso(NOW)})`;
});

after(async () => {
  await cleanup();
  await resources.client.end();
});

test("Seller Penalty review is durable, idempotent, and separate from provider Dispatch", async () => {
  const service = new LogisticsGovernanceService(store, () => NOW);
  const input = {
    id: "governance-it-penalty-one", sellerId: "seller:governance-it", marketId: market,
    amountKobo: 5000, reason: "Reviewed packaging evidence", evidenceRefs: ["evidence:governance-it"],
  };
  const first = await service.recordSellerPenalty("ops:finance", input);
  assert.equal(first.idempotent, false);
  assert.equal(first.amountKobo, 5000);
  const retry = await service.recordSellerPenalty("ops:finance", input);
  assert.equal(retry.idempotent, true);
  assert.equal(retry.reviewedAt.getTime(), NOW);
  await assert.rejects(service.recordSellerPenalty("ops:finance", { ...input, amountKobo: 5001 }), /different review facts/);
  assert.equal((await service.sellerPenalties()).filter((entry) => entry.id === input.id).length, 1);
  const dispatches = await resources.client`SELECT id FROM payment_dispatches WHERE idempotency_key LIKE '%governance-it-penalty%'`;
  assert.equal(dispatches.length, 0);
});

test("demurrage accrues by started 24-hour period without changing the paid quote", async () => {
  const pricingInput = {
    bags: [{
      category: {
        id: "bag:governance-it", version: 1, name: "Governance test bag", lengthCm: 10, widthCm: 10, heightCm: 10,
        maxWeightKg: 5, referenceWeightKg: 2, active: true,
      },
      quantity: 1,
    }],
    storage: { dailyRentKobo: 10000, minimumKobo: 100, usableVolumeCm3: 10000, margin: { fixedKobo: 10, bps: 100 } },
  };
  const storedQuote = {
    quoteId: quote, cartId: cart, buyerId: "buyer:governance-it", marketId: market,
    snapshot: { pricingInput },
  };
  const charges = { serviceDay: "2027-01-15", goodsKobo: 10000, deliveryKobo: 5000, totalKobo: 15000, cartQuotes: [storedQuote] };
  await resources.client`INSERT INTO delivery_groups (id,buyer_id,consolidation_point_id,mode,destination,charge_snapshot,buyer_status,locked_at,created_at,updated_at) VALUES (${group},'buyer:governance-it',${point},'collection','{"mode":"collection","address":"Integration point"}'::jsonb,${JSON.stringify(charges)}::jsonb,'ready-for-collection',${iso(NOW)},${iso(NOW)},${iso(NOW)})`;
  await resources.client`INSERT INTO fulfillment_carts (cart_id,delivery_group_id,market_id,buyer_id,payment_status,preparation_status,bag_count,declared_bag_volume_cm3,paid_at,ready_at,created_at,updated_at) VALUES (${cart},${group},${market},'buyer:governance-it','paid','ready-for-collection',1,1000,${iso(NOW)},${iso(NOW)},${iso(NOW)},${iso(NOW)})`;
  await resources.client`INSERT INTO fulfillment_checkout_quotes (quote_id,cart_id,buyer_id,market_id,delivery_group_id,plan_id,service_day,destination,goods_kobo,delivery_kobo,total_kobo,status,payment_refs,snapshot,created_at,expires_at) VALUES (${quote},${cart},'buyer:governance-it',${market},${group},'governance-it-plan','2027-01-15','{"mode":"collection","address":"Integration point"}'::jsonb,10000,5000,15000,'finalized','[]'::jsonb,${JSON.stringify(storedQuote.snapshot)}::jsonb,${iso(NOW)},${iso(NOW + DAY)})`;

  const first = await runDemurrageScheduler(store, new Date(NOW + DAY + 1));
  assert.deepEqual(first, { groupsExamined: 1, assessmentsCommitted: 1, assessedKobo: 1020 });
  const [charged] = await resources.client`SELECT outstanding_demurrage_kobo, action_state, collection_available_from, prepaid_storage_ends_at, charge_snapshot FROM delivery_groups WHERE id = ${group}`;
  assert.equal(Number(charged.outstanding_demurrage_kobo), 1020);
  assert.equal(charged.action_state, "awaiting-demurrage-payment");
  assert.equal(new Date(charged.collection_available_from).getTime(), NOW);
  assert.equal(new Date(charged.prepaid_storage_ends_at).getTime(), NOW + DAY);
  assert.deepEqual(charged.charge_snapshot, charges);

  const retry = await runDemurrageScheduler(store, new Date(NOW + DAY + 1));
  assert.deepEqual(retry, { groupsExamined: 1, assessmentsCommitted: 0, assessedKobo: 0 });
  const second = await runDemurrageScheduler(store, new Date(NOW + 2 * DAY + 1));
  assert.deepEqual(second, { groupsExamined: 1, assessmentsCommitted: 1, assessedKobo: 1020 });
  const assessments = await store.listDemurrageAssessments();
  assert.equal(assessments.filter((entry) => entry.deliveryGroupId === group).length, 2);
  const [updated] = await resources.client`SELECT outstanding_demurrage_kobo FROM delivery_groups WHERE id = ${group}`;
  assert.equal(Number(updated.outstanding_demurrage_kobo), 2040);
  const [paidQuote] = await resources.client`SELECT goods_kobo, delivery_kobo, total_kobo FROM fulfillment_checkout_quotes WHERE quote_id = ${quote}`;
  assert.deepEqual([Number(paidQuote.goods_kobo), Number(paidQuote.delivery_kobo), Number(paidQuote.total_kobo)], [10000, 5000, 15000]);
  const outbox = await resources.client`SELECT id FROM fulfillment_outbox WHERE aggregate_id = ${group} AND event_type = 'logistics.demurrage.assessed'`;
  assert.equal(outbox.length, 2);
});
