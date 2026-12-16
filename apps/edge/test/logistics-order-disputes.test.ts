import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/config/env.js";
import type { OpsRole } from "../src/ops-console/auth.js";
import {
  fulfillmentOrderDisputeRoutes,
  opsFinalOrderRoutes,
  type OrderDisputeCartRecord,
  type OrderDisputeDirectory,
  type OrderDisputeListQuery,
  type OrderDisputeRecord,
} from "../src/logistics/order-disputes.js";
import {
  FINAL_ORDER_DISPUTE_WINDOW_MS,
  buildFinalOrderSettlement,
  finalOrderPaymentRequests,
  runFinalOrderSettlementScheduler,
  type FinalOrderCartFact,
  type FinalOrderSettlementRecord,
  type FinalOrderStore,
} from "../src/logistics/order-settlement.js";
import type { StoredCheckoutQuote } from "../src/logistics/checkout-repository.js";

const T0 = Date.parse("2026-12-14T10:00:00Z");
const env = { ALLOW_HEADER_AUTH: "true", DATABASE_URL: "" } as Env;

interface MemoryDispute extends OrderDisputeRecord {}
interface TestEvent { id: string; cartId: string; action: string; confirmed: boolean; occurredAt: number }

function quote(cart: OrderDisputeCartRecord): StoredCheckoutQuote {
  return {
    quoteId: `quote:${cart.cartId}`, cartId: cart.cartId, buyerId: cart.buyerId, marketId: cart.marketId,
    deliveryGroupId: cart.deliveryGroupId, planId: `plan:${cart.cartId}`, serviceDay: "2026-12-14",
    destination: { mode: "collection", collectionPointId: "point:1", address: "Point" }, goodsKobo: 10_000,
    deliveryKobo: 2_000, totalKobo: 12_000, createdAt: T0 - 60_000, expiresAt: T0 + 60_000,
    status: "finalized", paymentRefs: [], snapshot: { products: [] } as unknown as StoredCheckoutQuote["snapshot"],
  };
}

class MemoryStore implements FinalOrderStore, OrderDisputeDirectory {
  readonly carts = new Map<string, OrderDisputeCartRecord>();
  readonly quotes = new Map<string, StoredCheckoutQuote>();
  readonly events: TestEvent[] = [];
  readonly handoffs = new Map<string, FinalOrderCartFact["handoff"]>();
  readonly disputes = new Map<string, MemoryDispute>();
  readonly settlements = new Map<string, FinalOrderSettlementRecord>();
  readonly outbox: unknown[] = [];

  addCart(cartId: string, groupId = "group:1", marketId = "market:one", buyerId = "buyer:one") {
    const cart = { cartId, deliveryGroupId: groupId, marketId, buyerId, settlementId: null };
    this.carts.set(cartId, cart);
    this.quotes.set(cartId, quote(cart));
  }

  async syncFinalHandoffs() {
    let count = 0;
    const events = this.events.filter((event) => event.confirmed && (event.action === "delivery" || event.action === "collection")).sort((a, b) => a.occurredAt - b.occurredAt);
    for (const event of events) {
      if (this.handoffs.has(event.cartId)) continue;
      const cart = this.carts.get(event.cartId)!;
      this.handoffs.set(event.cartId, {
        cartId: event.cartId, deliveryGroupId: cart.deliveryGroupId, marketId: cart.marketId, buyerId: cart.buyerId,
        custodyEventId: event.id, tripId: `trip:${event.cartId}`, action: event.action as "delivery" | "collection",
        occurredAt: event.occurredAt, disputeAt: event.occurredAt + FINAL_ORDER_DISPUTE_WINDOW_MS,
        evidenceSnapshot: { eventId: event.id, photoRefs: [`r2://custody/${event.id}`] },
      });
      count += 1;
    }
    return count;
  }

