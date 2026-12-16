import { describe, expect, it } from "vitest";
import { assessStorageOverstay, STORAGE_OVERSTAY_PERIOD_MS } from "../src/fulfillment-pricing.js";

const input = {
  bags: [{
    category: {
      id: "bag:standard", version: 1, name: "Standard", lengthCm: 10, widthCm: 10, heightCm: 10,
      maxWeightKg: 5, referenceWeightKg: 2, active: true,
    },
    quantity: 2,
  }],
  dailyRentKobo: 10_000,
  minimumKobo: 100,
  usableVolumeCm3: 10_000,
  margin: { fixedKobo: 10, bps: 100 },
};

describe("storage overstay assessments", () => {
  it("uses the paid storage snapshot and exact integer-kobo rounding for one 24-hour period", () => {
    const result = assessStorageOverstay({ ...input, periodStart: 1_000_000, periodEnd: 1_000_000 + STORAGE_OVERSTAY_PERIOD_MS });
    expect(result.declaredBagVolumeCm3).toBe(2_000);
    expect(result.baseKobo).toBe(2_000);
    expect(result.marginKobo).toBe(30);
    expect(result.amountKobo).toBe(2_030);
  });

  it("rejects partial periods and preserves the existing storage validation", () => {
    expect(() => assessStorageOverstay({ ...input, periodStart: 0, periodEnd: 1 })).toThrow(/exactly 24 hours/);
    expect(() => assessStorageOverstay({ ...input, bags: [], periodStart: 0, periodEnd: STORAGE_OVERSTAY_PERIOD_MS })).toThrow(/at least one declared Bag/);
    expect(() => assessStorageOverstay({ ...input, dailyRentKobo: -1, periodStart: 0, periodEnd: STORAGE_OVERSTAY_PERIOD_MS })).toThrow(/non-negative/);
  });
});
