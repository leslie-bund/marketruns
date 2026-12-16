import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resolveIntegrationDatabase } from "../../../packages/test-db/src/integration-db.js";
import { createLogisticsDatabase } from "../src/logistics/db.js";
import {
  runLogisticsRetentionScheduler,
  setLogisticsObjectHold,
  syncLogisticsRetention,
} from "../src/logistics/retention.js";

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const market = "retention-it-market";
const point = "retention-it-point";
const group = "retention-it-group";
const cart = "retention-it-cart";
const listing = "retention-it-listing";
const document = "retention-it-document";
const challenge = "retention-it-challenge";
const event = "retention-it-event";
const listingKey = "listings/retention-it.jpg";
const propertyKey = "evidence/property/retention-it.pdf";
const custodyKey = "evidence/custody/retention-it.jpg";
const iso = (value) => new Date(value).toISOString();
let resources;

class Bucket {
  deleted = [];
  failNext = new Set();
  async delete(key) {
    if (this.failNext.delete(key)) throw new Error("injected R2 failure");
    this.deleted.push(key);
  }
}

async function object(key) {
  return (await resources.client`SELECT * FROM retained_logistics_objects WHERE object_key = ${key}`)[0];
}

async function cleanup() {
  await resources.client`DELETE FROM retained_logistics_objects WHERE subject_id LIKE 'retention-it%'`;
  await resources.client`DELETE FROM fulfillment_final_handoffs WHERE cart_id = ${cart}`;
  await resources.client`DELETE FROM custody_event_subjects WHERE event_id = ${event}`;
  await resources.client`DELETE FROM custody_events WHERE id = ${event}`;
  await resources.client`DELETE FROM custody_challenges WHERE id = ${challenge}`;
  await resources.client`DELETE FROM fulfillment_carts WHERE cart_id = ${cart}`;
  await resources.client`DELETE FROM delivery_groups WHERE id = ${group}`;
  await resources.client`DELETE FROM verification_documents WHERE id = ${document}`;
  await resources.client`DELETE FROM seller_listings WHERE id = ${listing}`;
  await resources.client`DELETE FROM logistics_network_points WHERE id = ${point}`;
  await resources.client`DELETE FROM markets WHERE id = ${market}`;
}

before(async () => {
  const databaseUrl = await resolveIntegrationDatabase({ envVar: "LOGISTICS_RETENTION_TEST_DATABASE_URL" });
  resources = createLogisticsDatabase({ DATABASE_URL: databaseUrl });
  await cleanup();
  await resources.client`INSERT INTO markets (id,name,opens_at,closes_at,config,active,created_at,updated_at) VALUES (${market},'Retention integration market','00:00','23:59','{}'::jsonb,true,${iso(NOW)},${iso(NOW)})`;
  await resources.client`INSERT INTO logistics_network_points (id,market_id,kind,name,latitude,longitude,operational_state,bag_capacity,usable_volume_cm3,verification,verified_by,verified_at,verification_due_at,created_at,updated_at) VALUES (${point},${market},'consolidation','Retention integration point',6.5,3.3,'active',100,10000,'verified','ops:it',${iso(NOW)},${iso(NOW + 90 * DAY)},${iso(NOW)},${iso(NOW)})`;
});

after(async () => {
  if (resources) {
    await cleanup();
    await resources.client.end();
  }
});

