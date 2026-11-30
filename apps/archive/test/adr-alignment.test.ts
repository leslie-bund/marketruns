import { describe, expect, it } from "vitest";
import { settle, type SettlementInput } from "@market-runs/domain";
import type { PlatformDeliveryPayable } from "@market-runs/proto";
import { parseArchiveMessage } from "../src/messages.js";
import {
  ledgerRows,
  platformDeliveryPayableRow,
  runRetiredRow,
  runStartedRow,
  settlementRecordRow,
} from "../src/persist.js";

const now = 1_800_000_000_000;
const input = {
  mode: "completed",
  sellers: [{ sellerId: "seller-1", amountKobo: 10_000, stopCompleted: true }],
  runnerDeliveryBasisKobo: 2_000,
  buyerDeliveryChargeKobo: 0,
  platformDeliveryFundingKobo: 2_000,
  buyerHoldKobo: 10_500,
  deliveryMarginKobo: 300,
  goodsCommissionBps: 500,
} satisfies SettlementInput;
const outcome = settle(input);
const recipient: PlatformDeliveryPayable["recipient"] = {
  kind: "pool",
  runnerKind: "internal",
  runnerId: "runner-1",
  poolId: "pool-1",
  poolSettlementAccount: {
    id: "account-1",
    poolId: "pool-1",
    bankCode: "044",
    accountNumber: "0690000032",
    accountName: "Pool One",
    resolvedAt: now - 20_000,
    createdBy: "ops-1",
    createdAt: now - 10_000,
  },
};
const payable: PlatformDeliveryPayable = {
  id: "payable-1",
  settlementRecordId: "run-1:settlement",
  runId: "run-1",
  runnerId: "runner-1",
  runnerKind: "internal",
  poolId: "pool-1",
  recipient,
  amountKobo: outcome.runnerKobo,
  status: "unpaid",
  createdAt: now,
  updatedAt: now,
};
const released = {
  type: "settlement.released" as const,
  runId: "run-1",
  buyerId: "buyer-1",
  runnerId: "runner-1",
  mode: "completed" as const,
  sellers: outcome.sellers,
  runnerKobo: outcome.runnerKobo,
  platformKobo: outcome.platformKobo,
  buyerRefundKobo: outcome.buyerRefundKobo,
  platformLossKobo: outcome.platformLossKobo,
  excessHoldRefundKobo: outcome.excessHoldRefundKobo,
  platformDeliveryPayableKobo: outcome.platformDeliveryPayableKobo,
  platformDeliveryRetainedKobo: outcome.platformDeliveryRetainedKobo,
  platformDeliveryPayable: payable,
  deliveryPricing: {
    runnerDeliveryBasisKobo: 2_000,
    buyerDeliveryChargeKobo: 0,
    platformDeliveryFundingKobo: 2_000,
    deliveryMarginKobo: 300,
    netRunnerPayableKobo: 1_700,
  },
  inputs: input,
  releasedAt: now,
};

