import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { before } from "node:test";
import { createRequire } from "node:module";
import { resolveIntegrationDatabase } from "../../packages/test-db/src/integration-db.js";
import { PostgresCoreRegistry } from "../../apps/edge/src/registry/postgres.js";
import { normalizeShopItemName } from "../../packages/proto/src/store-governance.ts";

const require = createRequire(new URL("../../apps/edge/package.json", import.meta.url));
const postgres = require("postgres");
const drizzleDirectory = path.dirname(fileURLToPath(import.meta.url));
const journal = JSON.parse(fs.readFileSync(path.join(drizzleDirectory, "migrations/meta/_journal.json"), "utf8"));
let databaseUrl;

before(async () => {
  databaseUrl = await resolveIntegrationDatabase({ envVar: "EDGE_TEST_DATABASE_URL" });
}, { timeout: 6 * 60_000 });

async function applyMigration(sql, tag) {
  const source = fs.readFileSync(path.join(drizzleDirectory, "migrations", `${tag}.sql`), "utf8");
  for (const statement of source.split("--> statement-breakpoint").map((entry) => entry.trim()).filter(Boolean)) {
    await sql.unsafe(statement);
  }
}

function settlementValues(id, runId, mode) {
  return {
    id,
    run_id: runId,
    mode,
    goods_total_kobo: 165_000,
    runner_kobo: 0,
    platform_kobo: 0,
    buyer_refund_kobo: 265_000,
    platform_loss_kobo: 0,
    inputs: { mode, sellers: [{ sellerId: "seller:historical", amountKobo: 165_000, stopCompleted: false }], buyerHoldKobo: 265_000 },
    outcome: { sellers: [{ sellerId: "seller:historical", amountKobo: 0 }], runnerKobo: 0, platformKobo: 0, buyerRefundKobo: 265_000, platformLossKobo: 0 },
    released_at: new Date(1_800_000_000_000),
  };
}

test("0029 upgrades historical Settlements without changing records or weakening other checks", { timeout: 6 * 60_000 }, async () => {
  const migration = journal.entries.find((entry) => entry.tag === "0029_expired_settlement_mode");
  assert.equal(migration.idx, 29);
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = "/postgres";
  const admin = postgres(adminUrl.toString(), { max: 1, prepare: false });
  const name = `market_runs_migration_${randomUUID().replaceAll("-", "")}`;
  let sql;
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    const upgradedUrl = new URL(databaseUrl);
    upgradedUrl.pathname = `/${name}`;
    sql = postgres(upgradedUrl.toString(), { max: 1, prepare: false });
    for (const entry of journal.entries.filter((entry) => entry.idx < migration.idx)) await applyMigration(sql, entry.tag);

    const runId = "run:historical-before-0029";
    await sql`
      INSERT INTO runs_archive (id, cart_id, market_id, buyer_id, runner_id, status, delivery, floor_rate_kobo, closed_at)
      VALUES (${runId}, ${"cart:historical"}, ${"Balogun"}, ${"buyer:historical"}, ${"runner:unassigned"}, ${"expired"}, ${sql.json({ kind: "plus-code", plusCode: "6FR5+8X Lagos" })}, ${100_000}, ${new Date(1_800_000_000_000)})`;
    const historical = settlementValues("settlement:historical-completed", runId, "completed");
    await sql`INSERT INTO settlement_records ${sql(historical)}`;
    await assert.rejects(
      sql`INSERT INTO settlement_records ${sql(settlementValues("settlement:expired-before-0029", runId, "expired"))}`,
      /settlement_records_mode_valid/,
    );

    await applyMigration(sql, migration.tag);
    const preserved = await sql`SELECT * FROM settlement_records WHERE id = 'settlement:historical-completed'`;
    assert.equal(preserved.length, 1);
    assert.equal(preserved[0].mode, "completed");
    assert.equal(Number(preserved[0].goods_total_kobo), historical.goods_total_kobo);
    assert.deepEqual(preserved[0].inputs, historical.inputs);
    assert.deepEqual(preserved[0].outcome, historical.outcome);
    await sql`INSERT INTO settlement_records ${sql(settlementValues("settlement:expired-after-0029", runId, "expired"))}`;
    const expired = await sql`SELECT mode FROM settlement_records WHERE id = 'settlement:expired-after-0029'`;
    assert.equal(expired.length, 1);
    assert.equal(expired[0].mode, "expired");
    await assert.rejects(
      sql`INSERT INTO settlement_records ${sql(settlementValues("settlement:invalid-after-0029", runId, "unknown"))}`,
      /settlement_records_mode_valid/,
    );
    await assert.rejects(
      sql`INSERT INTO settlement_records ${sql({ ...settlementValues("settlement:negative-after-0029", runId, "expired"), runner_kobo: -1 })}`,
      /settlement_records_amounts_nonnegative/,
    );
  } finally {
    await sql?.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  }
});

