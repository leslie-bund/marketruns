import { sql } from "drizzle-orm";
import { settle, type SettlementInput, type SettlementOutcome } from "@market-runs/domain";
import {
  RunRecipientSnapshotSchema,
  type PaymentDispatchLeg,
  type PaymentDispatchRequested,
  type RunRecipientSnapshot,
} from "@market-runs/proto";
import type { LogisticsDatabase } from "./db.js";

export type AutomaticRunnerLeg = "first-mile" | "second-mile" | "last-mile";
export type FulfillmentExecutionStatus = "earned" | "pending" | "sent" | "queued" | "completed" | "failed";

export interface WeeklyPayoutSchedule {
  id: string;
  version: number;
  marketId: string;
  channel: "internal" | "gig";
  timeZone: string;
  cutoffWeekday: number;
  cutoffHour: number;
  cutoffMinute: number;
  processingWeekday: number;
  processingHour: number;
  processingMinute: number;
  effectiveFrom: number;
}

export const DEFAULT_WEEKLY_PAYOUT_SCHEDULE = Object.freeze({
  timeZone: "Africa/Lagos",
  cutoffWeekday: 0,
  cutoffHour: 23,
  cutoffMinute: 59,
  processingWeekday: 1,
  processingHour: 0,
  processingMinute: 0,
});

export interface CompletedRunnerAssignment {
  assignmentId: string;
  tripId: string;
  marketId: string;
  leg: AutomaticRunnerLeg;
  runnerId: string;
  runnerChannel: "internal" | "gig";
  acceptedRunnerPayableKobo: number;
  completedAt: number;
  recipient: RunRecipientSnapshot;
  evidenceSnapshot: unknown;
  obligation?: "completed" | "cancellation";
}

export interface FulfillmentLegSettlement {
  id: string;
  assignmentId: string;
  tripId: string;
  marketId: string;
  leg: AutomaticRunnerLeg;
  runnerId: string;
  runnerChannel: "internal" | "gig";
  recipientKind: "pool" | "participant";
  recipientId: string;
  recipientSnapshot: RunRecipientSnapshot;
  acceptedRunnerPayableKobo: number;
  inputs: SettlementInput;
  outcome: SettlementOutcome;
  providerLeg: PaymentDispatchLeg;
  evidenceSnapshot: unknown;
  completedAt: number;
  lastExecutionStatus: FulfillmentExecutionStatus;
  lastExecutionError?: string | null;
}

export interface FulfillmentLedgerEntry {
  id: string;
  settlementId: string;
  account: "runner_payable" | "platform_delivery_expense" | "platform_delivery_funding";
  partyId?: string;
  debitKobo: number;
  creditKobo: number;
  memo: string;
}

export interface FulfillmentOutboxMessage {
  id: string;
  aggregateId: string;
  dedupeKey: string;
  payload: PaymentDispatchRequested;
}

export interface WeeklyPayoutRunResult {
  cyclesCommitted: number;
  outboxAttempted: number;
  published: number;
  failed: number;
  failures: Array<{ outboxId: string; error: string }>;
}

export interface FulfillmentPayoutStore {
  completedAssignment(assignmentId: string): Promise<CompletedRunnerAssignment | null>;
  commitLegSettlement(record: FulfillmentLegSettlement): Promise<{ record: FulfillmentLegSettlement; idempotent: boolean }>;
  commitDueCycles(now: Date, cadence?: "same-day" | "weekly"): Promise<number>;
  pendingPaymentOutbox(now: Date, limit: number): Promise<FulfillmentOutboxMessage[]>;
  markOutboxPublished(outboxId: string, now: Date): Promise<void>;
  markOutboxFailed(outboxId: string, error: string, now: Date): Promise<void>;
  saveSchedule(schedule: WeeklyPayoutSchedule): Promise<void>;
}

export class FulfillmentPayoutError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "FulfillmentPayoutError";
  }
}

export function runnerLegSettlementInput(acceptedRunnerPayableKobo: number): SettlementInput {
  if (!Number.isSafeInteger(acceptedRunnerPayableKobo) || acceptedRunnerPayableKobo <= 0) {
    throw new FulfillmentPayoutError("invalid-payable", "Accepted Runner payable must be positive integer kobo");
  }
  return {
    mode: "completed",
    sellers: [],
    runnerDeliveryBasisKobo: acceptedRunnerPayableKobo,
    buyerDeliveryChargeKobo: 0,
    platformDeliveryFundingKobo: acceptedRunnerPayableKobo,
    buyerHoldKobo: 0,
    deliveryMarginKobo: 0,
    goodsCommissionBps: 0,
  };
}

