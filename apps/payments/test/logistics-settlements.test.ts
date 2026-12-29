import { describe, expect, it } from "vitest";
import { settle, type SettlementInput } from "@market-runs/domain";
import type { RunRecipientSnapshot } from "@market-runs/proto";
import { createPaymentsApp } from "../src/index.js";
import { StubDispatcher, type DispatchTransferRequest, type PaymentDispatcher } from "../src/dispatcher.js";
import {
  expectedFulfillmentPaymentRequest,
  type FulfillmentExecutionUpdate,
  type FulfillmentSettlementAuthorization,
  type FulfillmentSettlementStore,
} from "../src/logistics-settlements.js";
import {
  FakeMessage,
  InMemoryDispatchStore,
  InMemoryHoldStore,
  InMemoryRefundStore,
  InMemorySettlementStore,
  sampleHold,
} from "./helpers.js";

function snapshot(channel: "internal" | "gig", runnerId = "runner:1"): RunRecipientSnapshot {
  return channel === "internal"
    ? {
        kind: "pool",
        runnerKind: "internal",
        runnerId,
        poolId: "pool:lagos",
        poolSettlementAccount: {
          id: "pool-account:1",
          poolId: "pool:lagos",
          bankCode: "058",
          accountNumber: "0123456789",
          accountName: "Runner Pool",
          resolvedAt: 1,
          createdBy: "ops:1",
          createdAt: 1,
        },
      }
    : {
        kind: "participant",
        runnerKind: "gig",
        runnerId,
        payoutAccount: { bankCode: "058", accountNumber: "0123456789", accountName: "Gig Runner", verifiedAt: 1 },
      };
}

function authorization(overrides: Partial<FulfillmentSettlementAuthorization> = {}): FulfillmentSettlementAuthorization {
  const inputs: SettlementInput = {
    mode: "completed",
    sellers: [],
    runnerDeliveryBasisKobo: 4_000,
    buyerDeliveryChargeKobo: 0,
    platformDeliveryFundingKobo: 4_000,
    buyerHoldKobo: 0,
    deliveryMarginKobo: 0,
    goodsCommissionBps: 0,
  };
  return {
    settlementRecordId: "fulfillment-settlement:assignment:1",
    runId: "trip:1",
    assignmentId: "assignment:1",
    market: "market:lagos",
    leg: "first-mile",
    runnerId: "runner:1",
    runnerChannel: "internal",
    recipientKind: "pool",
    recipientId: "pool:lagos",
    recipient: snapshot("internal"),
    inputs,
    outcome: settle(inputs),
    providerLeg: { account: "runner", partyId: "runner:1", amountKobo: 4_000, memo: "First-Mile Runner settlement" },
    ...overrides,
  };
}

class FakeFulfillmentSettlementStore implements FulfillmentSettlementStore {
  readonly updates: FulfillmentExecutionUpdate[] = [];
  constructor(readonly records = new Map<string, FulfillmentSettlementAuthorization>()) {}
  async byId(id: string) {
    const record = this.records.get(id);
    return record ? structuredClone(record) : null;
  }
  async recordExecution(_id: string, update: FulfillmentExecutionUpdate) {
    this.updates.push({ ...update });
  }
}

function storeFor(...records: FulfillmentSettlementAuthorization[]) {
  return new FakeFulfillmentSettlementStore(new Map(records.map((record) => [record.settlementRecordId, record])));
}

function batch(...messages: FakeMessage[]) {
  return { messages } as unknown as MessageBatch<unknown>;
}

class RecordingDispatcher implements PaymentDispatcher {
  readonly calls: DispatchTransferRequest[] = [];
  constructor(private readonly result: Awaited<ReturnType<PaymentDispatcher["dispatchTransfer"]>> = { status: "sent", providerRef: "provider:1" }) {}
  async dispatchTransfer(request: DispatchTransferRequest) {
    this.calls.push(structuredClone(request));
    return { ...this.result };
  }
}

