import { describe, expect, it } from "vitest";
import { createPaymentsApp } from "../src/index.js";
import { StubDispatcher } from "../src/dispatcher.js";
import type { ChargeGateway, ChargeRefundResult, ChargeVerification } from "../src/gateway.js";
import {
  FakeMessage,
  InMemoryDispatchStore,
  InMemoryHoldStore,
  InMemoryRefundStore,
  InMemorySettlementStore,
  sampleHold,
  sampleRefundRequest,
  sampleSettlementAuthorization,
} from "./helpers.js";

class RefundGateway implements ChargeGateway {
  readonly calls: Array<{ providerTxId: string; amountKobo: number | null }> = [];
  async verifyCharge(): Promise<ChargeVerification | null> { throw new Error("not used"); }
  async refundCharge(providerTxId: string, amountKobo: number | null): Promise<ChargeRefundResult> {
    this.calls.push({ providerTxId, amountKobo });
    return { status: "processing", providerRef: `refund:${this.calls.length}` };
  }
  supportsRefund(): boolean { return true; }
  async reconcileRefund() { return { status: "not-found" } as const; }
  async listBanks() { return []; }
  async resolveAccount() { return null; }
}

function workerWith(holds: InMemoryHoldStore, refunds: InMemoryRefundStore, gateway: RefundGateway) {
  const settlement = sampleSettlementAuthorization({
    outcome: {
      sellers: [],
      runnerKobo: 0,
      platformKobo: 0,
      buyerRefundKobo: 100_000,
      platformLossKobo: 0,
      excessHoldRefundKobo: 100_000,
    },
  });
  return createPaymentsApp(new InMemoryDispatchStore(), new StubDispatcher(), {
    collections: { holds, refunds, gateway },
    settlements: new InMemorySettlementStore([settlement]),
  });
}

async function consume(app: ReturnType<typeof workerWith>) {
  const message = new FakeMessage("refund-message", JSON.stringify(sampleRefundRequest()));
  await app.queue({ messages: [message] } as unknown as MessageBatch<unknown>);
  return message;
}

describe("refund rail actual-hold limits", () => {
  it("allocates excess-hold refunds only across remaining uncommitted buyer funds", async () => {
    const holds = new InMemoryHoldStore();
    await holds.insertIfAbsent(sampleHold({ amountKobo: 100_000 }));
    await holds.insertIfAbsent(sampleHold({ id: "hold:topup", txRef: "topup", providerTxId: "provider-topup", amountKobo: 100_000 }));
    const refunds = new InMemoryRefundStore();
    await refunds.insertPending({
      id: "refund:other-settlement",
      holdId: sampleHold().id,
      settlementRecordId: "other-settlement",
      amountKobo: 60_000,
      status: "processing",
      providerRef: "existing-provider-refund",
      failureReason: null,
      attempts: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
      resolution: null,
    });
    const gateway = new RefundGateway();

    const message = await consume(workerWith(holds, refunds, gateway));

    expect(message.acked).toBe(true);
    expect(gateway.calls).toEqual([
      { providerTxId: sampleHold().providerTxId, amountKobo: 40_000 },
      { providerTxId: "provider-topup", amountKobo: 60_000 },
    ]);
    expect((await holds.byId(sampleHold().id))?.status).toBe("refunded");
    expect((await holds.byId("hold:topup"))?.status).toBe("partially-refunded");
    expect(await refunds.committedForHold(sampleHold().id)).toBe(100_000);
  });

  it("refunds the full actual no-work hold once across queue redelivery", async () => {
    const holds = new InMemoryHoldStore();
    await holds.insertIfAbsent(sampleHold({ amountKobo: 100_000 }));
    const refunds = new InMemoryRefundStore();
    const gateway = new RefundGateway();
    const worker = workerWith(holds, refunds, gateway);

    const first = await consume(worker);
    const replay = await consume(worker);

    expect(first.acked).toBe(true);
    expect(replay.acked).toBe(true);
    expect(gateway.calls).toEqual([{ providerTxId: sampleHold().providerTxId, amountKobo: null }]);
    expect(refunds.rows.size).toBe(1);
    expect((await holds.byId(sampleHold().id))?.status).toBe("refunded");
  });

  it("fails before any provider call when the canonical refund exceeds remaining actual holds", async () => {
    const holds = new InMemoryHoldStore();
    await holds.insertIfAbsent(sampleHold({ amountKobo: 100_000 }));
    const refunds = new InMemoryRefundStore();
    await refunds.insertPending({
      id: "refund:other-settlement",
      holdId: sampleHold().id,
      settlementRecordId: "other-settlement",
      amountKobo: 60_000,
      status: "completed",
      providerRef: "existing-provider-refund",
      failureReason: null,
      attempts: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
      resolution: null,
    });
    const gateway = new RefundGateway();

    const message = await consume(workerWith(holds, refunds, gateway));

    expect(message.acked).toBe(false);
    expect(message.retries).toHaveLength(1);
    expect(gateway.calls).toEqual([]);
    expect((await refunds.bySettlementRecordId(sampleRefundRequest().settlementRecordId))?.failureReason).toContain("refund-exceeds-hold");
    expect((await holds.byId(sampleHold().id))?.status).toBe("held");
  });
});
