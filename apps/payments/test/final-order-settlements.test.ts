import { describe, expect, it } from "vitest";
import { settle, type SettlementInput } from "@market-runs/domain";
import { createPaymentsApp } from "../src/index.js";
import type { DispatchTransferRequest, PaymentDispatcher } from "../src/dispatcher.js";
import { expectedPaymentRequests, type SettlementAuthorization } from "../src/settlement.js";
import {
  FakeMessage,
  InMemoryDispatchStore,
  InMemoryHoldStore,
  InMemoryRefundStore,
  InMemorySettlementStore,
  sampleHold,
} from "./helpers.js";

const runId = "fulfillment-cart:cart:1";

function completedAuthorization(): SettlementAuthorization {
  const inputs: SettlementInput = {
    mode: "completed",
    sellers: [
      { sellerId: "seller:a", amountKobo: 6_000, stopCompleted: true },
      { sellerId: "seller:b", amountKobo: 4_000, stopCompleted: true },
    ],
    deliveryPriceKobo: 2_000,
    deliveryMarginKobo: 2_000,
    goodsCommissionBps: 1_000,
    buyerHoldKobo: 12_000,
  };
  return {
    settlementRecordId: `${runId}:settlement`,
    runId,
    market: "market:one",
    buyerId: "buyer:1",
    runnerId: "",
    outcome: settle(inputs),
  };
}

function statutoryAuthorization(): SettlementAuthorization {
  const completed = completedAuthorization();
  const inputs: SettlementInput = {
    mode: "expired",
    sellers: [
      { sellerId: "seller:a", amountKobo: 6_000, stopCompleted: true },
      { sellerId: "seller:b", amountKobo: 4_000, stopCompleted: true },
    ],
    deliveryPriceKobo: 2_000,
    deliveryMarginKobo: 2_000,
    goodsCommissionBps: 1_000,
    buyerHoldKobo: 12_000,
  };
  return { ...completed, outcome: settle(inputs) };
}

function batch(...messages: FakeMessage[]) {
  return { messages } as unknown as MessageBatch<unknown>;
}

class Dispatcher implements PaymentDispatcher {
  readonly calls: DispatchTransferRequest[] = [];
  failSeller = false;
  throwSeller = false;
  async dispatchTransfer(request: DispatchTransferRequest) {
    this.calls.push(structuredClone(request));
    if (request.recipient.account === "seller" && this.throwSeller) throw new Error("ambiguous provider outcome");
    if (request.recipient.account === "seller" && this.failSeller) {
      return { status: "failed" as const, failureReason: "seller rejected", retryable: false };
    }
    return { status: "sent" as const, providerRef: `provider:${request.recipient.partyId}` };
  }
}

async function held() {
  const holds = new InMemoryHoldStore();
  await holds.insertIfAbsent(sampleHold({ cartId: "cart:1", runId, buyerId: "buyer:1", amountKobo: 12_000 }));
  return holds;
}

function appWith(
  authorization: SettlementAuthorization,
  dispatches: InMemoryDispatchStore,
  dispatcher: PaymentDispatcher,
  holds: InMemoryHoldStore,
) {
  return createPaymentsApp(dispatches, dispatcher, {
    settlements: new InMemorySettlementStore([authorization]),
    collections: { holds, refunds: new InMemoryRefundStore(), gateway: null },
  });
}

