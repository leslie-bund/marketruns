import { describe, expect, it } from "vitest";
import {
  buildRunnerLegSettlement,
  configureWeeklyPayoutSchedule,
  defaultScheduleFor,
  fulfillmentPaymentRequest,
  fulfillmentSettlementLedger,
  runWeeklyPayoutScheduler,
  settleCompletedRunnerAssignment,
  weeklyPayoutPeriod,
  type CompletedRunnerAssignment,
  type FulfillmentLegSettlement,
  type FulfillmentOutboxMessage,
  type FulfillmentPayoutStore,
  type WeeklyPayoutSchedule,
} from "../src/logistics/payouts.js";
import type { RunRecipientSnapshot } from "@market-runs/proto";

function recipient(channel: "internal" | "gig", runnerId = "runner:1"): RunRecipientSnapshot {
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
          accountName: "Lagos Runner Pool",
          resolvedAt: 1,
          createdBy: "ops:1",
          createdAt: 1,
        },
      }
    : {
        kind: "participant",
        runnerKind: "gig",
        runnerId,
        payoutAccount: {
          bankCode: "058",
          accountNumber: "0123456789",
          accountName: "Gig Runner",
          verifiedAt: 1,
        },
      };
}

function assignment(overrides: Partial<CompletedRunnerAssignment> = {}): CompletedRunnerAssignment {
  return {
    assignmentId: "assignment:1",
    tripId: "trip:1",
    marketId: "market:lagos",
    leg: "first-mile",
    runnerId: "runner:1",
    runnerChannel: "internal",
    acceptedRunnerPayableKobo: 2_500,
    completedAt: Date.parse("2026-12-12T12:00:00Z"),
    recipient: recipient("internal"),
    evidenceSnapshot: [{ id: "custody:1", photoRefs: ["r2://custody/1"] }],
    ...overrides,
  };
}

class FakePayoutStore implements FulfillmentPayoutStore {
  readonly assignments = new Map<string, CompletedRunnerAssignment>();
  readonly settlements = new Map<string, FulfillmentLegSettlement>();
  readonly outbox = new Map<string, FulfillmentOutboxMessage & { status: "pending" | "published"; cycleId: string }>();
  readonly schedules: WeeklyPayoutSchedule[] = [];
  readonly cycleKeys = new Set<string>();
  commitCount = 0;

  async completedAssignment(assignmentId: string) {
    return this.assignments.get(assignmentId) ?? null;
  }

  async commitLegSettlement(record: FulfillmentLegSettlement) {
    const existing = this.settlements.get(record.assignmentId);
    if (existing) return { record: existing, idempotent: true };
    this.settlements.set(record.assignmentId, structuredClone(record));
    return { record, idempotent: false };
  }

  async commitDueCycles(now: Date) {
    this.commitCount += 1;
    let committed = 0;
    const groups = new Map<string, FulfillmentLegSettlement[]>();
    for (const record of this.settlements.values()) {
      if (record.lastExecutionStatus !== "earned" && record.lastExecutionStatus !== "failed") continue;
      const schedule = defaultScheduleFor(record.marketId, record.runnerChannel);
      const period = weeklyPayoutPeriod(schedule, now);
      if (!period || record.completedAt > period.cutoffAt.getTime()) continue;
      const key = `${record.recipientId}:${period.cutoffAt.toISOString()}`;
      const group = groups.get(key) ?? [];
      group.push(record);
      groups.set(key, group);
    }
    for (const [key, records] of groups) {
      if (this.cycleKeys.has(key)) continue;
      this.cycleKeys.add(key);
      const cycleId = `cycle:${key}`;
      for (const record of records) {
        record.lastExecutionStatus = "pending";
        const outboxId = `outbox:${cycleId}:${record.id}`;
        this.outbox.set(outboxId, {
          id: outboxId,
          aggregateId: cycleId,
          cycleId,
          dedupeKey: outboxId,
          payload: fulfillmentPaymentRequest(record),
          status: "pending",
        });
      }
      committed += 1;
    }
    return committed;
  }

  async pendingPaymentOutbox() {
    return [...this.outbox.values()].filter((message) => message.status === "pending");
  }

  async markOutboxPublished(outboxId: string) {
    const message = this.outbox.get(outboxId);
    if (message) message.status = "published";
  }

  async markOutboxFailed() {}

