import { sql } from "drizzle-orm";
import { z } from "zod";
import { settle, buildPaymentDispatchRequest, buildPaymentRefundRequest, type SettlementInput, type SettlementOutcome } from "@market-runs/domain";
import {
  PaymentDispatchLegSchema,
  RunRecipientSnapshotSchema,
  type PaymentDispatchRequested,
  type RunRecipientSnapshot,
} from "@market-runs/proto";
import type { createDatabase } from "./db.js";
import type { PaymentQueueMessage } from "./messages.js";
import type { PaymentDispatcher } from "./dispatcher.js";
import type { QueueMessageLike } from "./consume.js";
import {
  assertDispatchRowMatches,
  retryDelaySeconds,
} from "./consume.js";
import {
  dispatchRow,
  dispatchRowWithReference,
  dispatchView,
  type DispatchRow,
  type DispatchStore,
} from "./store.js";
import { paymentNotification, type PaymentNotificationSink } from "./notifications.js";
import type { SettlementAuthorization, SettlementListFilter, SettlementStore } from "./settlement.js";

const SettlementOutcomeSchema = z.object({
  sellers: z.array(z.object({ sellerId: z.string().min(1), amountKobo: z.number().int().nonnegative() })),
  runnerKobo: z.number().int().nonnegative(),
  platformKobo: z.number().int().nonnegative(),
  buyerRefundKobo: z.number().int().nonnegative(),
  platformLossKobo: z.number().int().nonnegative(),
  excessHoldRefundKobo: z.number().int().nonnegative().optional(),
  platformDeliveryPayableKobo: z.number().int().nonnegative().optional(),
  platformDeliveryRetainedKobo: z.number().int().nonnegative().optional(),
}).strict();

function normalizeOutcome(value: unknown): SettlementOutcome {
  const outcome = SettlementOutcomeSchema.parse(value);
  return {
    sellers: outcome.sellers,
    runnerKobo: outcome.runnerKobo,
    platformKobo: outcome.platformKobo,
    buyerRefundKobo: outcome.buyerRefundKobo,
    platformLossKobo: outcome.platformLossKobo,
    ...(outcome.excessHoldRefundKobo !== undefined ? { excessHoldRefundKobo: outcome.excessHoldRefundKobo } : {}),
    ...(outcome.platformDeliveryPayableKobo !== undefined ? { platformDeliveryPayableKobo: outcome.platformDeliveryPayableKobo } : {}),
    ...(outcome.platformDeliveryRetainedKobo !== undefined ? { platformDeliveryRetainedKobo: outcome.platformDeliveryRetainedKobo } : {}),
  };
}

export interface FulfillmentSettlementAuthorization {
  settlementRecordId: string;
  runId: string;
  assignmentId: string;
  market: string;
  leg: "first-mile" | "second-mile" | "last-mile";
  runnerId: string;
  runnerChannel: "internal" | "gig";
  recipientKind: "pool" | "participant";
  recipientId: string;
  recipient: RunRecipientSnapshot;
  inputs: SettlementInput;
  outcome: SettlementOutcome;
  providerLeg: PaymentDispatchRequested["legs"][number];
}

export interface FulfillmentExecutionUpdate {
  status: "pending" | "sent" | "queued" | "completed" | "failed";
  providerRef?: string | null;
  failureReason?: string | null;
}

export interface FulfillmentSettlementStore {
  byId(settlementRecordId: string): Promise<FulfillmentSettlementAuthorization | null>;
  recordExecution(settlementRecordId: string, update: FulfillmentExecutionUpdate): Promise<void>;
}

export type FulfillmentPaymentValidation =
  | { status: "valid"; authorization: FulfillmentSettlementAuthorization }
  | { status: "missing" }
  | { status: "mismatch" };

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

function canonicalOutcome(authorization: FulfillmentSettlementAuthorization): SettlementOutcome {
  const outcome = normalizeOutcome(authorization.outcome);
  const computed = settle(authorization.inputs);
  if (canonicalJson(computed) !== canonicalJson(outcome)) {
    throw new Error("fulfillment Settlement outcome does not match its canonical inputs");
  }
  if (
    outcome.sellers.length !== 0 ||
    outcome.runnerKobo <= 0 ||
    outcome.platformKobo !== 0 ||
    outcome.buyerRefundKobo !== 0 ||
    outcome.platformLossKobo !== 0 ||
    outcome.platformDeliveryPayableKobo !== outcome.runnerKobo ||
    outcome.platformDeliveryRetainedKobo !== 0
  ) {
    throw new Error("fulfillment Settlement is not an isolated automatic Runner obligation");
  }
  return outcome;
}

