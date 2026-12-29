import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CartUpdatedSchema, ProductOfferedSchema, ProductRetiredSchema, type PackagingSnapshot, type SellerListingSnapshot } from "@market-runs/proto";
import type { Env } from "../src/config/env.js";
import { PostgresCheckoutRepository } from "../src/logistics/checkout-repository.js";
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
  setMarketConfig,
  shiftTime,
} from "./helpers.js";

const DELIVERY = { kind: "plus-code", plusCode: "6FR5+8X Lagos" } as const;
const EXCHANGE_POINT = "Balogun Market, Stall B14";

function packaging(bagCount = 2): PackagingSnapshot {
  return {
    bagCategoryId: "bag:medium",
    bagCategoryVersion: 1,
    bagCount,
    lengthCm: 40,
    widthCm: 30,
    heightCm: 20,
    maxWeightKg: 20,
    referenceWeightKg: 15,
    svgRef: "bag-categories/medium-v1.svg",
  };
}

async function seedListing(tag: string, fulfillment: "runner-pickup" | "seller-self-submit" = "runner-pickup") {
  const market = `listing-${tag}`;
  const buyerId = `buyer:${tag}`;
  const sellerListingId = `listing:${tag}`;
  const intentId = `intent-${tag}-original`;
  const now = Date.now();
  const entry = await ensureShopItemDictionaryEntry(coreRegistry(bindings), "Tomatoes", "test:dictionary", now);
  const listing: SellerListingSnapshot = {
    id: sellerListingId,
    sellerId: `seller:${tag}`,
    storeId: `store:${tag}`,
    marketId: market,
    name: "Reusable tomatoes sale unit",
    fulfillment,
    bagCategoryId: "bag:medium",
    bagCategoryVersion: 1,
    state: "active",
    content: { description: "One indivisible two-kilogram sale unit" },
    media: [{ ref: `listings/${tag}/cover` }],
    productTemplate: { shopItem: "Tomatoes", shopItemDictionaryId: entry.id, quantity: 2, unit: "kg" },
    createdAt: now,
    updatedAt: now,
  };
  await coreRegistry(bindings).saveSellerListing(listing);
  expect((await setMarketConfig(market, { closeAt: now + 8 * 60 * 60 * 1000 })).status).toBe(200);
  expect((await postIntent(intentId, market, buyerId)).status).toBe(200);
  return { market, buyerId, sellerListingId, intentId, listing, entry };
}

async function offerListed(
  fixture: Awaited<ReturnType<typeof seedListing>>,
  productId: string,
  packageSnapshot?: PackagingSnapshot,
  intentId = fixture.intentId,
) {
  return productStub(productId).fetch(internalPost("/offer", {
    productId,
    intentId,
    market: fixture.market,
    sellerListingId: fixture.sellerListingId,
    shopItem: "Tomatoes",
    shopItemDictionaryId: fixture.entry.id,
    quantity: 2,
    unit: "kg",
    priceKobo: 165_000,
    sellerName: "Amina's Fresh Store",
    exchangePoint: EXCHANGE_POINT,
    bagCategoryId: "bag:medium",
    ...(packageSnapshot ? { bagCount: packageSnapshot.bagCount, packaging: packageSnapshot } : {}),
  }));
}

async function rematch(market: string) {
  const response = await marketStub(market).fetch(internalPost("/rematch", {}));
  expect(response.status).toBe(200);
  return (await readJson(response)).results as Array<Record<string, unknown>>;
}

afterEach(() => vi.restoreAllMocks());

