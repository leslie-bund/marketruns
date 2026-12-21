import { runInDurableObject } from "cloudflare:test";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORE_PROFILE_REVIEW_DELAY_MS, StoreRegisteredSchema, type Participant, type Store } from "@market-runs/proto";
import { signSessionToken } from "@market-runs/domain";
import type { Env } from "../src/config/env.js";
import { createApp } from "../src/app/app.js";
import { participant } from "../src/app/middleware/participant.js";
import { requestId } from "../src/app/middleware/request-id.js";
import { recordStoreRegistration, storeGovernanceRoutes, syncStoreToMarket } from "../src/app/routes/store-governance.js";
import { ensureShopItemDictionaryEntry } from "../src/app/shop-item-dictionary.js";
import { storeGovernanceAdminRoutes } from "../src/app/routes/store-governance-admin.js";
import { opsParticipantCapabilityRoute } from "../src/app/routes/command.js";
import { participantObjectName } from "../src/do/participant-do.js";
import { STATE_KEY } from "../src/do/state.js";
import { coreRegistry } from "../src/registry/index.js";
import { acceptProduct, bindings, checkout, internalPost, marketStub, postIntent, productStub, readJson, runStub } from "./helpers.js";

const PICKUP = { address: "Stall 1", location: { latitude: 6.4541, longitude: 3.3947 }, instructions: "Call on arrival" };

function sellerApi(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", requestId());
  app.use("*", participant());
  app.route("/markets", storeGovernanceRoutes());
  return app;
}

function adminApi(role: "operator" | "admin" = "admin"): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", requestId());
  app.use("*", async (c, next) => {
    c.set("opsIdentity", { id: "ops:governance-test", email: "ops@governance.test", name: "Governance", role, mustChangePassword: false });
    await next();
  });
  app.route("/ops/api", storeGovernanceAdminRoutes());
  app.route("/ops/api/participant-capabilities", opsParticipantCapabilityRoute());
  return app;
}

function identity(id: string, role: "buyer" | "seller" = "seller"): Record<string, string> {
  return { "x-participant-id": id, "x-participant-role": role };
}

async function seedSeller(id: string, markets: string[] = ["Balogun"]): Promise<void> {
  const participantRecord: Participant = {
    id,
    role: "seller",
    displayName: id,
    kycStatus: "verified",
    idDocumentType: "nin",
    idDocumentHash: `hash:${id}`,
    markets,
    createdAt: Date.now(),
  };
  await coreRegistry(bindings).saveParticipant(participantRecord);
  const stub = bindings.PARTICIPANT_DO.get(bindings.PARTICIPANT_DO.idFromName(participantObjectName(id)));
  await runInDurableObject(stub, async (_instance, state) => { await state.storage.put(STATE_KEY, participantRecord); });
}