  async dueFinalOrderFacts(now: Date): Promise<FinalOrderCartFact[]> {
    const facts: FinalOrderCartFact[] = [];
    for (const [cartId, handoff] of this.handoffs) {
      if (handoff.disputeAt > now.getTime() || this.settlements.has(cartId) || await this.openForCart(cartId)) continue;
      const cart = this.carts.get(cartId)!;
      const dispute = [...this.disputes.values()].find((candidate) => candidate.cartId === cartId && candidate.status === "resolved");
      const events = this.events.filter((event) => event.cartId === cartId);
      facts.push({
        handoff, quote: this.quotes.get(cartId)!,
        sellers: [{ sellerId: "seller:one", amountKobo: 10_000, stopCompleted: true }], buyerHoldKobo: 12_000,
        evidenceSnapshot: {
          custodyEvents: events, trips: [{ id: `trip:${cartId}`, leg: "last-mile", status: "completed" }],
          completedWorkEvents: events.filter((event) => event.confirmed && ["pickup", "sortation-receipt", "consolidation-receipt"].includes(event.action)).length,
        },
        ...(dispute?.resolution ? {
          dispute: {
            id: dispute.id, resolution: dispute.resolution, resolvedBy: dispute.resolvedBy!, resolvedAt: dispute.resolvedAt!,
            resolutionEvidenceRefs: dispute.resolutionEvidenceRefs!,
          },
        } : {}),
      });
    }
    return facts;
  }

  async commitOrderSettlement(record: FinalOrderSettlementRecord) {
    if (this.settlements.has(record.cartId)) return { idempotent: true };
    this.settlements.set(record.cartId, structuredClone(record));
    this.carts.get(record.cartId)!.settlementId = record.id;
    const requests = finalOrderPaymentRequests(record);
    if (requests.dispatch.legs.length) this.outbox.push(requests.dispatch);
    if (requests.refund) this.outbox.push(requests.refund);
    return { idempotent: false };
  }

  async pendingOrderPaymentOutbox() { return []; }
  async markOrderOutboxPublished() {}
  async markOrderOutboxFailed() {}

  async openDispute(input: Parameters<FinalOrderStore["openDispute"]>[0]) {
    const cart = this.carts.get(input.cartId)!;
    this.disputes.set(input.id, {
      id: input.id, cartId: input.cartId, deliveryGroupId: cart.deliveryGroupId, marketId: cart.marketId,
      buyerId: cart.buyerId, openedBy: input.openedBy, reason: input.reason, evidenceRefs: input.evidenceRefs,
      status: "open", openedAt: input.openedAt, resolution: null, resolvedBy: null, resolvedAt: null,
      resolutionEvidenceRefs: null, settlementId: cart.settlementId,
    });
  }

  async resolveDispute(input: Parameters<FinalOrderStore["resolveDispute"]>[0]) {
    const dispute = this.disputes.get(input.disputeId)!;
    dispute.status = "resolved";
    dispute.resolution = input.resolution;
    dispute.resolvedBy = input.resolvedBy;
    dispute.resolvedAt = input.resolvedAt;
    dispute.resolutionEvidenceRefs = input.resolutionEvidenceRefs;
  }

  async cart(cartId: string) { return this.carts.get(cartId) ?? null; }
  private view(dispute: MemoryDispute): MemoryDispute {
    return { ...dispute, settlementId: this.carts.get(dispute.cartId)?.settlementId ?? null };
  }
  async disputeById(id: string) { const dispute = this.disputes.get(id); return dispute ? this.view(dispute) : null; }
  async openForCart(cartId: string) {
    const dispute = [...this.disputes.values()].find((candidate) => candidate.cartId === cartId && candidate.status === "open");
    return dispute ? this.view(dispute) : null;
  }
  async latestResolvedForCart(cartId: string) {
    const dispute = [...this.disputes.values()].filter((candidate) => candidate.cartId === cartId && candidate.status === "resolved").sort((a, b) => b.resolvedAt! - a.resolvedAt!)[0];
    return dispute ? this.view(dispute) : null;
  }
  async listDisputes(query: OrderDisputeListQuery) {
    const items = [...this.disputes.values()].filter((dispute) =>
      (!query.cartId || dispute.cartId === query.cartId) && (!query.marketId || dispute.marketId === query.marketId) &&
      (!query.groupId || dispute.deliveryGroupId === query.groupId) && (!query.status || dispute.status === query.status),
    ).map((dispute) => this.view(dispute));
    return { items, total: items.length, limit: query.limit, offset: query.offset };
  }
  async listSettlements(query: OrderDisputeListQuery) {
    const items = [...this.settlements.values()].filter((record) =>
      (!query.cartId || record.cartId === query.cartId) && (!query.marketId || record.marketId === query.marketId) &&
      (!query.groupId || record.deliveryGroupId === query.groupId),
    ).map((record) => ({ ...record }) as unknown as Record<string, unknown>);
    return { items, total: items.length, limit: query.limit, offset: query.offset };
  }
}

