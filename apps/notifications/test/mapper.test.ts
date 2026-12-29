import { describe, expect, it } from "vitest";
import { mapServerEvent } from "../src/mapper.js";

describe("recipient-specific notification deep links", () => {
  it("opens buyer and seller negotiations on their own product thread", () => {
    const base = {
      type: "negotiation.price-adjusted",
      productId: "product:1",
      priceKobo: 1000,
      at: 1000,
      buyerId: "buyer:1",
      sellerParticipantId: "seller:1",
    };
    const seller = mapServerEvent("source:seller", 1000, { ...base, by: "buyer" });
    expect(seller).toHaveLength(1);
    expect(seller[0]).toMatchObject({
      recipientId: "seller:1",
      deepLink: "/seller/negotiation?productId=product%3A1",
      data: { productId: "product:1" },
    });
    const buyer = mapServerEvent("source:buyer", 1000, { ...base, by: "seller" });
    expect(buyer[0]).toMatchObject({
      recipientId: "buyer:1",
      deepLink: "/buyer/negotiation?productId=product%3A1",
    });
  });

  it("preserves intent and product ids", () => {
    const offer = mapServerEvent("source:offer", 1000, {
      type: "product.offered",
      buyerId: "buyer:1",
      product: {
        id: "product:1", intentId: "intent:1", shopItem: "Tomatoes", shopItemDictionaryId: "goods:tomatoes", quantity: 2, unit: "kg",
        priceKobo: 1000, sellerName: "Store", sellerParticipantId: "seller:1", exchangePoint: "Stall",
        expiresAt: 2000, status: "available",
      },
    });
    expect(offer[0]?.deepLink).toBe("/buyer/products?intentId=intent%3A1&productId=product%3A1");
  });
});
