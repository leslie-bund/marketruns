import { describe, expect, it } from "vitest";
import {
  AcceptedProductFulfillmentSchema,
  BagCategorySchema,
  BuyerFulfillmentStatusSchema,
  BuyerFulfillmentStatusValueSchema,
  CustodyEventSchema,
  DeliveryGroupSchema,
  DispatchPolicySchema,
  FulfillmentKoboSchema,
  FulfillmentTripSchema,
  OperatorFulfillmentRouteSchema,
  RunnerContractSchema,
  SecondMileLoadSchema,
  SellerListingSchema,
} from "../src/index.js";

const now = 1_800_000_000_000;
const bag = {
  id: "bag:1",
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
const route = {
  id: "route:1",
  version: 3,
  leg: "last-mile",
  originPointId: "point:1",
  geometry: { type: "LineString", coordinates: [[3.39, 6.45], [3.4, 6.46]] },
  distanceMeters: 12_500,
  durationMs: 1_800_000,
  stops: [
    { id: "stop:1", sequence: 1, kind: "consolidation", pointId: "point:1", location: { latitude: 6.45, longitude: 3.39 } },
    { id: "stop:2", sequence: 2, kind: "delivery", deliveryGroupId: "group:1", location: { latitude: 6.46, longitude: 3.4 } },
  ],
  active: true,
};
const buyerStatus = {
  deliveryGroupId: "group:1",
  status: "out-for-delivery",
  destination: { mode: "home", label: "Home", address: "12 Market Road", plusCode: "6FR4+XX" },
  charges: {
    goodsKobo: 100_000,
    deliveryKobo: 15_213,
    totalKobo: 115_213,
    outstandingDemurrageKobo: 0,
  },
  instructions: "Call on arrival",
  updatedAt: now,
};

describe("fulfillment catalog and packaging wire contracts", () => {
  it("models reusable Seller Listings and accepted Product packaging snapshots", () => {
    expect(SellerListingSchema.parse({
      id: "listing:1", sellerId: "seller:1", storeId: "store:1", marketId: "Balogun", name: "Tomatoes",
      fulfillment: "seller-self-submit", bagCategoryId: "bag:1", state: "restock", createdAt: now, updatedAt: now,
    }).fulfillment).toBe("seller-self-submit");
    expect(BagCategorySchema.safeParse({ ...bag, referenceWeightKg: 21 }).success).toBe(false);
    const accepted = AcceptedProductFulfillmentSchema.parse({
      productId: "product:1",
      packaging: {
        bagCategoryId: "bag:1", bagCategoryVersion: 1, bagCount: 2, lengthCm: 40, widthCm: 30, heightCm: 20,
        maxWeightKg: 20, referenceWeightKg: 12, svgRef: "bag/standard-v1.svg",
      },
    });
    expect(accepted.packaging.bagCategoryVersion).toBe(1);
  });

  it("enforces safe integer kobo on new fulfillment wires", () => {
    expect(FulfillmentKoboSchema.safeParse(1.5).success).toBe(false);
    expect(FulfillmentKoboSchema.safeParse(-1).success).toBe(false);
    expect(FulfillmentKoboSchema.safeParse(Number.MAX_SAFE_INTEGER + 1).success).toBe(false);
  });
});

describe("Delivery Groups, logical Pallets, and Trips", () => {
  const deliveryGroup = {
    id: "group:1",
    buyerId: "buyer:1",
    consolidationPointId: "point:1",
    destination: { mode: "home", address: "12 Market Road" },
    carts: [{
      cartId: "cart:1", marketId: "Balogun", buyerId: "buyer:1", paymentStatus: "paid",
      preparationStatus: "ready-for-collection", bagCount: 1, declaredBagVolumeCm3: 24_000,
    }],
    lockedAt: now,
  };

  it("rejects a locked group unless all Carts are paid and ready", () => {
    expect(DeliveryGroupSchema.safeParse(deliveryGroup).success).toBe(true);
    expect(DeliveryGroupSchema.safeParse({
      ...deliveryGroup,
      carts: [{ ...deliveryGroup.carts[0]!, paymentStatus: "pending" }],
    }).success).toBe(false);
    expect(DeliveryGroupSchema.safeParse({
      ...deliveryGroup,
      carts: [{ ...deliveryGroup.carts[0]!, buyerId: "buyer:2" }],
    }).success).toBe(false);
  });

  it("keeps second-mile loads Cart-whole and connects second-mile Trips to one Pallet", () => {
    expect(SecondMileLoadSchema.safeParse({
      id: "load:1", palletId: "pallet:1", consolidationPointId: "point:1", cartIds: ["cart:1", "cart:1"], status: "building",
    }).success).toBe(false);
    expect(FulfillmentTripSchema.safeParse({
      id: "trip:1", planId: "plan:1", leg: "last-mile", proposedRoute: route, status: "proposed",
    }).success).toBe(true);
    expect(FulfillmentTripSchema.safeParse({
      id: "trip:2", planId: "plan:1", leg: "second-mile", proposedRoute: { ...route, leg: "second-mile" }, status: "proposed",
    }).success).toBe(false);
  });
});

describe("Runner contracts and dispatch", () => {
  it("supports all three Runner legs and the preferred-plus-all default policy", () => {
    expect(RunnerContractSchema.parse({
      id: "contract:1", runnerId: "runner:1", channel: "gig", active: true, leg: "first-mile", fixedConsignmentFeeKobo: 500,
    }).leg).toBe("first-mile");
    expect(RunnerContractSchema.parse({
      id: "contract:2", runnerId: "runner:2", channel: "internal", active: true, leg: "second-mile",
      rate: { amountKobo: 1_000, weightAmount: 1_500, weightUnitKg: 0.001, distanceKm: 20 }, weightCapacityKg: 30, volumeCapacityCm3: 100_000,
    }).leg).toBe("second-mile");
    expect(RunnerContractSchema.safeParse({
      id: "contract:invalid", runnerId: "runner:2", channel: "internal", active: true, leg: "second-mile",
      rate: { amountKobo: 1_000, weightAmount: 1_500, weightUnitKg: 0.001, distanceKm: 20 },
    }).success).toBe(false);
    expect(RunnerContractSchema.parse({
      id: "contract:3", runnerId: "runner:3", channel: "internal", active: true, leg: "last-mile",
      floorRate: { baseKobo: 1_000, perKilometerKobo: 200, perMinuteKobo: 50 },
    }).leg).toBe("last-mile");
    expect(DispatchPolicySchema.parse({ id: "policy:1", marketId: "Balogun", leg: "last-mile", active: true })).toMatchObject({
      preferredChannel: "internal",
      gigEnabled: false,
      preferredWindowMs: 120_000,
      allRunnerWindowMs: 480_000,
    });
    expect(DispatchPolicySchema.safeParse({
      id: "policy:2", marketId: "Balogun", leg: "last-mile", preferredChannel: "gig", gigEnabled: false, active: true,
    }).success).toBe(false);
    expect(DispatchPolicySchema.safeParse({
      id: "policy:3", marketId: "Balogun", leg: "last-mile", preferredChannel: "gig", gigEnabled: true, active: true,
    }).success).toBe(true);
  });
});

describe("append-only custody wire evidence", () => {
  const custody = {
    id: "custody:1",
    actorId: "runner:1",
    action: "load",
    subjects: { cartIds: ["cart:1"], palletIds: ["pallet:1"] },
    proof: { kind: "short-code", codeHash: "hash:1", expiresAt: now + 60_000 },
    photoRefs: ["capture:1"],
    connectivity: "offline",
    state: "pending",
    occurredAt: now,
  };

  it("allows pending offline evidence but never an offline confirmation", () => {
    expect(CustodyEventSchema.safeParse(custody).success).toBe(true);
    expect(CustodyEventSchema.safeParse({ ...custody, state: "confirmed" }).success).toBe(false);
    expect(CustodyEventSchema.safeParse({ ...custody, photoRefs: [] }).success).toBe(false);
  });

  it("requires one-time short-code consumption for an online confirmation", () => {
    expect(CustodyEventSchema.safeParse({ ...custody, connectivity: "online", state: "confirmed" }).success).toBe(false);
    expect(CustodyEventSchema.safeParse({
      ...custody,
      connectivity: "online",
      state: "confirmed",
      proof: { ...custody.proof, consumedAt: now + 1 },
    }).success).toBe(true);
  });
});

describe("buyer-safe DTO allowlist versus operator route DTO", () => {
  it("allows exactly the six buyer statuses", () => {
    expect([...BuyerFulfillmentStatusValueSchema.options]).toEqual([
      "confirmed", "being-prepared", "ready-for-collection", "out-for-delivery", "delayed", "completed",
    ]);
    for (const status of BuyerFulfillmentStatusValueSchema.options) {
      expect(BuyerFulfillmentStatusSchema.safeParse({ ...buyerStatus, status }).success).toBe(true);
    }
    expect(BuyerFulfillmentStatusSchema.safeParse({ ...buyerStatus, status: "runner-assigned" }).success).toBe(false);
  });

  it("rejects internal route, Pallet, Runner, seller contact, and margin fields", () => {
    expect(BuyerFulfillmentStatusSchema.safeParse({ ...buyerStatus, route }).success).toBe(false);
    expect(BuyerFulfillmentStatusSchema.safeParse({ ...buyerStatus, palletId: "pallet:1" }).success).toBe(false);
    expect(BuyerFulfillmentStatusSchema.safeParse({ ...buyerStatus, runnerId: "runner:1" }).success).toBe(false);
    expect(BuyerFulfillmentStatusSchema.safeParse({
      ...buyerStatus,
      destination: { ...buyerStatus.destination, sellerPhone: "08000000000" },
    }).success).toBe(false);
    for (const internalField of [
      "firstMileKobo",
      "sortationKobo",
      "secondMileKobo",
      "storageKobo",
      "lastMileKobo",
      "deliveryMarginKobo",
      "platformGainLossKobo",
    ]) {
      expect(BuyerFulfillmentStatusSchema.safeParse({
        ...buyerStatus,
        charges: { ...buyerStatus.charges, [internalField]: 563 },
      }).success).toBe(false);
    }
  });

  it("defaults outstanding demurrage without admitting any leg itemization", () => {
    const { outstandingDemurrageKobo: _outstanding, ...withoutDemurrage } = buyerStatus.charges;
    const parsed = BuyerFulfillmentStatusSchema.parse({ ...buyerStatus, charges: withoutDemurrage });
    expect(parsed.charges).toEqual({
      goodsKobo: 100_000,
      deliveryKobo: 15_213,
      totalKobo: 115_213,
      outstandingDemurrageKobo: 0,
    });
  });

  it("allows the operator DTO to carry complete geometry, stops, loads, assignments, and economics", () => {
    const parsed = OperatorFulfillmentRouteSchema.parse({
      planId: "plan:1",
      routes: [route],
      trips: [{ id: "trip:1", planId: "plan:1", leg: "last-mile", proposedRoute: route, status: "assigned", assignmentId: "assignment:1" }],
      loads: [],
      assignments: [{ tripId: "trip:1", runnerId: "runner:1", runnerChannel: "gig", contractId: "contract:3", runnerPayableKobo: 4_500 }],
      sellerContacts: [{ sellerId: "seller:1", displayName: "Seller One", phone: "08000000000" }],
      economics: { runnerPayableKobo: 4_500, customerChargesKobo: 5_750, platformGainLossKobo: 1_250, deliveryMarginKobo: 563 },
    });
    expect(parsed.routes[0]?.geometry.coordinates).toHaveLength(2);
    expect(parsed.routes[0]?.stops).toHaveLength(2);
    expect(parsed.economics.deliveryMarginKobo).toBe(563);
  });
});
