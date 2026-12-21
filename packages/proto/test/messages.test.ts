import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  CartRetiredSchema,
  CartUpdatedSchema,
  CheckoutAcceptedSchema,
  CheckoutRequestedSchema,
  ClientCommandSchema,
  HandoffChallengeScannedSchema,
  HandoffConfirmedSchema,
  HandoffInitiatedSchema,
  IntentPostedSchema,
  IntentRecordedSchema,
  KycVerificationResultSchema,
  NegotiationPriceAdjustedSchema,
  NotificationDeepLinkSchema,
  PaymentHoldPlacedSchema,
  ProductAcceptedSchema,
  ProductOfferedSchema,
  ProductRetiredSchema,
  RunUpdatedSchema,
  RunnerLocationUpdatedSchema,
  ServerEventSchema,
  SettlementReleasedSchema,
  CartSchema,
  ProductSchema,
  RunRetiredSchema,
  RunSchema,
  RunStartedSchema,
} from "../src/index.js";

/** Serialize → deserialize → parse, proving the wire format round-trips. */
function roundTrip<S extends z.ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  return schema.parse(JSON.parse(JSON.stringify(value)));
}

const settlementInputs = {
  mode: "completed",
  sellers: [{ sellerId: "seller-1", amountKobo: 250_000, stopCompleted: true }],
  deliveryPriceKobo: 180_000,
  deliveryMarginKobo: 10_000,
  goodsCommissionBps: 1_000,
} as const;

const now = 1_761_000_000_000;

const tomatoProduct = {
  id: "product-1",
  intentId: "intent-1",
  shopItem: "Tomatoes",
      shopItemDictionaryId: "shop-item-dictionary:tomatoes",
  quantity: 2,
  unit: "kg",
  priceKobo: 165_000,
  sellerName: "Amina's Fresh Store",
  exchangePoint: "Balogun Market, Stall B14",
  expiresAt: now + 17 * 60_000,
  status: "available",
};

const cart = {
  id: "cart-1",
  market: "Balogun",
  products: [{ ...tomatoProduct, status: "accepted" }],
  firstAcceptedAt: now - 8 * 60_000,
  acceptanceCount: 1,
  deadline: now + 22 * 60_000,
  status: "open",
};

const run = {
  id: "run-1",
  market: "Balogun",
  status: "collecting",
  floorRateKobo: 180_000,
  delivery: { kind: "plus-code", plusCode: "6FR5+8X Lagos" },
  stops: [
    { sellerName: "Amina's Fresh Store", storeId: "store:amina", exchangePoint: "Balogun Market, Stall B14", shopItems: ["Tomatoes"], status: "next" },
  ],
  handoffs: [
    { id: "handoff-1", type: "pickup", storeId: "store:amina", exchangePoint: "Balogun Market, Stall B14", counterparty: "Amina's Fresh Store", status: "pending", requestedAt: now - 40_000 },
  ],
};

describe("intent family", () => {
  it("parses a valid intent.posted command", () => {
    const parsed = IntentPostedSchema.parse({
      type: "intent.posted",
      intentId: "intent-1",
      shopItem: "Tomatoes",
      shopItemDictionaryId: "shop-item-dictionary:tomatoes",
      quantity: 2,
      unit: "kg",
      priceBand: { minKobo: 120_000, maxKobo: 180_000 },
      note: "Firm, ripe tomatoes please",
      market: "Balogun",
    });
    expect(parsed.priceBand.maxKobo).toBe(180_000);
  });

  it("rejects fractional kobo in the price band", () => {
    expect(
      IntentPostedSchema.safeParse({
        type: "intent.posted",
        intentId: "intent-1",
        shopItem: "Tomatoes",
      shopItemDictionaryId: "shop-item-dictionary:tomatoes",
        quantity: 2,
        unit: "kg",
        priceBand: { minKobo: 120_000.5, maxKobo: 180_000 },
        market: "Balogun",
      }).success,
    ).toBe(false);
  });

  it("rejects a price band whose min exceeds its max", () => {
    expect(
      IntentPostedSchema.safeParse({
        type: "intent.posted",
        intentId: "intent-1",
        shopItem: "Tomatoes",
      shopItemDictionaryId: "shop-item-dictionary:tomatoes",
        quantity: 2,
        unit: "kg",
        priceBand: { minKobo: 200_000, maxKobo: 180_000 },
        market: "Balogun",
      }).success,
    ).toBe(false);
  });

  it("round-trips intent.recorded", () => {
    const recorded = roundTrip(IntentRecordedSchema, {
      type: "intent.recorded",
      intent: {
        id: "intent-1",
        shopItem: "Tomatoes",
      shopItemDictionaryId: "shop-item-dictionary:tomatoes",
        quantity: 2,
        unit: "kg",
        priceBand: { minKobo: 120_000, maxKobo: 180_000 },
        note: "Firm, ripe tomatoes please",
        market: "Balogun",
        createdAt: now,
        status: "open",
      },
    });
    expect(recorded.intent.status).toBe("open");
  });
});

