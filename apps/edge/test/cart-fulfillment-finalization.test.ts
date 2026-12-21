import { runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CartRetiredSchema,
  CartUpdatedSchema,
  ProductRetiredSchema,
  type Cart,
  type PackagingSnapshot,
  type SellerListingSnapshot,
} from "@market-runs/proto";
import type { Env } from "../src/config/env.js";
import { PostgresCheckoutRepository, type StoredCheckoutQuote } from "../src/logistics/checkout-repository.js";
import type { FulfillmentCheckoutFinalization } from "../src/logistics/checkout-service.js";
import { FULFILLMENT_TOMBSTONE_KEY, type FulfillmentCartTombstone } from "../src/do/cart-do.js";
import { TelemetryReporter } from "../src/do/telemetry.js";
import { coreRegistry } from "../src/registry/index.js";
import { ensureShopItemDictionaryEntry } from "../src/app/shop-item-dictionary.js";
import {
  acceptProduct,
  bindings,
  cartStub,
  internalPost,
  postIntent,
  productStub,
  readJson,
  runStub,
} from "./helpers.js";

const EXCHANGE_POINT = "Balogun Market, Stall B14";

function packaging(): PackagingSnapshot {
  return {
    bagCategoryId: "bag:standard",
    bagCategoryVersion: 2,
    bagCount: 2,
    lengthCm: 40,
    widthCm: 30,
    heightCm: 20,
    maxWeightKg: 20,
    referenceWeightKg: 15,
    svgRef: "bag-standard-v2.svg",
  };
}

function fingerprint(cart: Cart): string {
  return JSON.stringify({
    id: cart.id,
    market: cart.market,
    buyerId: cart.buyerId,
    deadline: cart.deadline,
    status: cart.status,
    paymentStatus: cart.paymentStatus,
    products: cart.products,
  });
}

async function liveCart(cartId: string): Promise<Cart> {
  const response = await cartStub(cartId).fetch(new Request("http://do/"));
  expect(response.status).toBe(200);
  return CartUpdatedSchema.parse(await response.json()).cart;
}

