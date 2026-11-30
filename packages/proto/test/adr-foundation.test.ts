import { describe, expect, it } from "vitest";
import {
  BuyerCollectionSchema,
  ClientCommandSchema,
  InternalRunnerApplicationSchema,
  MusterAssignmentSchema,
  MusterEvidenceRecordSchema,
  MusterPointMeasurementSchema,
  ParticipantCapabilitySchema,
  ParticipantSelfSchema,
  PlatformDeliveryPayableResolutionSchema,
  PlatformDeliveryPayableSchema,
  RunExpiredSchema,
  RunSchema,
  RunnerReferralCodeSchema,
  SellerReferralAttributionSchema,
  ServerEventSchema,
  SettlementReleasedSchema,
  StoreRevisionSchema,
  TripAuctionOfferSchema,
  auctionFundingRequirement,
  legacyDeliveryPricing,
  musterEvidenceDeleteAfter,
  normalizeShopItemName,
  tripAuctionOfferExpiry,
} from "../src/index.js";

const now = 1_800_000_000_000;
const operationalStatus = {
  runnerId: "runner:1",
  available: true,
  transportMode: "motorcycle",
  mobilityVerification: "approved",
  reputationBps: 9_000,
  completedRunCount: 4,
  currentWorkload: 0,
} as const;
const poolAccount = {
  id: "pool-account:1",
  poolId: "pool:1",
  bankCode: "001",
  accountNumber: "0123456789",
  accountName: "Pool One",
  resolvedAt: now,
  createdBy: "ops:1",
  createdAt: now,
};
const recipient = { kind: "pool", runnerKind: "internal", runnerId: "runner:1", poolId: "pool:1", poolSettlementAccount: poolAccount } as const;

describe("ADR-0033 participant and Runner governance", () => {
  it("models independent capability admission and suspension without fragmenting identity", () => {
    const seller = ParticipantCapabilitySchema.parse({
      participantId: "participant:1", capability: "seller", admission: "admitted", createdAt: now, updatedAt: now,
    });
    const runner = ParticipantCapabilitySchema.parse({
      participantId: "participant:1", capability: "runner", admission: "admitted", runnerKind: "internal",
      suspendedAt: now + 1, suspendedBy: "ops:1", suspensionReason: "review", updatedAt: now + 1, createdAt: now,
    });
    expect(seller.suspendedAt).toBeUndefined();
    expect(runner.runnerKind).toBe("internal");
    expect(ParticipantCapabilitySchema.safeParse({
      participantId: "participant:1", capability: "seller", admission: "admitted", runnerKind: "gig", createdAt: now, updatedAt: now,
    }).success).toBe(false);
  });

  it("requires reviewed Internal applications and rejects self-referral", () => {
    expect(InternalRunnerApplicationSchema.safeParse({
      id: "application:1", participantId: "participant:1", riderAssociationId: "association:1", marketId: "Balogun",
      status: "approved", submittedAt: now,
    }).success).toBe(false);
    expect(SellerReferralAttributionSchema.safeParse({
      sellerParticipantId: "participant:1", referrerRunnerId: "participant:1",
      referralCode: "MR-ABCDEFGHJKLMNPQRSTUV", attributedAt: now,
    }).success).toBe(false);
  });

  it("accepts only the server-issued Runner Referral Code shape", () => {
    const code = { code: "MR-ABCDEFGHJKLMNPQRSTUV", runnerId: "runner:1", issuedAt: now };
    expect(RunnerReferralCodeSchema.parse(code)).toEqual(code);
    expect(RunnerReferralCodeSchema.safeParse({ ...code, code: "RIDE-1" }).success).toBe(false);
    expect(RunnerReferralCodeSchema.safeParse({ ...code, code: code.code.toLowerCase() }).success).toBe(false);
    expect(RunnerReferralCodeSchema.safeParse({ ...code, code: ` ${code.code} ` }).success).toBe(false);
  });

  it("does not expose pool banking on the participant self profile", () => {
    const self = ParticipantSelfSchema.parse({
      id: "participant:1", role: "seller", displayName: "Seller", kycStatus: "verified", idDocumentType: "nin",
      markets: ["Balogun"], createdAt: now, poolSettlementAccount: poolAccount,
    });
    expect("poolSettlementAccount" in self).toBe(false);
  });
});