export function expectedFulfillmentPaymentRequest(
  authorization: FulfillmentSettlementAuthorization,
): PaymentDispatchRequested {
  const outcome = canonicalOutcome(authorization);
  const providerLeg = PaymentDispatchLegSchema.parse(authorization.providerLeg);
  if (
    providerLeg.account !== "runner" ||
    providerLeg.partyId !== authorization.runnerId ||
    providerLeg.amountKobo !== outcome.runnerKobo ||
    authorization.recipient.runnerId !== authorization.runnerId ||
    authorization.recipient.runnerKind !== authorization.runnerChannel
  ) {
    throw new Error("fulfillment Settlement recipient or stored provider leg is inconsistent");
  }
  return {
    type: "payment.dispatch-requested",
    settlementRecordId: authorization.settlementRecordId,
    runId: authorization.runId,
    market: authorization.market,
    legs: [{ ...providerLeg }],
    idempotencyKey: `settlement:${authorization.settlementRecordId}`,
  };
}

function requestMatches(expected: PaymentDispatchRequested, actual: PaymentDispatchRequested): boolean {
  return expected.settlementRecordId === actual.settlementRecordId &&
    expected.runId === actual.runId &&
    expected.market === actual.market &&
    expected.idempotencyKey === actual.idempotencyKey &&
    expected.legs.length === actual.legs.length &&
    expected.legs.every((leg, index) => {
      const candidate = actual.legs[index];
      return candidate !== undefined &&
        leg.account === candidate.account &&
        leg.partyId === candidate.partyId &&
        leg.amountKobo === candidate.amountKobo &&
        leg.memo === candidate.memo;
    });
}

export async function validateFulfillmentPaymentRequest(
  store: FulfillmentSettlementStore,
  message: PaymentQueueMessage,
): Promise<FulfillmentPaymentValidation> {
  if (message.type !== "payment.dispatch-requested") return { status: "mismatch" };
  const authorization = await store.byId(message.settlementRecordId);
  if (!authorization) return { status: "missing" };
  return requestMatches(expectedFulfillmentPaymentRequest(authorization), message)
    ? { status: "valid", authorization }
    : { status: "mismatch" };
}

export async function handleFulfillmentDispatchRequested(
  settlements: FulfillmentSettlementStore,
  store: DispatchStore,
  dispatcher: PaymentDispatcher,
  message: QueueMessageLike,
  value: PaymentDispatchRequested,
  authorization: FulfillmentSettlementAuthorization,
  notify?: PaymentNotificationSink,
): Promise<void> {
  let deepestAttempts = 0;
  let retryableFailure = false;
  let blockingFailure = false;
  for (let index = 0; index < value.legs.length; index += 1) {
    const pending = await dispatchRowWithReference(value, index);
    const inserted = await store.insertPending(pending);
    const row = inserted ? await store.byId(pending.id) : await store.byIdempotencyKey(pending.idempotencyKey);
    if (!row) throw new Error(`fulfillment dispatch row for leg ${index} vanished after insert`);
    assertDispatchRowMatches(row, pending);
    if (row.status === "sent" || row.status === "queued" || row.status === "completed") {
      await settlements.recordExecution(value.settlementRecordId, {
        status: row.status,
        providerRef: row.providerRef,
        failureReason: null,
      });
      continue;
    }
    if (row.status === "failed" && row.failureRetryable === false) {
      await settlements.recordExecution(value.settlementRecordId, {
        status: "failed",
        providerRef: row.providerRef,
        failureReason: row.failureReason,
      });
      blockingFailure = true;
      continue;
    }
    const result = await dispatcher.dispatchTransfer({
      idempotencyKey: row.idempotencyKey,
      ...(row.providerReference !== null ? { providerReference: row.providerReference } : {}),
      recipient: { partyId: row.partyId, account: row.account },
      recipientSnapshot: authorization.recipient,
      amountKobo: row.amountKobo,
      memo: row.memo,
    });
    await store.recordResult(row.id, result);
    await settlements.recordExecution(value.settlementRecordId, {
      status: result.status,
      providerRef: result.providerRef ?? null,
      failureReason: result.failureReason ?? null,
    });
    if (notify) {
      await notify(paymentNotification({
        sourceEventId: `payment.dispatch:${row.id}:${result.status}:${row.attempts + 1}`,
        sourceEventType: "payment.dispatch-updated",
        recipientId: row.partyId,
        title: result.status === "failed" ? "Dispatch failed" : "Dispatch updated",
        body: `Your Runner leg dispatch is ${result.status}.`,
        runId: row.runId,
        deepLink: "/notifications",
        status: result.status,
      }));
    }
    if (result.status === "failed") {
      blockingFailure = true;
      if (result.retryable !== false) {
        retryableFailure = true;
        deepestAttempts = Math.max(deepestAttempts, row.attempts + 1);
      }
    }
  }
  if (retryableFailure) {
    message.retry({ delaySeconds: retryDelaySeconds(deepestAttempts) });
    return;
  }
  if (blockingFailure) {
    message.ack();
    return;
  }
  message.ack();
}

