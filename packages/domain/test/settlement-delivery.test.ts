import { describe, expect, it } from "vitest";
import {
  settle,
  type SettlementInput,
  type SettlementMode,
  type SettlementOutcome,
} from "../src/index.js";

const sellers = [
  { sellerId: "seller-a", amountKobo: 10_000, stopCompleted: true },
  { sellerId: "seller-b", amountKobo: 5_000, stopCompleted: true },
];
const partialSellers = [sellers[0]!, { ...sellers[1]!, stopCompleted: false }];

function splitSettlementInput(mode: SettlementMode): SettlementInput & {
  deliveryPriceKobo?: undefined;
  runnerDeliveryBasisKobo: number;
  buyerDeliveryChargeKobo: number;
  platformDeliveryFundingKobo: number;
} {
  return {
    mode,
    sellers,
    runnerDeliveryBasisKobo: 2_000,
    buyerDeliveryChargeKobo: 2_000,
    platformDeliveryFundingKobo: 0,
    deliveryMarginKobo: 300,
    goodsCommissionBps: 500,
  };
}

function expectDeliveryConserved(input: SettlementInput, outcome: SettlementOutcome): void {
  const goods = input.sellers.reduce((sum, seller) => sum + BigInt(seller.amountKobo), 0n);
  const buyerCharge = BigInt(input.deliveryPriceKobo ?? input.buyerDeliveryChargeKobo);
  const hold = BigInt(input.buyerHoldKobo ?? Number(goods + buyerCharge));
  const funding = BigInt(input.platformDeliveryFundingKobo ?? 0);
  const released = outcome.sellers.reduce((sum, seller) => sum + BigInt(seller.amountKobo), 0n) +
    BigInt(outcome.runnerKobo) + BigInt(outcome.platformKobo) + BigInt(outcome.buyerRefundKobo) +
    BigInt(outcome.platformDeliveryRetainedKobo ?? 0);
  expect(released).toBe(hold + funding);
  expect(outcome.buyerRefundKobo).toBeLessThanOrEqual(Number(hold));
  expect(outcome.runnerKobo).toBeGreaterThanOrEqual(0);
  expect(outcome.platformKobo).toBeGreaterThanOrEqual(0);
  expect(outcome.sellers.every((seller) => seller.amountKobo >= 0)).toBe(true);
  if (funding > 0n) expect(outcome.platformDeliveryPayableKobo).toBe(outcome.runnerKobo);
}