describe("ADR-0034 auction and pricing contracts", () => {
  it("caps a binding offer at two minutes and the Run auction expiry", () => {
    expect(tripAuctionOfferExpiry(now, now + 600_000)).toBe(now + 120_000);
    expect(tripAuctionOfferExpiry(now, now + 60_000)).toBe(now + 60_000);
    const offer = TripAuctionOfferSchema.parse({
      id: "offer:1", runId: "run:1", runnerId: "runner:1", runnerKind: "internal", deliveryPriceKobo: 100_000,
      operationalStatus, status: "open", createdAt: now, expiresAt: now + 120_000,
    });
    expect(offer.status).toBe("open");
    expect(TripAuctionOfferSchema.safeParse({ ...offer, expiresAt: now + 120_001 }).success).toBe(false);
    expect(ClientCommandSchema.safeParse({ type: "trip-auction.offer-withdrawn", offerId: "offer:1" }).success).toBe(false);
  });

  it("requires top-up for a higher price and leaves over-hold to canonical Settlement", () => {
    expect(auctionFundingRequirement(110_000, 100_000)).toMatchObject({ requiredTopUpKobo: 10_000, overHoldKobo: 0 });
    expect(auctionFundingRequirement(90_000, 100_000)).toMatchObject({ requiredTopUpKobo: 0, overHoldKobo: 10_000 });
  });

  it("keeps the unassigned expiry notification distinct from its canonical expired Settlement", () => {
    const expired = RunExpiredSchema.parse({
      type: "run.expired", runId: "run:1", cartId: "cart:1", market: "Balogun", buyerId: "buyer:1",
      status: "expired", reason: "auction-expired", storeIds: ["store:1"], startedAt: now,
      auctionExpiresAt: now + 600_000, expiredAt: now + 600_000,
    });
    expect(ServerEventSchema.parse(expired)).toEqual(expired);
    expect("runnerId" in expired).toBe(false);
    expect("mode" in expired).toBe(false);
  });
});

describe("ADR-0035 Store and Reserved Goods governance", () => {
  it("normalizes Shop Item names and enforces the full 120-hour revision delay", () => {
    expect(normalizeShopItemName("  Fresh   TOMATOES ")).toBe("fresh tomatoes");
    const revision = {
      id: "revision:1", storeId: "store:1", name: "New Store",
      pickupLocation: { address: "Stall 1", location: { latitude: 6.45, longitude: 3.39 } },
      status: "approved", submittedAt: now, eligibleAt: now + 120 * 60 * 60 * 1000,
      reviewedBy: "ops:1", reviewedAt: now + 120 * 60 * 60 * 1000,
    };
    expect(StoreRevisionSchema.parse(revision).status).toBe("approved");
    expect(StoreRevisionSchema.safeParse({ ...revision, reviewedAt: revision.eligibleAt - 1 }).success).toBe(false);
    expect(StoreRevisionSchema.safeParse({ ...revision, eligibleAt: revision.eligibleAt - 1 }).success).toBe(false);
  });
});