describe("product / negotiation family", () => {
  it("parses a valid product.offered event", () => {
    const offered = ProductOfferedSchema.parse({ type: "product.offered", product: tomatoProduct });
    expect(offered.product.priceKobo).toBe(165_000);
  });

  it("accepts a price adjustment from either side", () => {
    for (const by of ["buyer", "seller"] as const) {
      const adjusted = NegotiationPriceAdjustedSchema.parse({
        type: "negotiation.price-adjusted",
        productId: "product-1",
        by,
        priceKobo: 160_000,
        at: now,
      });
      expect(adjusted.by).toBe(by);
    }
  });

  it("rejects a negative negotiated price", () => {
    expect(
      NegotiationPriceAdjustedSchema.safeParse({
        type: "negotiation.price-adjusted",
        productId: "product-1",
        by: "buyer",
        priceKobo: -500,
        at: now,
      }).success,
    ).toBe(false);
  });
});

describe("cart family", () => {
  it("round-trips cart.updated with the shared lap-timer deadline", () => {
    const updated = roundTrip(CartUpdatedSchema, { type: "cart.updated", cart });
    expect(updated.cart.firstAcceptedAt).toBe(cart.firstAcceptedAt);
    expect(updated.cart.acceptanceCount).toBe(1);
    expect(updated.cart.deadline).toBe(cart.deadline);
  });

  it("accepts plus-code and muster-point delivery on checkout.requested", () => {
    const plusCode = CheckoutRequestedSchema.parse({
      type: "checkout.requested",
      cartId: "cart-1",
      delivery: { kind: "plus-code", plusCode: "6FR5+8X Lagos" },
    });
    expect(plusCode.delivery.kind).toBe("plus-code");
    expect(CheckoutRequestedSchema.parse({ ...plusCode, proposedDeliveryPriceKobo: 95_000 }).proposedDeliveryPriceKobo).toBe(95_000);

    const muster = CheckoutRequestedSchema.parse({
      type: "checkout.requested",
      cartId: "cart-1",
      delivery: { kind: "muster-point", name: "Mama Nkechi's Kiosk" },
    });
    expect(muster.delivery).toEqual({ kind: "muster-point", name: "Mama Nkechi's Kiosk" });
  });

  it("rejects a checkout delivery of unknown kind", () => {
    expect(
      CheckoutRequestedSchema.safeParse({
        type: "checkout.requested",
        cartId: "cart-1",
        delivery: { kind: "doorstep", address: "12 Admiralty Way" },
      }).success,
    ).toBe(false);
  });

  it("round-trips checkout.accepted at the floor rate", () => {
    const accepted = roundTrip(CheckoutAcceptedSchema, {
      type: "checkout.accepted",
      cartId: "cart-1",
      runId: "run-1",
      floorRateKobo: 180_000,
      delivery: { kind: "muster-point", name: "Mama Nkechi's Kiosk" },
    });
    expect(accepted.floorRateKobo).toBe(180_000);
  });
});

