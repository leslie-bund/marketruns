import { describe, expect, it } from "vitest";
import {
  appendCustodyEvent,
  DEFAULT_FULFILLMENT_DISPATCH_POLICY,
  deliveryGroupCartsReady,
  fulfillmentDispatchWindows,
  lockDeliveryGroup,
  routeBatchingEligibility,
  snapshotProductPackaging,
  type BagCategory,
  type CustodyEvent,
  type DeliveryGroup,
} from "../src/index.js";

const category: BagCategory = {
  id: "bag:standard",
  name: "Standard",
  lengthCm: 40,
  widthCm: 30,
  heightCm: 20,
  maxWeightKg: 20,
  referenceWeightKg: 12,
  svgRef: "bag/standard-v1.svg",
  active: true,
  version: 1,
};

function group(id = "group:1"): DeliveryGroup {
  return {
    id,
    buyerId: "buyer:1",
    consolidationPointId: "consolidation:1",
    destination: { mode: "home", address: "12 Market Road" },
    carts: [
      {
        cartId: "cart:1",
        marketId: "Balogun",
        buyerId: "buyer:1",
        paymentStatus: "paid",
        preparationStatus: "ready-for-collection",
        bagCount: 1,
        declaredBagVolumeCm3: 24_000,
      },
      {
        cartId: "cart:2",
        marketId: "Mile 12",
        buyerId: "buyer:1",
        paymentStatus: "paid",
        preparationStatus: "ready-for-collection",
        bagCount: 2,
        declaredBagVolumeCm3: 48_000,
      },
    ],
  };
}

describe("fulfillment templates and Delivery Groups", () => {
  it("snapshots accepted Product packaging instead of referencing a mutable Bag Category", () => {
    const accepted = snapshotProductPackaging("product:1", category, 2);
    category.referenceWeightKg = 30;
    category.svgRef = "bag/changed.svg";
    expect(accepted.packaging).toMatchObject({
      bagCategoryId: "bag:standard",
      bagCategoryVersion: 1,
      bagCount: 2,
      referenceWeightKg: 12,
      svgRef: "bag/standard-v1.svg",
    });
  });

  it("locks only when every paid Cart is ready across one or more Markets", () => {
    const value = group();
    expect(deliveryGroupCartsReady(value.carts)).toBe(true);
    const locked = lockDeliveryGroup(value, 100);
    expect(locked.lockedAt).toBe(100);
    expect(locked.carts.map((cart) => cart.marketId)).toEqual(["Balogun", "Mile 12"]);

    const unpaid = group();
    unpaid.carts[0]!.paymentStatus = "pending";
    expect(() => lockDeliveryGroup(unpaid, 100)).toThrow("paid and ready");
    const preparing = group();
    preparing.carts[1]!.preparationStatus = "being-prepared";
    expect(() => lockDeliveryGroup(preparing, 100)).toThrow("paid and ready");
  });

  it("rejects mixed Buyers and duplicate Carts", () => {
    const mixed = group();
    mixed.carts[1]!.buyerId = "buyer:2";
    expect(() => lockDeliveryGroup(mixed, 100)).toThrow("one Buyer");
    const duplicate = group();
    duplicate.carts[1]!.cartId = "cart:1";
    expect(() => lockDeliveryGroup(duplicate, 100)).toThrow("duplicate Carts");
  });
});

describe("last-mile batching and dispatch", () => {
  it("requires ready groups, one consolidation point, capacity, and no duplicate group", () => {
    const locked = lockDeliveryGroup(group(), 100);
    expect(routeBatchingEligibility(["group:1"], [locked], "consolidation:1", 3)).toEqual({ eligible: true, reasons: [] });
    expect(routeBatchingEligibility(["group:1", "group:1"], [locked], "consolidation:1", 3).reasons).toContain("duplicate-group");
    expect(routeBatchingEligibility(["group:1"], [locked], "consolidation:1", 0).reasons).toContain("capacity-exceeded");
    expect(routeBatchingEligibility(["group:1"], [locked], "consolidation:2", 3).reasons).toContain("different-consolidation");
    expect(routeBatchingEligibility(["group:1"], [group()], "consolidation:1", 3).reasons).toContain("group-not-ready");
    expect(routeBatchingEligibility(["missing"], [locked], "consolidation:1", 3).reasons).toContain("unknown-group");
  });

  it("offers preferred Runners for two minutes, then all Runners for eight more minutes", () => {
    expect(DEFAULT_FULFILLMENT_DISPATCH_POLICY).toEqual({
      preferredChannel: "internal",
      gigEnabled: false,
      preferredWindowMs: 120_000,
      allRunnerWindowMs: 480_000,
    });
    expect(fulfillmentDispatchWindows(1_000)).toEqual({
      preferredStartsAt: 1_000,
      preferredEndsAt: 121_000,
      allRunnersEndsAt: 601_000,
    });
  });
});

describe("append-only custody evidence", () => {
  const pending: CustodyEvent = {
    id: "custody:1",
    actorId: "runner:1",
    action: "load",
    subjects: { cartIds: ["cart:1"], palletIds: ["pallet:1"] },
    proof: { kind: "short-code", codeHash: "hash:1", expiresAt: 1_000 },
    photoRefs: ["capture:1"],
    connectivity: "offline",
    state: "pending",
    occurredAt: 900,
  };

  it("retains offline evidence as pending and never confirms it", () => {
    expect(appendCustodyEvent([], pending)).toHaveLength(1);
    expect(() => appendCustodyEvent([], { ...pending, state: "confirmed" })).toThrow("never confirm");
    expect(() => appendCustodyEvent([], { ...pending, connectivity: "online", state: "confirmed" })).toThrow("requires consumption");
  });

  it("requires subject and photo evidence and rejects event-id replacement", () => {
    expect(() => appendCustodyEvent([], { ...pending, subjects: {} })).toThrow("requires a Product, Cart, or Pallet");
    expect(() => appendCustodyEvent([], { ...pending, photoRefs: [] })).toThrow("photo evidence");
    expect(() => appendCustodyEvent([pending], pending)).toThrow("append-only and unique");
  });

  it("accepts an online QR confirmation with Product awareness", () => {
    const confirmed: CustodyEvent = {
      ...pending,
      connectivity: "online",
      state: "confirmed",
      subjects: { productIds: ["product:1"] },
      proof: { kind: "qr", challengeId: "challenge:1" },
    };
    expect(appendCustodyEvent([], confirmed)[0]?.state).toBe("confirmed");
  });
});