export async function redriveFulfillmentSettlement(
  settlements: FulfillmentSettlementStore,
  paymentQueue: Pick<Queue, "send"> | undefined,
  settlementRecordId: string,
): Promise<Response> {
  const authorization = await settlements.byId(settlementRecordId);
  if (!authorization) {
    return Response.json({ error: "settlement-not-found", message: `fulfillment Settlement ${settlementRecordId} is unknown` }, { status: 404 });
  }
  if (!paymentQueue) {
    return Response.json({ error: "payment-queue-unconfigured", message: "PAYMENT_QUEUE is required for Settlement redrive" }, { status: 503 });
  }
  const request = expectedFulfillmentPaymentRequest(authorization);
  try {
    await paymentQueue.send(JSON.stringify(request));
  } catch (error) {
    return Response.json({ error: "redrive-enqueue-failed", settlementRecordId, status: "failed", message: String(error) }, { status: 502 });
  }
  return Response.json({ settlementRecordId, runId: authorization.runId, status: "enqueued", dispatchLegs: request.legs.length }, { status: 202 });
}

export async function replayFulfillmentDispatch(
  settlements: FulfillmentSettlementStore,
  store: DispatchStore,
  dispatcher: PaymentDispatcher,
  row: DispatchRow,
  authorization: FulfillmentSettlementAuthorization,
): Promise<Response> {
  const expected = expectedFulfillmentPaymentRequest(authorization);
  const expectedRow = dispatchRow(expected, 0);
  try {
    if (expectedRow.id !== row.id) throw new Error("not the canonical fulfillment leg");
    assertDispatchRowMatches(row, expectedRow);
  } catch {
    return Response.json({ error: "settlement-mismatch", message: `dispatch ${row.id} does not match its durable fulfillment Settlement` }, { status: 409 });
  }
  const result = await dispatcher.dispatchTransfer({
    idempotencyKey: row.idempotencyKey,
    ...(row.providerReference !== null ? { providerReference: row.providerReference } : {}),
    ...(row.providerRef !== null ? { existingProviderRef: row.providerRef } : {}),
    recipient: { partyId: row.partyId, account: row.account },
    recipientSnapshot: authorization.recipient,
    amountKobo: row.amountKobo,
    memo: row.memo,
  });
  await store.recordResult(row.id, result);
  await settlements.recordExecution(row.settlementRecordId, {
    status: result.status,
    providerRef: result.providerRef ?? null,
    failureReason: result.failureReason ?? null,
  });
  const updated = await store.byId(row.id);
  if (result.status === "failed") {
    return Response.json({ error: "dispatch-failed", message: result.failureReason ?? "dispatcher reported failure", dispatch: updated ? dispatchView(updated) : null }, { status: 502 });
  }
  return Response.json(updated ? dispatchView(updated) : null);
}

type Database = ReturnType<typeof createDatabase>["db"];
type Row = Record<string, unknown>;

function parsed<T>(value: T): T {
  if (typeof value !== "string") return value;
  return JSON.parse(value) as T;
}

export class CompositeSettlementStore implements SettlementStore {
  constructor(private readonly stores: SettlementStore[]) {}

  async byId(settlementRecordId: string): Promise<SettlementAuthorization | null> {
    for (const store of this.stores) {
      const authorization = await store.byId(settlementRecordId);
      if (authorization) return authorization;
    }
    return null;
  }

  async list(filter: SettlementListFilter): Promise<SettlementAuthorization[]> {
    const records = await Promise.all(this.stores.map((store) => store.list(filter)));
    return records.flat().sort((left, right) => left.settlementRecordId.localeCompare(right.settlementRecordId));
  }
}

export class DrizzleFinalOrderSettlementStore implements SettlementStore {
  constructor(private readonly db: Database) {}

  async byId(settlementRecordId: string): Promise<SettlementAuthorization | null> {
    const result = await this.db.execute(sql`SELECT * FROM fulfillment_order_settlements WHERE id = ${settlementRecordId} LIMIT 1`);
    const row = (Array.isArray(result) ? result[0] : Array.from(result as unknown as Iterable<Row>)[0]) as Row | undefined;
    return row ? this.authorization(row) : null;
  }

  async list(filter: SettlementListFilter): Promise<SettlementAuthorization[]> {
    const result = await this.db.execute(sql`
      SELECT * FROM fulfillment_order_settlements
      WHERE ${filter.market ?? null}::text IS NULL OR market_id = ${filter.market ?? null}
      ORDER BY id
    `);
    const rows = Array.isArray(result) ? result as Row[] : Array.from(result as unknown as Iterable<Row>);
    return rows.map((row) => this.authorization(row));
  }