describe("split delivery Settlement inputs", () => {
  it("keeps a selected buyer-location price buyer-funded and identical to the legacy result", () => {
    const split = splitSettlementInput("completed");
    const legacy: SettlementInput = {
      mode: "completed",
      sellers,
      deliveryPriceKobo: 2_000,
      deliveryMarginKobo: 300,
      goodsCommissionBps: 500,
    };
    expect(settle(split)).toEqual(settle(legacy));
    expect(settle(split)).toEqual({
      sellers: [{ sellerId: "seller-a", amountKobo: 9_500 }, { sellerId: "seller-b", amountKobo: 4_750 }],
      runnerKobo: 1_700,
      platformKobo: 1_050,
      buyerRefundKobo: 0,
      platformLossKobo: 0,
    });
    expectDeliveryConserved(split, settle(split));
  });

  it.each(["completed", "aborted", "disputed"] as const)("preserves buyer-funded %s outputs through the split path", (mode) => {
    const modeSellers = mode === "completed" ? sellers : partialSellers;
    const split: SettlementInput = {
      ...splitSettlementInput(mode),
      sellers: modeSellers,
      ...(mode === "disputed" ? { dispute: { ambiguous: true, requestedPlatformLossKobo: 99_000 } } : {}),
    };
    const legacy: SettlementInput = {
      mode,
      sellers: modeSellers,
      deliveryPriceKobo: 2_000,
      deliveryMarginKobo: 300,
      goodsCommissionBps: 500,
      ...(mode === "disputed" ? { dispute: { ambiguous: true, requestedPlatformLossKobo: 99_000 } } : {}),
    };
    expect(settle(split)).toEqual(settle(legacy));
    expectDeliveryConserved(split, settle(split));
  });

  it("applies normal margin to the gross basis on a free Muster Run and creates a manual payable", () => {
    const input: SettlementInput = {
      ...splitSettlementInput("completed"),
      buyerDeliveryChargeKobo: 0,
      platformDeliveryFundingKobo: 2_000,
    };
    const outcome = settle(input);
    expect(outcome).toEqual({
      sellers: [{ sellerId: "seller-a", amountKobo: 9_500 }, { sellerId: "seller-b", amountKobo: 4_750 }],
      runnerKobo: 1_700,
      platformKobo: 1_050,
      buyerRefundKobo: 0,
      platformLossKobo: 0,
      platformDeliveryPayableKobo: 1_700,
      platformDeliveryRetainedKobo: 0,
    });
    expectDeliveryConserved(input, outcome);
  });

  it("pays platform-funded abort compensation without taking delivery friction from buyer-paid goods", () => {
    const input: SettlementInput = {
      ...splitSettlementInput("aborted"),
      sellers: partialSellers,
      buyerDeliveryChargeKobo: 0,
      platformDeliveryFundingKobo: 2_000,
    };
    const outcome = settle(input);
    expect(outcome).toEqual({
      sellers: [{ sellerId: "seller-a", amountKobo: 9_500 }, { sellerId: "seller-b", amountKobo: 0 }],
      runnerKobo: 200,
      platformKobo: 1_000,
      buyerRefundKobo: 5_000,
      platformLossKobo: 0,
      platformDeliveryPayableKobo: 200,
      platformDeliveryRetainedKobo: 1_300,
    });
    expectDeliveryConserved(input, outcome);
  });

  it("can refund the full buyer hold on a platform-funded abort while retaining unused platform funding", () => {
    const input: SettlementInput = {
      ...splitSettlementInput("aborted"),
      sellers: sellers.map((seller) => ({ ...seller, stopCompleted: false })),
      buyerDeliveryChargeKobo: 0,
      platformDeliveryFundingKobo: 2_000,
    };
    const outcome = settle(input);
    expect(outcome).toMatchObject({
      runnerKobo: 200,
      platformKobo: 500,
      buyerRefundKobo: 15_000,
      platformDeliveryPayableKobo: 200,
      platformDeliveryRetainedKobo: 1_300,
    });
    expect(outcome.sellers.every((seller) => seller.amountKobo === 0)).toBe(true);
    expectDeliveryConserved(input, outcome);
  });

  it("bounds ambiguous platform-funded dispute refunds to buyer-paid goods and available platform revenue", () => {
    const input: SettlementInput = {
      ...splitSettlementInput("disputed"),
      sellers: partialSellers,
      buyerDeliveryChargeKobo: 0,
      platformDeliveryFundingKobo: 2_000,
      dispute: { ambiguous: true, requestedPlatformLossKobo: 99_000 },
    };
    const outcome = settle(input);
    expect(outcome).toEqual({
      sellers: [{ sellerId: "seller-a", amountKobo: 9_500 }, { sellerId: "seller-b", amountKobo: 0 }],
      runnerKobo: 700,
      platformKobo: 0,
      buyerRefundKobo: 5_800,
      platformLossKobo: 800,
      platformDeliveryPayableKobo: 700,
      platformDeliveryRetainedKobo: 1_000,
    });
    expectDeliveryConserved(input, outcome);
  });

  it("never refunds platform funding in any non-completed mode", () => {
    for (const mode of ["aborted", "disputed"] as const) {
      const input: SettlementInput = {
        ...splitSettlementInput(mode),
        sellers: sellers.map((seller) => ({ ...seller, stopCompleted: false })),
        buyerDeliveryChargeKobo: 0,
        platformDeliveryFundingKobo: 2_000,
        ...(mode === "disputed" ? { dispute: { ambiguous: true, requestedPlatformLossKobo: 99_000 } } : {}),
      };
      const outcome = settle(input);
      expect(outcome.buyerRefundKobo).toBe(15_000);
      expect(outcome.platformDeliveryRetainedKobo).toBe(mode === "aborted" ? 1_300 : 2_000);
      expect(outcome.runnerKobo).toBe(mode === "aborted" ? 200 : 0);
      expect(outcome.platformDeliveryPayableKobo).toBe(mode === "aborted" ? 200 : 0);
      expectDeliveryConserved(input, outcome);
    }
  });

  it("uses exact integer arithmetic for a MAX_SAFE platform-funded basis", () => {
    const max = Number.MAX_SAFE_INTEGER;
    const input: SettlementInput = {
      mode: "completed",
      sellers: [],
      runnerDeliveryBasisKobo: max,
      buyerDeliveryChargeKobo: 0,
      platformDeliveryFundingKobo: max,
      deliveryMarginKobo: 300,
      goodsCommissionBps: 0,
    };
    const outcome = settle(input);
    expect(outcome.runnerKobo).toBe(max - 300);
    expect(outcome.platformKobo).toBe(300);
    expect(outcome.platformDeliveryPayableKobo).toBe(max - 300);
    expect(outcome.platformDeliveryRetainedKobo).toBe(0);
    expectDeliveryConserved(input, outcome);
  });
});

