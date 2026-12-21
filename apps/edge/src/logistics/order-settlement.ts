import { sql } from "drizzle-orm";
import {
  MVP_ABORT_SPLIT,
  buildPaymentDispatchRequest,
  buildPaymentRefundRequest,
  settle,
  type SellerAmount,
  type SettlementInput,
  type SettlementOutcome,
} from "@market-runs/domain";
import type { PaymentDispatchLeg, PaymentDispatchRequested, PaymentRefundRequested } from "@market-runs/proto";
import type { LogisticsDatabase } from "./db.js";
import type { StoredCheckoutQuote } from "./checkout-repository.js";
import { afterLogisticsCommit, type LogisticsInvalidationRuntime } from "./repository.js";

export const FINAL_ORDER_DISPUTE_WINDOW_MS = 30 * 60_000;
export const DEFAULT_FINAL_ORDER_SETTLEMENT_POLICY = Object.freeze({
  goodsCommissionBps: 1_000,
  abortSplit: MVP_ABORT_SPLIT,
});

export interface FinalOrderSettlementPolicy {
  goodsCommissionBps: number;
  abortSplit: typeof MVP_ABORT_SPLIT;
}

export interface FinalOrderDisputeResolution {
  mode: "completed" | "aborted" | "disputed" | "expired";
  completedSellerIds?: string[];
  ambiguous?: boolean;
  requestedPlatformLossKobo?: number;
  noWork?: boolean;
  statutoryRemedy?: boolean;
  reason: string;
}

export interface FinalHandoffFact {
  cartId: string;
  deliveryGroupId: string;
  marketId: string;
  buyerId: string;
  custodyEventId: string;
  tripId: string | null;
  action: "delivery" | "collection";
  occurredAt: number;
  disputeAt: number;
  evidenceSnapshot: unknown;
}

export interface FinalOrderDisputeFact {
  id: string;
  resolution: FinalOrderDisputeResolution;
  resolvedBy: string;
  resolvedAt: number;
  resolutionEvidenceRefs: string[];
}

export interface FinalOrderCartFact {
  handoff: FinalHandoffFact;
  quote: StoredCheckoutQuote;
  sellers: SellerAmount[];
  buyerHoldKobo: number;
  evidenceSnapshot: {
    custodyEvents: unknown[];
    trips: unknown[];
    completedWorkEvents: number;
  };
  dispute?: FinalOrderDisputeFact;
}

export interface FinalOrderSettlementRecord {
  id: string;
  cartId: string;
  deliveryGroupId: string;
  marketId: string;
  buyerId: string;
  custodyEventId: string;
  tripId: string | null;
  disputeId: string | null;
  buyerHoldKobo: number;
  goodsKobo: number;
  deliveryKobo: number;
  inputs: SettlementInput;
  outcome: SettlementOutcome;
  providerLegs: PaymentDispatchLeg[];
  refundRequest: PaymentRefundRequested | null;
  evidenceSnapshot: FinalOrderCartFact["evidenceSnapshot"] & { finalHandoff: unknown };
  disputeResolutionSnapshot: FinalOrderDisputeFact | null;
  policySnapshot: FinalOrderSettlementPolicy;
  availableAt: number;
}

export interface FinalOrderLedgerEntry {
  id: string;
  settlementId: string;
  account: "buyer_capture" | "seller_payable" | "platform_revenue" | "buyer_refund";
  partyId?: string;
  debitKobo: number;
  creditKobo: number;
  memo: string;
}

export type FinalOrderOutboxMessage = {
  id: string;
  dedupeKey: string;
  payload: PaymentDispatchRequested | PaymentRefundRequested;
};

export interface FinalOrderSchedulerResult {
  clocksStarted: number;
  settlementsCommitted: number;
  outboxAttempted: number;
  published: number;
  failed: number;
  failures: Array<{ outboxId: string; error: string }>;
}