  private authorization(row: Row): SettlementAuthorization {
    const settlementRecordId = String(row.id);
    const runId = `fulfillment-cart:${String(row.cart_id)}`;
    const market = String(row.market_id);
    const buyerId = String(row.buyer_id);
    const inputs = parsed(row.inputs) as SettlementInput;
    const outcome = normalizeOutcome(parsed(row.outcome));
    if (canonicalJson(settle(inputs)) !== canonicalJson(outcome) || outcome.runnerKobo !== 0) {
      throw new Error("final-order Settlement outcome is not canonical or duplicates Runner payout");
    }
    const expectedDispatch = buildPaymentDispatchRequest(outcome, { runId, market, runnerId: "" });
    const expectedRefund = buildPaymentRefundRequest(outcome, { runId, buyerId });
    const storedLegs = z.array(PaymentDispatchLegSchema).parse(parsed(row.provider_legs));
    const storedRefund = row.refund_request === null ? null : parsed(row.refund_request);
    if (
      settlementRecordId !== expectedDispatch.settlementRecordId ||
      canonicalJson(storedLegs) !== canonicalJson(expectedDispatch.legs) ||
      canonicalJson(storedRefund) !== canonicalJson(expectedRefund) ||
      expectedDispatch.legs.some((leg) => leg.account === "runner")
    ) {
      throw new Error("final-order stored provider legs disagree with canonical Settlement");
    }
    return { settlementRecordId, runId, market, buyerId, runnerId: "", outcome };
  }
}

export class DrizzleFulfillmentSettlementStore implements FulfillmentSettlementStore {
  constructor(private readonly db: Database) {}

  async byId(settlementRecordId: string): Promise<FulfillmentSettlementAuthorization | null> {
    const result = await this.db.execute(sql`SELECT * FROM fulfillment_leg_settlements WHERE id = ${settlementRecordId} LIMIT 1`);
    const row = (Array.isArray(result) ? result[0] : Array.from(result as unknown as Iterable<Row>)[0]) as Row | undefined;
    if (!row) return null;
    return {
      settlementRecordId: String(row.id),
      runId: String(row.trip_id),
      assignmentId: String(row.assignment_id),
      market: String(row.market_id),
      leg: z.enum(["first-mile", "second-mile", "last-mile"]).parse(row.leg),
      runnerId: String(row.runner_id),
      runnerChannel: z.enum(["internal", "gig"]).parse(row.runner_channel),
      recipientKind: z.enum(["pool", "participant"]).parse(row.recipient_kind),
      recipientId: String(row.recipient_id),
      recipient: RunRecipientSnapshotSchema.parse(parsed(row.recipient_snapshot)),
      inputs: parsed(row.inputs) as SettlementInput,
      outcome: normalizeOutcome(parsed(row.outcome)),
      providerLeg: PaymentDispatchLegSchema.parse(parsed(row.provider_leg)),
    };
  }

  async recordExecution(settlementRecordId: string, update: FulfillmentExecutionUpdate): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`
        UPDATE fulfillment_leg_settlements SET last_execution_status = ${update.status},
          last_execution_error = ${update.failureReason ?? null}, updated_at = now()
        WHERE id = ${settlementRecordId}
      `);
      await tx.execute(sql`
        WITH latest AS (
          SELECT cycle_id, settlement_id FROM fulfillment_payout_cycle_legs
          WHERE settlement_id = ${settlementRecordId}
          ORDER BY created_at DESC, cycle_id DESC LIMIT 1
        )
        UPDATE fulfillment_payout_cycle_legs l SET status = ${update.status},
          provider_ref = ${update.providerRef ?? null}, failure_reason = ${update.failureReason ?? null}, updated_at = now()
        FROM latest WHERE l.cycle_id = latest.cycle_id AND l.settlement_id = latest.settlement_id
      `);
      await tx.execute(sql`
        UPDATE fulfillment_payout_cycles c SET status = CASE
          WHEN EXISTS (SELECT 1 FROM fulfillment_payout_cycle_legs l WHERE l.cycle_id = c.id AND l.status = 'failed') THEN 'failed'
          WHEN EXISTS (SELECT 1 FROM fulfillment_payout_cycle_legs l WHERE l.cycle_id = c.id AND l.status IN ('pending', 'sent', 'queued')) THEN 'processing'
          ELSE 'completed'
        END, updated_at = now()
        WHERE c.id = (SELECT cycle_id FROM fulfillment_payout_cycle_legs WHERE settlement_id = ${settlementRecordId} ORDER BY created_at DESC, cycle_id DESC LIMIT 1)
      `);
    });
  }
}
