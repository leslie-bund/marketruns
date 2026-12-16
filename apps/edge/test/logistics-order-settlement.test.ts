import { describe, expect, it } from "vitest";
import {
  FINAL_ORDER_DISPUTE_WINDOW_MS,
  buildFinalOrderSettlement,
  finalOrderPaymentRequests,
  finalOrderSettlementLedger,
  openFinalOrderDispute,
  resolveFinalOrderDispute,
  runFinalOrderSettlementScheduler,
  type FinalOrderCartFact,
  type FinalOrderDisputeResolution,
  type FinalOrderOutboxMessage,
  type FinalOrderSettlementRecord,
  type FinalOrderStore,
} from "../src/logistics/order-settlement.js";
import type { StoredCheckoutQuote } from "../src/logistics/checkout-repository.js";

const T0 = Date.parse("2026-12-14T10:00:00Z");

function quote(cartId: string, overrides: Partial<StoredCheckoutQuote> = {}): StoredCheckoutQuote {
  return {
    quoteId: `quote:${cartId}`,
    cartId,
    buyerId: "buyer:1",
    marketId: "market:one",
    deliveryGroupId: "group:1",
    planId: `plan:${cartId}`,
    serviceDay: "2026-12-14",
    destination: { mode: "collection", collectionPointId: "point:1", address: "Point" },
    goodsKobo: 10_000,
    deliveryKobo: 2_000,
    totalKobo: 12_000,
    createdAt: T0 - 60_000,
    expiresAt: T0 + 60_000,
    status: "finalized",
    paymentRefs: [`hold:${cartId}`],
    snapshot: { products: [] } as unknown as StoredCheckoutQuote["snapshot"],
    ...overrides,
  };
}

interface TestEvent {
  id: string;
  cartId: string;
  action: "pickup" | "sortation-receipt" | "consolidation-receipt" | "delivery" | "collection";
  confirmationState: "confirmed" | "pending";
  occurredAt: number;
  tripId?: string;
}

interface TestDispute {
  id: string;
  cartId: string;
  status: "open" | "resolved";
  resolution?: FinalOrderDisputeResolution;
  resolvedBy?: string;
  resolvedAt?: number;
  resolutionEvidenceRefs?: string[];
}

class FakeFinalOrderStore implements FinalOrderStore {
  readonly events: TestEvent[] = [];
  readonly quotes = new Map<string, StoredCheckoutQuote>();
  readonly handoffs = new Map<string, FinalOrderCartFact["handoff"]>();
  readonly settlements = new Map<string, FinalOrderSettlementRecord>();
  readonly disputes = new Map<string, TestDispute>();
  readonly outbox = new Map<string, FinalOrderOutboxMessage & { status: "pending" | "published" }>();
  failCommit = false;

  addCart(value: StoredCheckoutQuote) {
    this.quotes.set(value.cartId, value);
  }

  async syncFinalHandoffs() {
    let started = 0;
    const finalEvents = this.events.filter((event) =>
      event.confirmationState === "confirmed" && (event.action === "delivery" || event.action === "collection"),
    ).sort((left, right) => left.occurredAt - right.occurredAt);
    for (const event of finalEvents) {
      if (this.handoffs.has(event.cartId)) continue;
      const cart = this.quotes.get(event.cartId)!;
      this.handoffs.set(event.cartId, {
        cartId: event.cartId,
        deliveryGroupId: cart.deliveryGroupId,
        marketId: cart.marketId,
        buyerId: cart.buyerId,
        custodyEventId: event.id,
        tripId: event.tripId ?? null,
        action: event.action as "delivery" | "collection",
        occurredAt: event.occurredAt,
        disputeAt: event.occurredAt + FINAL_ORDER_DISPUTE_WINDOW_MS,
        evidenceSnapshot: { eventId: event.id, photoRefs: [`r2://custody/${event.id}`] },
      });
      started += 1;
    }
    return started;
  }