async function seedStore(id: string, sellerParticipantId: string, market = "Balogun", shopItems = ["Tomatoes"], name = "Current Store"): Promise<Store> {
  const registry = coreRegistry(bindings);
  const now = Date.now();
  const dictionaryEntries = await Promise.all(shopItems.map((item) => ensureShopItemDictionaryEntry(registry, item, "test:dictionary", now));
  const store: Store = {
    id,
    market,
    name,
    sellerParticipantId,
    exchangePoint: PICKUP.address,
    pickupLocation: PICKUP,
    shopItems: dictionaryEntries.map((entry) => entry.name),
    shopItemRecords: dictionaryEntries.map((entry) => ({
      id: `shop-item:${id}:${entry.id}`,
      storeId: id,
      dictionaryId: entry.id,
      name: entry.name,
      normalizedName: entry.normalizedName,
      active: true,
      createdAt: now,
      updatedAt: now,
    })),
    joinedAt: now,
  };
  await coreRegistry(bindings).saveStore(store);
  const failed = await syncStoreToMarket(bindings, coreRegistry(bindings), id);
  expect(failed).toBeNull();
  return (await coreRegistry(bindings).store(id))!;
}

async function offer(productId: string, intentId: string, market: string, store: Store): Promise<Response> {
  return productStub(productId).fetch(internalPost("/offer", {
    productId,
    intentId,
    market,
    shopItem: "client field is not authoritative",
    shopItemDictionaryId: store.shopItemRecords[0]!.dictionaryId,
    quantity: 1,
    unit: "kg",
    priceKobo: 100_000,
    sellerName: "Untrusted Store Name",
    storeId: store.id,
    sellerParticipantId: store.sellerParticipantId,
    exchangePoint: "Untrusted Point",
  }));
}

afterEach(() => vi.restoreAllMocks());

describe("canonical Shop Items and current Reserved Goods clearance", () => {
  it("requires every mapped class and removes restricted items from MarketDO matching", async () => {
    const suffix = crypto.randomUUID();
    const sellerId = `seller:${suffix}`;
    await seedSeller(sellerId);
    const shopItem = `Restricted ${suffix}`;
    const store = await seedStore(`store:${suffix}`, sellerId, "Balogun", [shopItem]);
    const registry = coreRegistry(bindings);
    for (const kind of ["pharmacy", "electronics"]) {
      const goodsId = `goods:${kind}:${suffix}`;
      await registry.saveReservedGoods({
        id: goodsId,
        name: kind,
        description: `${kind} controls`,
        evidenceRequirements: [],
        active: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      await registry.saveReservedGoodsMapping({
        id: `mapping:${kind}:${suffix}`,
        reservedGoodsId: goodsId,
        normalizedName: shopItem.toLowerCase(),
        createdBy: "ops:test",
        createdAt: Date.now(),
      });
    }
    await syncStoreToMarket(bindings, registry, store.id);
    const liveStores = await readJson(await marketStub(store.market).fetch(new Request("http://do/stores")));
    expect((liveStores.stores as Store[]).find((entry) => entry.id === store.id)?.shopItems).toEqual([]);

    const intentId = `intent-${suffix}`;
    expect((await marketStub(store.market).fetch(internalPost("/intent", {
      type: "intent.posted",
      intentId,
      shopItem,
      shopItemDictionaryId: store.shopItemRecords[0]!.dictionaryId,
      quantity: 1,
      unit: "kg",
      priceBand: { minKobo: 50_000, maxKobo: 150_000 },
      market: store.market,
      buyerId: `buyer:${suffix}`,
    }))).status).toBe(200);
    const productId = `product:${suffix}`;
    expect((await offer(productId, intentId, store.market, store)).status).toBe(403);
    const approvedAt = Date.now();
    await registry.saveReservedGoodsClearance({
      id: `clearance:one:${suffix}`,
      sellerParticipantId: sellerId,
      reservedGoodsId: `goods:pharmacy:${suffix}`,
      status: "approved",
      evidenceRefs: [],
      submittedAt: approvedAt,
      reviewedBy: "ops:test",
      reviewedAt: approvedAt,
      revalidationDueAt: approvedAt + 100_000,
      updatedAt: approvedAt,
    });
    const oneClass = await offer(productId, intentId, store.market, store);
    expect(oneClass.status).toBe(403);
    expect((await readJson(oneClass)).error).toBe("reserved-goods-clearance-required");
    await registry.saveReservedGoodsClearance({
      id: `clearance:two:${suffix}`,
      sellerParticipantId: sellerId,
      reservedGoodsId: `goods:electronics:${suffix}`,
      status: "approved",
      evidenceRefs: [],
      submittedAt: approvedAt,
      reviewedBy: "ops:test",
      reviewedAt: approvedAt,
      revalidationDueAt: approvedAt + 100_000,
      updatedAt: approvedAt,
    });
    const accepted = await offer(productId, intentId, store.market, store);
    expect(accepted.status).toBe(200);
    expect((await readJson(accepted)).product).toMatchObject({
      shopItem,
      sellerName: store.name,
      exchangePoint: store.exchangePoint,
      storeId: store.id,
    });
    expect(await syncStoreToMarket(bindings, registry, store.id)).toBeNull();
    const clearedStores = await readJson(await marketStub(store.market).fetch(new Request("http://do/stores")));
    expect((clearedStores.stores as Store[]).find((entry) => entry.id === store.id)?.shopItems).toEqual([shopItem]);
    const clearedDiscovery = await readJson(await marketStub(store.market).fetch(new Request(
      `http://do/discovery?shopItemDictionaryIds=${encodeURIComponent(store.shopItemRecords[0]!.dictionaryId)}`,
    )));
    expect((clearedDiscovery.intents as Array<{ intent: { id: string; shopItem: string } }>).map((entry) => entry.intent)).toMatchObject([
      { id: intentId, shopItem },
    ]);

    const secondProduct = `product:expired:${suffix}`;
    const expiredAt = Date.now();
    await registry.saveReservedGoodsClearance({
      id: `clearance:two:${suffix}`,
      sellerParticipantId: sellerId,
      reservedGoodsId: `goods:electronics:${suffix}`,
      status: "approved",
      evidenceRefs: [],
      submittedAt: approvedAt,
      reviewedBy: "ops:test",
      reviewedAt: approvedAt,
      revalidationDueAt: expiredAt - 1,
      updatedAt: expiredAt,
    });
    const expired = await offer(secondProduct, intentId, store.market, store);
    expect(expired.status).toBe(403);
    expect((await registry.reservedGoodsClearance(sellerId, `goods:electronics:${suffix}`))?.status).toBe("expired");
  });

  it("uses shared Shop Item normalization in authenticated offer prechecks", async () => {
    const suffix = crypto.randomUUID();
    const sellerId = `seller:normalized-offer:${suffix}`;
    const market = `Normalized Offer ${suffix}`;
    await seedSeller(sellerId, [market]);
    const registry = coreRegistry(bindings);
    const at = Date.now();
    const capabilities = [{ participantId: sellerId, capability: "seller" as const, admission: "admitted" as const, createdAt: at, updatedAt: at }];
    await registry.saveParticipant({
      ...(await registry.participant(sellerId))!,
      consumerPolicyVersion: "consumer-refund-v1",
      consumerPolicyAcceptedAt: at,
      capabilities,
    });
    const store = await seedStore(`store:normalized-offer:${suffix}`, sellerId, market, ["Tomatoes"]);
    const intentId = `intent-normalized-offer-${suffix}`;
    expect((await postIntent(intentId, market, `buyer:${suffix}`)).status).toBe(200);
    const secret = `normalized-offer-secret-${suffix}`;
    const token = await signSessionToken({ tokenId: `session:${suffix}`, participantId: sellerId, role: "seller", iat: at, exp: at + 60_000 }, secret);
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => property === "IDENTITY_SESSION_SECRET" ? secret : Reflect.get(target, property, receiver),
    }) as Env;
    const response = await createApp().fetch(new Request(`http://edge/markets/${encodeURIComponent(market)}/offers`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        productId: `product:normalized-offer:${suffix}`,
        intentId,
        market,
        shopItem: "  ＴＯＭＡＴＯＥＳ  ",
        shopItemDictionaryId: store.shopItemRecords[0]!.dictionaryId,
        quantity: 1,
        unit: "kg",
        priceKobo: 100_000,
        sellerName: "Untrusted",
        storeId: store.id,
        sellerParticipantId: sellerId,
        exchangePoint: "Untrusted",
      }),
    }), env);
    expect(response.status, await response.clone().text()).toBe(200);
  });

  it("lets only an owner add/deactivate canonical items and keeps a zero-item Store", async () => {
    const suffix = crypto.randomUUID();
    const sellerId = `seller:${suffix}`;
    await seedSeller(sellerId);
    const store = await seedStore(`store:${suffix}`, sellerId);
    const app = sellerApi();
    const dictionaryEntry = await ensureShopItemDictionaryEntry(coreRegistry(bindings), "  Fresh   Rice ", "test:dictionary", Date.now());
    const added = await app.fetch(new Request("http://edge/markets/Balogun/store/items", {
      method: "POST",
      headers: { "content-type": "application/json", ...identity(sellerId) },
      body: JSON.stringify({ dictionaryId: dictionaryEntry.id }),
    }), bindings);
    expect(added.status).toBe(201);
    const item = (await readJson(added)).item as { id: string; normalizedName: string };
    expect(item.normalizedName).toBe("fresh rice");
    expect((await coreRegistry(bindings).store(store.id))?.shopItems).toContain("Fresh   Rice");

    const stranger = await app.fetch(new Request(`http://edge/markets/Balogun/store/items/${encodeURIComponent(item.id)}`, {
      method: "DELETE",
      headers: identity("seller:stranger"),
    }), bindings);
    expect(stranger.status).toBe(404);
    for (const itemId of [item.id, store.shopItemRecords![0]!.id]) {
      const response = await app.fetch(new Request(`http://edge/markets/Balogun/store/items/${encodeURIComponent(itemId)}`, {
        method: "DELETE",
        headers: identity(sellerId),
      }), bindings);
      expect(response.status).toBe(200);
    }
    const current = await coreRegistry(bindings).store(store.id);
    expect(current?.shopItems).toEqual([]);
    expect(current?.shopItemRecords).toHaveLength(2);
    const liveStores = await readJson(await marketStub(store.market).fetch(new Request("http://do/stores")));
    expect((liveStores.stores as Store[]).find((entry) => entry.id === store.id)?.shopItems).toEqual([]);
  });
  it("filters session Seller discovery through live clearance and suspension and expires stale MarketDO projections", async () => {
    const suffix = crypto.randomUUID();
    const sellerId = `seller:session-discovery:${suffix}`;
    await seedSeller(sellerId);
    const registry = coreRegistry(bindings);
    const at = Date.now();
    await registry.saveParticipant({
      ...(await registry.participant(sellerId))!,
      consumerPolicyVersion: "consumer-refund-v1",
      consumerPolicyAcceptedAt: at,
      capabilities: [{ participantId: sellerId, capability: "seller", admission: "admitted", createdAt: at, updatedAt: at }],
    });
    await registry.saveParticipantCapability({ participantId: sellerId, capability: "seller", admission: "admitted", createdAt: at, updatedAt: at });
    const shopItem = `Reserved Discovery ${suffix}`;
    const store = await seedStore(`store:session-discovery:${suffix}`, sellerId, "Balogun", [shopItem]);
    const goodsId = `goods:session-discovery:${suffix}`;
    await registry.saveReservedGoods({ id: goodsId, name: goodsId, description: "Controlled", evidenceRequirements: [], active: true, createdAt: at, updatedAt: at });
    await registry.saveReservedGoodsMapping({ id: `mapping:session-discovery:${suffix}`, reservedGoodsId: goodsId, normalizedName: shopItem.toLowerCase(), createdBy: "ops:test", createdAt: at });
    await registry.saveReservedGoodsClearance({
      id: `clearance:session-discovery:${suffix}`, sellerParticipantId: sellerId, reservedGoodsId: goodsId, status: "approved",
      evidenceRefs: [], submittedAt: at, reviewedBy: "ops:test", reviewedAt: at, revalidationDueAt: at + 60_000, updatedAt: at,
    });
    await syncStoreToMarket(bindings, registry, store.id);
    const intentId = `intent:session-discovery:${suffix}`;
    await postIntent(intentId, store.market, `buyer:${suffix}`);
    await registry.saveReservedGoodsClearance({
      ...(await registry.reservedGoodsClearance(sellerId, goodsId))!, revalidationDueAt: at - 1,
    });
    const secret = `session-discovery-secret-${suffix}`;
    const token = await signSessionToken({ tokenId: `session:${suffix}`, participantId: sellerId, role: "seller", iat: at, exp: at + 60_000 }, secret);
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => property === "IDENTITY_SESSION_SECRET" ? secret : Reflect.get(target, property, receiver),
    }) as Env;
    const read = () => createApp().fetch(new Request(`http://edge/markets/${encodeURIComponent(store.market)}/discovery?storeId=${encodeURIComponent(store.id)}`, {
      headers: { authorization: `Bearer ${token}` },
    }), env);

    const expired = await read();
    expect(expired.status, await expired.clone().text()).toBe(200);
    expect((await readJson(expired)).intents).toEqual([]);
    expect((await registry.reservedGoodsClearance(sellerId, goodsId))?.status).toBe("expired");
    const liveStores = await readJson(await marketStub(store.market).fetch(new Request("http://do/stores")));
    expect((liveStores.stores as Store[]).find((entry) => entry.id === store.id)?.shopItems).toEqual([]);

    const capability = (await registry.participantCapabilities(sellerId))[0]!;
    await registry.saveParticipantCapability({ ...capability, suspendedAt: at, suspendedBy: "ops:test", suspensionReason: "Review", updatedAt: at });
    const suspended = await read();
    expect(suspended.status).toBe(403);
    expect((await readJson(suspended)).error).toBe("capability-suspended");
  });
});