export function buildRunnerLegSettlement(assignment: CompletedRunnerAssignment): FulfillmentLegSettlement {
  const recipient = RunRecipientSnapshotSchema.parse(assignment.recipient);
  if (recipient.runnerId !== assignment.runnerId || recipient.runnerKind !== assignment.runnerChannel) {
    throw new FulfillmentPayoutError("recipient-mismatch", "Assignment and recipient snapshot disagree");
  }
  const inputs = runnerLegSettlementInput(assignment.acceptedRunnerPayableKobo);
  const outcome = settle(inputs);
  const recipientKind = recipient.kind === "pool" ? "pool" : "participant";
  const recipientId = recipient.kind === "pool" ? recipient.poolId : recipient.runnerId;
  return {
    id: `fulfillment-settlement:${assignment.assignmentId}`,
    assignmentId: assignment.assignmentId,
    tripId: assignment.tripId,
    marketId: assignment.marketId,
    leg: assignment.leg,
    runnerId: assignment.runnerId,
    runnerChannel: assignment.runnerChannel,
    recipientKind,
    recipientId,
    recipientSnapshot: recipient,
    acceptedRunnerPayableKobo: assignment.acceptedRunnerPayableKobo,
    inputs,
    outcome,
    providerLeg: {
      account: "runner",
      partyId: assignment.runnerId,
      amountKobo: outcome.runnerKobo,
      memo: assignment.obligation === "cancellation" ? "Second-Mile Runner Trip cancellation settlement" : assignment.leg === "first-mile" ? "First-Mile Runner settlement" : assignment.leg === "second-mile" ? "Second-Mile Runner Trip same-day settlement" : "Last-Mile optimized-trip Runner settlement",
    },
    evidenceSnapshot: assignment.evidenceSnapshot,
    completedAt: assignment.completedAt,
    lastExecutionStatus: "earned",
    lastExecutionError: null,
  };
}

export function fulfillmentSettlementLedger(record: FulfillmentLegSettlement): FulfillmentLedgerEntry[] {
  const amount = record.outcome.runnerKobo;
  if (
    amount !== record.acceptedRunnerPayableKobo ||
    record.outcome.sellers.length !== 0 ||
    record.outcome.platformKobo !== 0 ||
    record.outcome.buyerRefundKobo !== 0 ||
    record.outcome.platformLossKobo !== 0 ||
    record.outcome.platformDeliveryRetainedKobo !== 0
  ) {
    throw new FulfillmentPayoutError("non-canonical-outcome", "Runner leg Settlement contains an unrelated money obligation");
  }
  const base = { settlementId: record.id, debitKobo: 0, creditKobo: 0 };
  return [
    { ...base, id: `${record.id}:ledger:funding`, account: "platform_delivery_funding", debitKobo: amount, memo: "Platform delivery funding" },
    { ...base, id: `${record.id}:ledger:expense`, account: "platform_delivery_expense", partyId: record.recipientId, debitKobo: amount, memo: "Runner delivery expense" },
    { ...base, id: `${record.id}:ledger:funding-applied`, account: "platform_delivery_funding", partyId: record.recipientId, creditKobo: amount, memo: "Platform delivery funding applied" },
    { ...base, id: `${record.id}:ledger:payable`, account: "runner_payable", partyId: record.recipientId, creditKobo: amount, memo: "Automatic Runner settlement payable" },
  ];
}

export function fulfillmentPaymentRequest(record: FulfillmentLegSettlement): PaymentDispatchRequested {
  return {
    type: "payment.dispatch-requested",
    settlementRecordId: record.id,
    runId: record.tripId,
    market: record.marketId,
    legs: [{ ...record.providerLeg }],
    idempotencyKey: `settlement:${record.id}`,
  };
}

export async function settleCompletedRunnerAssignment(
  store: FulfillmentPayoutStore,
  assignmentId: string,
): Promise<{ record: FulfillmentLegSettlement; idempotent: boolean }> {
  const assignment = await store.completedAssignment(assignmentId);
  if (!assignment) {
    throw new FulfillmentPayoutError(
      "assignment-not-eligible",
      "A completed Runner assignment with confirmed custody evidence and an immutable recipient is required",
    );
  }
  return store.commitLegSettlement(buildRunnerLegSettlement(assignment));
}

export async function settleCancelledRunnerAssignment(
  store: DrizzleFulfillmentPayoutStore,
  input: { assignmentId: string; cancellationAmountKobo: number; cancelledAt: number },
): Promise<{ record: FulfillmentLegSettlement; idempotent: boolean }> {
  const assignment = await store.cancelledAssignment(input);
  if (!assignment) throw new FulfillmentPayoutError("cancellation-not-eligible", "An accepted unstarted assignment with the offered cancellation amount and an eligible recipient is required");
  return store.commitLegSettlement(buildRunnerLegSettlement(assignment));
}