describe("run / handoff family", () => {
  it("round-trips run.updated", () => {
    const updated = roundTrip(RunUpdatedSchema, { type: "run.updated", run });
    expect(updated.run.status).toBe("collecting");
    expect(updated.run.stops[0]?.status).toBe("next");
    expect(updated.run.stops[0]?.storeId).toBe("store:amina");
    expect(updated.run.handoffs[0]?.storeId).toBe("store:amina");
  });

  it("keeps Store identity optional on legacy handoffs and carries it on initiation", () => {
    const { storeId: _legacyStoreId, ...legacyHandoff } = run.handoffs[0]!;
    expect(RunSchema.safeParse({ ...run, handoffs: [legacyHandoff] }).success).toBe(true);
    const initiated = HandoffInitiatedSchema.parse({
      type: "handoff.initiated",
      handoffId: "handoff-1",
      handoffType: "pickup",
      runId: "run-1",
      storeId: "store:amina",
      exchangePointId: "Balogun Market, Stall B14",
      counterparty: "Amina's Fresh Store",
      requestedAt: now,
      deadline: now + 180_000,
    });
    expect(initiated.storeId).toBe("store:amina");
  });

  it("parses an auto-confirmed handoff (buyer silence = consent)", () => {
    const confirmed = HandoffConfirmedSchema.parse({
      type: "handoff.confirmed",
      handoffId: "handoff-1",
      runId: "run-1",
      storeId: "store:amina",
      confirmedAt: now + 3 * 60_000,
      autoConfirmed: true,
    });
    expect(confirmed.autoConfirmed).toBe(true);
    expect(confirmed.storeId).toBe("store:amina");
  });

  it("rejects a QR scan without a handoff reference", () => {
    expect(
      HandoffChallengeScannedSchema.safeParse({
        type: "handoff.challenge-scanned",
        runId: "run-1",
        scannedAt: now,
      }).success,
    ).toBe(false);
  });

  it("rejects out-of-range runner coordinates", () => {
    expect(
      RunnerLocationUpdatedSchema.safeParse({
        type: "run.location-updated",
        runId: "run-1",
        latitude: 91,
        longitude: 0,
        observedAt: now,
      }).success,
    ).toBe(false);
  });
});