async function createPreFoundationDatabase() {
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = "/postgres";
  const admin = postgres(adminUrl.toString(), { max: 1, prepare: false });
  const name = `market_runs_foundation_${randomUUID().replaceAll("-", "")}`;
  await admin.unsafe(`CREATE DATABASE "${name}"`);
  const upgradedUrl = new URL(databaseUrl);
  upgradedUrl.pathname = `/${name}`;
  const sql = postgres(upgradedUrl.toString(), { max: 1, prepare: false });
  try {
    for (const entry of journal.entries.filter((entry) => entry.idx < 25)) await applyMigration(sql, entry.tag);
    return { admin, name, sql };
  } catch (error) {
    await sql.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
    throw error;
  }
}

async function dropMigrationDatabase({ admin, name, sql }) {
  await sql.end();
  await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
}

test("0030 preserves historical attributions and enforces issued unique code ownership in Postgres", { timeout: 6 * 60_000 }, async () => {
  assert.equal(journal.entries.at(-1).tag, "0030_runner_referral_codes");
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = "/postgres";
  const admin = postgres(adminUrl.toString(), { max: 1, prepare: false });
  const name = `market_runs_referral_${randomUUID().replaceAll("-", "")}`;
  let sql;
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    const upgradedUrl = new URL(databaseUrl);
    upgradedUrl.pathname = `/${name}`;
    sql = postgres(upgradedUrl.toString(), { max: 1, prepare: false });
    for (const entry of journal.entries.filter((entry) => entry.idx < 30)) await applyMigration(sql, entry.tag);
    const participants = [
      ["seller:historical", "seller"], ["runner:historical", "runner"], ["runner:other", "runner"], ["runner:third", "runner"],
      ["seller:new", "seller"], ["seller:wrong-owner", "seller"],
    ];
    for (const [id, role] of participants) {
      await sql`
        INSERT INTO participant_profiles (participant_id, role, display_name, kyc_status, id_document_type, id_document_hash)
        VALUES (${id}, ${role}, ${id}, 'verified', 'nin', ${`hash:${id}`})`;
    }
    await sql`
      INSERT INTO seller_referral_attributions (seller_participant_id, referrer_runner_id, referral_code, attributed_at)
      VALUES ('seller:historical', 'runner:historical', 'legacy-label', ${new Date(1_800_000_000_000)})`;

    await applyMigration(sql, "0030_runner_referral_codes");
    const historical = await sql`SELECT * FROM seller_referral_attributions WHERE seller_participant_id = 'seller:historical'`;
    assert.equal(historical[0].referral_code, "legacy-label");
    assert.equal(historical[0].referrer_runner_id, "runner:historical");
    assert.equal((await sql`SELECT count(*)::integer AS count FROM runner_referral_codes`)[0].count, 0);

    const registry = new PostgresCoreRegistry(upgradedUrl.toString());
    const issued = await registry.issueRunnerReferralCode("runner:historical", 1_800_000_100_000);
    const otherIssued = await registry.issueRunnerReferralCode("runner:other", 1_800_000_100_000);
    assert.match(issued.code, /^MR-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{20}$/);
    assert.notEqual(issued.code, otherIssued.code);
    const replays = await Promise.all(Array.from({ length: 4 }, () => registry.issueRunnerReferralCode("runner:historical", 1_800_000_200_000)));
    for (const replay of replays) assert.deepEqual(replay, issued);
    assert.deepEqual(await registry.runnerReferralCode(issued.code), issued);
    assert.deepEqual(await registry.runnerReferralCodeForRunner("runner:historical"), issued);
    assert.equal(await registry.runnerReferralCode("MR-ABCDEFGHJKLMNPQRSTUV"), null);

    await assert.rejects(
      sql`INSERT INTO runner_referral_codes (code, runner_id, issued_at) VALUES ('legacy-label', 'runner:other', now())`,
      /runner_referral_code_valid/,
    );
    await assert.rejects(
      sql`INSERT INTO runner_referral_codes (code, runner_id, issued_at) VALUES (${issued.code}, 'runner:third', now())`,
      /runner_referral_codes_pkey/,
    );
    const replacement = `${issued.code.slice(0, -1)}${issued.code.endsWith("2") ? "3" : "2"}`;
    await assert.rejects(
      sql`INSERT INTO runner_referral_codes (code, runner_id, issued_at) VALUES (${replacement}, 'runner:historical', now())`,
      /runner_referral_code_runner_unique/,
    );

    const referral = {
      sellerParticipantId: "seller:new", referrerRunnerId: "runner:historical", referralCode: issued.code, attributedAt: 1_800_000_200_000,
    };
    assert.deepEqual(await registry.attributeSellerReferral(referral), referral);
    assert.deepEqual(await registry.attributeSellerReferral(referral), referral);
    await assert.rejects(registry.attributeSellerReferral({
      ...referral, referrerRunnerId: "runner:other", referralCode: otherIssued.code,
    }), /write-once/);
    await assert.rejects(registry.attributeSellerReferral({
      sellerParticipantId: "seller:wrong-owner", referrerRunnerId: "runner:other", referralCode: issued.code, attributedAt: 1_800_000_200_000,
    }), /does not belong/);
    assert.equal(await registry.sellerReferral("seller:wrong-owner"), null);
    assert.equal((await registry.sellerReferral("seller:historical")).referralCode, "legacy-label");
  } finally {
    await sql?.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  }
});