  async dueFinalOrderFacts(now: Date): Promise<FinalOrderCartFact[]> {
    const facts: FinalOrderCartFact[] = [];
    for (const [cartId, handoff] of this.handoffs) {
      if (handoff.disputeAt > now.getTime() || this.settlements.has(cartId)) continue;
      if ([...this.disputes.values()].some((dispute) => dispute.cartId === cartId && dispute.status === "open")) continue;
      const cart = this.quotes.get(cartId)!;
      const dispute = [...this.disputes.values()].find((candidate) => candidate.cartId === cartId && candidate.status === "resolved");
      const events = this.events.filter((event) => event.cartId === cartId);
      facts.push({
        handoff,
        quote: cart,
        sellers: [
          { sellerId: "seller:a", amountKobo: 6_000, stopCompleted: true },
          { sellerId: "seller:b", amountKobo: 4_000, stopCompleted: true },
        ],
        buyerHoldKobo: cart.totalKobo,
        evidenceSnapshot: {
          custodyEvents: events,
          trips: [{ id: `trip:${cartId}`, leg: "last-mile", status: "completed" }],
          completedWorkEvents: events.filter((event) => event.confirmationState === "confirmed" && event.action !== "delivery" && event.action !== "collection").length,
        },
        ...(dispute?.resolution ? {
          dispute: {
            id: dispute.id,
            resolution: dispute.resolution,
            resolvedBy: dispute.resolvedBy!,
            resolvedAt: dispute.resolvedAt!,
            resolutionEvidenceRefs: dispute.resolutionEvidenceRefs!,
          },
        } : {}),
      });
    }
    return facts;
  }

  async commitOrderSettlement(record: FinalOrderSettlementRecord) {
    if (this.failCommit) throw new Error("commit failed");
    if (this.settlements.has(record.cartId)) return { idempotent: true };
    this.settlements.set(record.cartId, structuredClone(record));
    const requests = finalOrderPaymentRequests(record);
    if (requests.dispatch.legs.length > 0) {
      const id = `outbox:dispatch:${record.cartId}`;
      this.outbox.set(id, { id, dedupeKey: id, payload: requests.dispatch, status: "pending" });
    }
    if (requests.refund) {
      const id = `outbox:refund:${record.cartId}`;
      this.outbox.set(id, { id, dedupeKey: id, payload: requests.refund, status: "pending" });
    }
    return { idempotent: false };
  }

  async pendingOrderPaymentOutbox() {
    return [...this.outbox.values()].filter((message) => message.status === "pending");
  }

  async markOrderOutboxPublished(id: string) {
    const message = this.outbox.get(id);
    if (message) message.status = "published";
  }

  async markOrderOutboxFailed() {}

  async openDispute(input: Parameters<FinalOrderStore["openDispute"]>[0]) {
    this.disputes.set(input.id, { id: input.id, cartId: input.cartId, status: "open" });
  }

  async resolveDispute(input: Parameters<FinalOrderStore["resolveDispute"]>[0]) {
    const dispute = this.disputes.get(input.disputeId)!;
    dispute.status = "resolved";
    dispute.resolution = input.resolution;
    dispute.resolvedBy = input.resolvedBy;
    dispute.resolvedAt = input.resolvedAt;
    dispute.resolutionEvidenceRefs = input.resolutionEvidenceRefs;
  }
}

function queue(sent: unknown[], fail = false): Pick<Queue, "send"> {
  return {
    async send(body: unknown) {
      if (fail) throw new Error("queue unavailable");
      sent.push(body);
      return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };
    },
  };
}

function delivered(store: FakeFinalOrderStore, cartId = "cart:1", occurredAt = T0) {
  store.events.push(
    { id: `sortation:${cartId}`, cartId, action: "sortation-receipt", confirmationState: "confirmed", occurredAt: occurredAt - 60_000 },
    { id: `final:${cartId}`, cartId, action: "delivery", confirmationState: "confirmed", occurredAt, tripId: `trip:${cartId}` },
  );
}