describe("settlement family", () => {
  it("parses a completed settlement with integer kobo throughout", () => {
    const settled = SettlementReleasedSchema.parse({
      type: "settlement.released",
      runId: "run-1",
      buyerId: "buyer-1",
      runnerId: "runner-1",
      mode: "completed",
      sellers: [{ sellerId: "seller-1", amountKobo: 250_000 }],
      runnerKobo: 180_000,
      platformKobo: 30_250,
      buyerRefundKobo: 0,
      platformLossKobo: 0,
      releasedAt: now,
      inputs: settlementInputs,
    });
    expect(settled.mode).toBe("completed");
  });

  it("round-trips the expired no-work Settlement and all additive hold/payable outcomes", () => {
    const expired = SettlementReleasedSchema.parse({
      type: "settlement.released",
      runId: "run-expired",
      buyerId: "buyer-1",
      runnerId: "runner:unassigned",
      mode: "expired",
      sellers: [{ sellerId: "seller-1", amountKobo: 0 }],
      runnerKobo: 0,
      platformKobo: 0,
      buyerRefundKobo: 250_500,
      platformLossKobo: 0,
      excessHoldRefundKobo: 500,
      platformDeliveryPayableKobo: 0,
      platformDeliveryRetainedKobo: 2_000,
      releasedAt: now,
      inputs: { ...settlementInputs, mode: "expired", buyerHoldKobo: 250_500 },
    });
    expect(expired.inputs.buyerHoldKobo).toBe(250_500);
    expect(expired.excessHoldRefundKobo).toBe(500);
    expect(expired.platformDeliveryPayableKobo).toBe(0);
    expect(expired.platformDeliveryRetainedKobo).toBe(2_000);
  });

  it("rejects an unknown settlement mode", () => {
    expect(
      SettlementReleasedSchema.safeParse({
        type: "settlement.released",
        runId: "run-1",
        buyerId: "buyer-1",
        runnerId: "runner-1",
        mode: "refunded",
        sellers: [],
        runnerKobo: 0,
        platformKobo: 0,
        buyerRefundKobo: 250_000,
        platformLossKobo: 0,
        releasedAt: now,
        inputs: settlementInputs,
      }).success,
    ).toBe(false);
  });

  it("rejects fractional kobo in the settlement outcome", () => {
    expect(
      SettlementReleasedSchema.safeParse({
        type: "settlement.released",
        runId: "run-1",
        buyerId: "buyer-1",
        runnerId: "runner-1",
        mode: "completed",
        sellers: [{ sellerId: "seller-1", amountKobo: 250_000.4 }],
        runnerKobo: 180_000,
        platformKobo: 0,
        buyerRefundKobo: 0,
        platformLossKobo: 0,
        releasedAt: now,
        inputs: settlementInputs,
      }).success,
    ).toBe(false);
  });

  it("validates abortSplit integers, safe loss cap, and combined delivery shares", () => {
    const event = {
      type: "settlement.released",
      runId: "run-1",
      buyerId: "buyer-1",
      runnerId: "runner-1",
      mode: "aborted",
      sellers: [],
      runnerKobo: 0,
      platformKobo: 0,
      buyerRefundKobo: 0,
      platformLossKobo: 0,
      releasedAt: now,
    };
    const valid = { disruptionCompensationBps: 6_000, platformFeeBps: 4_000, ambiguousLossCapKobo: 0 };
    expect(SettlementReleasedSchema.safeParse({ ...event, inputs: { ...settlementInputs, abortSplit: valid } }).success).toBe(true);
    const invalid = [
      { ...valid, disruptionCompensationBps: -1 },
      { ...valid, disruptionCompensationBps: 1.5 },
      { ...valid, platformFeeBps: -1 },
      { ...valid, platformFeeBps: 1.5 },
      { ...valid, disruptionCompensationBps: 6_001 },
      { ...valid, ambiguousLossCapKobo: -1 },
      { ...valid, ambiguousLossCapKobo: 1.5 },
      { ...valid, ambiguousLossCapKobo: Number.MAX_SAFE_INTEGER + 1 },
    ];
    for (const abortSplit of invalid) {
      expect(SettlementReleasedSchema.safeParse({ ...event, inputs: { ...settlementInputs, abortSplit } }).success).toBe(false);
    }
  });
});

describe("archive family", () => {
  it("round-trips a product retirement snapshot", () => {
    const retired = roundTrip(ProductRetiredSchema, {
      type: "product.retired",
      productId: "product-1",
      intentId: "intent-1",
      reason: "sold",
      retiredAt: now,
      snapshot: { ...tomatoProduct, status: "accepted" },
    });
    expect(retired.reason).toBe("sold");
    expect(retired.snapshot.shopItem).toBe("Tomatoes");
  });

  it("round-trips a cart retirement snapshot (atomic expiry)", () => {
    const retired = roundTrip(CartRetiredSchema, {
      type: "cart.retired",
      cartId: "cart-1",
      market: "Balogun",
      reason: "deadline-expired",
      retiredAt: now,
      snapshot: { ...cart, status: "retired", products: [{ ...tomatoProduct, status: "retired" }] },
    });
    expect(retired.snapshot.products[0]?.status).toBe("retired");
  });

  it("round-trips a run.started announcement carrying the cart's stores", () => {
    const started = roundTrip(RunStartedSchema, {
      type: "run.started",
      runId: "run:cart:Balogun:buyer:demo",
      market: "Balogun",
      status: "assigned",
      runnerId: "runner:internal",
      buyerId: "buyer:demo",
      startedAt: now,
      stopCount: 1,
      storeIds: ["Amina's Fresh Store"],
    });
    expect(started.storeIds).toEqual(["Amina's Fresh Store"]);
    // storeIds is required: the CartDO always knows the cart's stores at checkout.
    expect(
      RunStartedSchema.safeParse({
        type: "run.started",
        runId: "run:cart:Balogun:buyer:demo",
        market: "Balogun",
        status: "assigned",
        runnerId: null,
        buyerId: "buyer:demo",
        startedAt: now,
        stopCount: 1,
      }).success,
    ).toBe(false);
  });

  it("carries an optional requestId (correlation, append-only) and rejects malformed ids", () => {
    const base = {
      type: "run.started",
      runId: "run:cart:Balogun:buyer:demo",
      market: "Balogun",
      status: "assigned",
      runnerId: "runner:internal",
      buyerId: "buyer:demo",
      startedAt: now,
      stopCount: 1,
      storeIds: ["Amina's Fresh Store"],
    };
    expect(roundTrip(RunStartedSchema, { ...base, requestId: "trace-1.A:B_C" }).requestId).toBe("trace-1.A:B_C");
    expect(RunStartedSchema.safeParse(base).success).toBe(true);
    expect(RunStartedSchema.safeParse({ ...base, requestId: "has spaces" }).success).toBe(false);
    expect(RunStartedSchema.safeParse({ ...base, requestId: "x".repeat(65) }).success).toBe(false);
  });
});