test("0025/0026 merge compatible duplicate Stores and Shop Items without rewriting canonical history", { timeout: 6 * 60_000 }, async () => {
  const database = await createPreFoundationDatabase();
  const { sql } = database;
  const at = new Date(1_800_000_000_000);
  try {
    await sql`INSERT INTO markets (id, name, opens_at, closes_at) VALUES ('Balogun', 'Balogun', '08:00', '18:00')`;
    await sql`
      INSERT INTO stores (id, seller_id, market_id, name, exchange_point, shop_items, joined_at, created_at, updated_at)
      VALUES
        ('store:duplicate', 'seller:owner', 'Balogun', 'Duplicate', 'Old stall', '["Rice"]'::jsonb, ${at}, ${at}, ${at}),
        ('store:canonical', 'seller:owner', 'Balogun', 'Canonical', 'Current stall', '["Ｆｒｅｓｈ　Ｔｏｍａｔｏｅｓ"]'::jsonb, ${new Date(at.getTime() + 1000)}, ${new Date(at.getTime() + 1000)}, ${new Date(at.getTime() + 1000)})`;
    await sql`
      INSERT INTO shop_items (id, store_id, name, active, created_at, updated_at)
      VALUES
        ('item:from-duplicate', 'store:duplicate', 'Rice', true, ${at}, ${at}),
        ('item:canonical', 'store:canonical', 'Fresh  Tomatoes', true, ${at}, ${at}),
        ('item:normalized-duplicate', 'store:canonical', ' fresh tomatoes ', false, ${new Date(at.getTime() + 1000)}, ${new Date(at.getTime() + 1000)})`;
    await sql`
      INSERT INTO archived_products (id, intent_id, store_id, market_id, seller_participant_id, final_price_kobo, quantity, retirement_reason, final_state, retired_at)
      VALUES ('product:historical', 'intent:historical', 'store:duplicate', 'Balogun', 'seller:owner', 5000, 1, 'accepted',
        ${sql.json({ storeId: "store:canonical", sellerParticipantId: "seller:owner", shopItem: "Rice" })}, ${at})`;
    await sql`
      INSERT INTO live_runs (run_id, market, status, buyer_id, started_at, store_ids)
      VALUES ('run:historical', 'Balogun', 'unassigned', 'buyer:historical', ${at}, ARRAY['store:duplicate', 'store:canonical'])`;
    await sql`
      INSERT INTO carts_archive (id, cart_id, market_id, buyer_id, reason, snapshot, retired_at)
      VALUES ('cart-history:historical', 'cart:historical', 'Balogun', 'buyer:historical', 'checked-out',
        ${sql.json({ products: [{ id: "product:historical", storeId: "store:duplicate" }] })}, ${at})`;

    await applyMigration(sql, "0025_adr_foundation");
    await applyMigration(sql, "0026_foundation_invariants");

    const stores = await sql`SELECT * FROM stores WHERE seller_id = 'seller:owner'`;
    assert.equal(stores.length, 1);
    assert.equal(stores[0].id, "store:duplicate");
    const product = (await sql`SELECT * FROM archived_products WHERE id = 'product:historical'`)[0];
    assert.equal(product.store_id, "store:duplicate");
    assert.equal(product.final_state.storeId, "store:duplicate");
    assert.equal(Number(product.final_price_kobo), 5000);
    assert.deepEqual((await sql`SELECT store_ids FROM live_runs WHERE run_id = 'run:historical'`)[0].store_ids, ["store:duplicate"]);
    assert.equal((await sql`SELECT snapshot FROM carts_archive WHERE id = 'cart-history:historical'`)[0].snapshot.products[0].storeId, "store:duplicate");
    const items = await sql`SELECT * FROM shop_items WHERE store_id = 'store:duplicate' ORDER BY id`;
    assert.deepEqual(items.map((item) => item.id), ["item:canonical", "item:from-duplicate"]);
    assert.equal(items.find((item) => item.id === "item:canonical").active, true);
    assert.equal(items.find((item) => item.id === "item:canonical").normalized_name, normalizeShopItemName("Ｆｒｅｓｈ　Ｔｏｍａｔｏｅｓ"));

    for (const name of ["  Ｆｕｌｌ　Ｗｉｄｔｈ  ", "\u00a0KELVIN\u212a\u2003", "  İSTANBUL\ufeff  ", "line\n\tbreak"]) {
      const normalized = await sql`SELECT normalize_shop_item_name(${name}) AS value`;
      assert.equal(normalized[0].value, normalizeShopItemName(name));
    }
    await sql`
      INSERT INTO shop_items (id, store_id, name, normalized_name)
      VALUES ('item:trigger', 'store:duplicate', '  ＮＦＫＣ\u00a0  NAME  ', 'stale')`;
    assert.equal((await sql`SELECT normalized_name FROM shop_items WHERE id = 'item:trigger'`)[0].normalized_name, normalizeShopItemName("  ＮＦＫＣ\u00a0  NAME  "));
    await assert.rejects(
      sql`INSERT INTO shop_items (id, store_id, name) VALUES ('item:collision', 'store:duplicate', 'nfkc name')`,
      /shop_items_store_normalized_unique/,
    );
    await assert.rejects(
      sql`INSERT INTO stores (id, seller_id, market_id, name) VALUES ('store:another', 'seller:owner', 'Balogun', 'Another')`,
      /stores_one_seller_market_unique/,
    );
  } finally {
    await dropMigrationDatabase(database);
  }
});