export interface FinalOrderStore {
  syncFinalHandoffs(): Promise<number>;
  dueFinalOrderFacts(now: Date, limit: number): Promise<FinalOrderCartFact[]>;
  commitOrderSettlement(record: FinalOrderSettlementRecord): Promise<{ idempotent: boolean }>;
  pendingOrderPaymentOutbox(now: Date, limit: number): Promise<FinalOrderOutboxMessage[]>;
  markOrderOutboxPublished(outboxId: string, now: Date): Promise<void>;
  markOrderOutboxFailed(outboxId: string, error: string, now: Date): Promise<void>;
  openDispute(input: {
    id: string;
    cartId: string;
    openedBy: string;
    reason: string;
    evidenceRefs: string[];
    openedAt: number;
  }): Promise<void>;
  resolveDispute(input: {
    disputeId: string;
    resolution: FinalOrderDisputeResolution;
    resolvedBy: string;
    resolvedAt: number;
    resolutionEvidenceRefs: string[];
  }): Promise<void>;
}

export class FinalOrderSettlementError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "FinalOrderSettlementError";
  }
}

export function finalOrderRunId(cartId: string): string {
  return `fulfillment-cart:${cartId}`;
}

export function finalOrderSettlementId(cartId: string): string {
  return `${finalOrderRunId(cartId)}:settlement`;
}

function requireKobo(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new FinalOrderSettlementError("invalid-money", `${label} must be non-negative integer kobo`);
}

function validateResolution(resolution: FinalOrderDisputeResolution): void {
  if (resolution.reason.trim().length === 0) throw new FinalOrderSettlementError("dispute-reason-required", "Dispute resolution requires a reason");
  if (resolution.requestedPlatformLossKobo !== undefined) requireKobo(resolution.requestedPlatformLossKobo, "Requested platform loss");
  if (resolution.mode === "expired" && resolution.noWork !== true && resolution.statutoryRemedy !== true) {
    throw new FinalOrderSettlementError("full-refund-not-authorized", "Expired/full-refund Settlement requires no-work or statutory-remedy evidence");
  }
}