describe("ADR-0036 Muster custody and evidence", () => {
  it("requires a prior receipt, fresh collection evidence, and a receiver", () => {
    expect(BuyerCollectionSchema.safeParse({
      runId: "run:1", pointId: "point:1", challengeId: "challenge:1", photoCaptureRef: "capture:1",
      confirmedByOperatorId: "ops:1", collectedAt: now,
    }).success).toBe(false);
  });

  it("uses 90 days from receipt for later collection and scale evidence with holds", () => {
    const receiptAt = now;
    const evidence = MusterEvidenceRecordSchema.parse({
      id: "evidence:1", runId: "run:1", kind: "scale-display", captureRef: "capture:scale",
      capturedAt: now + 86_400_000, receiptAt, deleteAfter: musterEvidenceDeleteAfter(receiptAt),
      status: "held", holdReason: "dispute", heldBy: "ops:1", heldAt: now + 90_000_000,
    });
    expect(evidence.deleteAfter - receiptAt).toBe(90 * 86_400_000);
    expect(MusterEvidenceRecordSchema.safeParse({ ...evidence, deleteAfter: evidence.deleteAfter + 1 }).success).toBe(false);
  });

  it("rejects zero/estimated-as-actual measurements and inconsistent totals", () => {
    const measurement = {
      id: "measurement:1", runId: "run:1", pointId: "point:1",
      packages: [{ packageId: "package:1", actualWeightKg: 1.5 }], totalActualWeightKg: 1.5,
      scaleId: "scale:1", scaleDisplayCaptureRefs: ["capture:scale"], measuredByOperatorId: "ops:1", measuredAt: now,
    };
    expect(MusterPointMeasurementSchema.parse(measurement).totalActualWeightKg).toBe(1.5);
    expect(MusterPointMeasurementSchema.safeParse({ ...measurement, packages: [{ packageId: "package:1", actualWeightKg: 0 }] }).success).toBe(false);
    expect(MusterPointMeasurementSchema.safeParse({ ...measurement, totalActualWeightKg: 2 }).success).toBe(false);
  });

  it("accepts Muster assignment only at the routed Floor Rate", () => {
    const assignment = {
      runId: "run:1", marketId: "Balogun", runnerId: "runner:1", runnerKind: "internal", poolId: "pool:1",
      routedFloorRateKobo: 100_000, runnerDeliveryBasisKobo: 100_000, recipient, acceptedAt: now,
    };
    expect(MusterAssignmentSchema.parse(assignment).runnerDeliveryBasisKobo).toBe(100_000);
    expect(MusterAssignmentSchema.safeParse({ ...assignment, runnerDeliveryBasisKobo: 99_999 }).success).toBe(false);
  });
});

describe("ADR-0037 delivery splits and manual payables", () => {
  it("treats absent split fields as buyer-funded deliveryPrice/floor basis", () => {
    expect(legacyDeliveryPricing(100_000, 10_000)).toEqual({
      runnerDeliveryBasisKobo: 100_000,
      buyerDeliveryChargeKobo: 100_000,
      platformDeliveryFundingKobo: 0,
      deliveryMarginKobo: 10_000,
      netRunnerPayableKobo: 90_000,
    });
    expect(RunSchema.safeParse({
      id: "run:1", market: "Balogun", status: "unassigned", floorRateKobo: 100_000,
      delivery: { kind: "plus-code", plusCode: "6FR5+8X" }, stops: [], handoffs: [],
    }).success).toBe(true);
  });

  it("validates all-or-none legacy-compatible Settlement split inputs", () => {
    const event = {
      type: "settlement.released", runId: "run:1", buyerId: "buyer:1", runnerId: "runner:1", mode: "completed",
      sellers: [], runnerKobo: 90_000, platformKobo: 10_000, buyerRefundKobo: 0, platformLossKobo: 0, releasedAt: now,
      inputs: { mode: "completed", sellers: [], deliveryPriceKobo: 100_000, deliveryMarginKobo: 10_000, goodsCommissionBps: 0 },
    };
    expect(SettlementReleasedSchema.parse(event).inputs.deliveryPriceKobo).toBe(100_000);
    expect(SettlementReleasedSchema.safeParse({ ...event, inputs: { ...event.inputs, runnerDeliveryBasisKobo: 100_000 } }).success).toBe(false);
    expect(SettlementReleasedSchema.safeParse({
      ...event,
      inputs: { ...event.inputs, runnerDeliveryBasisKobo: 100_000, buyerDeliveryChargeKobo: 0, platformDeliveryFundingKobo: 100_000 },
    }).success).toBe(true);
  });

  it("keeps manual payables positive, unpaid, evidence-resolved, and outside Dispatch statuses", () => {
    const payable = PlatformDeliveryPayableSchema.parse({
      id: "payable:1", settlementRecordId: "settlement:1", runId: "run:1", runnerId: "runner:1",
      runnerKind: "internal", poolId: "pool:1", recipient, amountKobo: 90_000, status: "unpaid", createdAt: now, updatedAt: now,
    });
    expect(PlatformDeliveryPayableSchema.safeParse({ ...payable, status: "queued" }).success).toBe(false);
    expect(PlatformDeliveryPayableSchema.safeParse({ ...payable, amountKobo: 0 }).success).toBe(false);
    expect(PlatformDeliveryPayableResolutionSchema.safeParse({
      payableId: payable.id, externalReference: "external:1", evidenceRef: "", note: "paid", resolvedBy: "ops:1", resolvedAt: now,
    }).success).toBe(false);
  });
});
