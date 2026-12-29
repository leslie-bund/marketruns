import { describe, expect, it } from "vitest";
import {
  BuyerCheckoutQuoteResponseSchema,
  BuyerDeliveryOptionsResponseSchema,
  ExecutionPlanCreateInputSchema,
  HomeConsolidationReplanInputSchema,
  MarketPalletPolicyMutationSchema,
  RouteRestrictionMutationSchema,
} from "../src/logistics-operations.js";

const quote = {
  quoteId: "quote:one",
  cartId: "cart:one",
  deliveryGroupId: "group:one",
  goodsKobo: 10_000,
  deliveryKobo: 2_500,
  totalKobo: 12_500,
  expiresAt: 3_000,
};

describe("buyer-safe fulfillment wire contracts", () => {
  it("accepts public checkout totals and rejects internal fields", () => {
    expect(BuyerCheckoutQuoteResponseSchema.parse(quote)).toEqual(quote);
    expect(BuyerCheckoutQuoteResponseSchema.safeParse({ ...quote, runnerPayableKobo: 1 }).success).toBe(false);
    expect(BuyerCheckoutQuoteResponseSchema.safeParse({ ...quote, totalKobo: 1 }).success).toBe(false);
  });

  it("rejects internal fields nested inside a collection option", () => {
    const response = {
      cartId: "cart:one",
      quoteRequired: true,
      options: [{
        kind: "collection",
        goodsKobo: 10_000,
        deliveryKobo: 2_500,
        totalKobo: 12_500,
        estimateExpiresAt: 2_000,
        etaRange: { earliestAt: 4_000, latestAt: 5_000 },
        collectionPoint: {
          id: "point:one",
          name: "Public Point",
          location: { latitude: 6.5, longitude: 3.3 },
          collectionHours: {},
        },
      }],
      unavailableCount: 0,
    };
    expect(BuyerDeliveryOptionsResponseSchema.safeParse(response).success).toBe(true);
    const internal = structuredClone(response);
    Object.assign(internal.options[0]!.collectionPoint, { palletIds: ["pallet:private"] });
    expect(BuyerDeliveryOptionsResponseSchema.safeParse(internal).success).toBe(false);
  });
});

describe("shared logistics operator contracts", () => {
  it("uses one strict Execution Plan shape across Muster and edge", () => {
    const plan = ExecutionPlanCreateInputSchema.parse({
      originPointId: "sort:a",
      palletIds: ["pallet:a"],
      stops: [{ pointId: "consol:a", kind: "consolidation", unloadPalletIds: ["pallet:a"] }],
      runnerId: "runner:a",
      reason: "Ready Pallet delivery",
    });
    expect(plan.stops[0]).toEqual({ pointId: "consol:a", kind: "consolidation", loadPalletIds: [], unloadPalletIds: ["pallet:a"] });
    expect(ExecutionPlanCreateInputSchema.safeParse({ ...plan, internalMarginKobo: 1 }).success).toBe(false);
    expect(HomeConsolidationReplanInputSchema.safeParse({ deliveryGroupId: "group:a", nextPointId: "consol:b" }).success).toBe(true);
  });

  it("validates Route Restrictions and Pallet policies without Directed Routes", () => {
    expect(RouteRestrictionMutationSchema.safeParse({
      originPointId: "sort:a", destinationPointId: "sort:a", reason: "Invalid", effectiveFrom: 1,
    }).success).toBe(false);
    expect(MarketPalletPolicyMutationSchema.parse({ marketId: "market:a", maxWeightKg: 500, maxVolumeCm3: 1000 })).toEqual({
      marketId: "market:a", maxWeightKg: 500, maxVolumeCm3: 1000,
    });
  });
});
