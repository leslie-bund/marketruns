import { runDurableObjectAlarm } from "cloudflare:test";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { BagCategory, SellerListingSnapshot } from "@market-runs/proto";
import {
  fulfillmentListingRoutes,
  internalRecommerceRoutes,
  type PackagingCatalog,
  type RecommerceEnvironment,
} from "../src/app/routes/listings.js";
import { coreRegistry } from "../src/registry/index.js";
import { ensureShopItemDictionaryEntry } from "../src/app/shop-item-dictionary.js";
import {
  acceptProduct,
  bindings,
  cartStub,
  internalPost,
  marketStub,
  postIntent,
  productStub,
  readJson,
  shiftTime,
} from "./helpers.js";

const TOKEN = "test-recommerce-internal-token-with-32-characters";
const EXCHANGE_POINT = "Balogun Market, Stall B14";

function category(id: string, version: number, active: boolean): BagCategory {
  return {
    id,
    version,
    name: id === "bag:medium" ? "Medium Bag" : "Retired Bag",
    lengthCm: 40,
    widthCm: 30,
    heightCm: 20,
    maxWeightKg: 20,
    referenceWeightKg: 15,
    svgRef: `${id}-v${version}.svg`,
    active,
  };
}

function catalog(recommendation: PackagingCatalog["historicalRecommendation"] = async () => null): PackagingCatalog {
  return {
    listBagCategories: async () => [category("bag:medium", 1, false), category("bag:medium", 2, true), category("bag:retired", 1, false)],
    historicalRecommendation: recommendation,
  };
}

function testApp(options: { catalog?: PackagingCatalog; internalToken?: string } = {}) {
  const app = new Hono<{ Bindings: RecommerceEnvironment }>();
  app.route("/fulfillment", fulfillmentListingRoutes({
    ...(options.catalog ? { catalog: options.catalog } : {}),
  }));
  app.route("/internal/recommerce", internalRecommerceRoutes({ internalToken: options.internalToken ?? TOKEN }));
  return app;
}

function participantHeaders(id: string, role: "buyer" | "seller") {
  return { "x-participant-id": id, "x-participant-role": role };
}