describe("final-order seller Dispatch and buyer hold release", () => {
  it("releases only after every required seller/platform sibling is accepted and collapses retries", async () => {
    const authorization = completedAuthorization();
    const dispatches = new InMemoryDispatchStore();
    const dispatcher = new Dispatcher();
    const holds = await held();
    const app = appWith(authorization, dispatches, dispatcher, holds);
    const request = expectedPaymentRequests(authorization).dispatch;
    expect(request.legs.map((leg) => leg.account)).toEqual(["seller", "seller", "platform"]);
    expect(request.legs.some((leg) => leg.account === "runner")).toBe(false);

    await app.queue(batch(new FakeMessage("first", request), new FakeMessage("duplicate", request)));

    expect(dispatcher.calls).toHaveLength(3);
    expect([...dispatches.rows.values()].every((row) => row.attempts === 1 && row.status === "sent")).toBe(true);
    expect((await holds.byId(sampleHold().id))?.status).toBe("released");
  });

  it("keeps the goods hold blocked on a failed seller sibling and releases after canonical replay", async () => {
    const authorization = completedAuthorization();
    const dispatches = new InMemoryDispatchStore();
    const failedDispatcher = new Dispatcher();
    failedDispatcher.failSeller = true;
    const holds = await held();
    const failedApp = appWith(authorization, dispatches, failedDispatcher, holds);
    const message = new FakeMessage("failed", expectedPaymentRequests(authorization).dispatch);
    await failedApp.queue(batch(message));

    expect(message.acked).toBe(true);
    expect([...dispatches.rows.values()].filter((row) => row.account === "seller").every((row) => row.status === "failed")).toBe(true);
    expect((await holds.byId(sampleHold().id))?.status).toBe("held");

    const replayDispatcher = new Dispatcher();
    const replayApp = appWith(authorization, dispatches, replayDispatcher, holds);
    const first = await replayApp.fetch(new Request(`http://payments/dispatches/${runId}:dispatch:0/replay`, { method: "POST" }));
    expect(first.status).toBe(200);
    expect((await holds.byId(sampleHold().id))?.status).toBe("held");
    const second = await replayApp.fetch(new Request(`http://payments/dispatches/${runId}:dispatch:1/replay`, { method: "POST" }));
    expect(second.status).toBe(200);
    expect((await holds.byId(sampleHold().id))?.status).toBe("released");
  });

  it("does not release on an ambiguous pending provider outcome and uses the durable row on retry", async () => {
    const authorization = completedAuthorization();
    const dispatches = new InMemoryDispatchStore();
    const dispatcher = new Dispatcher();
    dispatcher.throwSeller = true;
    const holds = await held();
    const app = appWith(authorization, dispatches, dispatcher, holds);
    const message = new FakeMessage("ambiguous", expectedPaymentRequests(authorization).dispatch);

    await app.queue(batch(message));
    expect(message.retries).toEqual([{ delaySeconds: 30 }]);
    expect([...dispatches.rows.values()][0]?.status).toBe("pending");
    expect((await holds.byId(sampleHold().id))?.status).toBe("held");

    dispatcher.throwSeller = false;
    await app.queue(batch(message));
    expect(message.acked).toBe(true);
    expect((await holds.byId(sampleHold().id))?.status).toBe("released");
  });

  it("rejects a tampered seller amount without provider execution or hold release", async () => {
    const authorization = completedAuthorization();
    const dispatches = new InMemoryDispatchStore();
    const dispatcher = new Dispatcher();
    const holds = await held();
    const app = appWith(authorization, dispatches, dispatcher, holds);
    const canonical = expectedPaymentRequests(authorization).dispatch;
    const forged = { ...canonical, legs: canonical.legs.map((leg, index) => index === 0 ? { ...leg, amountKobo: 99_999 } : leg) };
    const message = new FakeMessage("forged", forged);

    await app.queue(batch(message));

    expect(message.acked).toBe(true);
    expect(dispatcher.calls).toHaveLength(0);
    expect(dispatches.rows.size).toBe(0);
    expect((await holds.byId(sampleHold().id))?.status).toBe("held");
  });

  it("redrives only canonical requests and keeps statutory refunds on the refund rail", async () => {
    const authorization = statutoryAuthorization();
    const expected = expectedPaymentRequests(authorization);
    expect(expected.dispatch.legs).toEqual([]);
    expect(expected.refund).toMatchObject({ amountKobo: 12_000, buyerId: "buyer:1" });
    const sent: unknown[] = [];
    const app = createPaymentsApp(new InMemoryDispatchStore(), new Dispatcher(), {
      settlements: new InMemorySettlementStore([authorization]),
      paymentQueue: { async send(body: unknown) {
        sent.push(body);
        return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };
      } },
    });

    const response = await app.fetch(new Request(`http://payments/settlements/${authorization.settlementRecordId}/redrive`, {
      method: "POST",
      body: JSON.stringify({ legs: [{ account: "seller", partyId: "attacker", amountKobo: 99_999 }] }),
    }));

    expect(response.status).toBe(202);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(sent[0]))).toEqual(expected.refund);
  });
});
