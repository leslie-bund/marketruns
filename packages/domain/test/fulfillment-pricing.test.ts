import { describe, expect, it } from "vitest";
import {
  actualSecondMileWorksheet,
  estimateSecondMile,
  lastMileRouteEconomics,
  normalizeRunnerRate,
  quoteCartFulfillment,
  quoteFirst24HoursStorage,
  snapshotCartQuote,
  type BagCategory,
  type CartFulfillmentQuoteInput,
  type SecondMileRunnerContract,
} from "../src/index.js";

const category: BagCategory = {
  id: "bag:standard",
  name: "Standard",
  lengthCm: 10,
  widthCm: 10,
  heightCm: 10,
  maxWeightKg: 20,
  referenceWeightKg: 5,
  svgRef: "bag/standard-v1.svg",
  active: true,
  version: 1,
};

function contract(id: string, amountKobo: number, weightAmount: number, weightUnitKg: number, distanceKm: number): SecondMileRunnerContract {
  return {
    id,
    runnerId: `runner:${id}`,
    leg: "second-mile",
    channel: "internal",
    active: true,
    rate: { amountKobo, weightAmount, weightUnitKg, distanceKm },
  };
}

const tenPerKgKm = contract("ten", 100, 2, 0.5, 10);
const twentyPerKgKm = contract("twenty", 600, 1_500, 0.001, 20);

function quoteInput(): CartFulfillmentQuoteInput {
  return {
    bags: [{ category, quantity: 2 }],
    firstMile: { consignmentCount: 2, fixedFeePerConsignmentKobo: 500 },
    sortationPerBagKobo: 100,
    secondMile: {
      routeKm: 100,
      contracts: [tenPerKgKm],
    },
    storage: {
      dailyRentKobo: 5_000,
      minimumKobo: 500,
      usableVolumeCm3: 10_000,
      margin: { fixedKobo: 50, bps: 1_000 },
    },
    lastMileStandalone: {
      distanceMeters: 2_000,
      estimatedDurationMs: 600_000,
      baseKobo: 1_000,
      perKilometerKobo: 200,
      perMinuteKobo: 50,
    },
    deliveryMargin: { fixedKobo: 250, bps: 500 },
  };
}

describe("exact second-mile Runner rates", () => {
  it("normalizes arbitrary weight units to kobo per kilogram-kilometer before averaging", () => {
    expect(normalizeRunnerRate(tenPerKgKm.rate)).toEqual({ numerator: 10n, denominator: 1n });
    expect(normalizeRunnerRate(twentyPerKgKm.rate)).toEqual({ numerator: 20n, denominator: 1n });
    const estimate = estimateSecondMile({
      bags: [{ category: { ...category, referenceWeightKg: 12.5 }, quantity: 2 }],
      routeKm: 100,
      contracts: [tenPerKgKm, twentyPerKgKm, { ...contract("inactive", 999_999, 1, 1, 1), active: false }],
    });
    expect(estimate.declaredWeightKg).toBe(25);
    expect(estimate.normalizedAverageRate).toEqual({ numerator: 15n, denominator: 1n });
    expect(estimate.amountKobo).toBe(37_500);
    expect(estimate.eligibleContractIds).toEqual(["ten", "twenty"]);
  });

  it("ceilings only the final exact kobo result", () => {
    const estimate = estimateSecondMile({
      bags: [{ category: { ...category, referenceWeightKg: 0.1 }, quantity: 1 }],
      routeKm: 7,
      contracts: [contract("fraction", 1, 1, 1, 1)],
    });
    expect(estimate.amountKobo).toBe(1);
  });

  it("rejects missing eligible Runners and unsafe or fractional kobo", () => {
    expect(() => estimateSecondMile({
      bags: [{ category, quantity: 1 }], routeKm: 100,
      contracts: [{ ...tenPerKgKm, active: false }],
    })).toThrow("eligible Runner");
    expect(() => normalizeRunnerRate({ ...tenPerKgKm.rate, amountKobo: 1.5 })).toThrow("safe integer kobo");
    expect(() => normalizeRunnerRate({ ...tenPerKgKm.rate, amountKobo: Number.MAX_SAFE_INTEGER + 1 })).toThrow("safe integer kobo");
  });
});