export function buildFinalOrderSettlement(
  fact: FinalOrderCartFact,
  policy: FinalOrderSettlementPolicy = DEFAULT_FINAL_ORDER_SETTLEMENT_POLICY,
): FinalOrderSettlementRecord {
  const { handoff, quote } = fact;
  if (handoff.disputeAt - handoff.occurredAt !== FINAL_ORDER_DISPUTE_WINDOW_MS) {
    throw new FinalOrderSettlementError("invalid-dispute-clock", "Final Cart dispute clock must be exactly 30 minutes from actual handoff");
  }
  if (quote.cartId !== handoff.cartId || quote.deliveryGroupId !== handoff.deliveryGroupId || quote.marketId !== handoff.marketId) {
    throw new FinalOrderSettlementError("quote-mismatch", "Final handoff and paid Cart quote disagree");
  }
  requireKobo(fact.buyerHoldKobo, "Buyer hold");
  requireKobo(quote.goodsKobo, "Goods");
  requireKobo(quote.deliveryKobo, "Delivery");
  if (fact.sellers.length === 0) throw new FinalOrderSettlementError("seller-snapshot-missing", "Accepted seller goods snapshots are required");
  const goodsTotal = fact.sellers.reduce((sum, seller) => {
    requireKobo(seller.amountKobo, "Seller goods");
    return sum + seller.amountKobo;
  }, 0);
  if (goodsTotal !== quote.goodsKobo || fact.buyerHoldKobo < quote.totalKobo) {
    throw new FinalOrderSettlementError("bounded-capture-mismatch", "Seller goods and confirmed hold must cover the immutable paid quote");
  }
  const resolution = fact.dispute?.resolution;
  if (resolution) validateResolution(resolution);
  const mode = resolution?.mode ?? "completed";
  if (mode === "expired" && resolution?.noWork === true && fact.evidenceSnapshot.completedWorkEvents > 0) {
    throw new FinalOrderSettlementError("no-work-conflict", "No-work remedy conflicts with completed logistics evidence");
  }
  const completedSellerIds = new Set(resolution?.completedSellerIds ?? []);
  for (const sellerId of completedSellerIds) {
    if (!fact.sellers.some((seller) => seller.sellerId === sellerId)) {
      throw new FinalOrderSettlementError("unknown-seller-resolution", "Dispute resolution names a seller outside the paid Cart");
    }
  }
  const sellers = fact.sellers.map((seller) => ({
    ...seller,
    stopCompleted: mode === "completed" || completedSellerIds.has(seller.sellerId),
  }));
  const inputs: SettlementInput = {
    mode,
    sellers,
    deliveryPriceKobo: quote.deliveryKobo,
    deliveryMarginKobo: quote.deliveryKobo,
    goodsCommissionBps: policy.goodsCommissionBps,
    buyerHoldKobo: fact.buyerHoldKobo,
    ...(mode !== "completed" ? { abortSplit: policy.abortSplit } : {}),
    ...(mode === "disputed" ? {
      dispute: {
        ambiguous: resolution?.ambiguous ?? true,
        ...(resolution?.requestedPlatformLossKobo !== undefined ? { requestedPlatformLossKobo: resolution.requestedPlatformLossKobo } : {}),
      },
    } : {}),
  };
  const outcome = settle(inputs);
  if ((mode === "aborted" || mode === "disputed") && outcome.buyerRefundKobo >= fact.buyerHoldKobo) {
    throw new FinalOrderSettlementError("automatic-full-refund-forbidden", "Disputed/aborted final orders cannot automatically refund the full buyer hold");
  }
  const runId = finalOrderRunId(handoff.cartId);
  const dispatchRequest = buildPaymentDispatchRequest(outcome, { runId, market: handoff.marketId, runnerId: "" });
  if (outcome.runnerKobo !== 0 || dispatchRequest.legs.some((leg) => leg.account === "runner")) {
    throw new FinalOrderSettlementError("runner-leg-forbidden", "Final-order Settlement must not duplicate weekly Runner payouts");
  }
  const refundRequest = buildPaymentRefundRequest(outcome, { runId, buyerId: handoff.buyerId });
  return {
    id: finalOrderSettlementId(handoff.cartId),
    cartId: handoff.cartId,
    deliveryGroupId: handoff.deliveryGroupId,
    marketId: handoff.marketId,
    buyerId: handoff.buyerId,
    custodyEventId: handoff.custodyEventId,
    tripId: handoff.tripId,
    disputeId: fact.dispute?.id ?? null,
    buyerHoldKobo: fact.buyerHoldKobo,
    goodsKobo: quote.goodsKobo,
    deliveryKobo: quote.deliveryKobo,
    inputs,
    outcome,
    providerLegs: dispatchRequest.legs,
    refundRequest,
    evidenceSnapshot: { ...fact.evidenceSnapshot, finalHandoff: handoff.evidenceSnapshot },
    disputeResolutionSnapshot: fact.dispute ?? null,
    policySnapshot: { goodsCommissionBps: policy.goodsCommissionBps, abortSplit: { ...policy.abortSplit } },
    availableAt: handoff.disputeAt,
  };
}