test("listing, property, and custody objects honor their target retention clocks and narrow holds", async () => {
  const bucket = new Bucket();
  await resources.client`INSERT INTO seller_listings (id,seller_id,store_id,market_id,name,media,fulfillment,bag_category_id,bag_category_version,state,created_at,updated_at) VALUES (${listing},'seller:it','store:it',${market},'Retention listing',${JSON.stringify([{ ref: `r2://archive/${listingKey}` }])}::jsonb,'runner-pickup','bag:it',1,'active',${iso(NOW)},${iso(NOW)})`;
  await resources.client`INSERT INTO verification_documents (id,point_id,organization_id,kind,evidence_ref,submitted_by_user_id,submitted_by_participant_id,submitted_at,status) VALUES (${document},${point},'org:it','deed',${`r2://archive/${propertyKey}`},'user:it','participant:it',${iso(NOW)},'pending')`;
  await resources.client`INSERT INTO delivery_groups (id,buyer_id,consolidation_point_id,mode,destination,buyer_status,created_at,updated_at) VALUES (${group},'buyer:it',${point},'collection','{"mode":"collection","address":"Retention point"}'::jsonb,'ready-for-collection',${iso(NOW)},${iso(NOW)})`;
  await resources.client`INSERT INTO fulfillment_carts (cart_id,delivery_group_id,market_id,buyer_id,payment_status,preparation_status,bag_count,declared_bag_volume_cm3,paid_at,ready_at,created_at,updated_at) VALUES (${cart},${group},${market},'buyer:it','paid','ready-for-collection',1,1000,${iso(NOW)},${iso(NOW)},${iso(NOW)},${iso(NOW)})`;
  await resources.client`INSERT INTO custody_challenges (id,kind,challenge_digest,subjects,issued_to_actor_id,issued_by_actor_id,issued_at,expires_at,consumed_at) VALUES (${challenge},'short-code','retention-it-digest','{}'::jsonb,'buyer:it','runner:it',${iso(NOW)},${iso(NOW + 60000)},${iso(NOW)})`;
  await resources.client`INSERT INTO custody_events (id,challenge_id,actor_id,action,photo_refs,connectivity,confirmation_state,occurred_at,recorded_at) VALUES (${event},${challenge},'runner:it','collection',${[ `r2://archive/${custodyKey}` ]},'online','confirmed',${iso(NOW)},${iso(NOW)})`;
  await resources.client`INSERT INTO custody_event_subjects (event_id,subject_type,subject_id) VALUES (${event},'cart',${cart})`;

  assert.deepEqual(await runLogisticsRetentionScheduler(resources.db, bucket, new Date(NOW)), { synchronized: 3, claimed: 0, deleted: 0, failed: 0 });
  assert.equal((await object(listingKey)).delete_after, null);
  assert.equal((await object(propertyKey)).delete_after, null);
  assert.equal((await object(custodyKey)).delete_after, null);

  await resources.client`UPDATE seller_listings SET state = 'inactive', updated_at = ${iso(NOW)} WHERE id = ${listing}`;
  await syncLogisticsRetention(resources.db, new Date(NOW));
  const listingObject = await object(listingKey);
  const originalDeadline = new Date(listingObject.delete_after).getTime();
  assert.equal(originalDeadline, NOW);
  const held = await setLogisticsObjectHold(resources.db, listingObject.id, "hold", { reason: "Specific dispute hold", heldBy: "ops:it" }, new Date(NOW));
  assert.equal(held.status, "held");

  await resources.client`UPDATE logistics_network_points SET operational_state = 'closed', updated_at = ${iso(NOW)} WHERE id = ${point}`;
  await resources.client`INSERT INTO fulfillment_final_handoffs (cart_id,delivery_group_id,market_id,buyer_id,custody_event_id,action,evidence_snapshot,occurred_at,dispute_at,recorded_at) VALUES (${cart},${group},${market},'buyer:it',${event},'collection','{}'::jsonb,${iso(NOW)},${iso(NOW + 30 * 60000)},${iso(NOW)})`;
  await syncLogisticsRetention(resources.db, new Date(NOW));
  assert.equal(new Date((await object(propertyKey)).delete_after).getTime(), NOW + 90 * DAY);
  assert.equal(new Date((await object(custodyKey)).delete_after).getTime(), NOW + 90 * DAY);

  assert.equal((await runLogisticsRetentionScheduler(resources.db, bucket, new Date(NOW + 89 * DAY))).deleted, 0);
  const released = await setLogisticsObjectHold(resources.db, listingObject.id, "release", undefined, new Date(NOW + 89 * DAY));
  assert.equal(released.status, "retained");
  assert.equal(released.deleteAfter, originalDeadline);
  assert.equal((await runLogisticsRetentionScheduler(resources.db, bucket, new Date(NOW + 89 * DAY))).deleted, 1);
  assert.deepEqual(bucket.deleted, [listingKey]);
  assert.equal((await object(listingKey)).status, "deleted");

  const final = await runLogisticsRetentionScheduler(resources.db, bucket, new Date(NOW + 90 * DAY));
  assert.equal(final.deleted, 2);
  assert.deepEqual(bucket.deleted.slice(1).sort(), [custodyKey, propertyKey].sort());
  assert.equal((await object(propertyKey)).status, "deleted");
  assert.equal((await object(custodyKey)).status, "deleted");
});

test("failed object deletion returns to retained and succeeds on retry", async () => {
  await cleanup();
  const bucket = new Bucket();
  const retryKey = "listings/retention-it-retry.jpg";
  await resources.client`INSERT INTO seller_listings (id,seller_id,store_id,market_id,name,media,fulfillment,bag_category_id,bag_category_version,state,created_at,updated_at) VALUES (${listing},'seller:it','store:it',${market},'Retention retry listing',${JSON.stringify({ ref: `r2://archive/${retryKey}` })}::jsonb,'runner-pickup','bag:it',1,'inactive',${iso(NOW)},${iso(NOW)})`;
  bucket.failNext.add(retryKey);
  assert.deepEqual(await runLogisticsRetentionScheduler(resources.db, bucket, new Date(NOW)), { synchronized: 1, claimed: 1, deleted: 0, failed: 1 });
  assert.equal((await object(retryKey)).status, "retained");
  assert.match((await object(retryKey)).last_error, /injected R2 failure/);
  assert.deepEqual(await runLogisticsRetentionScheduler(resources.db, bucket, new Date(NOW)), { synchronized: 1, claimed: 1, deleted: 1, failed: 0 });
  assert.equal((await object(retryKey)).status, "deleted");
  assert.deepEqual(bucket.deleted, [retryKey]);
});