test("0025 preflight stops only genuinely ambiguous historical Product ownership before making changes", { timeout: 6 * 60_000 }, async () => {
  const database = await createPreFoundationDatabase();
  const { sql } = database;
  const at = new Date(1_800_000_000_000);
  try {
    await sql`INSERT INTO markets (id, name, opens_at, closes_at) VALUES ('Balogun', 'Balogun', '08:00', '18:00')`;
    await sql`
      INSERT INTO stores (id, seller_id, market_id, name, exchange_point, shop_items, joined_at)
      VALUES
        ('store:ambiguous-a', 'seller:expected', 'Balogun', 'A', 'A', '[]'::jsonb, ${at}),
        ('store:ambiguous-b', 'seller:expected', 'Balogun', 'B', 'B', '[]'::jsonb, ${at})`;
    await sql`
      INSERT INTO archived_products (id, intent_id, store_id, market_id, seller_participant_id, final_price_kobo, quantity, retirement_reason, final_state, retired_at)
      VALUES ('product:ambiguous-owner', 'intent:ambiguous', 'store:ambiguous-a', 'Balogun', 'seller:conflict', 5000, 1, 'accepted', '{}'::jsonb, ${at})`;
    await assert.rejects(
      applyMigration(sql, "0025_adr_foundation"),
      /0025 preflight: archived Product product:ambiguous-owner references duplicate Store store:ambiguous-a owned by seller:expected but records Seller seller:conflict; manual owner review required/,
    );
    assert.equal((await sql`SELECT to_regclass('muster_assignments') AS table_name`)[0].table_name, null);
    assert.equal((await sql`SELECT count(*)::integer AS count FROM stores`)[0].count, 2);

    await sql`UPDATE archived_products SET seller_participant_id = 'seller:expected' WHERE id = 'product:ambiguous-owner'`;
    await applyMigration(sql, "0025_adr_foundation");
    await applyMigration(sql, "0026_foundation_invariants");
    assert.equal((await sql`SELECT count(*)::integer AS count FROM stores`)[0].count, 1);
    assert.equal((await sql`SELECT store_id FROM archived_products WHERE id = 'product:ambiguous-owner'`)[0].store_id, "store:ambiguous-a");
  } finally {
    await dropMigrationDatabase(database);
  }
});