export function finalOrderSettlementLedger(record: FinalOrderSettlementRecord): FinalOrderLedgerEntry[] {
  const entries: FinalOrderLedgerEntry[] = [];
  const add = (account: FinalOrderLedgerEntry["account"], amount: number, memo: string, partyId?: string, side: "debit" | "credit" = "credit") => {
    if (amount <= 0) return;
    entries.push({
      id: `${record.id}:ledger:${entries.length}`,
      settlementId: record.id,
      account,
      ...(partyId ? { partyId } : {}),
      debitKobo: side === "debit" ? amount : 0,
      creditKobo: side === "credit" ? amount : 0,
      memo,
    });
  };
  add("buyer_capture", record.buyerHoldKobo, "Buyer final-order capture", record.buyerId, "debit");
  for (const seller of record.outcome.sellers) add("seller_payable", seller.amountKobo, "Seller final-order settlement", seller.sellerId);
  add("platform_revenue", record.outcome.platformKobo, "Goods commission and buyer-paid delivery revenue");
  add("buyer_refund", record.outcome.buyerRefundKobo, "Canonical buyer refund", record.buyerId);
  const debit = entries.reduce((sum, entry) => sum + entry.debitKobo, 0);
  const credit = entries.reduce((sum, entry) => sum + entry.creditKobo, 0);
  if (debit !== credit) throw new FinalOrderSettlementError("unbalanced-ledger", "Final-order Settlement ledger does not balance bounded buyer funds");
  return entries;
}

export function finalOrderPaymentRequests(record: FinalOrderSettlementRecord): {
  dispatch: PaymentDispatchRequested;
  refund: PaymentRefundRequested | null;
} {
  const runId = finalOrderRunId(record.cartId);
  return {
    dispatch: buildPaymentDispatchRequest(record.outcome, { runId, market: record.marketId, runnerId: "" }),
    refund: buildPaymentRefundRequest(record.outcome, { runId, buyerId: record.buyerId }),
  };
}

export async function openFinalOrderDispute(
  store: FinalOrderStore,
  input: Parameters<FinalOrderStore["openDispute"]>[0],
): Promise<void> {
  if (input.reason.trim().length === 0 || input.evidenceRefs.length === 0) {
    throw new FinalOrderSettlementError("dispute-evidence-required", "A dispute requires a reason and evidence");
  }
  await store.openDispute(input);
}

export async function resolveFinalOrderDispute(
  store: FinalOrderStore,
  input: Parameters<FinalOrderStore["resolveDispute"]>[0],
): Promise<void> {
  validateResolution(input.resolution);
  if (input.resolutionEvidenceRefs.length === 0) {
    throw new FinalOrderSettlementError("resolution-evidence-required", "Dispute resolution requires evidence");
  }
  await store.resolveDispute(input);
}

export async function publishFinalOrderPaymentOutbox(
  store: FinalOrderStore,
  paymentQueue: Pick<Queue, "send">,
  now: Date,
  limit = 100,
): Promise<Omit<FinalOrderSchedulerResult, "clocksStarted" | "settlementsCommitted">> {
  const pending = await store.pendingOrderPaymentOutbox(now, limit);
  const failures: Array<{ outboxId: string; error: string }> = [];
  let published = 0;
  for (const message of pending) {
    try {
      await paymentQueue.send(JSON.stringify(message.payload));
      await store.markOrderOutboxPublished(message.id, now);
      published += 1;
    } catch (error) {
      const reason = String(error);
      await store.markOrderOutboxFailed(message.id, reason, now);
      failures.push({ outboxId: message.id, error: reason });
    }
  }
  return { outboxAttempted: pending.length, published, failed: failures.length, failures };
}

export async function runFinalOrderSettlementScheduler(
  store: FinalOrderStore,
  paymentQueue: Pick<Queue, "send">,
  now = new Date(),
  policy: FinalOrderSettlementPolicy = DEFAULT_FINAL_ORDER_SETTLEMENT_POLICY,
): Promise<FinalOrderSchedulerResult> {
  const clocksStarted = await store.syncFinalHandoffs();
  const facts = await store.dueFinalOrderFacts(now, 100);
  let settlementsCommitted = 0;
  for (const fact of facts) {
    const result = await store.commitOrderSettlement(buildFinalOrderSettlement(fact, policy));
    if (!result.idempotent) settlementsCommitted += 1;
  }
  const published = await publishFinalOrderPaymentOutbox(store, paymentQueue, now);
  return { clocksStarted, settlementsCommitted, ...published };
}

type Database = LogisticsDatabase;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Executor = Database | Transaction;
type Row = Record<string, unknown>;