describe("storage and full Cart quotes", () => {
  it("uses the first-24-hour minimum or proportional rent, then configured margin", () => {
    const quote = quoteFirst24HoursStorage({
      bags: [{ category: { ...category, lengthCm: 10, widthCm: 20, heightCm: 30 }, quantity: 1 }],
      dailyRentKobo: 10_000,
      minimumKobo: 7_000,
      usableVolumeCm3: 10_000,
      margin: { fixedKobo: 100, bps: 500 },
    });
    expect(quote).toEqual({ declaredBagVolumeCm3: 6_000, baseKobo: 7_000, marginKobo: 450, totalKobo: 7_450 });
  });

  it("itemizes every Cart fulfillment component and fixed-plus-bps delivery margin", () => {
    const quote = quoteCartFulfillment(quoteInput());
    expect(quote.charges).toEqual({
      firstMileKobo: 1_000,
      sortationKobo: 200,
      secondMileKobo: 10_000,
      storageKobo: 1_150,
      lastMileStandaloneKobo: 1_900,
      deliveryMarginKobo: 963,
    });
    expect(quote.totalKobo).toBe(15_213);
  });

  it("allows every Seller to self-submit with zero first-mile consignments", () => {
    const input = quoteInput();
    input.firstMile.consignmentCount = 0;
    const quote = quoteCartFulfillment(input);
    expect(quote.charges.firstMileKobo).toBe(0);
    expect(quote.charges.deliveryMarginKobo).toBe(913);
    expect(quote.totalKobo).toBe(14_163);
    input.firstMile.consignmentCount = -1;
    expect(() => quoteCartFulfillment(input)).toThrow("non-negative safe integer");
    input.firstMile.consignmentCount = 1.5;
    expect(() => quoteCartFulfillment(input)).toThrow("non-negative safe integer");
  });

  it("keeps the buyer quote snapshot unchanged by a later verified actual worksheet", () => {
    const input = quoteInput();
    const quote = quoteCartFulfillment(input);
    const snapshot = snapshotCartQuote("cart:1", quote, 123);
    const worksheet = actualSecondMileWorksheet({
      acceptedRunnerPayableKobo: quote.secondMile.amountKobo,
      verifiedWeightKg: 12,
      actualDistanceKm: null,
      assignedContract: tenPerKgKm,
    });
    expect(worksheet.amountKobo).toBe(10_000);
    expect(worksheet.actualDistanceKm).toBeNull();
    input.secondMile.contracts[0]!.rate.amountKobo = 999_999;
    input.lastMileStandalone.baseKobo = 999_999;
    expect(snapshot).toEqual({
      cartId: "cart:1",
      quotedAt: 123,
      charges: {
        firstMileKobo: 1_000,
        sortationKobo: 200,
        secondMileKobo: 10_000,
        storageKobo: 1_150,
        lastMileStandaloneKobo: 1_900,
        deliveryMarginKobo: 963,
      },
      totalKobo: 15_213,
    });
  });
});

describe("optimized multi-group last-mile economics", () => {
  const coefficients = { baseKobo: 1_000, perKilometerKobo: 200, perMinuteKobo: 50 };

  it("pays one optimized route Floor Rate and preserves standalone charges per group", () => {
    const economics = lastMileRouteEconomics({
      optimizedRoute: { ...coefficients, distanceMeters: 10_000, estimatedDurationMs: 1_800_000 },
      groups: [
        { deliveryGroupId: "group:1", standaloneRoute: { ...coefficients, distanceMeters: 4_000, estimatedDurationMs: 900_000 } },
        { deliveryGroupId: "group:2", standaloneRoute: { ...coefficients, distanceMeters: 6_000, estimatedDurationMs: 1_200_000 } },
      ],
    });
    expect(economics.runnerPayableKobo).toBe(4_500);
    expect(economics.groupCharges).toEqual([
      { deliveryGroupId: "group:1", standaloneFloorRateKobo: 2_550 },
      { deliveryGroupId: "group:2", standaloneFloorRateKobo: 3_200 },
    ]);
    expect(economics.customerChargesKobo).toBe(5_750);
    expect(economics.platformGainLossKobo).toBe(1_250);
  });

  it("records a platform loss without repricing customer groups", () => {
    const economics = lastMileRouteEconomics({
      optimizedRoute: { ...coefficients, baseKobo: 10_000, distanceMeters: 0, estimatedDurationMs: 0 },
      groups: [{ deliveryGroupId: "group:1", standaloneRoute: { ...coefficients, distanceMeters: 0, estimatedDurationMs: 0 } }],
    });
    expect(economics).toMatchObject({ runnerPayableKobo: 10_000, customerChargesKobo: 1_000, platformGainLossKobo: -9_000 });
    expect(() => lastMileRouteEconomics({
      optimizedRoute: { ...coefficients, distanceMeters: 0, estimatedDurationMs: 0 },
      groups: [
        { deliveryGroupId: "group:1", standaloneRoute: { ...coefficients, distanceMeters: 0, estimatedDurationMs: 0 } },
        { deliveryGroupId: "group:1", standaloneRoute: { ...coefficients, distanceMeters: 0, estimatedDurationMs: 0 } },
      ],
    })).toThrow("duplicate Delivery Group");
  });
});
