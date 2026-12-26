import { Hono } from "hono";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Participant, ShopItemDictionaryEntry, Store } from "@market-runs/proto";
import type { Env } from "../src/config/env.js";
import { participant } from "../src/app/middleware/participant.js";
import { requestId } from "../src/app/middleware/request-id.js";
import { storeGovernanceRoutes, syncStoreToMarket } from "../src/app/routes/store-governance.js";
import { storeGovernanceAdminRoutes } from "../src/app/routes/store-governance-admin.js";
import { ensureShopItemDictionaryEntry, resolveShopItemDictionaryEntry } from "../src/app/shop-item-dictionary.js";
import { coreRegistry } from "../src/registry/index.js";
import type { CoreRegistry } from "../src/registry/index.js";
import { bindings, internalPost, marketStub, readJson } from "./helpers.js";

const prefix = `dictionary-it-${crypto.randomUUID()}`;
const market = `Market ${prefix}`;
const sellerId = `seller:${prefix}`;
const sourceName = `${prefix} Tomatoe`;
const targetName = `${prefix} Tomatoes`;
let database: ReturnType<typeof postgres>;
let env: Env;
let registry: CoreRegistry;

function sellerApi(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", requestId());
  app.use("*", participant());
  app.route("/markets", storeGovernanceRoutes());
  return app;
}

function adminApi(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", requestId());
  app.use("*", async (c, next) => {
    c.set("opsIdentity", { id: `ops:${prefix}`, email: "ops@dictionary.test", name: "Dictionary Ops", role: "operator", mustChangePassword: false });
    await next();
  });
  app.route("/ops/api", storeGovernanceAdminRoutes());
  return app;
}

function identity(id: string, role: "buyer" | "seller"): Record<string, string> {
  return { "x-participant-id": id, "x-participant-role": role };
}

async function seedSeller(): Promise<void> {
  const participantRecord: Participant = {
    id: sellerId,
    role: "seller",
    displayName: sellerId,
    kycStatus: "verified",
    idDocumentType: "nin",
    idDocumentHash: `hash:${sellerId}`,
    markets: [market],
    createdAt: Date.now(),
  };
  await registry.saveParticipant(participantRecord);
}

async function seedStore(entry: ShopItemDictionaryEntry): Promise<Store> {
  const now = Date.now();
  const store: Store = {
    id: `store:${prefix}`,
    market,
    name: "Dictionary Store",
    sellerParticipantId: sellerId,
    exchangePoint: "Stall 1",
    shopItems: [entry.name],
    shopItemRecords: [{
      id: `shop-item:${prefix}`,
      storeId: `store:${prefix}`,
      dictionaryId: entry.id,
      name: entry.name,
      normalizedName: entry.normalizedName,
      active: true,
      createdAt: now,
      updatedAt: now,
    }],
    joinedAt: now,
  };
  await registry.saveStore(store);
  expect(await syncStoreToMarket(env, registry, store.id)).toBeNull();
  return store;
}

async function postIntent(intentId: string, shopItemDictionaryId: string): Promise<Response> {
  return marketStub(market).fetch(internalPost("/intent", {
    type: "intent.posted",
    intentId,
    shopItemDictionaryId,
    quantity: 1,
    unit: "kg",
    priceBand: { minKobo: 50_000, maxKobo: 150_000 },
    market,
    buyerId: `buyer:${prefix}`,
  }));
}

async function cleanup() {
  await database`DELETE FROM reserved_goods_clearances WHERE seller_participant_id = ${sellerId}`;
  await database`DELETE FROM reserved_goods_mappings WHERE created_by IN (${sellerId}, ${`ops:${prefix}`})`;
  await database`DELETE FROM reserved_goods WHERE id = ${`goods:${prefix}`}`;
  await database`DELETE FROM governance_audit WHERE entity_id LIKE ${`%${prefix}%`}`;
  await database`DELETE FROM shop_items WHERE store_id = ${`store:${prefix}`}`;
  await database`DELETE FROM stores WHERE id = ${`store:${prefix}`}`;
  await database`DELETE FROM shop_item_dictionary WHERE id IN (SELECT id FROM shop_item_dictionary WHERE name LIKE ${`${prefix}%`})`;
  await database`DELETE FROM participant_profiles WHERE participant_id = ${sellerId}`;
  await database`DELETE FROM markets WHERE id = ${market}`;
}

beforeAll(async () => {
  const databaseUrl = process.env.SHOP_ITEM_DICTIONARY_TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:54322/market_runs_test";
  database = postgres(databaseUrl, { max: 1, prepare: false });
  env = new Proxy(bindings, {
    get: (target, property, receiver) => property === "DATABASE_URL" ? databaseUrl : Reflect.get(target, property, receiver),
  }) as Env;
  registry = coreRegistry(env);
  await cleanup();
  await registry.upsertMarket({ id: market, name: market, opensAt: "08:00", closesAt: "18:00" });
  await seedSeller();
});

afterAll(async () => {
  await cleanup();
  await database.end();
});