async function rows(executor: Executor, query: ReturnType<typeof sql>): Promise<Row[]> {
  const result = await executor.execute(query);
  return Array.isArray(result) ? result as Row[] : Array.from(result as unknown as Iterable<Row>);
}

async function one(executor: Executor, query: ReturnType<typeof sql>): Promise<Row | null> {
  return (await rows(executor, query))[0] ?? null;
}

function text(value: unknown): string { return String(value); }
function numeric(value: unknown): number { return Number(value); }
function millis(value: unknown): number { return value instanceof Date ? value.getTime() : new Date(String(value)).getTime(); }
function date(value: number | Date): string { return value instanceof Date ? value.toISOString() : new Date(value).toISOString(); }
function parsed<T>(value: T): T { return typeof value === "string" ? JSON.parse(value) as T : value; }
function textArray(values: readonly string[]): string {
  return `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function quoteFromRow(row: Row): StoredCheckoutQuote {
  return {
    quoteId: text(row.quote_id), cartId: text(row.cart_id), buyerId: text(row.buyer_id), marketId: text(row.market_id),
    deliveryGroupId: text(row.delivery_group_id), planId: text(row.plan_id), serviceDay: text(row.service_day),
    destination: parsed(row.destination as StoredCheckoutQuote["destination"]), goodsKobo: numeric(row.goods_kobo),
    deliveryKobo: numeric(row.delivery_kobo), totalKobo: numeric(row.total_kobo), createdAt: millis(row.created_at),
    expiresAt: millis(row.expires_at), status: text(row.status) as StoredCheckoutQuote["status"],
    paymentRefs: parsed((row.payment_refs ?? []) as string[]), snapshot: parsed(row.snapshot as StoredCheckoutQuote["snapshot"]),
  };
}

export class DrizzleFinalOrderStore implements FinalOrderStore {
  constructor(
    private readonly db: Database,
    private readonly redis?: LogisticsInvalidationRuntime | null,
  ) {}

  async syncFinalHandoffs(): Promise<number> {
    return afterLogisticsCommit(this.redis, async () => {
      const inserted = await rows(this.db, sql`
      INSERT INTO fulfillment_final_handoffs (
        cart_id, delivery_group_id, market_id, buyer_id, custody_event_id, trip_id, action,
        evidence_snapshot, occurred_at, dispute_at
      )
      SELECT DISTINCT ON (c.cart_id)
        c.cart_id, c.delivery_group_id, c.market_id, c.buyer_id, e.id, e.trip_id, e.action,
        jsonb_build_object('eventId', e.id, 'challengeId', e.challenge_id, 'actorId', e.actor_id,
          'photoRefs', e.photo_refs, 'occurredAt', e.occurred_at, 'recordedAt', e.recorded_at),
        e.occurred_at, e.occurred_at + interval '30 minutes'
      FROM custody_events e
      JOIN custody_event_subjects s ON s.event_id = e.id AND s.subject_type = 'cart'
      JOIN fulfillment_carts c ON c.cart_id = s.subject_id
      WHERE e.confirmation_state = 'confirmed' AND e.action IN ('delivery', 'collection')
      ORDER BY c.cart_id, e.occurred_at, e.id
      ON CONFLICT (cart_id) DO NOTHING RETURNING cart_id, delivery_group_id
      `);
      return inserted;
    }, (inserted) => ({ groupIds: inserted.map((row) => text(row.delivery_group_id)) })).then((inserted) => inserted.length);
  }

  async dueFinalOrderFacts(now: Date, limit: number): Promise<FinalOrderCartFact[]> {
    const due = await rows(this.db, sql`
      SELECT h.*, q.quote_id, q.buyer_id AS quote_buyer_id, q.market_id AS quote_market_id,
        q.delivery_group_id AS quote_group_id, q.plan_id, q.service_day, q.destination, q.goods_kobo,
        q.delivery_kobo, q.total_kobo, q.status AS quote_status, q.payment_refs, q.snapshot,
        q.created_at AS quote_created_at, q.expires_at
      FROM fulfillment_final_handoffs h
      JOIN fulfillment_checkout_quotes q ON q.cart_id = h.cart_id
      WHERE h.dispute_at <= ${date(now)}
        AND NOT EXISTS (SELECT 1 FROM fulfillment_order_settlements s WHERE s.cart_id = h.cart_id)
        AND NOT EXISTS (SELECT 1 FROM fulfillment_order_disputes d WHERE d.cart_id = h.cart_id AND d.status = 'open')
      ORDER BY h.dispute_at, h.cart_id LIMIT ${limit}
    `);
    const facts: FinalOrderCartFact[] = [];
    for (const row of due) {
      const quote = quoteFromRow({
        ...row,
        cart_id: row.cart_id,
        buyer_id: row.quote_buyer_id,
        market_id: row.quote_market_id,
        delivery_group_id: row.quote_group_id,
        status: row.quote_status,
        created_at: row.quote_created_at,
      });
      const [sellerRows, hold, custodyEvents, trips, dispute] = await Promise.all([
        rows(this.db, sql`
          SELECT p.product_id, a.final_price_kobo, COALESCE(a.seller_participant_id, l.seller_id) AS seller_id
          FROM fulfillment_product_packaging p
          LEFT JOIN archived_products a ON a.id = p.product_id
          LEFT JOIN seller_listings l ON l.id = p.seller_listing_id
          WHERE p.cart_id = ${text(row.cart_id)} ORDER BY p.product_id
        `),
        one(this.db, sql`SELECT COALESCE(SUM(amount_kobo), 0)::bigint AS amount FROM fulfillment_checkout_holds WHERE cart_id = ${text(row.cart_id)}`),
        rows(this.db, sql`
          SELECT e.id, e.trip_id, e.action, e.photo_refs, e.confirmation_state, e.occurred_at, e.recorded_at
          FROM custody_events e JOIN custody_event_subjects s ON s.event_id = e.id
          WHERE s.subject_type = 'cart' AND s.subject_id = ${text(row.cart_id)} ORDER BY e.occurred_at, e.id
        `),
        rows(this.db, sql`SELECT id, leg, status FROM fulfillment_trips WHERE plan_id = ${text(row.plan_id)} ORDER BY id`),
        one(this.db, sql`
          SELECT * FROM fulfillment_order_disputes WHERE cart_id = ${text(row.cart_id)} AND status = 'resolved'
          ORDER BY resolved_at DESC, id DESC LIMIT 1
        `),
      ]);
      if (sellerRows.length === 0 || sellerRows.some((seller) => seller.final_price_kobo === null || seller.seller_id === null)) continue;
      const bySeller = new Map<string, number>();
      for (const seller of sellerRows) {
        const sellerId = text(seller.seller_id);
        bySeller.set(sellerId, (bySeller.get(sellerId) ?? 0) + numeric(seller.final_price_kobo));
      }
      const sellers = [...bySeller].map(([sellerId, amountKobo]) => ({ sellerId, amountKobo, stopCompleted: true }));
      if (sellers.reduce((sum, seller) => sum + seller.amountKobo, 0) !== quote.goodsKobo) continue;
      const events = custodyEvents.map((event) => ({
        id: text(event.id), tripId: event.trip_id === null ? null : text(event.trip_id), action: text(event.action),
        photoRefs: event.photo_refs, confirmationState: text(event.confirmation_state),
        occurredAt: millis(event.occurred_at), recordedAt: millis(event.recorded_at),
      }));
      const fact: FinalOrderCartFact = {
        handoff: {
          cartId: text(row.cart_id), deliveryGroupId: text(row.delivery_group_id), marketId: text(row.market_id),
          buyerId: text(row.buyer_id), custodyEventId: text(row.custody_event_id),
          tripId: row.trip_id === null ? null : text(row.trip_id), action: text(row.action) as "delivery" | "collection",
          occurredAt: millis(row.occurred_at), disputeAt: millis(row.dispute_at), evidenceSnapshot: parsed(row.evidence_snapshot),
        },
        quote,
        sellers,
        buyerHoldKobo: numeric(hold?.amount ?? 0),
        evidenceSnapshot: {
          custodyEvents: events,
          trips: trips.map((trip) => ({ id: text(trip.id), leg: text(trip.leg), status: text(trip.status) })),
          completedWorkEvents: events.filter((event) => event.confirmationState === "confirmed" && ["pickup", "sortation-receipt", "load", "consolidation-receipt"].includes(event.action)).length,
        },
        ...(dispute ? {
          dispute: {
            id: text(dispute.id), resolution: parsed(dispute.resolution) as FinalOrderDisputeResolution,
            resolvedBy: text(dispute.resolved_by), resolvedAt: millis(dispute.resolved_at),
            resolutionEvidenceRefs: dispute.resolution_evidence_refs as string[],
          },
        } : {}),
      };
      facts.push(fact);
    }
    return facts;
  }

  async commitOrderSettlement(record: FinalOrderSettlementRecord): Promise<{ idempotent: boolean }> {
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const inserted = await rows(tx, sql`
        INSERT INTO fulfillment_order_settlements (
          id, cart_id, delivery_group_id, market_id, buyer_id, custody_event_id, trip_id, dispute_id,
          buyer_hold_kobo, goods_kobo, delivery_kobo, inputs, outcome, provider_legs, refund_request,
          evidence_snapshot, dispute_resolution_snapshot, policy_snapshot
        ) VALUES (
          ${record.id}, ${record.cartId}, ${record.deliveryGroupId}, ${record.marketId}, ${record.buyerId},
          ${record.custodyEventId}, ${record.tripId}, ${record.disputeId}, ${record.buyerHoldKobo}, ${record.goodsKobo},
          ${record.deliveryKobo}, ${JSON.stringify(record.inputs)}::jsonb, ${JSON.stringify(record.outcome)}::jsonb,
          ${JSON.stringify(record.providerLegs)}::jsonb, ${record.refundRequest ? JSON.stringify(record.refundRequest) : null}::jsonb,
          ${JSON.stringify(record.evidenceSnapshot)}::jsonb,
          ${record.disputeResolutionSnapshot ? JSON.stringify(record.disputeResolutionSnapshot) : null}::jsonb,
          ${JSON.stringify(record.policySnapshot)}::jsonb
        ) ON CONFLICT (cart_id) DO NOTHING RETURNING id
      `);
      const stored = await one(tx, sql`SELECT * FROM fulfillment_order_settlements WHERE cart_id = ${record.cartId} LIMIT 1`);
      if (!stored || text(stored.id) !== record.id || canonicalJson(parsed(stored.inputs)) !== canonicalJson(record.inputs)) {
        throw new FinalOrderSettlementError("settlement-conflict", "Cart already has a different immutable final-order Settlement");
      }
      if (inserted.length === 0) return { idempotent: true };
      for (const entry of finalOrderSettlementLedger(record)) {
        await tx.execute(sql`
          INSERT INTO fulfillment_order_ledger_entries (id, settlement_id, account, party_id, debit_kobo, credit_kobo, memo)
          VALUES (${entry.id}, ${entry.settlementId}, ${entry.account}, ${entry.partyId ?? null}, ${entry.debitKobo}, ${entry.creditKobo}, ${entry.memo})
        `);
      }
      const requests = finalOrderPaymentRequests(record);
      if (requests.dispatch.legs.length > 0) {
        await tx.execute(sql`
          INSERT INTO fulfillment_outbox (id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at)
          VALUES (
            ${`outbox:fulfillment-order-payment:${record.cartId}`}, 'fulfillment-order-settlement', ${record.id},
            'fulfillment-order.payment.dispatch-requested', ${`fulfillment-order.payment.dispatch-requested:${record.cartId}`},
            ${JSON.stringify(requests.dispatch)}::jsonb, 'pending', ${date(record.availableAt)}
          )
        `);
      }
      if (requests.refund) {
        await tx.execute(sql`
          INSERT INTO fulfillment_outbox (id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at)
          VALUES (
            ${`outbox:fulfillment-order-refund:${record.cartId}`}, 'fulfillment-order-settlement', ${record.id},
            'fulfillment-order.payment.refund-requested', ${`fulfillment-order.payment.refund-requested:${record.cartId}`},
            ${JSON.stringify(requests.refund)}::jsonb, 'pending', ${date(record.availableAt)}
          )
        `);
      }
      return { idempotent: false };
    }), { groupIds: [record.deliveryGroupId] });
  }

  async pendingOrderPaymentOutbox(now: Date, limit: number): Promise<FinalOrderOutboxMessage[]> {
    const result = await rows(this.db, sql`
      SELECT id, dedupe_key, payload FROM fulfillment_outbox
      WHERE event_type IN ('fulfillment-order.payment.dispatch-requested', 'fulfillment-order.payment.refund-requested')
        AND status = 'pending' AND available_at <= ${date(now)}
      ORDER BY created_at, id LIMIT ${limit}
    `);
    return result.map((row) => ({ id: text(row.id), dedupeKey: text(row.dedupe_key), payload: parsed(row.payload) as FinalOrderOutboxMessage["payload"] }));
  }

  async markOrderOutboxPublished(outboxId: string, now: Date): Promise<void> {
    await this.db.execute(sql`
      UPDATE fulfillment_outbox SET status = 'published', attempts = attempts + 1, last_error = NULL, published_at = ${date(now)}
      WHERE id = ${outboxId} AND status = 'pending'
    `);
  }

  async markOrderOutboxFailed(outboxId: string, error: string, now: Date): Promise<void> {
    await this.db.execute(sql`
      UPDATE fulfillment_outbox SET attempts = attempts + 1, last_error = ${error}, available_at = ${date(now.getTime() + 30_000)}
      WHERE id = ${outboxId} AND status = 'pending'
    `);
  }

  async openDispute(input: Parameters<FinalOrderStore["openDispute"]>[0]): Promise<void> {
    let groupId = "";
    await afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const cart = await one(tx, sql`SELECT delivery_group_id FROM fulfillment_carts WHERE cart_id = ${input.cartId}`);
      groupId = text(cart?.delivery_group_id ?? "");
      await tx.execute(sql`
        INSERT INTO fulfillment_order_disputes (id, cart_id, opened_by, reason, evidence_refs, opened_at)
        VALUES (${input.id}, ${input.cartId}, ${input.openedBy}, ${input.reason}, ${textArray(input.evidenceRefs)}::text[], ${date(input.openedAt)})
      `);
    }), () => ({ groupIds: groupId ? [groupId] : [] }));
  }

  async resolveDispute(input: Parameters<FinalOrderStore["resolveDispute"]>[0]): Promise<void> {
    await afterLogisticsCommit(this.redis, async () => {
      const resolved = await rows(this.db, sql`
        UPDATE fulfillment_order_disputes AS dispute SET status = 'resolved', resolution = ${JSON.stringify(input.resolution)}::jsonb,
          resolved_by = ${input.resolvedBy}, resolved_at = ${date(input.resolvedAt)},
          resolution_evidence_refs = ${textArray(input.resolutionEvidenceRefs)}::text[]
        FROM fulfillment_carts cart
        WHERE dispute.id = ${input.disputeId} AND dispute.status = 'open' AND cart.cart_id = dispute.cart_id
        RETURNING cart.delivery_group_id
      `);
      return resolved;
    }, (resolved) => ({ groupIds: resolved.map((row) => text(row.delivery_group_id)) })).then(() => undefined);
  }
}