describe("fulfillment Settlement payment authority", () => {
  it("creates one per-leg Dispatch from the stored provider leg and collapses queue redelivery", async () => {
    const durable = authorization();
    const settlements = storeFor(durable);
    const dispatches = new InMemoryDispatchStore();
    const dispatcher = new RecordingDispatcher();
    const app = createPaymentsApp(dispatches, dispatcher, {
      settlements: new InMemorySettlementStore([]),
      fulfillmentSettlements: settlements,
    });
    const request = expectedFulfillmentPaymentRequest(durable);

    await app.queue(batch(new FakeMessage("one", JSON.stringify(request)), new FakeMessage("two", JSON.stringify(request))));

    expect(dispatcher.calls).toHaveLength(1);
    expect(dispatcher.calls[0]).toMatchObject({
      idempotencyKey: `settlement:${durable.settlementRecordId}:leg:0`,
      amountKobo: 4_000,
      recipient: { partyId: "runner:1", account: "runner" },
      recipientSnapshot: { kind: "pool", poolId: "pool:lagos" },
    });
    expect(dispatches.rows.size).toBe(1);
    expect([...dispatches.rows.values()][0]).toMatchObject({ attempts: 1, status: "sent", amountKobo: 4_000 });
    expect(settlements.updates.at(-1)).toMatchObject({ status: "sent", providerRef: "provider:1" });
  });

  it("passes the gig participant snapshot without changing the Runner leg", async () => {
    const durable = authorization({
      runnerChannel: "gig",
      recipientKind: "participant",
      recipientId: "runner:1",
      recipient: snapshot("gig"),
      leg: "last-mile",
      providerLeg: { account: "runner", partyId: "runner:1", amountKobo: 4_000, memo: "Last-Mile optimized-trip Runner settlement" },
    });
    const dispatcher = new RecordingDispatcher();
    const app = createPaymentsApp(new InMemoryDispatchStore(), dispatcher, {
      settlements: new InMemorySettlementStore([]),
      fulfillmentSettlements: storeFor(durable),
    });
    await app.queue(batch(new FakeMessage("gig", expectedFulfillmentPaymentRequest(durable))));
    expect(dispatcher.calls[0]?.recipientSnapshot).toMatchObject({ kind: "participant", runnerKind: "gig" });
  });

  it("executes an accepted Second-Mile payable through the same canonical Dispatch authority", async () => {
    const durable = authorization({
      leg: "second-mile",
      providerLeg: { account: "runner", partyId: "runner:1", amountKobo: 4_000, memo: "Second-Mile Runner Trip same-day settlement" },
    });
    const dispatcher = new RecordingDispatcher();
    const app = createPaymentsApp(new InMemoryDispatchStore(), dispatcher, {
      settlements: new InMemorySettlementStore([]),
      fulfillmentSettlements: storeFor(durable),
    });
    const message = new FakeMessage("second-mile", expectedFulfillmentPaymentRequest(durable));

    await app.queue(batch(message));

    expect(message.acked).toBe(true);
    expect(message.retries).toHaveLength(0);
    expect(dispatcher.calls).toHaveLength(1);
    expect(dispatcher.calls[0]).toMatchObject({ amountKobo: 4_000, recipient: { partyId: "runner:1" } });
  });

  it("rejects unknown and tampered Settlements without a row or provider call", async () => {
    const durable = authorization();
    const dispatches = new InMemoryDispatchStore();
    const dispatcher = new RecordingDispatcher();
    const app = createPaymentsApp(dispatches, dispatcher, {
      settlements: new InMemorySettlementStore([]),
      fulfillmentSettlements: storeFor(durable),
    });
    const unknown = new FakeMessage("unknown", {
      ...expectedFulfillmentPaymentRequest(durable),
      settlementRecordId: "fulfillment-settlement:unknown",
    });
    const tampered = new FakeMessage("tampered", {
      ...expectedFulfillmentPaymentRequest(durable),
      legs: [{ ...durable.providerLeg, amountKobo: 4_001 }],
    });

    await app.queue(batch(unknown, tampered));

    expect(unknown.retries).toEqual([{ delaySeconds: 30 }]);
    expect(unknown.acked).toBe(false);
    expect(tampered.acked).toBe(true);
    expect(tampered.retries).toHaveLength(0);
    expect(dispatches.rows.size).toBe(0);
    expect(dispatcher.calls).toHaveLength(0);
  });

  it("records terminal provider failure for rollover and never releases a replacement buyer hold", async () => {
    const durable = authorization();
    const settlements = storeFor(durable);
    const holds = new InMemoryHoldStore();
    await holds.insertIfAbsent(sampleHold({ runId: durable.runId }));
    const app = createPaymentsApp(new InMemoryDispatchStore(), new RecordingDispatcher({
      status: "failed",
      failureReason: "recipient rejected",
      retryable: false,
    }), {
      settlements: new InMemorySettlementStore([]),
      fulfillmentSettlements: settlements,
      collections: { holds, refunds: new InMemoryRefundStore(), gateway: null },
    });
    const message = new FakeMessage("failed", expectedFulfillmentPaymentRequest(durable));
    await app.queue(batch(message));

    expect(message.acked).toBe(true);
    expect(settlements.updates.at(-1)).toMatchObject({ status: "failed", failureReason: "recipient rejected" });
    expect((await holds.byId(sampleHold().id))?.status).toBe("held");
  });

  it("replays a failed leg through the same dispatcher and canonical durable record", async () => {
    const durable = authorization();
    const settlements = storeFor(durable);
    const dispatches = new InMemoryDispatchStore();
    const failedApp = createPaymentsApp(dispatches, new RecordingDispatcher({ status: "failed", providerRef: "flw:2251126", failureReason: "temporary", retryable: false }), {
      settlements: new InMemorySettlementStore([]),
      fulfillmentSettlements: settlements,
    });
    await failedApp.queue(batch(new FakeMessage("failed", expectedFulfillmentPaymentRequest(durable))));
    const dispatcher = new RecordingDispatcher({ status: "sent", providerRef: "provider:replayed" });
    const replayApp = createPaymentsApp(dispatches, dispatcher, {
      settlements: new InMemorySettlementStore([]),
      fulfillmentSettlements: settlements,
    });

    const response = await replayApp.fetch(new Request("http://payments/dispatches/trip:1:dispatch:0/replay", { method: "POST" }));

    expect(response.status).toBe(200);
    expect(dispatcher.calls).toHaveLength(1);
    expect(dispatcher.calls[0]?.existingProviderRef).toBe("flw:2251126");
    expect([...dispatches.rows.values()][0]).toMatchObject({ attempts: 2, status: "sent", providerRef: "provider:replayed" });
    expect(settlements.updates.at(-1)).toMatchObject({ status: "sent", providerRef: "provider:replayed" });
  });

  it("redrives only the stored request and ignores client-supplied money fields", async () => {
    const durable = authorization();
    const sent: unknown[] = [];
    const app = createPaymentsApp(new InMemoryDispatchStore(), new StubDispatcher(), {
      fulfillmentSettlements: storeFor(durable),
      paymentQueue: { async send(body: unknown) {
        sent.push(body);
        return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };
      } },
    });
    const response = await app.fetch(new Request(`http://payments/settlements/${durable.settlementRecordId}/redrive`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ legs: [{ account: "runner", partyId: "attacker", amountKobo: 999_999 }] }),
    }));

    expect(response.status).toBe(202);
    expect(JSON.parse(String(sent[0]))).toEqual(expectedFulfillmentPaymentRequest(durable));
    expect(JSON.parse(String(sent[0])).legs[0].partyId).toBe("runner:1");
  });
});
