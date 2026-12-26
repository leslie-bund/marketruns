import { describe, expect, it } from "vitest";
import {
  CustodyConfirmInputSchema,
  IncomingCartsSchema,
  LinkedCaptureInputSchema,
  LinkedCaptureSchema,
  OperatorDashboardSchema,
  RunsSchema,
  SecondMileSealInputSchema,
  SecondMileSealSchema,
  SortationCartMeasurementInputSchema,
  SortationCartMeasurementSchema,
  tripRoute,
} from "../src/lib/logistics";

describe("operator logistics DTO validation", () => {
  it("accepts flat canonical dashboard and incoming items, not legacy envelopes", () => {
    expect(OperatorDashboardSchema.parse({
      pointId: "point-1", incomingCarts: 2, storedCarts: 3, awaitingCollection: 1, activeRuns: 1, exceptions: [],
    }).pointId).toBe("point-1");
    expect(OperatorDashboardSchema.safeParse({ summary: { incomingCarts: 2 } }).success).toBe(false);
    expect(IncomingCartsSchema.parse({
      items: [{
        cartId: "cart-1", marketId: "market-1", buyerId: "buyer-1", paymentStatus: "paid",
        preparationStatus: "being-prepared", bagCount: 2, declaredBagVolumeCm3: 12000,
        deliveryGroupId: "group-1", mode: "delivery",
      }],
    }).items[0]?.cartId).toBe("cart-1");
    expect(IncomingCartsSchema.safeParse({ carts: [] }).success).toBe(false);
  });

  it("validates one-time linked capture sessions and their edge-owned evidence", () => {
    const input = LinkedCaptureInputSchema.parse({ subjectKind: "cart", subjectId: "cart-1" });
    expect(input.subjectKind).toBe("cart");
    expect(LinkedCaptureInputSchema.safeParse({ ...input, ref: "client-forged" }).success).toBe(false);
    expect(LinkedCaptureSchema.parse({
      captureId: "capture-1", subjectKind: "cart", subjectId: "cart-1", status: "captured", captureUrl: null,
      captureRef: "r2://archive/evidence/linked-captures/capture-1/photo.jpg", capturedAt: 1000, expiresAt: 2000,
    })).toMatchObject({ status: "captured", captureUrl: null });
  });

  it("maps only edge-returned Trip geometry and assignment fields", () => {
    const result = RunsSchema.parse({
      runs: [{
        id: "trip-1", kind: "last-mile",
        origin: { name: "Point A", location: { latitude: 6.45, longitude: 3.39 } },
        destination: { name: "Buyer destination", location: { latitude: 6.46, longitude: 3.4 } },
        geometry: { type: "LineString", coordinates: [[3.39, 6.45], [3.4, 6.46]] },
        distanceMeters: 1500, durationMs: 300000, capacity: null, runnerChannelPreference: null,
        status: "proposed", runnerPayableKobo: null, stops: [], runnerName: "not-a-contract-field",
      }],
    });
    expect(tripRoute(result.runs[0]!)).toEqual([
      { latitude: 6.45, longitude: 3.39 }, { latitude: 6.46, longitude: 3.4 },
    ]);
    expect(result.runs[0]).not.toHaveProperty("runnerName");
    expect(result.runs[0]).not.toHaveProperty("lastLocationAt");
  });

  it("validates fresh-evidence Second-Mile seal commands and server measurements", () => {
    const input = SecondMileSealInputSchema.parse({
      loadId: "load-1", evidence: [{ ref: "r2://archive/evidence/seal.jpg", capturedAt: 1000 }],
    });
    expect(input.discrepancies).toEqual([]);
    expect(SecondMileSealInputSchema.safeParse({ ...input, evidence: [] }).success).toBe(false);
    expect(SecondMileSealInputSchema.safeParse({ ...input, actualWeightKg: 0 }).success).toBe(false);
    expect(SecondMileSealInputSchema.safeParse({ ...input, measuredBy: "participant-forged" }).success).toBe(false);
    const measurement = SortationCartMeasurementInputSchema.parse({
      cartId: "cart-1", actualWeightKg: 12.5, actualVolumeCm3: 2400,
      evidence: [{ ref: "r2://archive/evidence/measurement.jpg", capturedAt: 1000 }],
    });
    expect(SortationCartMeasurementInputSchema.safeParse({ ...measurement, actualWeightKg: 0 }).success).toBe(false);
    expect(SortationCartMeasurementSchema.parse({
      cartId: "cart-1", pointId: "point-1", actualWeightKg: 12.5, actualVolumeCm3: 2400,
      measuredBy: "participant-1", measuredAt: 2000, evidenceRefs: ["r2://archive/evidence/measurement.jpg"],
      plannedLoadIds: ["load-1"], idempotent: false,
    })).toMatchObject({ cartId: "cart-1", plannedLoadIds: ["load-1"] });
    expect(SecondMileSealSchema.parse({
      loadId: "load-1", palletId: "pallet-1", pointId: "point-1", status: "sealed", declaredBagCount: 2,
      actualWeightKg: 12.5, actualVolumeCm3: 2400, measuredBy: "participant-1", sealedAt: 2000,
      evidenceRefs: ["r2://archive/evidence/seal.jpg"], discrepancyIds: [], idempotent: false,
    })).toMatchObject({ status: "sealed", measuredBy: "participant-1" });
  });

  it("does not treat proof verification as a photo-backed confirmation", () => {
    expect(CustodyConfirmInputSchema.safeParse({
      proof: { kind: "short-code", challengeId: "challenge-1", code: "ABCDEFGH" }, connectivity: "online",
    }).success).toBe(false);
    expect(CustodyConfirmInputSchema.safeParse({
      proof: { kind: "short-code", challengeId: "challenge-1", code: "ABCDEFGH" },
      photos: [{ ref: "r2://private/custody/actual-upload.jpg", capturedAt: 1000 }], connectivity: "offline",
    }).success).toBe(true);
  });
});