describe("ADR-0037 archive mappings", () => {
  it("persists every additive outcome and the actual-hold input verbatim", () => {
    const parsed = parseArchiveMessage(released);
    expect(parsed.success).toBe(true);
    const row = settlementRecordRow(released);
    expect(row.outcome).toEqual(outcome);
    expect(row.inputs).toEqual(input);
  });

  it("keeps buyer funding out of capture and balances explicit platform delivery accounts", () => {
    const rows = ledgerRows(released);
    expect(rows.find((row) => row.account === "buyer_capture")?.debitKobo).toBe(10_500);
    expect(rows.find((row) => row.account === "buyer_refund")?.creditKobo).toBe(500);
    expect(rows.find((row) => row.account === "runner_payable")).toBeUndefined();
    expect(rows.find((row) => row.account === "platform_delivery_payable")).toMatchObject({
      creditKobo: 1_700,
      partyId: "runner-1",
    });
    expect(rows.find((row) => row.account === "platform_delivery_expense")?.debitKobo).toBe(1_700);
    expect(rows.filter((row) => row.account === "platform_delivery_funding")).toEqual(expect.arrayContaining([
      expect.objectContaining({ debitKobo: 2_000, memo: "Platform delivery funding" }),
      expect.objectContaining({ creditKobo: 1_700, memo: "Platform delivery funding applied to Runner expense" }),
    ]));
    expect(rows.reduce((sum, row) => sum + row.debitKobo, 0)).toBe(rows.reduce((sum, row) => sum + row.creditKobo, 0));
  });

  it("records retained funding without manufacturing a zero payable", () => {
    const expiredInput: SettlementInput = { ...input, mode: "expired" };
    const expired = settle(expiredInput);
    expect(expired.platformDeliveryPayableKobo).toBe(0);
    expect(expired.platformDeliveryRetainedKobo).toBe(2_000);
  });

  it("shows unused platform funding as retained while refunding only the actual buyer hold", () => {
    const abortedInput = {
      ...input,
      mode: "aborted",
      sellers: [{ ...input.sellers[0]!, stopCompleted: false }],
    } satisfies SettlementInput;
    const aborted = settle(abortedInput);
    const rows = ledgerRows({
      ...released,
      mode: "aborted",
      sellers: aborted.sellers,
      runnerKobo: aborted.runnerKobo,
      platformKobo: aborted.platformKobo,
      buyerRefundKobo: aborted.buyerRefundKobo,
      platformLossKobo: aborted.platformLossKobo,
      excessHoldRefundKobo: aborted.excessHoldRefundKobo,
      platformDeliveryPayableKobo: aborted.platformDeliveryPayableKobo,
      platformDeliveryRetainedKobo: aborted.platformDeliveryRetainedKobo,
      inputs: abortedInput,
    });

    expect(aborted.buyerRefundKobo).toBe(10_500);
    expect(rows.find((row) => row.account === "buyer_capture")?.debitKobo).toBe(10_500);
    expect(rows.find((row) => row.account === "buyer_refund")?.creditKobo).toBe(10_500);
    expect(rows.find((row) => row.account === "platform_delivery_payable")?.creditKobo).toBe(200);
    expect(rows.find((row) => row.memo === "Unused platform delivery funding retained")?.creditKobo).toBe(1_300);
    expect(rows.reduce((sum, row) => sum + row.debitKobo, 0)).toBe(rows.reduce((sum, row) => sum + row.creditKobo, 0));
  });

  it("maps Run split pricing and immutable recipients without affecting legacy defaults", () => {
    const started = runStartedRow({
      type: "run.started",
      runId: "run-1",
      market: "Balogun",
      status: "unassigned",
      runKind: "muster-point",
      runnerId: null,
      deliveryPricing: released.deliveryPricing,
      buyerId: "buyer-1",
      startedAt: now,
      stopCount: 1,
      storeIds: ["store-1"],
    });
    expect(started.deliveryPricing).toEqual(released.deliveryPricing);
    expect(started.runKind).toBe("muster-point");

    const retired = runRetiredRow({
      type: "run.retired",
      runId: "run-1",
      cartId: "cart-1",
      market: "Balogun",
      buyerId: "buyer-1",
      runnerId: "runner-1",
      runnerKind: "internal",
      runnerPoolId: "pool-1",
      runKind: "muster-point",
      recipient,
      deliveryPricing: released.deliveryPricing,
      status: "closed",
      delivery: { kind: "muster-point", name: "Point", musterPointId: "point-1" },
      floorRateKobo: 2_000,
      stops: [],
      mode: "completed",
      settlementLegs: outcome.sellers,
      runnerKobo: outcome.runnerKobo,
      platformKobo: outcome.platformKobo,
      buyerRefundKobo: outcome.buyerRefundKobo,
      platformLossKobo: 0,
      platformDeliveryPayable: payable,
      closedAt: now,
    });
    expect(retired.recipientSnapshot).toEqual(recipient);
    expect(retired.deliveryPricing).toEqual(released.deliveryPricing);
    expect(platformDeliveryPayableRow(payable).recipientSnapshot).toEqual(recipient);
  });

  it("accepts run.expired as a distinct no-work event", () => {
    const parsed = parseArchiveMessage({
      type: "run.expired",
      runId: "run-expired",
      cartId: "cart-expired",
      market: "Balogun",
      buyerId: "buyer-1",
      status: "expired",
      reason: "auction-expired",
      storeIds: ["store-1"],
      startedAt: now - 10_000,
      auctionExpiresAt: now,
      expiredAt: now,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.type).toBe("run.expired");
  });
});
