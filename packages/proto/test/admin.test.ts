import { describe, expect, it } from "vitest";
import { SettlementViewSchema } from "../src/index.js";

const settlement = {
  id: "run:1:settlement",
  runId: "run:1",
  market: "Balogun",
  mode: "completed",
  goodsTotalKobo: 10_000,
  runnerKobo: 1_700,
  platformKobo: 800,
  buyerRefundKobo: 0,
  platformLossKobo: 0,
  releasedAt: 1_800_000_000_000,
} as const;

const deliveryPricing = {
  runnerDeliveryBasisKobo: 2_000,
  buyerDeliveryChargeKobo: 0,
  platformDeliveryFundingKobo: 2_000,
  deliveryMarginKobo: 300,
  netRunnerPayableKobo: 1_700,
} as const;

describe("SettlementViewSchema delivery pricing", () => {
  it("preserves every field of a platform-funded delivery breakdown", () => {
    const parsed = SettlementViewSchema.parse({ ...settlement, deliveryPricing });
    expect(parsed.deliveryPricing).toEqual(deliveryPricing);
  });

  it("preserves legacy settlements without pricing and strips recipient bank snapshots", () => {
    const parsed = SettlementViewSchema.parse({
      ...settlement,
      recipientSnapshot: {
        kind: "participant",
        runnerKind: "gig",
        runnerId: "runner:1",
        payoutAccount: {
          bankCode: "044",
          accountNumber: "0123456789",
          accountName: "Sensitive Recipient",
          verifiedAt: 1_800_000_000_000,
        },
      },
    });
    expect(parsed).toEqual(settlement);
    expect(JSON.stringify(parsed)).not.toContain("0123456789");
    expect(JSON.stringify(parsed)).not.toContain("Sensitive Recipient");
  });

  it("rejects an inconsistent delivery split instead of publishing misleading funding", () => {
    const result = SettlementViewSchema.safeParse({
      ...settlement,
      deliveryPricing: { ...deliveryPricing, platformDeliveryFundingKobo: 1_999 },
    });
    expect(result.success).toBe(false);
  });
});