describe("final-order handoff clocks and scheduler", () => {
  it("starts only from confirmed final custody and never settles during the 30-minute window", async () => {
    const store = new FakeFinalOrderStore();
    store.addCart(quote("cart:1"));
    delivered(store);
    store.events.push({ id: "offline-final", cartId: "cart:1", action: "delivery", confirmationState: "pending", occurredAt: T0 - 120_000 });
    const sent: unknown[] = [];

    const early = await runFinalOrderSettlementScheduler(store, queue(sent), new Date(T0 + FINAL_ORDER_DISPUTE_WINDOW_MS - 1));

    expect(early).toMatchObject({ clocksStarted: 1, settlementsCommitted: 0, outboxAttempted: 0 });
    expect(store.handoffs.get("cart:1")).toMatchObject({ occurredAt: T0, disputeAt: T0 + FINAL_ORDER_DISPUTE_WINDOW_MS });
    expect(store.handoffs.get("cart:1")?.custodyEventId).toBe("final:cart:1");
    expect(store.settlements.size).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("holds an open dispute, then persists its evidence-backed resolution before enqueue", async () => {
    const store = new FakeFinalOrderStore();
    store.addCart(quote("cart:1"));
    delivered(store);
    const due = new Date(T0 + FINAL_ORDER_DISPUTE_WINDOW_MS);
    await runFinalOrderSettlementScheduler(store, queue([]), new Date(T0));
    await openFinalOrderDispute(store, { id: "dispute:1", cartId: "cart:1", openedBy: "buyer:1", reason: "Goods issue", evidenceRefs: ["r2://dispute/1"], openedAt: T0 + 60_000 });
    await runFinalOrderSettlementScheduler(store, queue([]), due);
    expect(store.settlements.size).toBe(0);

    await resolveFinalOrderDispute(store, {
      disputeId: "dispute:1",
      resolution: { mode: "completed", reason: "Evidence confirms completed order" },
      resolvedBy: "ops:1",
      resolvedAt: T0 + FINAL_ORDER_DISPUTE_WINDOW_MS + 1,
      resolutionEvidenceRefs: ["r2://dispute/resolution"],
    });
    const sent: unknown[] = [];
    await runFinalOrderSettlementScheduler(store, queue(sent), new Date(T0 + FINAL_ORDER_DISPUTE_WINDOW_MS + 2));
    expect(store.settlements.get("cart:1")?.disputeResolutionSnapshot).toMatchObject({ id: "dispute:1", resolution: { mode: "completed" } });
    expect(sent).toHaveLength(1);
  });

  it("keeps separate per-Cart clocks in one multi-market Delivery Group", async () => {
    const store = new FakeFinalOrderStore();
    store.addCart(quote("cart:one", { deliveryGroupId: "group:multi", marketId: "market:one" }));
    store.addCart(quote("cart:two", { deliveryGroupId: "group:multi", marketId: "market:two" }));
    delivered(store, "cart:one", T0);
    store.events.push({ id: "final:cart:two", cartId: "cart:two", action: "collection", confirmationState: "confirmed", occurredAt: T0 + 5 * 60_000 });
    const sent: unknown[] = [];

    await runFinalOrderSettlementScheduler(store, queue(sent), new Date(T0 + FINAL_ORDER_DISPUTE_WINDOW_MS));
    expect([...store.settlements.keys()]).toEqual(["cart:one"]);
    expect(store.handoffs.get("cart:two")?.disputeAt).toBe(T0 + 5 * 60_000 + FINAL_ORDER_DISPUTE_WINDOW_MS);

    await runFinalOrderSettlementScheduler(store, queue(sent), new Date(T0 + 5 * 60_000 + FINAL_ORDER_DISPUTE_WINDOW_MS));
    expect([...store.settlements.keys()].sort()).toEqual(["cart:one", "cart:two"]);
    expect(store.settlements.get("cart:two")?.marketId).toBe("market:two");
  });

  it("does not enqueue when the durable Settlement commit fails and retries a committed outbox idempotently", async () => {
    const failedCommit = new FakeFinalOrderStore();
    failedCommit.addCart(quote("cart:1"));
    delivered(failedCommit);
    failedCommit.failCommit = true;
    const sent: unknown[] = [];
    await expect(runFinalOrderSettlementScheduler(failedCommit, queue(sent), new Date(T0 + FINAL_ORDER_DISPUTE_WINDOW_MS))).rejects.toThrow("commit failed");
    expect(sent).toHaveLength(0);

    const store = new FakeFinalOrderStore();
    store.addCart(quote("cart:1"));
    delivered(store);
    const failedPublish = await runFinalOrderSettlementScheduler(store, queue(sent, true), new Date(T0 + FINAL_ORDER_DISPUTE_WINDOW_MS));
    expect(failedPublish).toMatchObject({ settlementsCommitted: 1, failed: 1, published: 0 });
    expect([...store.outbox.values()][0]?.status).toBe("pending");
    const retry = await runFinalOrderSettlementScheduler(store, queue(sent), new Date(T0 + FINAL_ORDER_DISPUTE_WINDOW_MS + 31_000));
    expect(retry).toMatchObject({ settlementsCommitted: 0, failed: 0, published: 1 });
    expect(sent).toHaveLength(1);
  });
});

describe("canonical final-order money decision", () => {
  function fact(): FinalOrderCartFact {
    return {
      handoff: {
        cartId: "cart:1", deliveryGroupId: "group:1", marketId: "market:one", buyerId: "buyer:1",
        custodyEventId: "event:final", tripId: "trip:last", action: "delivery", occurredAt: T0,
        disputeAt: T0 + FINAL_ORDER_DISPUTE_WINDOW_MS, evidenceSnapshot: { photoRefs: ["r2://final"] },
      },
      quote: quote("cart:1"),
      sellers: [
        { sellerId: "seller:a", amountKobo: 6_000, stopCompleted: true },
        { sellerId: "seller:b", amountKobo: 4_000, stopCompleted: true },
      ],
      buyerHoldKobo: 12_000,
      evidenceSnapshot: { custodyEvents: [], trips: [{ id: "trip:last" }], completedWorkEvents: 3 },
    };
  }

  it("preserves seller amounts, goods commission, and all buyer-paid delivery revenue with zero Runner leg", () => {
    const record = buildFinalOrderSettlement(fact());
    expect(record.inputs).toMatchObject({
      mode: "completed",
      deliveryPriceKobo: 2_000,
      deliveryMarginKobo: 2_000,
      buyerHoldKobo: 12_000,
      goodsCommissionBps: 1_000,
    });
    expect(record.outcome).toMatchObject({ runnerKobo: 0, platformKobo: 3_000, buyerRefundKobo: 0 });
    expect(record.outcome.sellers).toEqual([
      { sellerId: "seller:a", amountKobo: 5_400 },
      { sellerId: "seller:b", amountKobo: 3_600 },
    ]);
    expect(record.providerLegs).toEqual([
      { account: "seller", partyId: "seller:a", amountKobo: 5_400, memo: "Seller settlement" },
      { account: "seller", partyId: "seller:b", amountKobo: 3_600, memo: "Seller settlement" },
      { account: "platform", partyId: "platform", amountKobo: 3_000, memo: "Platform settlement" },
    ]);
    expect(record.providerLegs.some((leg) => leg.account === "runner")).toBe(false);
    expect(record.providerLegs.some((leg) => /sortation|second-mile|consolidation/i.test(leg.memo))).toBe(false);
    const ledger = finalOrderSettlementLedger(record);
    expect(ledger.reduce((sum, entry) => sum + entry.debitKobo, 0)).toBe(12_000);
    expect(ledger.reduce((sum, entry) => sum + entry.creditKobo, 0)).toBe(12_000);
  });

  it("rejects an automatic full disputed refund but allows an evidence-backed statutory remedy", () => {
    const disputed = fact();
    disputed.dispute = {
      id: "dispute:1",
      resolution: { mode: "disputed", ambiguous: false, completedSellerIds: [], reason: "No completed sellers" },
      resolvedBy: "ops:1",
      resolvedAt: T0 + 1,
      resolutionEvidenceRefs: ["r2://resolution"],
    };
    expect(() => buildFinalOrderSettlement(disputed)).toThrow("cannot automatically refund the full buyer hold");

    const statutory = fact();
    statutory.dispute = {
      id: "dispute:2",
      resolution: { mode: "expired", statutoryRemedy: true, reason: "Statutory remedy awarded" },
      resolvedBy: "ops:1",
      resolvedAt: T0 + 1,
      resolutionEvidenceRefs: ["r2://statutory"],
    };
    const record = buildFinalOrderSettlement(statutory);
    expect(record.outcome).toMatchObject({ runnerKobo: 0, platformKobo: 0, buyerRefundKobo: 12_000 });
    expect(record.providerLegs).toEqual([]);
    expect(record.refundRequest).toMatchObject({ amountKobo: 12_000, buyerId: "buyer:1" });
  });
});