function routeRequest(
  path: string,
  method = "GET",
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return new Request(`http://edge${path}`, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function seedStore(tag: string, sellerId = `seller:${tag}`) {
  const market = `route-${tag}`;
  const storeId = `store:${tag}`;
  const now = Date.now();
  const entry = await ensureShopItemDictionaryEntry(coreRegistry(bindings), "Tomatoes", "test:dictionary", now);
  await coreRegistry(bindings).saveStore({
    id: storeId,
    market,
    name: "Route Test Store",
    sellerParticipantId: sellerId,
    exchangePoint: EXCHANGE_POINT,
    shopItems: ["Tomatoes"],
    shopItemRecords: [{
      id: `shop-item:${tag}`,
      storeId,
      dictionaryId: entry.id,
      name: entry.name,
      normalizedName: entry.normalizedName,
      active: true,
      createdAt: now,
      updatedAt: now,
    }],
    joinedAt: now,
  });
  return { market, storeId, sellerId, entry };
}

function listingBody(store: { market: string; storeId: string; entry: { id: string } }, id?: string) {
  return {
    ...(id ? { id } : {}),
    storeId: store.storeId,
    marketId: store.market,
    name: "Two kilogram tomato sale unit",
    fulfillment: "runner-pickup",
    bagCategoryId: "bag:medium",
    bagCategoryVersion: 2,
    content: { description: "Persistent Listing content" },
    media: [{ ref: "listings/route/cover" }],
    productTemplate: { shopItem: "Tomatoes", shopItemDictionaryId: store.entry.id, quantity: 2, unit: "kg" },
  };
}

async function seedListedProduct(tag: string, withPackaging = false) {
  const store = await seedStore(tag);
  const buyerId = `buyer:${tag}`;
  const sellerListingId = `listing:${tag}`;
  const productId = `product:${tag}`;
  const intentId = `intent-${tag}`;
  const now = Date.now();
  const listing: SellerListingSnapshot = {
    ...listingBody(store),
    id: sellerListingId,
    sellerId: store.sellerId,
    state: "active",
    activeProductId: null,
    createdAt: now,
    updatedAt: now,
  };
  await coreRegistry(bindings).saveSellerListing(listing);
  expect((await postIntent(intentId, store.market, buyerId)).status).toBe(200);
  const packageSnapshot = withPackaging ? {
    bagCategoryId: "bag:medium",
    bagCategoryVersion: 2,
    bagCount: 2,
    lengthCm: 40,
    widthCm: 30,
    heightCm: 20,
    maxWeightKg: 20,
    referenceWeightKg: 15,
    svgRef: "bag:medium-v2.svg",
  } : undefined;
  const offered = await productStub(productId).fetch(internalPost("/offer", {
    productId,
    intentId,
    market: store.market,
    sellerListingId,
    storeId: store.storeId,
    sellerParticipantId: store.sellerId,
    shopItem: "Tomatoes",
    shopItemDictionaryId: store.entry.id,
    quantity: 2,
    unit: "kg",
    priceKobo: 165_000,
    sellerName: "Route Test Store",
    exchangePoint: EXCHANGE_POINT,
    bagCategoryId: "bag:medium",
    ...(packageSnapshot ? { bagCount: 2, packaging: packageSnapshot } : {}),
  }));
  expect(offered.status).toBe(200);
  return { ...store, buyerId, sellerListingId, productId, intentId, cartId: `cart:${store.market}:${buyerId}` };
}

describe("Seller Listing Participant routes", () => {
  it("persists CRUD content/media/template with canonical ownership and explicit reactivation", async () => {
    const store = await seedStore("crud");
    const app = testApp();
    const headers = participantHeaders(store.sellerId, "seller");
    const forged = await app.fetch(routeRequest("/fulfillment/seller/listings", "POST", {
      ...listingBody(store, "listing:crud"),
      sellerId: "seller:forged",
    }, headers), bindings);
    expect(forged.status).toBe(400);
    expect(await coreRegistry(bindings).sellerListing("listing:crud")).toBeNull();

    const created = await app.fetch(routeRequest("/fulfillment/seller/listings", "POST", listingBody(store, "listing:crud"), headers), bindings);
    expect(created.status).toBe(201);
    expect((await readJson(created)).listing).toMatchObject({
      id: "listing:crud",
      sellerId: store.sellerId,
      content: { description: "Persistent Listing content" },
      media: [{ ref: "listings/route/cover" }],
      productTemplate: { shopItem: "Tomatoes", shopItemDictionaryId: store.entry.id, quantity: 2, unit: "kg" },
    });
    expect((await app.fetch(routeRequest("/fulfillment/seller/listings/listing:crud", "GET", undefined, participantHeaders("seller:other", "seller")), bindings)).status).toBe(403);

    const updated = await app.fetch(routeRequest("/fulfillment/seller/listings/listing:crud", "PUT", {
      content: { description: "Corrected durable content" },
      media: [{ ref: "listings/route/corrected" }],
      productTemplate: { shopItem: "Tomatoes", shopItemDictionaryId: store.entry.id, quantity: 3, unit: "kg" },
    }, headers), bindings);
    expect(updated.status).toBe(200);
    expect((await readJson(updated)).listing).toMatchObject({
      sellerId: store.sellerId,
      content: { description: "Corrected durable content" },
      media: [{ ref: "listings/route/corrected" }],
      productTemplate: { quantity: 3 },
    });
    const deleted = await app.fetch(routeRequest("/fulfillment/seller/listings/listing:crud", "DELETE", undefined, headers), bindings);
    expect(deleted.status).toBe(200);
    expect((await readJson(deleted)).listing.state).toBe("inactive");
    const reactivated = await app.fetch(routeRequest("/fulfillment/seller/listings/listing:crud/reactivate", "POST", {}, headers), bindings);
    expect(reactivated.status).toBe(200);
    expect((await readJson(reactivated)).listing).toMatchObject({ state: "restock", sellerId: store.sellerId });
  });

  it("requires an authenticated Participant", async () => {
    const app = testApp();
    const response = await app.fetch(new Request("http://edge/fulfillment/seller/listings"), {
      ...bindings,
      ALLOW_HEADER_AUTH: undefined,
    } as RecommerceEnvironment);
    expect(response.status).toBe(401);
  });
});

describe("Product packaging Participant routes", () => {
  it("returns active categories and null history, then saves a server-versioned snapshot and submission method", async () => {
    const fixture = await seedListedProduct("packaging");
    const app = testApp({ catalog: catalog() });
    const headers = participantHeaders(fixture.sellerId, "seller");
    const path = `/fulfillment/products/${encodeURIComponent(fixture.productId)}/packaging`;
    const initial = await app.fetch(routeRequest(path, "GET", undefined, headers), bindings);
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({
      bagCategories: [{ id: "bag:medium", version: 2, active: true }],
      packaging: null,
      historicalRecommendation: null,
    });
    expect((await app.fetch(routeRequest(path, "GET", undefined, participantHeaders("seller:other", "seller")), bindings)).status).toBe(403);

    const saved = await app.fetch(routeRequest(path, "PUT", {
      bagCategoryId: "bag:medium",
      bagCount: 3,
      submissionMethod: "seller-self-submit",
    }, headers), bindings);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      packaging: {
        snapshot: { bagCategoryId: "bag:medium", bagCategoryVersion: 2, bagCount: 3 },
        submissionMethod: "seller-self-submit",
      },
    });
    const product = (await readJson(await productStub(fixture.productId).fetch(new Request("http://do/")))).product as Record<string, unknown>;
    expect(product).toMatchObject({ fulfillment: "seller-self-submit", bagCount: 3 });
    expect((await app.fetch(routeRequest("/fulfillment/seller/listings/listing:packaging", "DELETE", undefined, headers), bindings)).status).toBe(409);

    const inactive = await app.fetch(routeRequest(path, "PUT", {
      bagCategoryId: "bag:retired",
      bagCount: 1,
      submissionMethod: "runner-pickup",
    }, headers), bindings);
    expect(inactive.status).toBe(409);
    expect((await readJson(inactive)).error).toBe("bag-category-inactive");
  });

  it("returns verified-history recommendations when supplied and never fabricates one without a database", async () => {
    const fixture = await seedListedProduct("history");
    const recommendation = vi.fn(async () => ({ bagCategoryId: "bag:medium", bagCount: 4, label: "Verified similar sale" }));
    const app = testApp({ catalog: catalog(recommendation) });
    const path = `/fulfillment/products/${encodeURIComponent(fixture.productId)}/packaging`;
    const response = await app.fetch(routeRequest(path, "GET", undefined, participantHeaders(fixture.sellerId, "seller")), bindings);
    expect(response.status).toBe(200);
    expect((await readJson(response)).historicalRecommendation).toEqual({ bagCategoryId: "bag:medium", bagCount: 4, label: "Verified similar sale" });
    expect(recommendation).toHaveBeenCalledOnce();

    const unavailable = testApp();
    const noDatabase = await unavailable.fetch(routeRequest(path, "GET", undefined, participantHeaders(fixture.sellerId, "seller")), bindings);
    expect(noDatabase.status).toBe(503);
    expect((await readJson(noDatabase)).error).toBe("fulfillment-database-unconfigured");
  });

  it("does not allow packaging changes after Product retirement", async () => {
    const fixture = await seedListedProduct("retired", true);
    const app = testApp({ catalog: catalog() });
    expect((await productStub(fixture.productId).fetch(internalPost("/retire", { reason: "withdrawn" }))).status).toBe(200);
    const response = await app.fetch(routeRequest(`/fulfillment/products/${encodeURIComponent(fixture.productId)}/packaging`, "PUT", {
      bagCategoryId: "bag:medium",
      bagCount: 2,
      submissionMethod: "runner-pickup",
    }, participantHeaders(fixture.sellerId, "seller")), bindings);
    expect(response.status).toBe(404);
  });
});