describe("Seller Listing packaging and unpaid-Cart recommerce", () => {
  it("archives the persistent Listing and immutable paid packaging, then makes the Listing inactive", async () => {
    const fixture = await seedListing("archive", "seller-self-submit");
    const productId = "product:listing-archive:original";
    expect((await offerListed(fixture, productId, packaging())).status).toBe(200);
    expect((await acceptProduct(productId, fixture.buyerId)).status).toBe(200);
    const sent = vi.spyOn(bindings.ARCHIVE_QUEUE, "send");

    const cartId = `cart:${fixture.market}:${fixture.buyerId}`;
    const live = CartUpdatedSchema.parse(await (await cartStub(cartId).fetch(new Request("http://do/"))).json()).cart;
    const createdAt = Date.now() - 1_000;
    const quote = {
      quoteId: `quote:${cartId}`, cartId, buyerId: fixture.buyerId, marketId: fixture.market,
      deliveryGroupId: `group:${cartId}`, planId: `plan:${cartId}`, serviceDay: "2027-01-01",
      destination: { mode: "collection", collectionPointId: "point:one", address: "Point One" },
      goodsKobo: 165_000, deliveryKobo: 42_000, totalKobo: 207_000,
      createdAt, expiresAt: createdAt + 60_000, status: "committed", paymentRefs: [`payment:${cartId}`],
      snapshot: { cartFingerprint: JSON.stringify({
        id: live.id, market: live.market, buyerId: live.buyerId, deadline: live.deadline,
        status: live.status, paymentStatus: live.paymentStatus, products: live.products,
      }) },
    } as const;
    await runInDurableObject(cartStub(cartId), async (instance) => {
      (instance as unknown as { env: Env }).env.DATABASE_URL = "postgres://checkout-finalization-test.invalid/market_runs_test";
    });
    vi.spyOn(PostgresCheckoutRepository.prototype, "quoteByCart").mockResolvedValue(quote);
    const accepted = await cartStub(cartId).fetch(internalPost("/fulfillment-checkout", {
      type: "fulfillment.checkout.finalize", cartId, buyerId: fixture.buyerId, quoteId: quote.quoteId,
      deliveryGroupId: quote.deliveryGroupId, planId: quote.planId, paymentRefs: quote.paymentRefs,
      goodsKobo: quote.goodsKobo, deliveryKobo: quote.deliveryKobo, totalKobo: quote.totalKobo,
      durableCommittedAt: createdAt + 1,
    }));
    expect(accepted.status, await accepted.text()).toBe(200);
    const retired = sent.mock.calls
      .map(([body]) => ProductRetiredSchema.safeParse(JSON.parse(String(body))))
      .find((parsed) => parsed.success && parsed.data.productId === productId);
    expect(retired?.success).toBe(true);
    if (!retired?.success) throw new Error("product.retired archive event missing");
    expect(retired.data.reason).toBe("sold");
    expect(retired.data.sellerListing).toMatchObject({
      id: fixture.sellerListingId,
      fulfillment: "seller-self-submit",
      content: { description: "One indivisible two-kilogram sale unit" },
    });
    expect(retired.data.packaging).toEqual(packaging());
    expect(retired.data.snapshot.packaging).toEqual(packaging());
    expect(retired.data.snapshot.sellerListing).toEqual(retired.data.sellerListing);
    expect(await coreRegistry(bindings).sellerListing(fixture.sellerListingId)).toMatchObject({
      state: "inactive",
      activeProductId: null,
    });

    const correction = await productStub(productId).fetch(internalPost("/packaging", {
      productId,
      packaging: packaging(3),
    }));
    expect(correction.status).toBe(404);
    expect(await coreRegistry(bindings).reactivateSellerListing(fixture.sellerListingId, fixture.listing.sellerId, Date.now())).toMatchObject({
      state: "restock",
      activeProductId: null,
    });
  });

  it("releases on expiry and the explicit consumer creates a fresh, unaccepted Product with negotiated defaults", async () => {
    const fixture = await seedListing("expiry-rematch");
    const productId = "product:listing-expiry-rematch:original";
    const nextIntentId = `intent-${fixture.market}-next`;
    expect((await postIntent(nextIntentId, fixture.market, "buyer:next")).status).toBe(200);
    expect((await offerListed(fixture, productId, packaging())).status).toBe(200);
    const adjusted = await productStub(productId).fetch(internalPost("/price", {
      type: "negotiation.price-adjusted",
      productId,
      by: "seller",
      priceKobo: 172_000,
      at: Date.now(),
    }));
    expect(adjusted.status).toBe(200);
    expect((await acceptProduct(productId, fixture.buyerId)).status).toBe(200);
    const cartId = `cart:${fixture.market}:${fixture.buyerId}`;
    await shiftTime(cartStub(cartId), 61 * 60 * 1000);
    expect(await runDurableObjectAlarm(cartStub(cartId))).toBe(true);

    expect(await coreRegistry(bindings).sellerListing(fixture.sellerListingId)).toMatchObject({
      state: "restock",
      activeProductId: null,
    });
    const queued = await readJson(await marketStub(fixture.market).fetch(new Request("http://do/rematch-outbox")));
    expect(queued.commands).toHaveLength(1);
    expect((await productStub(productId).fetch(new Request("http://do/"))).status).toBe(404);
    expect((await acceptProduct(productId, fixture.buyerId)).status).toBe(404);

    const results = await rematch(fixture.market);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ rematched: true, previousProductId: productId, intentId: nextIntentId });
    const freshProductId = String(results[0]?.productId);
    expect(freshProductId).not.toBe(productId);
    const offered = ProductOfferedSchema.parse(await readJson(await productStub(freshProductId).fetch(new Request("http://do/"))));
    expect(offered.product).toMatchObject({
      id: freshProductId,
      sellerListingId: fixture.sellerListingId,
      intentId: nextIntentId,
      status: "available",
      priceKobo: 172_000,
      packaging: packaging(),
      fulfillment: "runner-pickup",
    });
    expect(offered.priceHistory).toEqual([{ by: "seller", priceKobo: 172_000, at: expect.any(Number) }]);
    expect(await coreRegistry(bindings).sellerListing(fixture.sellerListingId)).toMatchObject({ state: "active", activeProductId: freshProductId });
  });

  it.each(["pending", "ambiguous"] as const)("keeps %s-payment Products and Listings locked with no expiry rematch or cancellation", async (paymentStatus) => {
    const fixture = await seedListing(paymentStatus);
    const productId = `product:listing-${paymentStatus}:original`;
    expect((await offerListed(fixture, productId, packaging())).status).toBe(200);
    expect((await acceptProduct(productId, fixture.buyerId)).status).toBe(200);
    const cartId = `cart:${fixture.market}:${fixture.buyerId}`;
    expect((await cartStub(cartId).fetch(internalPost("/payment-state", { paymentStatus }))).status).toBe(200);
    await shiftTime(cartStub(cartId), 61 * 60 * 1000);
    expect(await runDurableObjectAlarm(cartStub(cartId))).toBe(true);

    const cart = (await readJson(await cartStub(cartId).fetch(new Request("http://do/")))).cart as { status: string; paymentStatus: string };
    expect(cart).toMatchObject({ status: "open", paymentStatus });
    expect(ProductOfferedSchema.parse(await readJson(await productStub(productId).fetch(new Request("http://do/")))).product.status).toBe("accepted");
    expect(await coreRegistry(bindings).sellerListing(fixture.sellerListingId)).toMatchObject({ activeProductId: productId });
    const cancelled = await cartStub(cartId).fetch(internalPost("/cancel", { cartId }));
    expect(cancelled.status).toBe(409);
    expect((await readJson(cancelled)).error).toBe("payment-state-locked");
    expect(await rematch(fixture.market)).toEqual([]);
  });

  it("releases an explicitly cancelled unpaid Cart and leaves a durable pending rematch when no Intent matches", async () => {
    const fixture = await seedListing("cancel");
    const productId = "product:listing-cancel:original";
    expect((await offerListed(fixture, productId, packaging())).status).toBe(200);
    expect((await acceptProduct(productId, fixture.buyerId)).status).toBe(200);
    const cartId = `cart:${fixture.market}:${fixture.buyerId}`;

    const cancelled = await cartStub(cartId).fetch(internalPost("/cancel", { cartId }));
    expect(cancelled.status).toBe(200);
    expect((await readJson(cancelled)).type).toBe("cart.retired");
    expect((await productStub(productId).fetch(new Request("http://do/"))).status).toBe(404);
    expect(await coreRegistry(bindings).sellerListing(fixture.sellerListingId)).toMatchObject({ state: "restock", activeProductId: null });
    expect(await rematch(fixture.market)).toEqual([expect.objectContaining({
      sellerListingId: fixture.sellerListingId,
      previousProductId: productId,
      rematched: false,
      reason: "no-open-intent",
    })]);
    const queued = await readJson(await marketStub(fixture.market).fetch(new Request("http://do/rematch-outbox")));
    expect(queued.commands).toHaveLength(1);
  });

  it("never resurrects a retired Product id through a later offer", async () => {
    const fixture = await seedListing("no-resurrection");
    const productId = "product:listing-no-resurrection:original";
    expect((await offerListed(fixture, productId, packaging())).status).toBe(200);
    expect((await productStub(productId).fetch(internalPost("/retire", { reason: "withdrawn" }))).status).toBe(200);

    const replay = await offerListed(fixture, productId, packaging());
    expect(replay.status).toBe(409);
    expect(String((await readJson(replay)).message)).toContain("never resurrected");
    expect((await productStub(productId).fetch(new Request("http://do/"))).status).toBe(404);
  });

  it("permits only one active Product offer per Listing", async () => {
    const fixture = await seedListing("one-active");
    const firstId = "product:listing-one-active:first";
    const secondId = "product:listing-one-active:second";
    expect((await postIntent("intent-one-active-another-match", fixture.market, "buyer:another-match")).status).toBe(200);
    expect((await offerListed(fixture, firstId, packaging())).status).toBe(200);
    const second = await offerListed(fixture, secondId, packaging());
    expect(second.status).toBe(409);
    expect(String((await readJson(second)).message)).toContain("already has an active Product");
  });
});