  async saveSchedule(schedule: WeeklyPayoutSchedule) {
    this.schedules.push(schedule);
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

describe("canonical fulfillment Runner leg Settlement", () => {
  it("uses the accepted fixed First-Mile consignment payable with no buyer capture or refund", async () => {
    const store = new FakePayoutStore();
    store.assignments.set("assignment:1", assignment());
    const { record, idempotent } = await settleCompletedRunnerAssignment(store, "assignment:1");

    expect(idempotent).toBe(false);
    expect(record.inputs).toMatchObject({
      mode: "completed",
      sellers: [],
      runnerDeliveryBasisKobo: 2_500,
      buyerDeliveryChargeKobo: 0,
      platformDeliveryFundingKobo: 2_500,
      buyerHoldKobo: 0,
      deliveryMarginKobo: 0,
    });
    expect(record.outcome).toMatchObject({ runnerKobo: 2_500, buyerRefundKobo: 0, sellers: [] });
    expect(record.providerLeg).toMatchObject({ account: "runner", partyId: "runner:1", amountKobo: 2_500 });
    expect(fulfillmentPaymentRequest(record).legs).toHaveLength(1);
  });

  it("preserves one optimized Last-Mile trip payable and writes a balanced automatic ledger", () => {
    const record = buildRunnerLegSettlement(assignment({
      leg: "last-mile",
      runnerChannel: "gig",
      recipient: recipient("gig"),
      acceptedRunnerPayableKobo: 9_000,
    }));
    const ledger = fulfillmentSettlementLedger(record);
    const debit = ledger.reduce((sum, entry) => sum + entry.debitKobo, 0);
    const credit = ledger.reduce((sum, entry) => sum + entry.creditKobo, 0);

    expect(record.outcome.runnerKobo).toBe(9_000);
    expect(record.recipientKind).toBe("participant");
    expect(record.recipientId).toBe("runner:1");
    expect(debit).toBe(credit);
    expect(debit).toBe(18_000);
    expect(ledger.every((entry) => (entry.debitKobo > 0) !== (entry.creditKobo > 0))).toBe(true);
  });

  it("keeps pool and gig recipients distinct and settles fixed Second-Mile trips", () => {
    const pool = buildRunnerLegSettlement(assignment());
    const gig = buildRunnerLegSettlement(assignment({ runnerChannel: "gig", recipient: recipient("gig") }));
    const secondMile = buildRunnerLegSettlement(assignment({ leg: "second-mile", acceptedRunnerPayableKobo: 7_500 }));
    expect(pool.recipientSnapshot).toMatchObject({ kind: "pool", poolId: "pool:lagos" });
    expect(pool.recipientId).toBe("pool:lagos");
    expect(gig.recipientSnapshot).toMatchObject({ kind: "participant", runnerId: "runner:1" });
    expect(secondMile.outcome.runnerKobo).toBe(7_500);
    expect(secondMile.providerLeg.memo).toBe("Second-Mile Runner Trip same-day settlement");
  });
});

describe("weekly fulfillment payout scheduling", () => {
  it("uses Sunday Africa/Lagos cutoff and Monday processing by default", () => {
    const schedule = defaultScheduleFor("market:lagos", "internal");
    const before = weeklyPayoutPeriod(schedule, new Date("2026-12-13T22:59:30Z"));
    const due = weeklyPayoutPeriod(schedule, new Date("2026-12-13T23:30:00Z"));

    expect(before).toBeNull();
    expect(due?.cutoffAt.toISOString()).toBe("2026-12-13T22:59:00.000Z");
    expect(due?.processAt.toISOString()).toBe("2026-12-13T23:00:00.000Z");
    expect(due?.periodStart.toISOString()).toBe("2026-12-06T22:59:00.000Z");
  });

  it("persists only prospective versioned schedule changes", async () => {
    const store = new FakePayoutStore();
    const schedule = { ...defaultScheduleFor("market:lagos", "gig"), id: "schedule:2", version: 2, effectiveFrom: Date.parse("2026-12-20T00:00:00Z") };
    await configureWeeklyPayoutSchedule(store, schedule, new Date("2026-12-14T00:00:00Z"));
    expect(store.schedules).toEqual([schedule]);
    await expect(configureWeeklyPayoutSchedule(store, { ...schedule, version: 3 }, new Date("2026-12-21T00:00:00Z"))).rejects.toThrow("future");
  });

  it("commits cycles before enqueue and retries the same durable outbox after failure", async () => {
    const store = new FakePayoutStore();
    const record = buildRunnerLegSettlement(assignment());
    store.settlements.set(record.assignmentId, record);
    const sent: unknown[] = [];

    const failed = await runWeeklyPayoutScheduler(store, queue(sent, true), new Date("2026-12-13T23:30:00Z"));
    expect(failed).toMatchObject({ cyclesCommitted: 1, outboxAttempted: 1, published: 0, failed: 1 });
    expect(sent).toHaveLength(0);
    expect([...store.outbox.values()][0]?.status).toBe("pending");

    const retried = await runWeeklyPayoutScheduler(store, queue(sent), new Date("2026-12-13T23:30:00Z"));
    expect(retried).toMatchObject({ cyclesCommitted: 0, outboxAttempted: 1, published: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(sent[0]))).toMatchObject({
      settlementRecordId: record.id,
      idempotencyKey: `settlement:${record.id}`,
      legs: [{ amountKobo: 2_500 }],
    });
  });

  it("rolls a failed Dispatch forward without changing its idempotency key or rolling sent legs", async () => {
    const store = new FakePayoutStore();
    const failedRecord = buildRunnerLegSettlement(assignment());
    const sentRecord = buildRunnerLegSettlement(assignment({ assignmentId: "assignment:2", tripId: "trip:2" }));
    store.settlements.set(failedRecord.assignmentId, failedRecord);
    store.settlements.set(sentRecord.assignmentId, sentRecord);
    const firstSent: unknown[] = [];
    await runWeeklyPayoutScheduler(store, queue(firstSent), new Date("2026-12-13T23:30:00Z"));
    failedRecord.lastExecutionStatus = "failed";
    sentRecord.lastExecutionStatus = "sent";

    const secondSent: unknown[] = [];
    const rollover = await runWeeklyPayoutScheduler(store, queue(secondSent), new Date("2026-12-20T23:30:00Z"));
    const firstPayload = JSON.parse(String(firstSent.find((body) => String(body).includes(failedRecord.id))));
    const secondPayload = JSON.parse(String(secondSent[0]));

    expect(rollover.cyclesCommitted).toBe(1);
    expect(secondSent).toHaveLength(1);
    expect(secondPayload.settlementRecordId).toBe(failedRecord.id);
    expect(secondPayload.idempotencyKey).toBe(firstPayload.idempotencyKey);
    expect(secondPayload.idempotencyKey).not.toBe(`settlement:${sentRecord.id}`);
  });
});