describe("Cart cancellation and internal rematch routes", () => {
  it.each(["pending", "ambiguous", "paid"] as const)("refuses %s Cart cancellation through the Participant route", async (paymentStatus) => {
    const fixture = await seedListedProduct(`cancel-${paymentStatus}`, true);
    expect((await acceptProduct(fixture.productId, fixture.buyerId)).status).toBe(200);
    expect((await cartStub(fixture.cartId).fetch(internalPost("/payment-state", { paymentStatus }))).status).toBe(200);
    const response = await testApp().fetch(routeRequest(`/fulfillment/carts/${encodeURIComponent(fixture.cartId)}/cancel`, "POST", {}, participantHeaders(fixture.buyerId, "buyer")), bindings);
    expect(response.status).toBe(409);
    expect((await readJson(response)).error).toBe("payment-state-locked");
  });

  it("enforces Cart ownership and cancels an explicitly unpaid Cart", async () => {
    const fixture = await seedListedProduct("cancel-unpaid", true);
    expect((await acceptProduct(fixture.productId, fixture.buyerId)).status).toBe(200);
    const app = testApp();
    const path = `/fulfillment/carts/${encodeURIComponent(fixture.cartId)}/cancel`;
    expect((await app.fetch(routeRequest(path, "POST", {}, participantHeaders("buyer:other", "buyer")), bindings)).status).toBe(403);
    const cancelled = await app.fetch(routeRequest(path, "POST", {}, participantHeaders(fixture.buyerId, "buyer")), bindings);
    expect(cancelled.status).toBe(200);
    expect((await readJson(cancelled)).type).toBe("cart.retired");
    expect((await productStub(fixture.productId).fetch(new Request("http://do/"))).status).toBe(404);
  });

  it("drains rematches explicitly, reports results, and is idempotent without resurrecting the old Product", async () => {
    const fixture = await seedListedProduct("drain", true);
    expect((await postIntent("intent-drain-next", fixture.market, "buyer:next")).status).toBe(200);
    expect((await acceptProduct(fixture.productId, fixture.buyerId)).status).toBe(200);
    await shiftTime(cartStub(fixture.cartId), 61 * 60 * 1000);
    expect(await runDurableObjectAlarm(cartStub(fixture.cartId))).toBe(true);
    const queued = (await readJson(await marketStub(fixture.market).fetch(new Request("http://do/rematch-outbox")))).commands as unknown[];
    expect(queued).toHaveLength(1);
    const app = testApp();
    const body = { marketId: fixture.market };
    const headers = { "x-recommerce-internal": TOKEN };
    const drained = await app.fetch(routeRequest("/internal/recommerce/drain", "POST", body, headers), bindings);
    expect(drained.status).toBe(200);
    const result = await readJson(drained);
    expect(result).toMatchObject({ examined: 1, succeeded: 1, remaining: 0 });
    const freshId = `product:${fixture.sellerListingId}:recommerce:${fixture.productId}`;
    expect(result.results).toEqual([expect.objectContaining({ rematched: true, productId: freshId, previousProductId: fixture.productId })]);
    expect(freshId).not.toBe(fixture.productId);

    const restoredOutbox = await marketStub(fixture.market).fetch(internalPost("/rematch-outbox", queued[0]));
    expect(restoredOutbox.status).toBe(200);
    const recovered = await app.fetch(routeRequest("/internal/recommerce/drain", "POST", body, headers), bindings);
    expect(await recovered.json()).toMatchObject({
      examined: 1,
      succeeded: 1,
      remaining: 0,
      results: [{ rematched: true, productId: freshId, previousProductId: fixture.productId }],
    });

    const replay = await app.fetch(routeRequest("/internal/recommerce/drain", "POST", body, headers), bindings);
    expect(await replay.json()).toMatchObject({ examined: 0, succeeded: 0, remaining: 0, results: [] });
    expect((await productStub(fixture.productId).fetch(new Request("http://do/"))).status).toBe(404);
    expect(((await readJson(await productStub(freshId).fetch(new Request("http://do/")))).product as { status: string }).status).toBe("available");
    expect((await app.fetch(routeRequest("/internal/recommerce/drain", "POST", body), bindings)).status).toBe(403);
  });

  it("fails closed when deployed internal authentication is not configured", async () => {
    const app = new Hono<{ Bindings: RecommerceEnvironment }>();
    app.route("/internal/recommerce", internalRecommerceRoutes());
    const response = await app.fetch(routeRequest("/internal/recommerce/drain", "POST", { marketId: "route-missing-auth" }), {
      ...bindings,
      ALLOW_HEADER_AUTH: undefined,
    } as RecommerceEnvironment);
    expect(response.status).toBe(503);
    expect((await readJson(response)).error).toBe("recommerce-auth-unconfigured");
  });
});