describe("actual buyer hold and excess-hold refunds", () => {
  it("refunds a lower-price over-hold as an explicit component of the completed buyer refund", () => {
    const input: SettlementInput = { ...splitSettlementInput("completed"), buyerHoldKobo: 18_000 };
    const outcome = settle(input);
    expect(outcome).toEqual({
      sellers: [{ sellerId: "seller-a", amountKobo: 9_500 }, { sellerId: "seller-b", amountKobo: 4_750 }],
      runnerKobo: 1_700,
      platformKobo: 1_050,
      buyerRefundKobo: 1_000,
      platformLossKobo: 0,
      excessHoldRefundKobo: 1_000,
    });
    expectDeliveryConserved(input, outcome);
  });

  it("adds excess hold to abort and dispute refunds without using it to increase ambiguous loss", () => {
    const aborted: SettlementInput = {
      ...splitSettlementInput("aborted"),
      sellers: partialSellers,
      buyerHoldKobo: 18_000,
    };
    expect(settle(aborted)).toMatchObject({ buyerRefundKobo: 7_300, excessHoldRefundKobo: 1_000 });
    expectDeliveryConserved(aborted, settle(aborted));

    const disputed: SettlementInput = {
      ...splitSettlementInput("disputed"),
      sellers: partialSellers,
      buyerHoldKobo: 18_000,
      dispute: { ambiguous: true, requestedPlatformLossKobo: 99_000 },
    };
    expect(settle(disputed)).toMatchObject({
      buyerRefundKobo: 7_800,
      platformLossKobo: 800,
      excessHoldRefundKobo: 1_000,
    });
    expectDeliveryConserved(disputed, settle(disputed));
  });

  it("refuses a higher selected price until the buyer tops up outside Settlement", () => {
    expect(() => settle({ ...splitSettlementInput("completed"), buyerHoldKobo: 16_999 }))
      .toThrow(/top-up/);
    expect(() => settle({ ...splitSettlementInput("expired"), buyerHoldKobo: 16_999 }))
      .toThrow(/top-up/);
  });

  it("supports the same actual-hold accounting through the legacy deliveryPriceKobo path", () => {
    const input: SettlementInput = {
      mode: "completed",
      sellers,
      deliveryPriceKobo: 2_000,
      deliveryMarginKobo: 300,
      goodsCommissionBps: 500,
      buyerHoldKobo: 18_000,
    };
    expect(settle(input)).toMatchObject({ buyerRefundKobo: 1_000, excessHoldRefundKobo: 1_000 });
    expectDeliveryConserved(input, settle(input));
  });
});

describe("expired no-work Settlement", () => {
  it("releases the full actual hold with zero seller, Runner, and platform proceeds", () => {
    const input: SettlementInput = { ...splitSettlementInput("expired"), buyerHoldKobo: 18_000 };
    const outcome = settle(input);
    expect(outcome).toEqual({
      sellers: [{ sellerId: "seller-a", amountKobo: 0 }, { sellerId: "seller-b", amountKobo: 0 }],
      runnerKobo: 0,
      platformKobo: 0,
      buyerRefundKobo: 18_000,
      platformLossKobo: 0,
      excessHoldRefundKobo: 1_000,
    });
    expectDeliveryConserved(input, outcome);
  });

  it("retains all free-Muster funding and creates no payable when no work occurred", () => {
    const input: SettlementInput = {
      ...splitSettlementInput("expired"),
      buyerDeliveryChargeKobo: 0,
      platformDeliveryFundingKobo: 2_000,
    };
    const outcome = settle(input);
    expect(outcome).toEqual({
      sellers: [{ sellerId: "seller-a", amountKobo: 0 }, { sellerId: "seller-b", amountKobo: 0 }],
      runnerKobo: 0,
      platformKobo: 0,
      buyerRefundKobo: 15_000,
      platformLossKobo: 0,
      platformDeliveryPayableKobo: 0,
      platformDeliveryRetainedKobo: 2_000,
    });
    expectDeliveryConserved(input, outcome);
  });
});

describe("delivery input fail-closed validation", () => {
  it("rejects an unknown runtime mode instead of treating it as a dispute", () => {
    expect(() => settle({ ...splitSettlementInput("completed"), mode: "unknown" } as unknown as SettlementInput))
      .toThrow(/mode must be/);
  });

  it.each([
    [{ deliveryPriceKobo: 2_000 }, /must not combine/],
    [{ runnerDeliveryBasisKobo: 2_001 }, /basis must equal/],
    [{ buyerDeliveryChargeKobo: 1_000, platformDeliveryFundingKobo: 1_000 }, /only one delivery funding source/],
    [{ buyerHoldKobo: -1 }, /buyerHoldKobo/],
    [{ buyerHoldKobo: 1.5 }, /buyerHoldKobo/],
    [{ buyerHoldKobo: Number.MAX_SAFE_INTEGER + 1 }, /buyerHoldKobo/],
  ])("rejects ambiguous or unsafe delivery input %#", (override, error) => {
    expect(() => settle({ ...splitSettlementInput("completed"), ...override } as SettlementInput)).toThrow(error);
  });

  it("rejects partial split inputs and mixed legacy/split inputs at runtime", () => {
    const { runnerDeliveryBasisKobo, ...partial } = splitSettlementInput("completed");
    expect(() => settle(partial as SettlementInput)).toThrow(/exactly three/);
    expect(() => settle({
      ...splitSettlementInput("completed"),
      deliveryPriceKobo: 2_000,
    } as SettlementInput)).toThrow(/must not combine/);
  });

  it.each(["runnerDeliveryBasisKobo", "buyerDeliveryChargeKobo", "platformDeliveryFundingKobo"] as const)(
    "rejects negative, fractional, and unsafe %s values",
    (field) => {
      for (const value of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        expect(() => settle({ ...splitSettlementInput("completed"), [field]: value } as SettlementInput))
          .toThrow(new RegExp(field));
      }
    },
  );
});
