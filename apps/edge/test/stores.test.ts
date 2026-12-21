import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ensureShopItemDictionaryEntry } from "../src/app/shop-item-dictionary.js";
import { coreRegistry, bindings } from "./helpers.js";
import { ensureTestDictionaryStore, internalPost, marketStub, postIntent, productStub, readJson } from "./helpers.js";

/**
 * The store registry and the market vocabulary it grows (GLOSSARY: Store,
 * Shop Item; ADR-0006): sellers register stores with their shop items, the
 * vocabulary is the union of what stores supply, and intents scope to the
 * stores whose items match — the rooms that bound intent fan-out.
 */
describe("MarketDO store registry and vocabulary scoping", () => {
  it("registers stores idempotently and grows the vocabulary from their shop items", async () => {
    const registry = coreRegistry(bindings);
    const tomatoes = await ensureShopItemDictionaryEntry(registry, "Tomatoes", "test:dictionary", Date.now());
    const peppers = await ensureShopItemDictionaryEntry(registry, "Peppers", "test:dictionary", Date.now());
    const rice = await ensureShopItemDictionaryEntry(registry, "Rice", "test:dictionary", Date.now());
    const register = () =>
      marketStub("sr").fetch(
        internalPost("/store", {
          type: "store.registered",
          storeId: "sr-store-1",
          market: "sr",
          name: "Amina's Fresh Store",
          exchangePoint: "sr Market, Stall B14",
          shopItemDictionaryIds: [tomatoes.id, peppers.id],
        }),
      );

    const first = await register();
    expect(first.status).toBe(200);
    expect((await readJson(first)).type).toBe("store.recorded");

    // Idempotent replay: same storeId, same store, no duplicate.
    const replay = await register();
    expect(replay.status).toBe(200);
    const stores = await marketStub("sr").fetch(new Request("http://do/stores"));
    expect(((await readJson(stores)).stores as unknown[]).length).toBe(1);

    await marketStub("sr").fetch(
      internalPost("/store", {
        type: "store.registered",
        storeId: "sr-store-2",
        market: "sr",
        name: "Chidi's Grains",
        exchangePoint: "sr Market, Stall A02",
        shopItemDictionaryIds: [rice.id, peppers.id],
      }),
    );

    const vocabulary = await marketStub("sr").fetch(new Request("http://do/vocabulary"));
    expect((await readJson(vocabulary)).items.map((item: { name: string }) => item.name)).toEqual(["Peppers", "Rice", "Tomatoes"]);
  });

  it("binds an offer's Shop Item to the live Intent rather than the submitted offer field", async () => {
    const entry = await ensureShopItemDictionaryEntry(coreRegistry(bindings), "Tomatoes", "test:dictionary", Date.now());
    await postIntent("intent-shop-item-binding", "shop-item-binding");
    const response = await productStub("product-shop-item-binding").fetch(internalPost("/offer", {
      productId: "product-shop-item-binding",
      intentId: "intent-shop-item-binding",
      market: "shop-item-binding",
      shopItem: "Rice",
      shopItemDictionaryId: entry.id,
      quantity: 1,
      unit: "kg",
      priceKobo: 100_000,
      sellerName: "Bound Store",
      storeId: "store:bound",
      sellerParticipantId: "seller:bound",
      exchangePoint: "Bound Point",
    }));
    expect(response.status).toBe(200);
    expect((await readJson(response)).product).toMatchObject({ shopItem: "Tomatoes", storeId: "store:bound" });
  });

  it("keeps Ops owner and market immutable during Store synchronization", async () => {
    const entry = await ensureShopItemDictionaryEntry(coreRegistry(bindings), "Tomatoes", "test:dictionary", Date.now());
    const now = Date.now();
    const store = {
      id: "store:immutable",
      market: "store-immutable",
      name: "Immutable Store",
      sellerParticipantId: "seller:original",
      exchangePoint: "Original Point",
      shopItems: ["Tomatoes"],
      shopItemRecords: [{
        id: "shop-item:immutable",
        storeId: "store:immutable",
        dictionaryId: entry.id,
        name: entry.name,
        normalizedName: entry.normalizedName,
        active: true,
        createdAt: now,
        updatedAt: now,
      }],
      joinedAt: now,
    };
    expect((await marketStub(store.market).fetch(internalPost("/ops/store", { store }))).status).toBe(200);
    const changedOwner = await marketStub(store.market).fetch(internalPost("/ops/store", {
      store: { ...store, sellerParticipantId: "seller:other" },
    }));
    expect(changedOwner.status).toBe(409);
    const changedMarket = await marketStub(store.market).fetch(internalPost("/ops/store", {
      store: { ...store, market: "other-market" },
    }));
    expect(changedMarket.status).toBe(409);
    const renamed = await marketStub(store.market).fetch(internalPost("/ops/store", {
      store: { ...store, name: "Renamed Store" },
    }));
    expect(renamed.status).toBe(200);
    const stores = await marketStub(store.market).fetch(new Request("http://do/stores"));
    expect((await readJson(stores)).stores).toEqual([
      expect.objectContaining({ id: store.id, market: store.market, sellerParticipantId: store.sellerParticipantId, name: "Renamed Store" }),
    ]);
  });

  it("scopes open intents to a store's shop items; unscoped reads stay global", async () => {
    await postIntent("sr-intent-tomatoes", "sr");
    const yam = await ensureTestDictionaryStore("sr", "Yam");
    await marketStub("sr").fetch(
      internalPost("/intent", {
        type: "intent.posted",
        intentId: "sr-intent-yam",
        shopItemDictionaryId: yam.id,
        quantity: 1,
        unit: "tuber",
        priceBand: { minKobo: 50_000, maxKobo: 90_000 },
        market: "sr",
      }),
    );

    const tomatoes = await ensureShopItemDictionaryEntry(coreRegistry(bindings), "Tomatoes", "test:dictionary", Date.now());
    const scoped = await marketStub("sr").fetch(new Request(`http://do/intents?shopItemDictionaryIds=${encodeURIComponent(tomatoes.id)}`));
    const scopedIntents = (await readJson(scoped)).intents as Array<{ id: string }>;
    expect(scopedIntents.map((intent) => intent.id)).toEqual(["sr-intent-tomatoes"]);

    const global = await marketStub("sr").fetch(new Request("http://do/intents"));
    expect(((await readJson(global)).intents as unknown[]).length).toBe(2);
  });

  it("recovers only the caller's owned store for the market", async () => {
    const sellerHeaders = { "x-participant-id": "seller-recovery", "x-participant-role": "seller" };
    const entry = await ensureShopItemDictionaryEntry(coreRegistry(bindings), "Rice", "test:dictionary", Date.now());
    const registered = await SELF.fetch(new Request("http://edge/command", {
      method: "POST",
      headers: { "content-type": "application/json", ...sellerHeaders },
      body: JSON.stringify({
        type: "store.registered",
        storeId: "store-recovery",
        market: "recovery-market",
        name: "Recovered Store",
        exchangePoint: "Stall 1",
        shopItemDictionaryIds: [entry.id],
      }),
    }));
    expect(registered.status).toBe(200);

    const recovered = await SELF.fetch(new Request("http://edge/markets/recovery-market/store", { headers: sellerHeaders }));
    expect(recovered.status).toBe(200);
    const store = (await readJson(recovered)).store as { id: string; sellerParticipantId: string };
    expect(store.id).toBe("store-recovery");
    expect(store.sellerParticipantId).toBe("seller-recovery");

    const otherSeller = await SELF.fetch(new Request("http://edge/markets/recovery-market/store", {
      headers: { "x-participant-id": "seller-other", "x-participant-role": "seller" },
    }));
    expect(otherSeller.status).toBe(404);
  });
});