describe("payments / KYC family (ADR-0009)", () => {
  it("speaks in holds, captures, releases, and verifications — no vendor names", () => {
    const hold = PaymentHoldPlacedSchema.parse({
      type: "payment.hold-placed",
      holdId: "hold-1",
      amountKobo: 430_000,
      placedAt: now,
    });
    expect(hold.amountKobo).toBe(430_000);

    const kyc = KycVerificationResultSchema.parse({
      type: "kyc.verification-result",
      verificationId: "verification-1",
      status: "verified",
      verifiedAt: now,
    });
    expect(kyc.status).toBe("verified");
  });

  it("rejects a fractional hold amount", () => {
    expect(
      PaymentHoldPlacedSchema.safeParse({
        type: "payment.hold-placed",
        holdId: "hold-1",
        amountKobo: 430_000.01,
        placedAt: now,
      }).success,
    ).toBe(false);
  });
});

describe("wire unions", () => {
  it("ClientCommand discriminates every client-sent message", () => {
    for (const command of [
      IntentPostedSchema.parse({
        type: "intent.posted",
        intentId: "intent-1",
        shopItem: "Tomatoes",
      shopItemDictionaryId: "shop-item-dictionary:tomatoes",
        quantity: 2,
        unit: "kg",
        priceBand: { minKobo: 120_000, maxKobo: 180_000 },
        market: "Balogun",
      }),
      ProductAcceptedSchema.parse({ type: "product.accepted", productId: "product-1" }),
    ]) {
      expect(ClientCommandSchema.parse(command)).toEqual(command);
    }
  });

  it("rejects an unknown message type on both unions", () => {
    expect(ClientCommandSchema.safeParse({ type: "intent.deleted" }).success).toBe(false);
    expect(ServerEventSchema.safeParse({ type: "run.hacked" }).success).toBe(false);
  });

  it("nested record schemas are independently usable", () => {
    expect(CartSchema.parse(cart).deadline).toBe(cart.deadline);
    expect(ProductSchema.parse(tomatoProduct).status).toBe("available");
    expect(RunSchema.parse(run).floorRateKobo).toBe(180_000);
  });
});

describe("notification deep links", () => {
  it("accepts internal slug routes with encoded query values", () => {
    for (const link of [
      "/notifications",
      "/buyer/run?runId=run%3A1&offerId=offer%3A1",
      "/runner/handoff?runId=run%3A1&handoffId=handoff%3A1",
      "/participants?participantId=runner%3A1&mobilityVerification=revalidation",
      "/payments?payableId=payable%3A1&runId=run%3A1",
    ]) expect(NotificationDeepLinkSchema.safeParse(link).success).toBe(true);
  });

  it("rejects external and ambiguous destinations", () => {
    for (const link of [
      "https://attacker.example.com",
      "//attacker.example.com",
      "/%2F%2Fattacker.example.com",
      "/%5c%5cattacker.example.com",
      "/buyer/../admin",
      "/buyer\\admin",
      "/buyer/%",
      "javascript:alert(1)",
    ]) expect(NotificationDeepLinkSchema.safeParse(link).success).toBe(false);
  });
});