async function seedCart(tag: string) {
  const market = `finalize-${tag}`;
  const buyerId = `buyer:${tag}`;
  const sellerId = `seller:${tag}`;
  const storeId = `store:${tag}`;
  const sellerListingId = `listing:${tag}`;
  const productId = `product:${tag}`;
  const intentId = `intent-${tag}`;
  const cartId = `cart:${market}:${buyerId}`;
  const now = Date.now();
  const registry = coreRegistry(bindings);
  const entry = await ensureShopItemDictionaryEntry(registry, "Tomatoes", "test:dictionary", now);
  await registry.saveStore({
    id: storeId,
    market,
    name: "Finalization Store",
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
  const listing: SellerListingSnapshot = {
    id: sellerListingId,
    sellerId,
    storeId,
    marketId: market,
    name: "Finalization sale unit",
    fulfillment: "runner-pickup",
    bagCategoryId: "bag:standard",
    bagCategoryVersion: 2,
    state: "active",
    activeProductId: null,
    content: { description: "Finalization Listing archive" },
    media: [{ ref: `listings/${tag}/cover` }],
    productTemplate: { shopItem: "Tomatoes", shopItemDictionaryId: entry.id, quantity: 2, unit: "kg" },
    createdAt: now,
    updatedAt: now,
  };
  await registry.saveSellerListing(listing);
  expect((await postIntent(intentId, market, buyerId)).status).toBe(200);
  const offered = await productStub(productId).fetch(internalPost("/offer", {
    productId,
    intentId,
    market,
    sellerListingId,
    storeId,
    sellerParticipantId: sellerId,
    shopItem: "Tomatoes",
    shopItemDictionaryId: entry.id,
    quantity: 2,
    unit: "kg",
    priceKobo: 165_000,
    sellerName: "Finalization Store",
    exchangePoint: EXCHANGE_POINT,
    bagCategoryId: "bag:standard",
    bagCount: 2,
    packaging: packaging(),
  }));
  expect(offered.status).toBe(200);
  expect((await acceptProduct(productId, buyerId)).status).toBe(200);
  return { market, buyerId, sellerId, sellerListingId, productId, cartId, listing };
}

function committedQuote(cart: Cart, overrides: Partial<StoredCheckoutQuote> = {}): StoredCheckoutQuote {
  const now = Date.now();
  return {
    quoteId: `quote:${cart.id}`,
    cartId: cart.id,
    buyerId: cart.buyerId!,
    marketId: cart.market,
    deliveryGroupId: `group:${cart.id}`,
    planId: `plan:${cart.id}`,
    serviceDay: "2027-01-01",
    destination: { mode: "collection", collectionPointId: "point:one", address: "Point One" },
    goodsKobo: 165_000,
    deliveryKobo: 42_000,
    totalKobo: 207_000,
    createdAt: now - 1_000,
    expiresAt: now + 60_000,
    status: "committed",
    paymentRefs: [`payment:${cart.id}`],
    snapshot: { cartFingerprint: fingerprint(cart) } as StoredCheckoutQuote["snapshot"],
    ...overrides,
  };
}

function finalization(quote: StoredCheckoutQuote): FulfillmentCheckoutFinalization & { type: "fulfillment.checkout.finalize" } {
  return {
    type: "fulfillment.checkout.finalize",
    cartId: quote.cartId,
    buyerId: quote.buyerId,
    quoteId: quote.quoteId,
    deliveryGroupId: quote.deliveryGroupId,
    planId: quote.planId,
    paymentRefs: quote.paymentRefs,
    goodsKobo: quote.goodsKobo,
    deliveryKobo: quote.deliveryKobo,
    totalKobo: quote.totalKobo,
    durableCommittedAt: quote.createdAt + 1,
  };
}

async function installQuote(cartId: string, quote: StoredCheckoutQuote) {
  vi.spyOn(TelemetryReporter.prototype, "beat").mockImplementation(() => {});
  await runInDurableObject(cartStub(cartId), async (instance) => {
    (instance as unknown as { env: Env }).env.DATABASE_URL = "postgres://checkout-finalization-test.invalid/market_runs_test";
  });
  return vi.spyOn(PostgresCheckoutRepository.prototype, "quoteByCart").mockImplementation(async (requestedCartId) =>
    requestedCartId === cartId ? quote : null);
}

async function finalize(payload: unknown) {
  const cartId = (payload as { cartId: string }).cartId;
  return cartStub(cartId).fetch(internalPost("/fulfillment-checkout", payload));
}

afterEach(() => vi.restoreAllMocks());

describe("CartDO replacement fulfillment finalization", () => {
  it("finalizes a committed quote, archives Product/Listing/packaging and Cart, and never seeds RunDO", async () => {
    const fixture = await seedCart("success");
    const cart = await liveCart(fixture.cartId);
    const quote = committedQuote(cart);
    await installQuote(fixture.cartId, quote);
    const sent = vi.spyOn(bindings.ARCHIVE_QUEUE, "send");

    const response = await finalize(finalization(quote));
    expect(response.status, await response.clone().text()).toBe(200);
    const receipt = await response.json() as { cartId: string; status: string; finalizedAt: number };
    expect(receipt).toEqual({ cartId: fixture.cartId, status: "finalized", finalizedAt: expect.any(Number) });
    expect(Object.keys(receipt ?? {})).toEqual(["cartId", "status", "finalizedAt"]);
    expect((await productStub(fixture.productId).fetch(new Request("http://do/"))).status).toBe(404);
    expect((await cartStub(fixture.cartId).fetch(new Request("http://do/"))).status).toBe(404);
    expect(await coreRegistry(bindings).sellerListing(fixture.sellerListingId)).toMatchObject({
      state: "inactive",
      activeProductId: null,
    });

    const archivedProducts = sent.mock.calls.map(([body]) => ProductRetiredSchema.safeParse(JSON.parse(String(body))));
    const productArchive = archivedProducts.find((parsed) => parsed.success && parsed.data.productId === fixture.productId);
    expect(productArchive?.success).toBe(true);
    if (!productArchive?.success) throw new Error("Missing sold Product archive");
    expect(productArchive.data).toMatchObject({
      reason: "sold",
      packaging: packaging(),
      sellerListing: { id: fixture.sellerListingId },
      snapshot: { packaging: packaging(), sellerListing: { id: fixture.sellerListingId } },
    });
    const archivedCarts = sent.mock.calls.map(([body]) => CartRetiredSchema.safeParse(JSON.parse(String(body))));
    const cartArchive = archivedCarts.find((parsed) => parsed.success && parsed.data.cartId === fixture.cartId);
    expect(cartArchive?.success).toBe(true);
    if (!cartArchive?.success) throw new Error("Missing fulfillment Cart archive");
    expect(cartArchive.data).toMatchObject({
      reason: "checked-out",
      snapshot: { status: "checked-out", paymentStatus: "paid", products: [{ packaging: packaging() }] },
    });
    expect(sent.mock.calls.some(([body]) => String(body).includes("run.started"))).toBe(false);
    expect((await runStub(`run:${fixture.cartId}`).fetch(new Request("http://do/"))).status).toBe(404);

    await runInDurableObject(cartStub(fixture.cartId), async (_instance, state) => {
      expect([...(await state.storage.list()).keys()]).toEqual([FULFILLMENT_TOMBSTONE_KEY]);
      const tombstone = await state.storage.get<FulfillmentCartTombstone>(FULFILLMENT_TOMBSTONE_KEY);
      expect(tombstone).toMatchObject({
        cartId: fixture.cartId,
        quoteId: quote.quoteId,
        deliveryGroupId: quote.deliveryGroupId,
        planId: quote.planId,
        paymentRefs: quote.paymentRefs,
        finalizedAt: receipt!.finalizedAt,
      });
    });
  });

  it("returns the identical receipt on retry and conflicts when identifiers or payment refs change", async () => {
    const fixture = await seedCart("retry");
    const quote = committedQuote(await liveCart(fixture.cartId));
    const read = await installQuote(fixture.cartId, quote);
    const request = finalization(quote);
    const first = await finalize(request);
    const firstBody = await first.json();
    const sent = vi.spyOn(bindings.ARCHIVE_QUEUE, "send");

    const retry = await finalize({ ...request, durableCommittedAt: request.durableCommittedAt + 10_000 });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(firstBody);
    expect(read).toHaveBeenCalledTimes(1);
    expect(sent).not.toHaveBeenCalled();

    for (const mismatch of [
      { quoteId: "quote:other" },
      { deliveryGroupId: "group:other" },
      { planId: "plan:other" },
      { paymentRefs: ["payment:other"] },
    ]) {
      const response = await finalize({ ...request, ...mismatch });
      expect(response.status).toBe(409);
      expect((await readJson(response)).error).toBe("fulfillment-checkout-retry-mismatch");
    }
  });

  it.each([
    ["amount", { goodsKobo: 165_001, totalKobo: 207_001 }, "fulfillment-amount-mismatch"],
    ["payment-refs", { paymentRefs: ["payment:uncommitted"] }, "durable-commit-mismatch"],
  ])("rejects %s that differ from the committed receipt", async (_label, patch, code) => {
    const fixture = await seedCart(`mismatch-${_label}`);
    const quote = committedQuote(await liveCart(fixture.cartId));
    await installQuote(fixture.cartId, quote);
    const response = await finalize({ ...finalization(quote), ...patch });
    expect(response.status).toBe(409);
    expect((await readJson(response)).error).toBe(code);
    expect(((await liveCart(fixture.cartId)).paymentStatus ?? "unpaid")).toBe("unpaid");
    expect(await coreRegistry(bindings).sellerListing(fixture.sellerListingId)).toMatchObject({ activeProductId: fixture.productId });
  });

  it("rejects a missing durableCommittedAt before changing live state", async () => {
    const fixture = await seedCart("missing-commit-time");
    const quote = committedQuote(await liveCart(fixture.cartId));
    await installQuote(fixture.cartId, quote);
    const { durableCommittedAt: _omitted, ...request } = finalization(quote);
    const response = await finalize(request);
    expect(response.status).toBe(400);
    expect((await liveCart(fixture.cartId)).status).toBe("open");
    expect((await productStub(fixture.productId).fetch(new Request("http://do/"))).status).toBe(200);
  });

  it("refuses finalization when the durable service quote is still only quoted", async () => {
    const fixture = await seedCart("commit-failed");
    const quote = committedQuote(await liveCart(fixture.cartId), { status: "quoted", paymentRefs: [] });
    await installQuote(fixture.cartId, quote);
    const response = await finalize({ ...finalization(quote), paymentRefs: [`payment:${fixture.cartId}`] });
    expect(response.status).toBe(409);
    expect((await readJson(response)).error).toBe("durable-commit-mismatch");
    expect((await liveCart(fixture.cartId)).paymentStatus).toBeUndefined();
    expect(await coreRegistry(bindings).sellerListing(fixture.sellerListingId)).toMatchObject({ state: "active", activeProductId: fixture.productId });
    expect((await runStub(`run:${fixture.cartId}`).fetch(new Request("http://do/"))).status).toBe(404);
  });

  it("rejects an unauthorized Buyer before reading the durable quote", async () => {
    const fixture = await seedCart("unauthorized");
    const quote = committedQuote(await liveCart(fixture.cartId));
    const read = await installQuote(fixture.cartId, quote);
    const response = await finalize({ ...finalization(quote), buyerId: "buyer:attacker" });
    expect(response.status).toBe(403);
    expect((await readJson(response)).error).toBe("cart-forbidden");
    expect(read).not.toHaveBeenCalled();
    expect((await liveCart(fixture.cartId)).status).toBe("open");
  });
});
