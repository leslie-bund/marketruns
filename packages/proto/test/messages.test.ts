import { describe, expect, it } from "vitest";
import {
  CartRetiredSchema,
  CartUpdatedSchema,
  ClientCommandSchema,
  IntentPostedSchema,
  NegotiationPriceAdjustedSchema,
  NotificationDeepLinkSchema,
  PaymentHoldPlacedSchema,
  ProductAcceptedSchema,
  ProductOfferedSchema,
  ProductRetiredSchema,
  ServerEventSchema,
} from "../src/index.js";

const now = 1_761_000_000_000;
const product = {
  id: "product-1",
  intentId: "intent-1",
  shopItem: "Tomatoes",
  shopItemDictionaryId: "dictionary:tomatoes",
  quantity: 2,
  unit: "kg",
  priceKobo: 165_000,
  sellerName: "Seller",
  exchangePoint: "Market",
  expiresAt: now + 17 * 60_000,
  status: "available",
};
const cart = {
  id: "cart-1",
  market: "market:1",
  products: [{ ...product, status: "accepted" }],
  firstAcceptedAt: now - 8 * 60_000,
  acceptanceCount: 1,
  deadline: now + 22 * 60_000,
  status: "open",
};

describe("current commerce wire contracts", () => {
  it("validates Intent, Product, negotiation, and Cart messages", () => {
    expect(IntentPostedSchema.parse({
      type: "intent.posted", intentId: "intent-1", shopItem: "Tomatoes", shopItemDictionaryId: "dictionary:tomatoes",
      quantity: 2, unit: "kg", priceBand: { minKobo: 120_000, maxKobo: 180_000 }, market: "market:1",
    }).priceBand.maxKobo).toBe(180_000);
    expect(ProductOfferedSchema.parse({ type: "product.offered", product }).product.id).toBe("product-1");
    expect(NegotiationPriceAdjustedSchema.parse({
      type: "negotiation.price-adjusted", productId: "product-1", by: "buyer", priceKobo: 160_000, at: now,
    }).by).toBe("buyer");
    expect(CartUpdatedSchema.parse({ type: "cart.updated", cart }).cart.deadline).toBe(cart.deadline);
    expect(ClientCommandSchema.parse({ type: "product.accepted", productId: "product-1" }).type).toBe("product.accepted");
  });

  it("round-trips current retirement and payment events", () => {
    const retired = {
      type: "product.retired", productId: "product-1", intentId: "intent-1", reason: "cart-retired",
      retiredAt: now, snapshot: { ...product, status: "retired" }, cartId: "cart-1",
    };
    expect(ProductRetiredSchema.parse(retired).cartId).toBe("cart-1");
    expect(ServerEventSchema.parse(retired).type).toBe("product.retired");
    expect(CartRetiredSchema.parse({
      type: "cart.retired", cartId: "cart-1", market: "market:1", reason: "deadline-expired", retiredAt: now,
      snapshot: { ...cart, status: "retired" },
    }).reason).toBe("deadline-expired");
    expect(ServerEventSchema.parse({
      type: "payment.hold-placed", holdId: "hold:1", amountKobo: 100, placedAt: now,
    }).type).toBe("payment.hold-placed");
    expect(PaymentHoldPlacedSchema.parse({ type: "payment.hold-placed", holdId: "hold:1", amountKobo: 100, placedAt: now }).amountKobo).toBe(100);
  });

  it("rejects deleted legacy commands, events, and unsafe notification links", () => {
    expect(ClientCommandSchema.safeParse({ type: "checkout.requested", cartId: "cart-1" }).success).toBe(false);
    expect(ClientCommandSchema.safeParse({ type: "run.location-updated", runId: "run:1" }).success).toBe(false);
    expect(ServerEventSchema.safeParse({ type: "run.started", runId: "run:1" }).success).toBe(false);
    expect(NotificationDeepLinkSchema.safeParse("/buyer/fulfillment").success).toBe(true);
    expect(NotificationDeepLinkSchema.safeParse("https://attacker.example").success).toBe(false);
  });
});
