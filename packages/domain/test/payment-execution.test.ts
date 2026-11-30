import { describe, expect, it } from "vitest";
import {
  buildPaymentDispatchRequest,
  buildPaymentRefundRequest,
  settle,
  type SettlementInput,
} from "../src/index.js";

const dispatchContext = { runId: "run-1", market: "Balogun", runnerId: "runner-1" };
const sellers = [{ sellerId: "seller-1", amountKobo: 10_000, stopCompleted: true }];

describe("canonical payment projection", () => {
  it("preserves legacy provider legs, ordering, and idempotency keys", () => {
    const input: SettlementInput = {
      mode: "completed",
      sellers,
      deliveryPriceKobo: 2_000,
      deliveryMarginKobo: 300,
      goodsCommissionBps: 500,
    };
    expect(buildPaymentDispatchRequest(settle(input), dispatchContext)).toEqual({
      type: "payment.dispatch-requested",
      settlementRecordId: "run-1:settlement",
      runId: "run-1",
      market: "Balogun",
      legs: [
        { account: "seller", partyId: "seller-1", amountKobo: 9_500, memo: "Seller settlement" },
        { account: "runner", partyId: "runner-1", amountKobo: 1_700, memo: "Runner settlement" },
        { account: "platform", partyId: "platform", amountKobo: 800, memo: "Platform settlement" },
      ],
      idempotencyKey: "settlement:run-1:settlement",
    });
  });

  it("excludes only the platform-funded Runner leg while retaining seller and other provider legs", () => {
    const input: SettlementInput = {
      mode: "completed",
      sellers,
      runnerDeliveryBasisKobo: 2_000,
      buyerDeliveryChargeKobo: 0,
      platformDeliveryFundingKobo: 2_000,
      deliveryMarginKobo: 300,
      goodsCommissionBps: 500,
    };
    const outcome = settle(input);
    expect(outcome.runnerKobo).toBe(1_700);
    expect(outcome.platformDeliveryPayableKobo).toBe(1_700);
    const request = buildPaymentDispatchRequest(outcome, { ...dispatchContext, requestId: "req-1" });
    expect(request.legs).toEqual([
      { account: "seller", partyId: "seller-1", amountKobo: 9_500, memo: "Seller settlement" },
      { account: "platform", partyId: "platform", amountKobo: 800, memo: "Platform settlement" },
    ]);
    expect(request.idempotencyKey).toBe("settlement:run-1:settlement");
    expect(request.requestId).toBe("req-1");
  });

  it("does not synthesize a provider Runner leg when a funded abort earns a manual payable", () => {
    const outcome = settle({
      mode: "aborted",
      sellers: [{ ...sellers[0]!, stopCompleted: false }],
      runnerDeliveryBasisKobo: 2_000,
      buyerDeliveryChargeKobo: 0,
      platformDeliveryFundingKobo: 2_000,
      deliveryMarginKobo: 300,
      goodsCommissionBps: 500,
    });
    const request = buildPaymentDispatchRequest(outcome, dispatchContext);
    expect(outcome.platformDeliveryPayableKobo).toBe(200);
    expect(request.legs).toEqual([
      { account: "platform", partyId: "platform", amountKobo: 500, memo: "Platform settlement" },
    ]);
  });

  it("emits no provider legs for an expired free-Muster Run", () => {
    const outcome = settle({
      mode: "expired",
      sellers,
      runnerDeliveryBasisKobo: 2_000,
      buyerDeliveryChargeKobo: 0,
      platformDeliveryFundingKobo: 2_000,
      deliveryMarginKobo: 300,
      goodsCommissionBps: 500,
    });
    expect(buildPaymentDispatchRequest(outcome, dispatchContext).legs).toEqual([]);
    expect(outcome.platformDeliveryRetainedKobo).toBe(2_000);
  });

  it("sends the total canonical refund, including excess hold, through the existing refund rail", () => {
    const outcome = settle({
      mode: "completed",
      sellers,
      runnerDeliveryBasisKobo: 2_000,
      buyerDeliveryChargeKobo: 2_000,
      platformDeliveryFundingKobo: 0,
      buyerHoldKobo: 13_000,
      deliveryMarginKobo: 300,
      goodsCommissionBps: 500,
    });
    expect(outcome.excessHoldRefundKobo).toBe(1_000);
    expect(buildPaymentRefundRequest(outcome, { runId: "run-1", buyerId: "buyer-1" })).toEqual({
      type: "payment.refund-requested",
      settlementRecordId: "run-1:settlement",
      runId: "run-1",
      buyerId: "buyer-1",
      amountKobo: 1_000,
      idempotencyKey: "refund:run-1:settlement",
    });
  });
});