describe("Store revisions and Seller suspension", () => {
  it("resets the exact 120-hour delay, preserves the current profile and existing Run snapshot", async () => {
    const suffix = crypto.randomUUID();
    const sellerId = `seller:${suffix}`;
    const buyerId = `buyer:${suffix}`;
    await seedSeller(sellerId);
    const store = await seedStore(`store:${suffix}`, sellerId);
    const intentId = `intent-${suffix}`;
    await postIntent(intentId, store.market, buyerId);
    const productId = `product:${suffix}`;
    expect((await offer(productId, intentId, store.market, store)).status).toBe(200);
    expect((await acceptProduct(productId, buyerId)).status).toBe(200);
    const checkedOut = await checkout(`cart:${store.market}:${buyerId}`, { kind: "plus-code", plusCode: "6FR5+8X Lagos" }, buyerId);
    expect(checkedOut.status).toBe(200);
    const runId = String((await readJson(checkedOut)).runId);
    const before = await readJson(await runStub(runId).fetch(new Request("http://do/")));
    expect(before.run.stops[0]).toMatchObject({ sellerName: "Current Store", exchangePoint: PICKUP.address });

    const initialNow = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(initialNow);
    const seller = sellerApi();
    const submit = () => seller.fetch(new Request("http://edge/markets/Balogun/store/revisions", {
      method: "POST",
      headers: { "content-type": "application/json", ...identity(sellerId) },
      body: JSON.stringify({
        name: "Approved Future Store",
        pickupLocation: { ...PICKUP, address: "Stall 99", instructions: "Use side entrance" },
      }),
    }), bindings);
    const submitted = await submit();
    expect(submitted.status).toBe(201);
    const revision = (await readJson(submitted)).revision as { id: string; submittedAt: number; eligibleAt: number };
    expect(revision.eligibleAt - revision.submittedAt).toBe(STORE_PROFILE_REVIEW_DELAY_MS);
    expect((await coreRegistry(bindings).store(store.id))?.name).toBe("Current Store");

    const resetAt = initialNow + 1_000;
    vi.spyOn(Date, "now").mockReturnValue(resetAt);
    const reset = await submit();
    const resetRevision = (await readJson(reset)).revision as { id: string; submittedAt: number; eligibleAt: number };
    expect(resetRevision.id).toBe(revision.id);
    expect(resetRevision.submittedAt).toBe(resetAt);
    expect(resetRevision.eligibleAt).toBe(resetAt + STORE_PROFILE_REVIEW_DELAY_MS);

    const admin = adminApi();
    const approve = () => admin.fetch(new Request(`http://edge/ops/api/admin/store-revisions/${encodeURIComponent(revision.id)}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }), bindings);
    vi.spyOn(Date, "now").mockReturnValue(resetRevision.eligibleAt - 1);
    expect((await approve()).status).toBe(409);
    vi.spyOn(Date, "now").mockReturnValue(resetRevision.eligibleAt);
    const approved = await approve();
    expect(approved.status).toBe(200);
    const current = await coreRegistry(bindings).store(store.id);
    expect(current).toMatchObject({ name: "Approved Future Store", exchangePoint: "Stall 99" });
    const after = await readJson(await runStub(runId).fetch(new Request("http://do/")));
    expect(after.run.stops[0]).toEqual(before.run.stops[0]);
  });

  it("suspends every Store, retires only unaccepted Products, and never resurrects them on restore", async () => {
    const suffix = crypto.randomUUID();
    const sellerId = `seller:${suffix}`;
    await seedSeller(sellerId, ["Balogun", "Computer Village"]);
    const first = await seedStore(`store:one:${suffix}`, sellerId, "Balogun");
    const second = await seedStore(`store:two:${suffix}`, sellerId, "Computer Village", ["Tomatoes"], "Second Store");
    const buyerId = `buyer:${suffix}`;
    await postIntent(`intent-one-${suffix}`, first.market, buyerId);
    await postIntent(`intent-two-${suffix}`, second.market, buyerId);
    expect((await offer(`product:open:${suffix}`, `intent-one-${suffix}`, first.market, first)).status).toBe(200);
    await postIntent(`intent-accepted-open-${suffix}`, first.market, buyerId);
    expect((await offer(`product:accepted-open:${suffix}`, `intent-accepted-open-${suffix}`, first.market, first)).status).toBe(200);
    expect((await acceptProduct(`product:accepted-open:${suffix}`, buyerId)).status).toBe(200);
    expect((await offer(`product:accepted:${suffix}`, `intent-two-${suffix}`, second.market, second)).status).toBe(200);
    expect((await acceptProduct(`product:accepted:${suffix}`, buyerId)).status).toBe(200);
    expect((await checkout(`cart:${second.market}:${buyerId}`, { kind: "plus-code", plusCode: "6FR5+8X Lagos" }, buyerId)).status).toBe(200);

    const admin = adminApi();
    const suspended = await admin.fetch(new Request(`http://edge/ops/api/admin/sellers/${encodeURIComponent(sellerId)}/suspension`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "Compliance review" }),
    }), bindings);
    expect(suspended.status).toBe(200);
    const result = await readJson(suspended);
    expect(result.retired).toEqual([`product:open:${suffix}`]);
    expect(result.preservedAccepted).toEqual([`product:accepted-open:${suffix}`]);
    expect((await productStub(`product:open:${suffix}`).fetch(new Request("http://do/"))).status).toBe(404);
    expect((await productStub(`product:accepted-open:${suffix}`).fetch(new Request("http://do/"))).status).toBe(200);
    expect((await productStub(`product:accepted:${suffix}`).fetch(new Request("http://do/"))).status).toBe(404);
    expect((await coreRegistry(bindings).store(first.id))?.shopItems).toEqual(["Tomatoes"]);
    expect((await coreRegistry(bindings).store(second.id))?.shopItems).toEqual(["Tomatoes"]);
    expect((await offer(`product:suspended:${suffix}`, `intent-one-${suffix}`, first.market, first)).status).toBe(403);

    const restored = await admin.fetch(new Request(`http://edge/ops/api/admin/sellers/${encodeURIComponent(sellerId)}/suspension`, {
      method: "DELETE",
    }), bindings);
    expect(restored.status).toBe(200);
    expect((await productStub(`product:open:${suffix}`).fetch(new Request("http://do/"))).status).toBe(404);
    expect((await offer(`product:restored:${suffix}`, `intent-one-${suffix}`, first.market, first)).status).toBe(200);
  });

  it("recovers an approved Store Revision after partial persistence and remains exactly replayable", async () => {
    const suffix = crypto.randomUUID();
    const sellerId = `seller:revision-recovery:${suffix}`;
    await seedSeller(sellerId);
    const store = await seedStore(`store:revision-recovery:${suffix}`, sellerId);
    const registry = coreRegistry(bindings);
    const now = Date.now();
    const revisionId = `store-revision:partial:${suffix}`;
    await registry.saveStoreRevision({
      id: revisionId,
      storeId: store.id,
      name: "Recovered Store Name",
      pickupLocation: { ...PICKUP, address: "Recovered Pickup" },
      status: "approved",
      submittedAt: now - STORE_PROFILE_REVIEW_DELAY_MS - 1,
      eligibleAt: now - 1,
      reviewedBy: "ops:partial-writer",
      reviewedAt: now - 1,
      reviewNote: "Revision committed before the Store write failed",
    });

    const approve = () => adminApi().fetch(new Request(`http://edge/ops/api/admin/store-revisions/${encodeURIComponent(revisionId)}/approve`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    }), bindings);
    const recovered = await approve();
    expect(recovered.status, await recovered.clone().text()).toBe(200);
    expect(await registry.store(store.id)).toMatchObject({ name: "Recovered Store Name", exchangePoint: "Recovered Pickup" });
    const liveStores = await readJson(await marketStub(store.market).fetch(new Request("http://do/stores")));
    expect((liveStores.stores as Store[]).find((entry) => entry.id === store.id)).toMatchObject({ name: "Recovered Store Name", exchangePoint: "Recovered Pickup" });
    expect((await approve()).status).toBe(200);
    expect(await registry.listGovernanceAudit("store-revision", revisionId)).toHaveLength(1);
  });

  it("requires admin for generic Seller suspension and restoration", async () => {
    const suffix = crypto.randomUUID();
    const sellerId = `seller:generic-admin:${suffix}`;
    await seedSeller(sellerId);
    const registry = coreRegistry(bindings);
    const suspensionPath = `/ops/api/participant-capabilities/${encodeURIComponent(sellerId)}/capabilities/seller/suspension`;
    const restorationPath = `/ops/api/participant-capabilities/${encodeURIComponent(sellerId)}/capabilities/seller/restoration`;
    const suspendedByOperator = await adminApi("operator").fetch(new Request(`http://edge${suspensionPath}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "Operator must not suspend" }),
    }), bindings);
    expect(suspendedByOperator.status).toBe(403);
    expect((await registry.participantCapabilities(sellerId)).find((entry) => entry.capability === "seller")?.suspendedAt == null).toBe(true);
    expect((await adminApi().fetch(new Request(`http://edge${suspensionPath}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "Admin review" }),
    }), bindings)).status).toBe(200);
    const restoredByOperator = await adminApi("operator").fetch(new Request(`http://edge${restorationPath}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    }), bindings);
    expect(restoredByOperator.status).toBe(403);
    expect((await registry.participantCapabilities(sellerId)).find((entry) => entry.capability === "seller")?.suspendedAt).toBeDefined();
    expect((await adminApi().fetch(new Request(`http://edge${restorationPath}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    }), bindings)).status).toBe(200);
  });

  it("uses the complete Seller path from the generic control while Runner remains active and ParticipantDO stays synchronized", async () => {
    const suffix = crypto.randomUUID();
    const sellerId = `seller:cross-capability:${suffix}`;
    const market = `Cross Capability ${suffix}`;
    await seedSeller(sellerId, [market]);
    const registry = coreRegistry(bindings);
    const at = Date.now();
    const capabilities = [
      { participantId: sellerId, capability: "seller" as const, admission: "admitted" as const, createdAt: at, updatedAt: at },
      { participantId: sellerId, capability: "runner" as const, admission: "admitted" as const, runnerKind: "gig" as const, createdAt: at, updatedAt: at },
    ];
    const profile: Participant = { ...(await registry.participant(sellerId))!, role: "runner", capabilities };
    await registry.saveParticipant(profile);
    for (const capability of capabilities) await registry.saveParticipantCapability(capability);
    const participantStub = bindings.PARTICIPANT_DO.get(bindings.PARTICIPANT_DO.idFromName(participantObjectName(sellerId)));
    await runInDurableObject(participantStub, async (_instance, state) => { await state.storage.put(STATE_KEY, profile); });
    const store = await seedStore(`store:cross-capability:${suffix}`, sellerId, market);
    const intentId = `intent-cross-capability-${suffix}`;
    const intended = await postIntent(intentId, store.market, `buyer:${suffix}`);
    expect(intended.status, await intended.clone().text()).toBe(200);
    const productId = `product:cross-capability:${suffix}`;
    const offered = await offer(productId, intentId, store.market, store);
    expect(offered.status, await offered.clone().text()).toBe(200);
    const legacyProductId = `product:legacy-cross-capability:${suffix}`;
    const legacyOffer = await productStub(legacyProductId).fetch(internalPost("/offer", {
      productId: legacyProductId,
      intentId,
      market,
      shopItem: "Tomatoes",
      quantity: 1,
      unit: "kg",
      priceKobo: 100_000,
      sellerName: "Legacy Seller",
      sellerParticipantId: sellerId,
      exchangePoint: "Legacy Pickup",
    }));
    expect(legacyOffer.status, await legacyOffer.clone().text()).toBe(200);

    const suspend = () => adminApi().fetch(new Request(`http://edge/ops/api/participant-capabilities/${encodeURIComponent(sellerId)}/capabilities/seller/suspension`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "Cross-capability review" }),
    }), bindings);
    const suspended = await suspend();
    expect(suspended.status, await suspended.clone().text()).toBe(200);
    expect((await readJson(suspended)).retired).toEqual(expect.arrayContaining([productId, legacyProductId]));
    expect((await productStub(productId).fetch(new Request("http://do/"))).status).toBe(404);
    expect((await productStub(legacyProductId).fetch(new Request("http://do/"))).status).toBe(404);
    expect((await registry.participantCapabilities(sellerId)).find((entry) => entry.capability === "runner")?.suspendedAt == null).toBe(true);
    await runInDurableObject(participantStub, async (_instance, state) => {
      const current = (await state.storage.get<Participant>(STATE_KEY))!;
      expect(current.role).toBe("runner");
      expect(current.capabilities?.find((entry) => entry.capability === "seller")?.suspendedAt).toBeDefined();
      expect(current.capabilities?.find((entry) => entry.capability === "runner")?.suspendedAt == null).toBe(true);
    });
    expect((await suspend()).status).toBe(200);
    expect((await registry.participantCapabilityHistory(sellerId)).filter((entry) => entry.action === "suspended")).toHaveLength(1);

    const restored = await adminApi().fetch(new Request(`http://edge/ops/api/admin/sellers/${encodeURIComponent(sellerId)}/suspension`, { method: "DELETE" }), bindings);
    expect(restored.status, await restored.clone().text()).toBe(200);
    await runInDurableObject(participantStub, async (_instance, state) => {
      expect((await state.storage.get<Participant>(STATE_KEY))?.capabilities?.find((entry) => entry.capability === "seller")?.suspendedAt == null).toBe(true);
    });
    expect((await productStub(productId).fetch(new Request("http://do/"))).status).toBe(404);
    const liveStores = await readJson(await marketStub(store.market).fetch(new Request("http://do/stores")));
    expect((liveStores.stores as Store[]).find((entry) => entry.id === store.id)?.shopItems).toEqual(["Tomatoes"]);
  });
});