test("Postgres Muster replay restores its snapshot and pool capacity is atomic under races", { timeout: 120_000 }, async () => {
  const suffix = randomUUID();
  const registry = new PostgresCoreRegistry(databaseUrl);
  const sql = postgres(databaseUrl, { max: 8, prepare: false });
  const marketId = `Registry capacity ${suffix}`;
  const poolId = `pool:${suffix}`;
  const otherPoolId = `pool:other:${suffix}`;
  const runnerId = `runner:${suffix}`;
  const capacityRunnerId = `runner:capacity:${suffix}`;
  const runId = `run:muster:${suffix}`;
  const otherRunId = `run:muster:other:${suffix}`;
  const at = 1_800_000_000_000;
  const account = {
    id: `account:${suffix}`, poolId, bankCode: "001", accountNumber: "0123456789", accountName: "Pool",
    resolvedAt: at, createdBy: "ops:test", createdAt: at,
  };
  const recipient = { kind: "pool", runnerKind: "internal", runnerId, poolId, poolSettlementAccount: account };
  const assignment = {
    runId, marketId, runnerId, runnerKind: "internal", poolId, routedFloorRateKobo: 100_000,
    runnerDeliveryBasisKobo: 100_000, recipient, acceptedAt: at,
  };
  try {
    await registry.upsertMarket({ id: marketId, name: marketId, opensAt: "08:00", closesAt: "18:00" });
    await registry.saveInternalRunnerPool({ id: poolId, marketId, name: "Pool", active: true, approvedBy: "ops:test", approvedAt: at, createdAt: at, updatedAt: at });
    await registry.saveInternalRunnerPool({ id: otherPoolId, marketId, name: "Other", active: false, createdAt: at, updatedAt: at });
    await registry.saveRunnerPoolMembership({ poolId, marketId, runnerId, active: true, joinedAt: at });
    await registry.savePoolSettlementAccount(account);
    await sql`
      INSERT INTO live_runs (run_id, market, status, run_kind, buyer_id, started_at)
      VALUES (${runId}, ${marketId}, 'unassigned', 'muster-point', 'buyer:test', ${new Date(at)}),
        (${otherRunId}, ${marketId}, 'unassigned', 'muster-point', 'buyer:test', ${new Date(at)})`;
    await registry.saveMusterAssignment(assignment);
    await assert.rejects(registry.saveMusterAssignment({
      ...assignment, runId: otherRunId, acceptedAt: at + 1000,
    }), /live_runs_one_active_runner_unique/);
    assert.equal((await registry.musterAssignment(otherRunId)), null);
    assert.equal((await sql`SELECT status FROM live_runs WHERE run_id = ${otherRunId}`)[0].status, "unassigned");

    await sql`UPDATE live_runs SET status = 'assigned', runner_id = NULL, runner_kind = NULL, runner_pool_id = NULL, recipient_snapshot = NULL WHERE run_id = ${runId}`;
    await sql`UPDATE runner_pool_memberships SET active = false, ended_at = ${new Date(at + 2000)} WHERE pool_id = ${poolId} AND runner_id = ${runnerId}`;
    await sql`UPDATE runner_pools SET active = false WHERE id = ${poolId}`;
    await sql`UPDATE pool_settlement_accounts SET revoked_at = ${new Date(at + 2000)} WHERE id = ${account.id}`;
    await registry.saveMusterAssignment(assignment);
    const restored = (await sql`SELECT * FROM live_runs WHERE run_id = ${runId}`)[0];
    assert.equal(restored.status, "assigned");
    assert.equal(restored.runner_id, runnerId);
    assert.equal(restored.runner_kind, "internal");
    assert.equal(restored.runner_pool_id, poolId);
    assert.deepEqual(restored.recipient_snapshot, recipient);
    await assert.rejects(registry.saveMusterAssignment({ ...assignment, routedFloorRateKobo: 1, runnerDeliveryBasisKobo: 1 }), /first valid acceptance/);
    assert.deepEqual((await registry.musterAssignment(runId)).recipient, recipient);

    await sql`UPDATE runner_pools SET active = true WHERE id = ${poolId}`;
    const capacityResults = await Promise.allSettled([
      registry.saveRunnerPoolMembership({ poolId, marketId, runnerId: capacityRunnerId, active: true, joinedAt: at }),
      registry.saveRunnerPoolMembership({ poolId: otherPoolId, marketId, runnerId: capacityRunnerId, active: true, joinedAt: at }),
    ]);
    assert.equal(capacityResults.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(capacityResults.filter((result) => result.status === "rejected").length, 1);
    const memberships = await sql`SELECT pool_id FROM runner_pool_memberships WHERE runner_id = ${capacityRunnerId} AND active = true`;
    assert.equal(memberships.length, 1);
    const active = await registry.activeRunnerPool(marketId, capacityRunnerId);
    assert.equal(active?.id ?? null, memberships[0].pool_id === poolId ? poolId : null);
    await assert.rejects(
      registry.saveRunnerPoolMembership({ poolId: memberships[0].pool_id === poolId ? otherPoolId : poolId, marketId, runnerId: capacityRunnerId, active: true, joinedAt: at + 1000 }),
      /active pool/i,
    );
  } finally {
    await sql`DELETE FROM muster_assignments WHERE run_id IN (${runId}, ${otherRunId})`;
    await sql`DELETE FROM live_runs WHERE run_id IN (${runId}, ${otherRunId})`;
    await sql`DELETE FROM pool_settlement_accounts WHERE pool_id IN (${poolId}, ${otherPoolId})`;
    await sql`DELETE FROM runner_pool_memberships WHERE pool_id IN (${poolId}, ${otherPoolId})`;
    await sql`DELETE FROM runner_pools WHERE id IN (${poolId}, ${otherPoolId})`;
    await sql`DELETE FROM markets WHERE id = ${marketId}`;
    await sql.end();
  }
});

test("Postgres global-admin custody exceptions preserve staff checks and replay atomically", { timeout: 120_000 }, async () => {
  const suffix = randomUUID();
  const registry = new PostgresCoreRegistry(databaseUrl);
  const marketId = `Registry Postgres ${suffix}`;
  const pointId = `muster-point:postgres:${suffix}`;
  const runId = `run:postgres:${suffix}`;
  const adminId = "ops:postgres-global-admin";
  const receivedAt = 1_800_000_100_000;
  const sql = postgres(databaseUrl, { max: 1, prepare: false });
  try {
    await registry.upsertMarket({
      id: marketId, name: marketId, opensAt: "08:00", closesAt: "18:00",
      geofence: { center: { latitude: 6.4541, longitude: 3.3947 }, radiusMeters: 750 },
    });
    await registry.saveMusterPoint({
      id: pointId, marketId, name: "Postgres Point", location: { latitude: 6.4541, longitude: 3.3947 },
      partnerName: "Partner", partnerContactName: "Contact", partnerContactPhone: "+2348000000000",
      collectionInstructions: "Verify the receiver", active: true, createdAt: receivedAt - 1_000, updatedAt: receivedAt - 1_000,
    });
    const receipt = {
      runId, cartId: `cart:postgres:${suffix}`, pointId, challengeId: `receipt:postgres:${suffix}`,
      photoCaptureRef: `r2://archive/evidence/runs/${runId}/muster/receipt/receipt:postgres:${suffix}/receipt.jpg`,
      receivedByOperatorId: adminId, receivedAt,
    };
    await assert.rejects(registry.saveMusterPointReceipt(receipt), /active point-scoped staff/);
    const receiptException = { event: "receipt", receipt, adminId, reason: "Reviewed by global admin", occurredAt: receivedAt };
    await registry.saveMusterCustodyException(receiptException);
    await registry.saveMusterCustodyException(receiptException);
    await assert.rejects(registry.saveMusterCustodyException({ ...receiptException, reason: "rewrite" }), /write-once/);
    assert.deepEqual(await registry.musterPointReceipt(runId), receipt);
    assert.equal((await registry.listMusterEvidence(runId)).length, 1);

    const collection = {
      runId, pointId, challengeId: `collection:postgres:${suffix}`,
      photoCaptureRef: `r2://archive/evidence/runs/${runId}/muster/collection/collection:postgres:${suffix}/collection.jpg`,
      collectedByParticipantId: `buyer:postgres:${suffix}`, confirmedByOperatorId: adminId, collectedAt: receivedAt + 10_000,
    };
    await assert.rejects(registry.saveBuyerCollection(collection), /active point-scoped staff/);
    const collectionException = { event: "collection", collection, adminId, reason: "Post-close global admin review", occurredAt: collection.collectedAt };
    await registry.saveMusterCustodyException(collectionException);
    await registry.saveMusterCustodyException(collectionException);
    await assert.rejects(registry.saveMusterCustodyException({
      ...collectionException, collection: { ...collection, challengeId: `replacement:${suffix}` },
    }), /write-once/);
    await assert.rejects(registry.saveMusterCustodyException({
      ...collectionException, collection: { ...collection, runId: `run:missing-receipt:${suffix}` },
    }), /prior Muster Point Receipt/);
    const storedCollection = await registry.buyerCollection(runId);
    assert.ok(storedCollection);
    for (const [key, value] of Object.entries(collection)) assert.deepEqual(storedCollection[key], value);
    assert.equal((await registry.listMusterEvidence(runId)).length, 2);
    const audits = await registry.listGovernanceAudit("muster-point", pointId);
    assert.equal(audits.length, 2);
    assert.deepEqual(audits.map((entry) => entry.action), ["muster-custody-exception", "muster-custody-exception"]);
    assert.equal(audits[1].actorId, adminId);
    assert.equal(audits[1].occurredAt, collection.collectedAt);
    assert.deepEqual(audits[1].metadata, { runId, event: "collection", reason: collectionException.reason });

    const evidenceRows = await sql`SELECT count(*)::integer AS count FROM muster_evidence WHERE run_id = ${runId}`;
    const auditRows = await sql`SELECT count(*)::integer AS count FROM governance_audit WHERE entity_id = ${pointId}`;
    assert.equal(evidenceRows[0].count, 2);
    assert.equal(auditRows[0].count, 2);
  } finally {
    await sql`DELETE FROM muster_evidence WHERE run_id = ${runId}`;
    await sql`DELETE FROM governance_audit WHERE entity_id = ${pointId}`;
    await sql`DELETE FROM buyer_collections WHERE run_id = ${runId}`;
    await sql`DELETE FROM muster_point_receipts WHERE run_id = ${runId}`;
    await sql`DELETE FROM muster_points WHERE id = ${pointId}`;
    await sql`DELETE FROM markets WHERE id = ${marketId}`;
    await sql.end();
  }
});

test("Postgres Participant Capability History maps a NULL reason to undefined", { timeout: 120_000 }, async () => {
  const participantId = `participant:capability-history:${randomUUID()}`;
  const registry = new PostgresCoreRegistry(databaseUrl);
  const sql = postgres(databaseUrl, { max: 1, prepare: false });
  try {
    await registry.saveParticipant({
      id: participantId, role: "buyer", displayName: "History Test", kycStatus: "verified",
      idDocumentType: "bvn", idDocumentHash: "hash:history-test", markets: ["Balogun"], createdAt: 1_800_000_000_000,
    });
    await registry.saveParticipantCapability({
      participantId, capability: "buyer", admission: "admitted", createdAt: 1_800_000_000_000, updatedAt: 1_800_000_000_000,
    });
    const historyId = `capability-history:${participantId}:buyer:admitted:1800000000000`;
    await registry.appendParticipantCapabilityHistory({
      id: historyId, participantId, capability: "buyer", action: "admitted", actorId: participantId, occurredAt: 1_800_000_000_000,
    });

    const rows = await sql`SELECT reason FROM participant_capability_history WHERE id = ${historyId}`;
    assert.equal(rows[0].reason, null);
    const history = await registry.participantCapabilityHistory(participantId);
    assert.equal(history.length, 1);
    assert.equal(history[0].reason, undefined);
  } finally {
    await sql`DELETE FROM participant_capability_history WHERE participant_id = ${participantId}`;
    await sql`DELETE FROM participant_capabilities WHERE participant_id = ${participantId}`;
    await sql`DELETE FROM participant_profiles WHERE participant_id = ${participantId}`;
    await sql.end();
  }
});

test("Postgres Rider Associations map a NULL contact email to undefined", { timeout: 120_000 }, async () => {
  const id = `rider-association:postgres:${randomUUID()}`;
  const association = {
    id,
    legalName: "Postgres Riders",
    contractRef: `contract:${randomUUID()}`,
    status: "contracted",
    contactName: "Coordinator",
    contactPhone: "+2348000000000",
    createdAt: 1_800_000_000_000,
    updatedAt: 1_800_000_000_000,
  };
  const registry = new PostgresCoreRegistry(databaseUrl);
  const sql = postgres(databaseUrl, { max: 1, prepare: false });
  try {
    await registry.saveRiderAssociation(association);
    const rows = await sql`SELECT contact_email FROM rider_associations WHERE id = ${id}`;
    assert.equal(rows[0].contact_email, null);
    const stored = await registry.riderAssociation(id);
    assert.ok(stored);
    assert.equal(stored.contactEmail, undefined);
    assert.equal(stored.contactName, association.contactName);
    assert.equal(stored.contactPhone, association.contactPhone);
    assert.equal(stored.contractRef, association.contractRef);
    assert.deepEqual(await registry.listRiderAssociations().then((entries) => entries.find((entry) => entry.id === id)), stored);
  } finally {
    await sql`DELETE FROM rider_associations WHERE id = ${id}`;
    await sql.end();
  }
});


test("Postgres Muster Points map a NULL contact email to undefined", { timeout: 120_000 }, async () => {
  const suffix = randomUUID();
  const marketId = `market:null-email:${suffix}`;
  const pointId = `muster-point:null-email:${suffix}`;
  const registry = new PostgresCoreRegistry(databaseUrl);
  const sql = postgres(databaseUrl, { max: 1, prepare: false });
  try {
    await registry.upsertMarket({
      id: marketId, name: marketId, opensAt: "08:00", closesAt: "18:00",
      geofence: { center: { latitude: 6.4541, longitude: 3.3947 }, radiusMeters: 750 },
    });
    await registry.saveMusterPoint({
      id: pointId, marketId, name: "No Email Point", location: { latitude: 6.4541, longitude: 3.3947 },
      partnerName: "Partner", partnerContactName: "Contact", partnerContactPhone: "+2348000000000",
      collectionInstructions: "Verify the receiver", active: true,
      createdAt: 1_800_000_000_000, updatedAt: 1_800_000_000_000,
    });

    const rows = await sql`SELECT partner_contact_email FROM muster_points WHERE id = ${pointId}`;
    assert.equal(rows[0].partner_contact_email, null);
    const stored = await registry.musterPoint(pointId);
    assert.ok(stored);
    assert.equal(stored.partnerContactEmail, undefined);
  } finally {
    await sql`DELETE FROM muster_points WHERE id = ${pointId}`;
    await sql`DELETE FROM markets WHERE id = ${marketId}`;
    await sql.end();
  }
});

test("Postgres Store Revisions map NULL pickup instructions to undefined", { timeout: 120_000 }, async () => {
  const suffix = randomUUID();
  const marketId = `market:null-instructions:${suffix}`;
  const participantId = `participant:null-instructions:${suffix}`;
  const storeId = `store:null-instructions:${suffix}`;
  const revisionId = `store-revision:null-instructions:${suffix}`;
  const submittedAt = 1_800_000_000_000;
  const registry = new PostgresCoreRegistry(databaseUrl);
  const sql = postgres(databaseUrl, { max: 1, prepare: false });
  try {
    await registry.upsertMarket({ id: marketId, name: marketId, opensAt: "08:00", closesAt: "18:00" });
    await registry.saveParticipant({
      id: participantId, role: "seller", displayName: "Revision Seller", kycStatus: "verified",
      idDocumentType: "bvn", idDocumentHash: "hash:null-instructions", markets: [marketId], createdAt: submittedAt,
    });
    const pickupLocation = { address: "1 Market Street", location: { latitude: 6.4541, longitude: 3.3947 } };
    await registry.saveStore({
      id: storeId, market: marketId, name: "Revision Store", sellerParticipantId: participantId,
      exchangePoint: "Front desk", pickupLocation, shopItems: ["Rice"], joinedAt: submittedAt,
    });
    await registry.saveStoreRevision({
      id: revisionId, storeId, name: "Revised Store", pickupLocation, status: "pending",
      submittedAt, eligibleAt: submittedAt + 120 * 60 * 60_000,
    });

    const rows = await sql`SELECT pickup_instructions FROM store_revisions WHERE id = ${revisionId}`;
    assert.equal(rows[0].pickup_instructions, null);
    const stored = await registry.storeRevision(revisionId);
    assert.ok(stored);
    assert.equal(stored.pickupLocation.instructions, undefined);
  } finally {
    await sql`DELETE FROM store_revisions WHERE id = ${revisionId}`;
    await sql`DELETE FROM shop_items WHERE store_id = ${storeId}`;
    await sql`DELETE FROM stores WHERE id = ${storeId}`;
    await sql`DELETE FROM participant_profiles WHERE participant_id = ${participantId}`;
    await sql`DELETE FROM markets WHERE id = ${marketId}`;
    await sql.end();
  }
});

test("Postgres Muster Measurements map NULL notes to undefined", { timeout: 120_000 }, async () => {
  const suffix = randomUUID();
  const marketId = `market:null-notes:${suffix}`;
  const pointId = `muster-point:null-notes:${suffix}`;
  const scaleId = `scale:null-notes:${suffix}`;
  const runId = `run:null-notes:${suffix}`;
  const measurementId = `measurement:null-notes:${suffix}`;
  const receivedAt = 1_800_000_000_000;
  const measuredAt = receivedAt + 10_000;
  const registry = new PostgresCoreRegistry(databaseUrl);
  const sql = postgres(databaseUrl, { max: 1, prepare: false });
  try {
    await registry.upsertMarket({
      id: marketId, name: marketId, opensAt: "08:00", closesAt: "18:00",
      geofence: { center: { latitude: 6.4541, longitude: 3.3947 }, radiusMeters: 750 },
    });
    await registry.saveMusterPoint({
      id: pointId, marketId, name: "No Notes Point", location: { latitude: 6.4541, longitude: 3.3947 },
      partnerName: "Partner", partnerContactName: "Contact", partnerContactPhone: "+2348000000000",
      collectionInstructions: "Verify the receiver", active: true,
      createdAt: receivedAt - 1_000, updatedAt: receivedAt - 1_000,
    });
    await registry.saveCalibratedScale({
      id: scaleId, pointId, assetTag: "SCALE-1", active: true, calibrationDueAt: measuredAt + 10_000,
      createdAt: receivedAt - 1_000, updatedAt: receivedAt - 1_000,
    });
    await sql`
      INSERT INTO muster_point_receipts (run_id, cart_id, point_id, challenge_id, photo_capture_ref, received_by_operator_id, received_at)
      VALUES (${runId}, ${`cart:null-notes:${suffix}`}, ${pointId}, ${`receipt:null-notes:${suffix}`},
        ${`r2://archive/evidence/runs/${runId}/muster/receipt/receipt.jpg`}, ${"ops:null-notes"}, ${new Date(receivedAt)})`;
    await registry.saveMusterPointMeasurement({
      id: measurementId, runId, pointId, packages: [{ packageId: "package:1", actualWeightKg: 1.25 }],
      totalActualWeightKg: 1.25, scaleId, scaleDisplayCaptureRefs: [`r2://archive/evidence/runs/${runId}/muster/scale/display.jpg`],
      measuredByOperatorId: "ops:null-notes", measuredAt,
    });

    const rows = await sql`SELECT notes FROM muster_point_measurements WHERE id = ${measurementId}`;
    assert.equal(rows[0].notes, null);
    const stored = await registry.listMusterPointMeasurements(runId);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].notes, undefined);
  } finally {
    await sql`DELETE FROM muster_point_measurements WHERE id = ${measurementId}`;
    await sql`DELETE FROM muster_point_receipts WHERE run_id = ${runId}`;
    await sql`DELETE FROM calibrated_scales WHERE id = ${scaleId}`;
    await sql`DELETE FROM muster_points WHERE id = ${pointId}`;
    await sql`DELETE FROM markets WHERE id = ${marketId}`;
    await sql.end();
  }
});