function appFor(store: MemoryStore, role: OpsRole = "admin") {
  const app = new Hono<{ Bindings: Env }>();
  app.use("/ops/*", async (c, next) => {
    c.set("opsIdentity", { id: `ops:${role}`, email: "ops@example.test", name: "Ops", role, mustChangePassword: false });
    await next();
  });
  app.route("/fulfillment", fulfillmentOrderDisputeRoutes({ store, directory: store, now: () => T0 + 60_000 }));
  app.route("/ops/api/logistics", opsFinalOrderRoutes({ store, directory: store, now: () => T0 + 120_000 }));
  return app;
}

function request(path: string, body?: unknown, buyer = "buyer:one", role = "buyer") {
  return new Request(`http://edge${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-participant-id": buyer, "x-participant-role": role },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function disputeBody(id = "dispute:1") {
  return { disputeId: id, reason: "Buyer reports an issue", evidenceRefs: ["r2://disputes/fresh-evidence"] };
}

function resolutionBody(mode = "completed") {
  return { resolution: { mode }, reason: "Reviewed against evidence", evidenceRefs: ["r2://disputes/reviewed"] };
}

function queue() {
  return { async send() { return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } }; } };
}

describe("mountable final-order dispute routes", () => {
  it("derives Buyer identity, verifies Cart/group ownership, validates input, and replays dispute ids", async () => {
    const store = new MemoryStore();
    store.addCart("cart:1");
    const app = appFor(store);
    const path = "/fulfillment/delivery-groups/group:1/carts/cart:1/dispute";

    expect((await app.fetch(request(path, disputeBody()), env)).status).toBe(201);
    const replay = await app.fetch(request(path, disputeBody()), env);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ disputeId: "dispute:1", idempotent: true, marketId: "market:one" });
    expect((await app.fetch(request(path, disputeBody("dispute:other"), "buyer:two"), env)).status).toBe(403);
    expect((await app.fetch(request("/fulfillment/delivery-groups/group:other/carts/cart:1/dispute", disputeBody("dispute:other")), env)).status).toBe(404);
    expect((await app.fetch(request(path, disputeBody("dispute:other"), "runner:one", "runner"), env)).status).toBe(403);
    expect((await app.fetch(request(path, { reason: "", evidenceRefs: [] }), env)).status).toBe(400);
    expect(store.disputes.size).toBe(1);
  });

  it("does not create a clock from intermediate custody and an open route dispute blocks the scheduler", async () => {
    const store = new MemoryStore();
    store.addCart("cart:1");
    store.events.push({ id: "sortation:1", cartId: "cart:1", action: "sortation-receipt", confirmed: true, occurredAt: T0 });
    const app = appFor(store);
    await app.fetch(request("/fulfillment/delivery-groups/group:1/carts/cart:1/dispute", disputeBody()), env);
    await runFinalOrderSettlementScheduler(store, queue(), new Date(T0 + 60 * 60_000));
    expect(store.handoffs.size).toBe(0);
    expect(store.settlements.size).toBe(0);

    store.events.push({ id: "final:1", cartId: "cart:1", action: "delivery", confirmed: true, occurredAt: T0 + 60_000 });
    await runFinalOrderSettlementScheduler(store, queue(), new Date(T0 + 60_000 + FINAL_ORDER_DISPUTE_WINDOW_MS));
    expect(store.handoffs.size).toBe(1);
    expect(store.settlements.size).toBe(0);
  });

  it("allows only admin resolution, validates against amount editing, and exposes Ops reads", async () => {
    const store = new MemoryStore();
    store.addCart("cart:1");
    store.events.push({ id: "final:1", cartId: "cart:1", action: "collection", confirmed: true, occurredAt: T0 });
    const admin = appFor(store);
    await admin.fetch(request("/fulfillment/delivery-groups/group:1/carts/cart:1/dispute", disputeBody()), env);
    const path = "/ops/api/logistics/final-order-disputes/cart:1/resolution";
    expect((await appFor(store, "viewer").fetch(request(path, resolutionBody()), env)).status).toBe(403);
    expect((await admin.fetch(request(path, { ...resolutionBody(), amountKobo: 999 }), env)).status).toBe(400);
    const resolved = await admin.fetch(request(path, resolutionBody()), env);
    expect(resolved.status).toBe(200);
    expect(await resolved.json()).toMatchObject({ disputeId: "dispute:1", status: "resolved", settlementUnchanged: false });
    expect((await admin.fetch(request(path, resolutionBody()), env)).status).toBe(200);

    await runFinalOrderSettlementScheduler(store, queue(), new Date(T0 + FINAL_ORDER_DISPUTE_WINDOW_MS + 1));
    expect(store.settlements.size).toBe(1);
    const disputes = await admin.fetch(request("/ops/api/logistics/final-order-disputes?cartId=cart%3A1"), env);
    expect(disputes.status).toBe(200);
    expect(await disputes.json()).toMatchObject({ total: 1, items: [{ cartId: "cart:1", status: "resolved" }] });
    const settlements = await admin.fetch(request("/ops/api/logistics/final-order-settlements?marketId=market%3Aone"), env);
    expect(settlements.status).toBe(200);
    expect(await settlements.json()).toMatchObject({ total: 1, items: [{ cartId: "cart:1", outcome: { runnerKobo: 0 } }] });
  });

  it("keeps disputes and resolutions Cart-specific across Markets in one Delivery Group", async () => {
    const store = new MemoryStore();
    store.addCart("cart:one", "group:multi", "market:one");
    store.addCart("cart:two", "group:multi", "market:two");
    for (const cartId of ["cart:one", "cart:two"]) store.events.push({ id: `final:${cartId}`, cartId, action: "delivery", confirmed: true, occurredAt: T0 });
    const app = appFor(store);
    await app.fetch(request("/fulfillment/delivery-groups/group:multi/carts/cart:one/dispute", disputeBody("dispute:one")), env);
    await app.fetch(request("/fulfillment/delivery-groups/group:multi/carts/cart:two/dispute", disputeBody("dispute:two")), env);
    const listed = await app.fetch(request("/ops/api/logistics/final-order-disputes?groupId=group%3Amulti"), env);
    expect(((await listed.json()) as { items: Array<{ marketId: string }> }).items.map((item) => item.marketId).sort()).toEqual(["market:one", "market:two"]);

    await app.fetch(request("/ops/api/logistics/final-order-disputes/cart:one/resolution", resolutionBody()), env);
    await runFinalOrderSettlementScheduler(store, queue(), new Date(T0 + FINAL_ORDER_DISPUTE_WINDOW_MS + 1));
    expect([...store.settlements.keys()]).toEqual(["cart:one"]);
    expect((await store.openForCart("cart:two"))?.status).toBe("open");
  });

  it("records later statutory complaints without rewriting a committed Settlement", async () => {
    const store = new MemoryStore();
    store.addCart("cart:1");
    store.events.push({ id: "final:1", cartId: "cart:1", action: "delivery", confirmed: true, occurredAt: T0 });
    await runFinalOrderSettlementScheduler(store, queue(), new Date(T0 + FINAL_ORDER_DISPUTE_WINDOW_MS + 1));
    const before = JSON.stringify(store.settlements.get("cart:1"));
    const app = appFor(store);
    const opened = await app.fetch(request("/fulfillment/delivery-groups/group:1/carts/cart:1/dispute", {
      disputeId: "dispute:statutory", reason: "Later statutory complaint", evidenceRefs: ["r2://disputes/statutory"],
    }), env);
    expect(opened.status).toBe(201);
    expect(await opened.json()).toMatchObject({ postSettlement: true, settlementUnchanged: true });

    const statutory = {
      resolution: { mode: "expired", statutoryRemedy: true }, reason: "Statutory review recorded",
      evidenceRefs: ["r2://disputes/statutory-resolution"],
    };
    expect((await app.fetch(request("/ops/api/logistics/final-order-disputes/cart:1/resolution", statutory), env)).status).toBe(200);
    await runFinalOrderSettlementScheduler(store, queue(), new Date(T0 + FINAL_ORDER_DISPUTE_WINDOW_MS + 60_000));
    expect(JSON.stringify(store.settlements.get("cart:1"))).toBe(before);
    expect(store.settlements.size).toBe(1);
  });

  it("returns a real-database 503 rather than fake success when dependencies are not configured", async () => {
    const app = new Hono<{ Bindings: Env }>();
    app.use("/ops/*", async (c, next) => {
      c.set("opsIdentity", { id: "ops:admin", email: "ops@example.test", name: "Ops", role: "admin", mustChangePassword: false });
      await next();
    });
    app.route("/fulfillment", fulfillmentOrderDisputeRoutes());
    app.route("/ops/api/logistics", opsFinalOrderRoutes());
    expect((await app.fetch(request("/fulfillment/delivery-groups/group:1/carts/cart:1/dispute", disputeBody()), env)).status).toBe(503);
    expect((await app.fetch(request("/ops/api/logistics/final-order-disputes"), env)).status).toBe(503);
  });
});