describe("existing store.registered command integration seam", () => {
  it("enforces caller ownership and one Store per Seller/Market before canonical persistence", async () => {
    const suffix = crypto.randomUUID();
    const sellerId = `seller:${suffix}`;
    await seedSeller(sellerId);
    const app = new Hono<{ Bindings: Env }>();
    app.use("*", requestId());
    app.use("*", participant());
    app.post("/command", async (c) => recordStoreRegistration(c, StoreRegisteredSchema.parse(await c.req.json())));
    const command = {
      type: "store.registered",
      storeId: `store:${suffix}`,
      market: "Balogun",
      name: "Command Store",
      sellerParticipantId: sellerId,
      exchangePoint: PICKUP.address,
      pickupLocation: PICKUP,
      shopItems: ["Tomatoes"],
    };
    const post = (body: unknown, caller = sellerId) => app.fetch(new Request("http://edge/command", {
      method: "POST",
      headers: { "content-type": "application/json", ...identity(caller) },
      body: JSON.stringify(body),
    }), bindings);
    expect((await post(command, "seller:other")).status).toBe(403);
    expect(await coreRegistry(bindings).store(command.storeId)).toBeNull();
    const registered = await post(command);
    expect(registered.status).toBe(200);
    expect((await readJson(registered)).store).toMatchObject({ id: command.storeId, sellerParticipantId: sellerId });
    expect((await post(command)).status).toBe(200);
    const duplicate = await post({ ...command, storeId: `store:other:${suffix}` });
    expect(duplicate.status).toBe(409);
    expect((await readJson(duplicate)).error).toBe("seller-store-cardinality");
    expect(await coreRegistry(bindings).store(`store:other:${suffix}`)).toBeNull();
  });
});
