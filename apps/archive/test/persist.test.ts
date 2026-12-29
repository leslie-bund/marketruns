import { describe, expect, it } from "vitest";
import type { CartRetired, ProductRetired } from "@market-runs/proto";
import { cartArchiveSnapshot, cartRetiredRow, cartSnapshotKey, productArchiveSnapshot, productRetiredRow } from "../src/persist.js";

const product: ProductRetired["snapshot"] = {
  id: "product:1",
  intentId: "intent:1",
  shopItem: "Tomatoes",
  shopItemDictionaryId: "dictionary:tomatoes",
  quantity: 2,
  unit: "kg",
  priceKobo: 2_000,
  sellerName: "Seller",
  storeId: "store:1",
  sellerParticipantId: "seller:1",
  sellerListingId: "listing:1",
  exchangePoint: "Market",
  expiresAt: 100,
  status: "retired",
  photoCaptureRef: "r2://archive/products/private.jpg",
};

const retired: ProductRetired = {
  type: "product.retired",
  productId: product.id,
  intentId: product.intentId,
  cartId: "cart:1",
  market: "market:1",
  buyerId: "buyer:1",
  reason: "sold",
  retiredAt: 1_000,
  snapshot: product,
};

describe("replacement archive persistence", () => {
  it("stores accepted Product facts without media references", () => {
    const row = productRetiredRow(retired);
    expect(row).toMatchObject({
      id: "product:1", cartId: "cart:1", storeId: "store:1", sellerParticipantId: "seller:1",
      finalPriceKobo: 2_000, retirementReason: "accepted",
    });
    expect(JSON.stringify(row.finalState)).not.toContain("r2://");
    expect(productArchiveSnapshot(product)).not.toHaveProperty("photoCaptureRef");
  });

  it("keeps enumerable Cart history and a deterministic media-free R2 snapshot", () => {
    const message: CartRetired = {
      type: "cart.retired",
      cartId: "cart:1",
      market: "market:1",
      reason: "checked-out",
      retiredAt: 2_000,
      snapshot: {
        id: "cart:1", market: "market:1", products: [product], firstAcceptedAt: 1,
        acceptanceCount: 1, deadline: 100, status: "checked-out", buyerId: "buyer:1",
      },
    };
    expect(cartRetiredRow(message)).toMatchObject({ cartId: "cart:1", buyerId: "buyer:1", reason: "checked-out" });
    expect(cartSnapshotKey(message)).toBe("snapshots/carts/cart:1/2000.json");
    expect(JSON.stringify(cartArchiveSnapshot(message))).not.toContain("r2://");
  });
});
