import { describe, expect, it } from "vitest";
import { createPaymentsApp } from "../src/index.js";
import { releaseHoldsWhenRunDispatched } from "../src/consume.js";
import { StubDispatcher } from "../src/dispatcher.js";
import { expectedPaymentRequests } from "../src/settlement.js";
import { dispatchRow } from "../src/store.js";
import {
  InMemoryDispatchStore,
  InMemoryHoldStore,
  InMemoryRefundStore,
  InMemorySettlementStore,
  sampleHold,
  sampleSettlementAuthorization,
} from "./helpers.js";

async function heldStore(runId: string) {
  const holds = new InMemoryHoldStore();
  await holds.insertIfAbsent(sampleHold({ runId }));
  return holds;
}

describe("committed-Settlement hold reconciliation", () => {
  it("releases a held hold for a canonical zero-provider-leg Settlement with no synthetic Dispatch", async () => {
    const authorization = sampleSettlementAuthorization({
      outcome: {
        sellers: [],
        runnerKobo: 1_700,
        platformKobo: 0,
        buyerRefundKobo: 0,
        platformLossKobo: 0,
        platformDeliveryPayableKobo: 1_700,
        platformDeliveryRetainedKobo: 0,
      },
    });
    const expected = expectedPaymentRequests(authorization).dispatch;
    const dispatches = new InMemoryDispatchStore();
    const holds = await heldStore(authorization.runId);
    expect(expected.legs).toEqual([]);

    const released = await releaseHoldsWhenRunDispatched(dispatches, authorization.runId, holds, undefined, expected);

    expect(released).toBe(true);
    expect(dispatches.rows.size).toBe(0);
    expect((await holds.byId(sampleHold().id))?.status).toBe("released");
  });

  it("requires every real canonical provider leg and ignores unrelated legacy rows", async () => {
    const authorization = sampleSettlementAuthorization({
      outcome: {
        sellers: [{ sellerId: "seller:amina", amountKobo: 100_000 }],
        runnerKobo: 1_700,
        platformKobo: 500,
        buyerRefundKobo: 0,
        platformLossKobo: 0,
        platformDeliveryPayableKobo: 1_700,
        platformDeliveryRetainedKobo: 0,
      },
    });
    const expected = expectedPaymentRequests(authorization).dispatch;
    expect(expected.legs.map((leg) => leg.account)).toEqual(["seller", "platform"]);
    const dispatches = new InMemoryDispatchStore();
    const holds = await heldStore(authorization.runId);
    await dispatches.insertPending({ ...dispatchRow(expected, 0), status: "sent" });
    await dispatches.insertPending({
      ...dispatchRow(expected, 0),
      id: "legacy-unrelated",
      idempotencyKey: "legacy-unrelated",
      status: "failed",
    });

    expect(await releaseHoldsWhenRunDispatched(dispatches, authorization.runId, holds, undefined, expected)).toBe(false);
    await dispatches.insertPending({ ...dispatchRow(expected, 1), status: "pending" });
    expect(await releaseHoldsWhenRunDispatched(dispatches, authorization.runId, holds, undefined, expected)).toBe(false);
    await dispatches.recordStatus(dispatchRow(expected, 1).id, { status: "queued" });
    expect(await releaseHoldsWhenRunDispatched(dispatches, authorization.runId, holds, undefined, expected)).toBe(true);
    expect((await holds.byId(sampleHold().id))?.status).toBe("released");
  });

  it("retains legacy zero-row blocking when no committed Settlement context is supplied", async () => {
    const holds = await heldStore(sampleHold().runId!);
    expect(await releaseHoldsWhenRunDispatched(new InMemoryDispatchStore(), sampleHold().runId!, holds)).toBe(false);
    expect((await holds.byId(sampleHold().id))?.status).toBe("held");
  });

  it("re-drives a zero-message Settlement as a noop while reconciling its hold without a queue or provider call", async () => {
    const authorization = sampleSettlementAuthorization({
      outcome: {
        sellers: [],
        runnerKobo: 1_700,
        platformKobo: 0,
        buyerRefundKobo: 0,
        platformLossKobo: 0,
        platformDeliveryPayableKobo: 1_700,
        platformDeliveryRetainedKobo: 0,
      },
    });
    const holds = await heldStore(authorization.runId);
    const app = createPaymentsApp(new InMemoryDispatchStore(), new StubDispatcher(), {
      settlements: new InMemorySettlementStore([authorization]),
      collections: { holds, refunds: new InMemoryRefundStore(), gateway: null },
      participantAuth: { internalToken: "internal-test-token" },
    });

    const response = await app.fetch(new Request(`http://payments/settlements/${authorization.settlementRecordId}/redrive`, {
      method: "POST",
      headers: { "x-payments-internal": "internal-test-token" },
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "noop", enqueuedCount: 0, dispatchLegs: 0 });
    expect((await holds.byId(sampleHold().id))?.status).toBe("released");
  });
});
