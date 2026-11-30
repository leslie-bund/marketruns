import type {
  MusterAssignment,
  MusterPointReceipt,
  MusterPointMeasurement,
  ParticipantCapability,
  PlatformDeliveryPayable,
  RunRecipientSnapshot,
  RunnerRiskAlert,
  TripAuctionOffer,
  TripAuctionSelection,
} from "@market-runs/proto";
import type { NotificationScheduleSnapshot } from "../src/scheduler.js";

export const NOW = 1_800_000_000_000;

export function poolRecipient(): RunRecipientSnapshot {
  return {
    kind: "pool",
    runnerKind: "internal",
    runnerId: "runner:1",
    poolId: "pool:1",
    poolSettlementAccount: {
      id: "account:1",
      poolId: "pool:1",
      bankCode: "private-bank-code",
      accountNumber: "0123456789",
      accountName: "Private Pool Account",
      resolvedAt: NOW,
      createdBy: "ops:1",
      createdAt: NOW,
    },
  };
}

export function auctionOffer(overrides: Partial<TripAuctionOffer> = {}): TripAuctionOffer {
  return {
    id: "offer:1",
    runId: "run:1",
    runnerId: "runner:1",
    runnerKind: "internal",
    deliveryPriceKobo: 12_500,
    operationalStatus: {
      runnerId: "runner:1",
      available: true,
      transportMode: "motorcycle",
      mobilityVerification: "approved",
      reputationBps: 9_000,
      completedRunCount: 4,
      currentWorkload: 0,
    },
    status: "open",
    createdAt: NOW - 1_000,
    expiresAt: NOW + 1_000,
    ...overrides,
  };
}

export function tripSelection(): TripAuctionSelection {
  return {
    runId: "run:1",
    offerId: "offer:1",
    buyerId: "buyer:1",
    runnerId: "runner:1",
    runnerKind: "internal",
    deliveryPriceKobo: 12_500,
    funding: { selectedPriceKobo: 12_500, heldDeliveryKobo: 10_000, requiredTopUpKobo: 2_500, overHoldKobo: 0 },
    recipient: poolRecipient(),
    selectedAt: NOW,
  };
}

export function musterAssignment(): MusterAssignment {
  return {
    runId: "run:1",
    marketId: "market:1",
    runnerId: "runner:1",
    runnerKind: "internal",
    poolId: "pool:1",
    routedFloorRateKobo: 10_000,
    runnerDeliveryBasisKobo: 10_000,
    recipient: poolRecipient(),
    acceptedAt: NOW,
  };
}

export function musterReceipt(overrides: Partial<MusterPointReceipt> = {}): MusterPointReceipt {
  return {
    runId: "run:1",
    cartId: "cart:1",
    pointId: "point:1",
    challengeId: "challenge:private",
    photoCaptureRef: "evidence:private-receipt",
    receivedByOperatorId: "ops:staff",
    receivedAt: NOW,
    ...overrides,
  };
}

export function musterMeasurement(): MusterPointMeasurement {
  return {
    id: "measurement:1",
    runId: "run:1",
    pointId: "point:1",
    packages: [{ packageId: "package:1", actualWeightKg: 2.5, notes: "private package note" }],
    totalActualWeightKg: 2.5,
    scaleId: "scale:1",
    scaleDisplayCaptureRefs: ["evidence:private-scale"],
    measuredByOperatorId: "ops:staff",
    measuredAt: NOW,
    notes: "private measurement note",
  };
}

export function platformPayable(status: "unpaid" | "resolved" = "unpaid"): PlatformDeliveryPayable {
  return {
    id: "payable:1",
    settlementRecordId: "settlement:1",
    runId: "run:1",
    runnerId: "runner:1",
    runnerKind: "internal",
    poolId: "pool:1",
    recipient: poolRecipient(),
    amountKobo: 8_000,
    status,
    createdAt: NOW - 1_000,
    updatedAt: NOW,
  };
}

export function sellerSuspension(): ParticipantCapability {
  return {
    participantId: "seller:1",
    capability: "seller",
    admission: "admitted",
    suspendedAt: NOW,
    suspendedBy: "ops:admin",
    suspensionReason: "private internal review reason",
    createdAt: NOW - 10_000,
    updatedAt: NOW,
  };
}

export function runnerRiskAlert(): RunnerRiskAlert {
  return { id: "risk:1", runId: "run:1", runnerId: "runner:1", kind: "battery-below-50", observedAt: NOW };
}

export function emptyScheduleSnapshot(): NotificationScheduleSnapshot {
  return {
    operatorIds: [],
    offers: [],
    selections: [],
    assignments: [],
    receipts: [],
    collections: [],
    measurements: [],
    mobilityVerifications: [],
    reservedGoodsClearances: [],
    scales: [],
    scaleRecipientIds: {},
    sellerSuspensions: [],
    payables: [],
  };
}