describe("global Shop Item dictionary with Reserved Goods", () => {
  it("supports Seller creation, selection-only Intents, and Ops merge without clearance bypass", async () => {
    const seller = sellerApi();
    const created = await seller.fetch(new Request(`http://edge/markets/${encodeURIComponent(market)}/store/dictionary`, {
      method: "POST",
      headers: { "content-type": "application/json", ...identity(sellerId, "seller") },
      body: JSON.stringify({ name: sourceName }),
    }), env);
    expect(created.status, await created.clone().text()).toBe(200);
    const source = (await readJson(created)).entry as ShopItemDictionaryEntry;
    expect(source.reviewedAt).toBeNull();

    const duplicate = await seller.fetch(new Request(`http://edge/markets/${encodeURIComponent(market)}/store/dictionary`, {
      method: "POST",
      headers: { "content-type": "application/json", ...identity(sellerId, "seller") },
      body: JSON.stringify({ name: `  ${sourceName.toUpperCase()}  ` }),
    }), env);
    expect(((await readJson(duplicate)).entry as ShopItemDictionaryEntry).id).toBe(source.id);

    const dictionaryPage = await adminApi().fetch(new Request(`http://edge/ops/api/admin/shop-item-dictionary?search=${encodeURIComponent(sourceName)}&limit=1&offset=0`), env);
    expect(dictionaryPage.status).toBe(200);
    expect(await readJson(dictionaryPage)).toMatchObject({ total: 1, items: [{ id: source.id, name: sourceName }] });

    const store = await seedStore(source);
    const goodsId = `goods:${prefix}`;
    await registry.saveReservedGoods({
      id: goodsId,
      name: `Reserved ${prefix}`,
      description: "Reserved dictionary integration class",
      evidenceRequirements: [],
      active: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const freeformMapping = await adminApi().fetch(new Request("http://edge/ops/api/admin/reserved-goods-mappings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reservedGoodsId: goodsId, name: "A name outside the global dictionary" }),
    }), env);
    expect(freeformMapping.status).toBe(400);
    const createdMapping = await adminApi().fetch(new Request("http://edge/ops/api/admin/reserved-goods-mappings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reservedGoodsId: goodsId, dictionaryId: source.id }),
    }), env);
    expect(createdMapping.status, await createdMapping.clone().text()).toBe(201);
    expect((await readJson(createdMapping)).mapping.normalizedName).toBe(source.normalizedName);
    expect(await syncStoreToMarket(env, registry, store.id)).toBeNull();
    expect((await readJson(await marketStub(market).fetch(new Request("http://do/vocabulary")))).items).toEqual([]);
    expect((await postIntent(`intent-blocked:${prefix}`, source.id)).status).toBe(409);

    const evidence = await seller.fetch(new Request(`http://edge/markets/${encodeURIComponent(market)}/store/clearances/${encodeURIComponent(goodsId)}/evidence`, {
      method: "POST",
      headers: { "content-type": "application/json", ...identity(sellerId, "seller") },
      body: JSON.stringify({ evidenceRefs: [`r2://archive/${prefix}/clearance-evidence.jpg`] }),
    }), env);
    expect(evidence.status, await evidence.clone().text()).toBe(200);
    expect((await readJson(evidence)).clearance).toMatchObject({ sellerParticipantId: sellerId, reservedGoodsId: goodsId, status: "pending" });

    const approvedAt = Date.now();
    const clearanceId = (await registry.reservedGoodsClearance(sellerId, goodsId))!.id;
    const approved = await adminApi().fetch(new Request(`http://edge/ops/api/admin/reserved-goods-clearances/${encodeURIComponent(clearanceId)}/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "approved", revalidationDueAt: approvedAt + 100_000 }),
    }), env);
    expect(approved.status, await approved.clone().text()).toBe(200);
    expect((await readJson(approved)).clearance.status).toBe("approved");
    expect(await syncStoreToMarket(env, registry, store.id)).toBeNull();
    const posted = await postIntent(`intent:${prefix}`, source.id);
    expect(posted.status, await posted.clone().text()).toBe(200);

    const target = await ensureShopItemDictionaryEntry(registry, targetName, `ops:${prefix}`, Date.now());
    const merged = await adminApi().fetch(new Request(`http://edge/ops/api/admin/shop-item-dictionary/${encodeURIComponent(source.id)}/merge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetId: target.id }),
    }), env);
    expect(merged.status, await merged.clone().text()).toBe(200);
    expect((await resolveShopItemDictionaryEntry(registry, source.id)).id).toBe(target.id);
    expect((await registry.shopItem(store.shopItemRecords[0]!.id))?.dictionaryId).toBe(target.id);
    expect(await registry.listReservedGoodsMappings(target.normalizedName)).toHaveLength(1);

    const discovered = await marketStub(market).fetch(new Request(`http://do/discovery?shopItemDictionaryIds=${encodeURIComponent(target.id)}`));
    const entries = (await readJson(discovered)).intents as Array<{ intent: { id: string; shopItemDictionaryId: string } }>;
    expect(entries.map((entry) => entry.intent.id)).toContain(`intent:${prefix}`);

    const renamed = await adminApi().fetch(new Request(`http://edge/ops/api/admin/shop-item-dictionary/${encodeURIComponent(target.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: `${prefix} Fresh Tomatoes`, reviewed: true }),
    }), env);
    expect(renamed.status, await renamed.clone().text()).toBe(200);
    expect((await registry.shopItem(store.shopItemRecords[0]!.id))?.name).toBe(`${prefix} Fresh Tomatoes`);
    expect((await registry.listReservedGoodsMappings(`${prefix.toLowerCase()} fresh tomatoes`))).toHaveLength(1);

    const freeform = await marketStub(market).fetch(internalPost("/intent", {
      type: "intent.posted",
      intentId: `intent-freeform:${prefix}`,
      shopItem: "Anything typed by a buyer",
      quantity: 1,
      unit: "kg",
      priceBand: { minKobo: 50_000, maxKobo: 150_000 },
      market,
    }));
    expect(freeform.status).toBe(400);

    const deactivated = await adminApi().fetch(new Request(`http://edge/ops/api/admin/shop-item-dictionary/${encodeURIComponent(target.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ active: false }),
    }), env);
    expect(deactivated.status).toBe(200);
    expect((await readJson(await marketStub(market).fetch(new Request("http://do/vocabulary")))).items).toEqual([]);
    expect((await postIntent(`intent-deactivated:${prefix}`, target.id)).status).toBe(409);
  });
});