interface LocalDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  const existing = dateTimeFormatters.get(timeZone);
  if (existing) return existing;
  const created = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  dateTimeFormatters.set(timeZone, created);
  return created;
}

function localParts(value: Date, timeZone: string): LocalDateTime {
  const parts = formatter(timeZone).formatToParts(value);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

function zonedTimeToUtc(value: LocalDateTime, timeZone: string): Date {
  const desired = Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute);
  let guess = desired;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const actual = localParts(new Date(guess), timeZone);
    const represented = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute);
    const difference = desired - represented;
    if (difference === 0) return new Date(guess);
    guess += difference;
  }
  throw new FulfillmentPayoutError("invalid-time-zone", `Cannot resolve ${timeZone} schedule time`);
}

function shiftLocalDays(value: LocalDateTime, days: number): LocalDateTime {
  const shifted = new Date(Date.UTC(value.year, value.month - 1, value.day + days));
  return { ...value, year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

export interface WeeklyPayoutPeriod {
  periodStart: Date;
  cutoffAt: Date;
  processAt: Date;
}

export function weeklyPayoutPeriod(schedule: WeeklyPayoutSchedule, now: Date): WeeklyPayoutPeriod | null {
  const localNow = localParts(now, schedule.timeZone);
  const today = Date.UTC(localNow.year, localNow.month - 1, localNow.day);
  const weekday = new Date(today).getUTCDay();
  let daysAgo = (weekday - schedule.cutoffWeekday + 7) % 7;
  let cutoffLocal = shiftLocalDays({ ...localNow, hour: schedule.cutoffHour, minute: schedule.cutoffMinute }, -daysAgo);
  let cutoffAt = zonedTimeToUtc(cutoffLocal, schedule.timeZone);
  if (cutoffAt.getTime() > now.getTime()) {
    daysAgo += 7;
    cutoffLocal = shiftLocalDays(cutoffLocal, -7);
    cutoffAt = zonedTimeToUtc(cutoffLocal, schedule.timeZone);
  }
  let processingDelta = (schedule.processingWeekday - schedule.cutoffWeekday + 7) % 7;
  if (processingDelta === 0 && schedule.processingHour * 60 + schedule.processingMinute <= schedule.cutoffHour * 60 + schedule.cutoffMinute) {
    processingDelta = 7;
  }
  const processLocal = shiftLocalDays(
    { ...cutoffLocal, hour: schedule.processingHour, minute: schedule.processingMinute },
    processingDelta,
  );
  const processAt = zonedTimeToUtc(processLocal, schedule.timeZone);
  if (processAt.getTime() > now.getTime() || cutoffAt.getTime() < schedule.effectiveFrom) return null;
  const previousCutoffLocal = shiftLocalDays(cutoffLocal, -7);
  return {
    periodStart: zonedTimeToUtc(previousCutoffLocal, schedule.timeZone),
    cutoffAt,
    processAt,
  };
}

export function defaultScheduleFor(marketId: string, channel: "internal" | "gig"): WeeklyPayoutSchedule {
  return {
    id: `default-weekly:${marketId}:${channel}`,
    version: 0,
    marketId,
    channel,
    ...DEFAULT_WEEKLY_PAYOUT_SCHEDULE,
    effectiveFrom: 0,
  };
}

export async function configureWeeklyPayoutSchedule(
  store: FulfillmentPayoutStore,
  input: WeeklyPayoutSchedule,
  now: Date,
): Promise<void> {
  if (input.effectiveFrom <= now.getTime()) {
    throw new FulfillmentPayoutError("schedule-not-prospective", "Payout schedule changes must take effect in the future");
  }
  weeklyPayoutPeriod(input, new Date(input.effectiveFrom + 8 * 24 * 60 * 60 * 1000));
  await store.saveSchedule({ ...input });
}

export async function publishFulfillmentPayoutOutbox(
  store: FulfillmentPayoutStore,
  paymentQueue: Pick<Queue, "send">,
  now: Date,
  limit = 100,
): Promise<WeeklyPayoutRunResult> {
  const pending = await store.pendingPaymentOutbox(now, limit);
  const failures: Array<{ outboxId: string; error: string }> = [];
  let published = 0;
  for (const message of pending) {
    try {
      await paymentQueue.send(JSON.stringify(message.payload));
      await store.markOutboxPublished(message.id, now);
      published += 1;
    } catch (error) {
      const reason = String(error);
      await store.markOutboxFailed(message.id, reason, now);
      failures.push({ outboxId: message.id, error: reason });
    }
  }
  return { cyclesCommitted: 0, outboxAttempted: pending.length, published, failed: failures.length, failures };
}

export async function runWeeklyPayoutScheduler(
  store: FulfillmentPayoutStore,
  paymentQueue: Pick<Queue, "send">,
  now = new Date(),
): Promise<WeeklyPayoutRunResult> {
  const cyclesCommitted = await store.commitDueCycles(now, "weekly");
  const published = await publishFulfillmentPayoutOutbox(store, paymentQueue, now);
  return { ...published, cyclesCommitted };
}

export async function runSameDaySecondMilePayoutScheduler(
  store: FulfillmentPayoutStore,
  paymentQueue: Pick<Queue, "send">,
  now = new Date(),
): Promise<WeeklyPayoutRunResult> {
  const cyclesCommitted = await store.commitDueCycles(now, "same-day");
  const published = await publishFulfillmentPayoutOutbox(store, paymentQueue, now);
  return { ...published, cyclesCommitted };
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

function text(value: unknown): string {
  return String(value);
}

function numeric(value: unknown): number {
  return Number(value);
}

function millis(value: unknown): number {
  return value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
}

function date(value: number | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function parsed<T>(value: T): T {
  if (typeof value !== "string") return value;
  return JSON.parse(value) as T;
}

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

function scheduleFromRow(row: Row): WeeklyPayoutSchedule {
  return {
    id: text(row.id),
    version: numeric(row.version),
    marketId: text(row.market_id),
    channel: text(row.channel) as "internal" | "gig",
    timeZone: text(row.time_zone),
    cutoffWeekday: numeric(row.cutoff_weekday),
    cutoffHour: numeric(row.cutoff_hour),
    cutoffMinute: numeric(row.cutoff_minute),
    processingWeekday: numeric(row.processing_weekday),
    processingHour: numeric(row.processing_hour),
    processingMinute: numeric(row.processing_minute),
    effectiveFrom: millis(row.effective_from),
  };
}

function settlementFromRow(row: Row): FulfillmentLegSettlement {
  return {
    id: text(row.id),
    assignmentId: text(row.assignment_id),
    tripId: text(row.trip_id),
    marketId: text(row.market_id),
    leg: text(row.leg) as AutomaticRunnerLeg,
    runnerId: text(row.runner_id),
    runnerChannel: text(row.runner_channel) as "internal" | "gig",
    recipientKind: text(row.recipient_kind) as "pool" | "participant",
    recipientId: text(row.recipient_id),
    recipientSnapshot: RunRecipientSnapshotSchema.parse(parsed(row.recipient_snapshot)),
    acceptedRunnerPayableKobo: numeric(row.accepted_runner_payable_kobo),
    inputs: parsed(row.inputs) as SettlementInput,
    outcome: parsed(row.outcome) as SettlementOutcome,
    providerLeg: parsed(row.provider_leg) as PaymentDispatchLeg,
    evidenceSnapshot: parsed(row.evidence_snapshot),
    completedAt: millis(row.completed_at),
    lastExecutionStatus: text(row.last_execution_status) as FulfillmentExecutionStatus,
    lastExecutionError: row.last_execution_error === null || row.last_execution_error === undefined ? null : text(row.last_execution_error),
  };
}

export class DrizzleFulfillmentPayoutStore implements FulfillmentPayoutStore {
  constructor(private readonly db: Executor) {}

  private async recipientFor(runnerId: string, channel: "internal" | "gig", marketId: string): Promise<RunRecipientSnapshot | null> {
    if (channel === "internal") {
      const pool = await one(this.db, sql`
        SELECT pm.pool_id, a.id AS account_id, a.bank_code, a.account_number, a.account_name,
          a.resolved_at, a.created_by, a.created_at
        FROM runner_pool_memberships pm
        JOIN runner_pools p ON p.id = pm.pool_id AND p.active = true
        JOIN pool_settlement_accounts a ON a.pool_id = p.id AND a.revoked_at IS NULL
        WHERE pm.runner_id = ${runnerId} AND pm.market_id = ${marketId} AND pm.active = true
        LIMIT 1
      `);
      if (!pool) return null;
      return RunRecipientSnapshotSchema.parse({
        kind: "pool",
        runnerKind: "internal",
        runnerId,
        poolId: text(pool.pool_id),
        poolSettlementAccount: {
          id: text(pool.account_id), poolId: text(pool.pool_id), bankCode: text(pool.bank_code),
          accountNumber: text(pool.account_number), accountName: text(pool.account_name),
          resolvedAt: millis(pool.resolved_at), createdBy: text(pool.created_by), createdAt: millis(pool.created_at),
        },
      });
    }
    const account = await one(this.db, sql`
      SELECT bank_code, account_number, account_name, verified_at FROM payout_accounts
      WHERE participant_id = ${runnerId} AND revoked_at IS NULL LIMIT 1
    `);
    if (!account) return null;
    return RunRecipientSnapshotSchema.parse({
      kind: "participant", runnerKind: "gig", runnerId,
      payoutAccount: {
        bankCode: text(account.bank_code), accountNumber: text(account.account_number),
        accountName: text(account.account_name), verifiedAt: millis(account.verified_at),
      },
    });
  }

  async completedAssignment(assignmentId: string): Promise<CompletedRunnerAssignment | null> {
    const assignment = await one(this.db, sql`
      SELECT a.id AS assignment_id, a.trip_id, a.runner_id, a.runner_channel, a.runner_payable_kobo,
        t.leg, t.completed_at,
        COALESCE(origin.market_id, (
          SELECT c.market_id FROM fulfillment_plan_groups pg
          JOIN fulfillment_carts c ON c.delivery_group_id = pg.delivery_group_id
          WHERE pg.plan_id = t.plan_id ORDER BY c.market_id, c.cart_id LIMIT 1
        )) AS market_id
      FROM dispatch_assignments a
      JOIN fulfillment_trips t ON t.id = a.trip_id
      LEFT JOIN logistics_routes r ON r.id = t.route_id AND r.version = t.route_version
      LEFT JOIN logistics_network_points origin ON origin.id = r.origin_point_id
      WHERE a.id = ${assignmentId} AND t.status = 'completed' AND t.completed_at IS NOT NULL
        AND t.leg IN ('first-mile', 'second-mile', 'last-mile')
        AND (
          t.leg <> 'second-mile' OR NOT EXISTS (
            SELECT 1 FROM packaging_discrepancies discrepancy
            WHERE discrepancy.status = 'open' AND discrepancy.cart_id IN (
              SELECT membership.cart_id FROM fulfillment_trip_pallets trip_pallet
              JOIN second_mile_load_carts membership ON membership.load_id = trip_pallet.load_id
              WHERE trip_pallet.trip_id = t.id
              UNION
              SELECT membership.cart_id FROM second_mile_load_carts membership
              WHERE membership.load_id = t.second_mile_load_id
            )
          )
        )
      LIMIT 1
    `);
    if (!assignment) return null;
    const leg = text(assignment.leg) as AutomaticRunnerLeg;
    const action = leg === "first-mile" ? "sortation-receipt" : leg === "second-mile" ? null : "delivery";
    const evidence = await rows(this.db, sql`
      SELECT e.id, e.action, e.photo_refs, e.occurred_at, e.recorded_at
      FROM custody_events e
      WHERE e.trip_id = ${text(assignment.trip_id)} AND e.confirmation_state = 'confirmed'
        AND (${action}::text IS NULL OR ${action} = 'delivery' AND e.action IN ('delivery', 'collection') OR e.action = ${action})
      ORDER BY e.occurred_at, e.id
    `);
    if (evidence.length === 0) return null;
    const runnerId = text(assignment.runner_id);
    const channel = text(assignment.runner_channel) as "internal" | "gig";
    const marketId = text(assignment.market_id);
    const recipient = await this.recipientFor(runnerId, channel, marketId);
    if (!recipient) return null;
    return {
      assignmentId,
      tripId: text(assignment.trip_id),
      marketId,
      leg,
      runnerId,
      runnerChannel: channel,
      acceptedRunnerPayableKobo: numeric(assignment.runner_payable_kobo),
      completedAt: millis(assignment.completed_at),
      recipient,
      evidenceSnapshot: evidence.map((event) => ({
        id: text(event.id),
        action: text(event.action),
        photoRefs: event.photo_refs,
        occurredAt: millis(event.occurred_at),
        recordedAt: millis(event.recorded_at),
      })),
    };
  }

  async cancelledAssignment(input: { assignmentId: string; cancellationAmountKobo: number; cancelledAt: number }): Promise<CompletedRunnerAssignment | null> {
    if (!Number.isSafeInteger(input.cancellationAmountKobo) || input.cancellationAmountKobo <= 0) return null;
    const assignment = await one(this.db, sql`
      SELECT a.id AS assignment_id, a.trip_id, a.runner_id, a.runner_channel, t.leg,
        offer.id AS offer_id, offer.route_snapshot,
        COALESCE(origin.market_id, (
          SELECT c.market_id FROM fulfillment_plan_groups pg
          JOIN fulfillment_carts c ON c.delivery_group_id = pg.delivery_group_id
          WHERE pg.plan_id = t.plan_id ORDER BY c.market_id, c.cart_id LIMIT 1
        )) AS market_id
      FROM dispatch_assignments a
      JOIN fulfillment_trips t ON t.id = a.trip_id AND t.status = 'cancelled' AND t.started_at IS NULL
      JOIN dispatch_offers offer ON offer.id = a.offer_id AND offer.status = 'accepted'
      LEFT JOIN logistics_routes r ON r.id = t.route_id AND r.version = t.route_version
      LEFT JOIN logistics_network_points origin ON origin.id = r.origin_point_id
      WHERE a.id = ${input.assignmentId} AND t.leg = 'second-mile'
      LIMIT 1
    `);
    if (!assignment) return null;
    const routeSnapshot = parsed(assignment.route_snapshot as Record<string, unknown>);
    const earning = routeSnapshot.earningSnapshot as Record<string, unknown> | undefined;
    if (numeric(earning?.cancellationAmountKobo) !== input.cancellationAmountKobo) return null;
    const runnerId = text(assignment.runner_id);
    const channel = text(assignment.runner_channel) as "internal" | "gig";
    const marketId = text(assignment.market_id);
    const recipient = await this.recipientFor(runnerId, channel, marketId);
    if (!recipient) return null;
    return {
      assignmentId: input.assignmentId,
      tripId: text(assignment.trip_id),
      marketId,
      leg: "second-mile",
      runnerId,
      runnerChannel: channel,
      acceptedRunnerPayableKobo: input.cancellationAmountKobo,
      completedAt: input.cancelledAt,
      recipient,
      evidenceSnapshot: { kind: "accepted-unstarted-cancellation", offerId: text(assignment.offer_id), cancelledAt: input.cancelledAt },
      obligation: "cancellation",
    };
  }

  async commitLegSettlement(record: FulfillmentLegSettlement): Promise<{ record: FulfillmentLegSettlement; idempotent: boolean }> {
    return this.db.transaction(async (tx) => {
      const inserted = await rows(tx, sql`
        INSERT INTO fulfillment_leg_settlements (
          id, assignment_id, trip_id, market_id, leg, runner_id, runner_channel, recipient_kind, recipient_id,
          recipient_snapshot, accepted_runner_payable_kobo, inputs, outcome, provider_leg, evidence_snapshot,
          completed_at, last_execution_status, created_at, updated_at
        ) VALUES (
          ${record.id}, ${record.assignmentId}, ${record.tripId}, ${record.marketId}, ${record.leg}, ${record.runnerId},
          ${record.runnerChannel}, ${record.recipientKind}, ${record.recipientId}, ${JSON.stringify(record.recipientSnapshot)}::jsonb,
          ${record.acceptedRunnerPayableKobo}, ${JSON.stringify(record.inputs)}::jsonb, ${JSON.stringify(record.outcome)}::jsonb,
          ${JSON.stringify(record.providerLeg)}::jsonb, ${JSON.stringify(record.evidenceSnapshot)}::jsonb,
          ${date(record.completedAt)}, 'earned', now(), now()
        ) ON CONFLICT (assignment_id) DO NOTHING RETURNING id
      `);
      const storedRow = await one(tx, sql`SELECT * FROM fulfillment_leg_settlements WHERE assignment_id = ${record.assignmentId} LIMIT 1`);
      if (!storedRow) throw new FulfillmentPayoutError("settlement-not-durable", "Runner leg Settlement was not persisted");
      const stored = settlementFromRow(storedRow);
      if (stored.id !== record.id || canonicalJson(stored.inputs) !== canonicalJson(record.inputs) || canonicalJson(stored.providerLeg) !== canonicalJson(record.providerLeg)) {
        throw new FulfillmentPayoutError("settlement-conflict", "Assignment already has a different immutable Settlement");
      }
      if (inserted.length > 0) {
        for (const entry of fulfillmentSettlementLedger(record)) {
          await tx.execute(sql`
            INSERT INTO fulfillment_ledger_entries (
              id, settlement_id, account, party_id, debit_kobo, credit_kobo, memo
            ) VALUES (
              ${entry.id}, ${entry.settlementId}, ${entry.account}, ${entry.partyId ?? null},
              ${entry.debitKobo}, ${entry.creditKobo}, ${entry.memo}
            )
          `);
        }
      }
      return { record: stored, idempotent: inserted.length === 0 };
    });
  }

  async saveSchedule(schedule: WeeklyPayoutSchedule): Promise<void> {
    await this.db.execute(sql`
      INSERT INTO fulfillment_payout_schedules (
        id, version, market_id, channel, time_zone, cutoff_weekday, cutoff_hour, cutoff_minute,
        processing_weekday, processing_hour, processing_minute, effective_from
      ) VALUES (
        ${schedule.id}, ${schedule.version}, ${schedule.marketId}, ${schedule.channel}, ${schedule.timeZone},
        ${schedule.cutoffWeekday}, ${schedule.cutoffHour}, ${schedule.cutoffMinute}, ${schedule.processingWeekday},
        ${schedule.processingHour}, ${schedule.processingMinute}, ${date(schedule.effectiveFrom)}
      )
    `);
  }

  private async activeSchedules(executor: Executor, now: Date): Promise<Map<string, WeeklyPayoutSchedule>> {
    const configured = await rows(executor, sql`
      SELECT * FROM fulfillment_payout_schedules WHERE effective_from <= ${date(now)}
      ORDER BY market_id, channel, effective_from DESC, version DESC
    `);
    const schedules = new Map<string, WeeklyPayoutSchedule>();
    for (const row of configured) {
      const schedule = scheduleFromRow(row);
      const key = `${schedule.marketId}:${schedule.channel}`;
      if (!schedules.has(key)) schedules.set(key, schedule);
    }
    return schedules;
  }

  private async lockedEligibleSettlements(executor: Executor, now: Date): Promise<FulfillmentLegSettlement[]> {
    const result = await rows(executor, sql`
      SELECT * FROM fulfillment_leg_settlements
      WHERE last_execution_status IN ('earned', 'failed') AND completed_at <= ${date(now)}
      ORDER BY completed_at, id LIMIT 1000 FOR UPDATE
    `);
    return result.map(settlementFromRow);
  }

  async commitDueCycles(now: Date, cadence: "same-day" | "weekly" = "weekly"): Promise<number> {
    return this.db.transaction(async (tx) => {
      const schedules = await this.activeSchedules(tx, now);
      const eligible = await this.lockedEligibleSettlements(tx, now);
      const groups = new Map<string, {
        schedule: WeeklyPayoutSchedule;
        period: WeeklyPayoutPeriod;
        records: FulfillmentLegSettlement[];
      }>();
      let committed = 0;
      for (const record of eligible) {
        if (cadence === "same-day" && record.leg !== "second-mile") continue;
        if (cadence === "weekly" && record.leg === "second-mile") continue;
        if (record.leg === "second-mile") {
          const cycleId = `fulfillment-payment-immediate:${record.id}`;
          const inserted = await rows(tx, sql`
            INSERT INTO fulfillment_payout_cycles (
              id, market_id, channel, recipient_kind, recipient_id, schedule_id, schedule_version, schedule_snapshot,
              period_start, cutoff_at, process_at, total_kobo, status
            ) VALUES (
              ${cycleId}, ${record.marketId}, ${record.runnerChannel}, ${record.recipientKind}, ${record.recipientId},
              ${`same-day:${record.marketId}:${record.runnerChannel}`}, 1, ${JSON.stringify({ mode: "same-day", perTrip: true })}::jsonb,
              ${date(record.completedAt)}, ${date(now)}, ${date(now)}, ${record.outcome.runnerKobo}, 'committed'
            ) ON CONFLICT DO NOTHING RETURNING id
          `);
          if (inserted.length === 0) continue;
          await tx.execute(sql`
            INSERT INTO fulfillment_payout_cycle_legs (cycle_id, settlement_id, amount_kobo, status)
            VALUES (${cycleId}, ${record.id}, ${record.outcome.runnerKobo}, 'pending')
          `);
          await tx.execute(sql`
            UPDATE fulfillment_leg_settlements
            SET last_execution_status = 'pending', last_execution_error = NULL, updated_at = now()
            WHERE id = ${record.id}
          `);
          const request = fulfillmentPaymentRequest(record);
          const outboxId = `outbox:fulfillment-payment:${cycleId}:${record.id}`;
          await tx.execute(sql`
            INSERT INTO fulfillment_outbox (
              id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at
            ) VALUES (
              ${outboxId}, 'fulfillment-payout-cycle', ${cycleId}, 'fulfillment.payment.dispatch-requested',
              ${`fulfillment.payment.dispatch-requested:${cycleId}:${record.id}`}, ${JSON.stringify(request)}::jsonb,
              'pending', ${date(now)}
            )
          `);
          committed += 1;
          continue;
        }
        const schedule = schedules.get(`${record.marketId}:${record.runnerChannel}`) ?? defaultScheduleFor(record.marketId, record.runnerChannel);
        const period = weeklyPayoutPeriod(schedule, now);
        if (!period || record.completedAt > period.cutoffAt.getTime()) continue;
        const key = [record.marketId, record.runnerChannel, record.recipientKind, record.recipientId, period.cutoffAt.getTime()].join(":");
        const group = groups.get(key) ?? { schedule, period, records: [] };
        group.records.push(record);
        groups.set(key, group);
      }
      for (const group of groups.values()) {
        const first = group.records[0]!;
        const totalKobo = group.records.reduce((sum, record) => sum + record.outcome.runnerKobo, 0);
        if (!Number.isSafeInteger(totalKobo) || totalKobo <= 0) throw new FulfillmentPayoutError("cycle-total-invalid", "Payout cycle total exceeds safe integer kobo");
        const cycleId = `fulfillment-payout-cycle:${first.marketId}:${first.runnerChannel}:${first.recipientKind}:${first.recipientId}:${group.period.cutoffAt.getTime()}`;
        const inserted = await rows(tx, sql`
          INSERT INTO fulfillment_payout_cycles (
            id, market_id, channel, recipient_kind, recipient_id, schedule_id, schedule_version, schedule_snapshot,
            period_start, cutoff_at, process_at, total_kobo, status
          ) VALUES (
            ${cycleId}, ${first.marketId}, ${first.runnerChannel}, ${first.recipientKind}, ${first.recipientId},
            ${group.schedule.id}, ${group.schedule.version}, ${JSON.stringify(group.schedule)}::jsonb,
            ${date(group.period.periodStart)}, ${date(group.period.cutoffAt)}, ${date(group.period.processAt)}, ${totalKobo}, 'committed'
          ) ON CONFLICT DO NOTHING RETURNING id
        `);
        if (inserted.length === 0) continue;
        for (const record of group.records) {
          await tx.execute(sql`
            INSERT INTO fulfillment_payout_cycle_legs (cycle_id, settlement_id, amount_kobo, status)
            VALUES (${cycleId}, ${record.id}, ${record.outcome.runnerKobo}, 'pending')
          `);
          await tx.execute(sql`
            UPDATE fulfillment_leg_settlements
            SET last_execution_status = 'pending', last_execution_error = NULL, updated_at = now()
            WHERE id = ${record.id}
          `);
          const request = fulfillmentPaymentRequest(record);
          const outboxId = `outbox:fulfillment-payment:${cycleId}:${record.id}`;
          await tx.execute(sql`
            INSERT INTO fulfillment_outbox (
              id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at
            ) VALUES (
              ${outboxId}, 'fulfillment-payout-cycle', ${cycleId}, 'fulfillment.payment.dispatch-requested',
              ${`fulfillment.payment.dispatch-requested:${cycleId}:${record.id}`}, ${JSON.stringify(request)}::jsonb,
              'pending', ${date(group.period.processAt)}
            )
          `);
        }
        committed += 1;
      }
      return committed;
    });
  }

  async pendingPaymentOutbox(now: Date, limit: number): Promise<FulfillmentOutboxMessage[]> {
    const result = await rows(this.db, sql`
      SELECT id, aggregate_id, dedupe_key, payload FROM fulfillment_outbox
      WHERE event_type = 'fulfillment.payment.dispatch-requested' AND status = 'pending' AND available_at <= ${date(now)}
      ORDER BY created_at, id LIMIT ${limit}
    `);
    return result.map((row) => ({
      id: text(row.id),
      aggregateId: text(row.aggregate_id),
      dedupeKey: text(row.dedupe_key),
      payload: parsed(row.payload) as PaymentDispatchRequested,
    }));
  }

  async markOutboxPublished(outboxId: string, now: Date): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`
        UPDATE fulfillment_outbox SET status = 'published', attempts = attempts + 1, last_error = NULL,
          published_at = ${date(now)} WHERE id = ${outboxId} AND status = 'pending'
      `);
      await tx.execute(sql`
        UPDATE fulfillment_payout_cycles c SET status = 'enqueued', updated_at = ${date(now)}
        FROM fulfillment_outbox o
        WHERE o.id = ${outboxId} AND c.id = o.aggregate_id AND c.status = 'committed'
      `);
    });
  }

  async markOutboxFailed(outboxId: string, error: string, now: Date): Promise<void> {
    await this.db.execute(sql`
      UPDATE fulfillment_outbox SET attempts = attempts + 1, last_error = ${error},
        available_at = ${date(now.getTime() + 30_000)} WHERE id = ${outboxId} AND status = 'pending'
    `);
  }
}
