import { describe, expect, it, vi } from "vitest";
import type { RevalidationAlert } from "@market-runs/proto";
import { MemoryNotificationStore } from "../src/memory-store.js";
import type { NotificationProviders } from "../src/provider.js";
import {
  processScheduledNotifications,
  revalidationThresholdsDue,
  scheduledNotificationDrafts,
  type NotificationScheduleSource,
  type NotificationScheduleSnapshot,
} from "../src/scheduler.js";
import {
  NOW,
  auctionOffer,
  emptyScheduleSnapshot,
  musterReceipt,
  platformPayable,
  sellerSuspension,
  tripSelection,
} from "./fixtures.js";

const DAY = 86_400_000;

function snapshot(overrides: Partial<NotificationScheduleSnapshot>): NotificationScheduleSnapshot {
  return { ...emptyScheduleSnapshot(), ...overrides };
}

function sourceWith(value: NotificationScheduleSnapshot): NotificationScheduleSource & { recorded: RevalidationAlert[][] } {
  const recorded: RevalidationAlert[][] = [];
  return {
    recorded,
    load: vi.fn(async () => value),
    recordRevalidationAlerts: vi.fn(async (alerts: RevalidationAlert[]) => { recorded.push(alerts); }),
  };
}

describe("scheduled notification thresholds", () => {
  it("emits each 30/7/1/overdue threshold exactly at its boundary", () => {
    const dueAt = NOW + 30 * DAY;
    expect(revalidationThresholdsDue(dueAt, NOW - 1)).toEqual([]);
    expect(revalidationThresholdsDue(dueAt, NOW)).toEqual(["30-days"]);
    expect(revalidationThresholdsDue(dueAt, dueAt - 7 * DAY)).toEqual(["30-days", "7-days"]);
    expect(revalidationThresholdsDue(dueAt, dueAt - DAY)).toEqual(["30-days", "7-days", "1-day"]);
    expect(revalidationThresholdsDue(dueAt, dueAt)).toEqual(["30-days", "7-days", "1-day", "overdue"]);
  });

  it("notifies Participant and Ops for Mobility/Reserved Goods and point staff for scales", () => {
    const plan = scheduledNotificationDrafts(snapshot({
      operatorIds: ["ops-user-1"],
      mobilityVerifications: [{
        participantId: "runner:1",
        transportMode: "motorcycle",
        status: "approved",
        evidenceRefs: ["evidence:mobility-private"],
        submittedAt: NOW - DAY,
        reviewedBy: "ops:admin",
        reviewedAt: NOW - DAY,
        revalidationDueAt: NOW + 30 * DAY,
        updatedAt: NOW,
      }],
      reservedGoodsClearances: [{
        id: "clearance:1",
        sellerParticipantId: "seller:1",
        reservedGoodsId: "goods:1",
        status: "approved",
        evidenceRefs: ["evidence:clearance-private"],
        submittedAt: NOW - DAY,
        reviewedBy: "ops:admin",
        reviewedAt: NOW - DAY,
        revalidationDueAt: NOW + 7 * DAY,
        updatedAt: NOW,
      }],
      scales: [{ id: "scale:1", pointId: "point:1", assetTag: "Scale A", active: true, calibrationDueAt: NOW + DAY, createdAt: NOW, updatedAt: NOW }],
      scaleRecipientIds: { "scale:1": ["ops-point-staff"] },
    }), NOW);

    expect(plan.revalidationAlerts).toHaveLength(12);
    expect(plan.revalidationAlerts.filter((alert) => alert.subjectType === "mobility-verification").map((alert) => alert.recipientId)).toEqual(["runner:1", "ops-user-1"]);
    expect([...new Set(plan.revalidationAlerts.filter((alert) => alert.subjectType === "reserved-goods-clearance").map((alert) => alert.recipientId))]).toEqual(["seller:1", "ops-user-1"]);
    expect([...new Set(plan.revalidationAlerts.filter((alert) => alert.subjectType === "scale-calibration").map((alert) => alert.recipientId))]).toEqual(["ops-user-1", "ops-point-staff"]);
    expect(new Set(plan.revalidationAlerts.map((alert) => alert.id)).size).toBe(12);
    expect(plan.revalidationAlerts.filter((alert) => alert.subjectType === "reserved-goods-clearance" && alert.recipientId === "seller:1").map((alert) => alert.threshold)).toEqual(["30-days", "7-days"]);
    expect(plan.revalidationAlerts.filter((alert) => alert.subjectType === "scale-calibration" && alert.recipientId === "ops-point-staff").map((alert) => alert.threshold)).toEqual(["30-days", "7-days", "1-day"]);
    expect(JSON.stringify(plan.drafts)).not.toContain("evidence:");
    expect(plan.drafts.every((draft) => draft.data.threshold !== undefined && draft.data.dueAt !== undefined)).toBe(true);
  });

  it("does not revalidate revoked/inactive subjects", () => {
    const plan = scheduledNotificationDrafts(snapshot({
      mobilityVerifications: [{ participantId: "runner:1", transportMode: "car", status: "revoked", evidenceRefs: [], revalidationDueAt: NOW, updatedAt: NOW }],
      scales: [{ id: "scale:1", pointId: "point:1", assetTag: "Scale A", active: false, calibrationDueAt: NOW, createdAt: NOW, updatedAt: NOW }],
    }), NOW);
    expect(plan.drafts).toEqual([]);
    expect(plan.revalidationAlerts).toEqual([]);
  });
});

describe("scheduled auction and Muster reconciliation", () => {
  it("expires only unselected offers and dedupes queue/cron mappings by entity", () => {
    const expired = scheduledNotificationDrafts(snapshot({
      offers: [{ offer: auctionOffer({ expiresAt: NOW - 1 }), buyerId: "buyer:1" }],
    }), NOW);
    expect(expired.drafts.map((draft) => draft.sourceEventType)).toEqual([
      "trip-auction.offer-recorded", "trip-auction.offer-recorded",
      "trip-auction.offer-expired", "trip-auction.offer-expired",
    ]);

    const selected = scheduledNotificationDrafts(snapshot({
      offers: [{ offer: auctionOffer({ status: "selected", selectedAt: NOW - 1, expiresAt: NOW - 1 }), buyerId: "buyer:1" }],
      selections: [tripSelection()],
    }), NOW);
    expect(selected.drafts.some((draft) => draft.sourceEventType === "trip-auction.offer-expired")).toBe(false);
    expect(selected.drafts.filter((draft) => draft.sourceEventType === "trip-auction.selection-recorded")).toHaveLength(2);
  });

  it("sends a 24-hour reminder and 72-hour Ops escalation without changing custody", () => {
    const receipt = musterReceipt({ receivedAt: NOW - 72 * 60 * 60 * 1000 });
    const at24Hours = scheduledNotificationDrafts(snapshot({
      operatorIds: ["ops-user-1"],
      receipts: [{ receipt: { ...receipt, receivedAt: NOW - DAY }, buyerId: "buyer:1", runnerId: "runner:1" }],
    }), NOW);
    expect(at24Hours.drafts.filter((draft) => draft.sourceEventType === "muster.collection-reminder")).toHaveLength(1);
    expect(at24Hours.drafts.some((draft) => draft.sourceEventType === "muster.collection-escalation")).toBe(false);

    const at72Hours = scheduledNotificationDrafts(snapshot({
      operatorIds: ["ops-user-1"],
      receipts: [{ receipt, buyerId: "buyer:1", runnerId: "runner:1" }],
    }), NOW);
    const escalations = at72Hours.drafts.filter((draft) => draft.sourceEventType === "muster.collection-escalation");
    expect(escalations).toHaveLength(1);
    expect(escalations[0]).toMatchObject({ recipientId: "ops-user-1", deepLink: "/runs?runId=run%3A1" });
    expect(escalations[0]?.body).toContain("No automatic collection, return, resale, or disposal");
  });

  it("suppresses both follow-ups after actual Buyer Collection", () => {
    const receipt = musterReceipt({ receivedAt: NOW - 3 * DAY });
    const plan = scheduledNotificationDrafts(snapshot({
      operatorIds: ["ops-user-1"],
      receipts: [{ receipt, buyerId: "buyer:1", runnerId: "runner:1" }],
      collections: [{
        collection: {
          runId: "run:1",
          pointId: "point:1",
          challengeId: "challenge:collection-private",
          photoCaptureRef: "evidence:collection-private",
          collectedByParticipantId: "buyer:1",
          confirmedByOperatorId: "ops:staff",
          collectedAt: NOW,
        },
        buyerId: "buyer:1",
        runnerId: "runner:1",
      }],
    }), NOW);
    expect(plan.drafts.some((draft) => draft.sourceEventType === "muster.collection-reminder")).toBe(false);
    expect(plan.drafts.some((draft) => draft.sourceEventType === "muster.collection-escalation")).toBe(false);
    expect(plan.drafts.filter((draft) => draft.sourceEventType === "muster.collection-recorded")).toHaveLength(2);
    expect(JSON.stringify(plan.drafts)).not.toContain("evidence:collection-private");
  });
});

describe("scheduled durable delivery", () => {
  it("dedupes repeated cron passes across notifications, outbox, providers, and audit alerts", async () => {
    const source = sourceWith(snapshot({
      operatorIds: ["ops-user-1"],
      offers: [{ offer: auctionOffer(), buyerId: "buyer:1" }],
      mobilityVerifications: [{
        participantId: "runner:1",
        transportMode: "motorcycle",
        status: "approved",
        evidenceRefs: ["evidence:private"],
        reviewedBy: "ops:admin",
        reviewedAt: NOW,
        revalidationDueAt: NOW + 30 * DAY,
        updatedAt: NOW,
      }],
      sellerSuspensions: [sellerSuspension()],
      payables: [platformPayable()],
    }));
    const store = new MemoryNotificationStore();
    const providers: NotificationProviders = {
      websocket: vi.fn(async () => ({ kind: "delivered" as const })),
      email: vi.fn(async () => ({ kind: "delivered" as const })),
    };

    const first = await processScheduledNotifications(source, store, providers, new Date(NOW));
    const notificationCount = store.notifications.size;
    const outboxCount = store.outbox.size;
    const websocketCalls = vi.mocked(providers.websocket).mock.calls.length;
    const emailCalls = vi.mocked(providers.email).mock.calls.length;
    const second = await processScheduledNotifications(source, store, providers, new Date(NOW + 500));

    expect(first.drafts).toBeGreaterThan(0);
    expect(second.drafts).toBe(first.drafts);
    expect(store.notifications.size).toBe(notificationCount);
    expect(store.outbox.size).toBe(outboxCount);
    expect(providers.websocket).toHaveBeenCalledTimes(websocketCalls);
    expect(providers.email).toHaveBeenCalledTimes(emailCalls);
    expect(source.recorded[0]?.map((alert) => alert.id)).toEqual(source.recorded[1]?.map((alert) => alert.id));
    expect([...store.outbox.values()].every((row) => row.status === "delivered")).toBe(true);
  });

  it("keeps retryable scheduled delivery durable and honors availableAt", async () => {
    const source = sourceWith(snapshot({ offers: [{ offer: auctionOffer({ createdAt: NOW, expiresAt: NOW + 60_000 }), buyerId: "buyer:1" }] }));
    const store = new MemoryNotificationStore();
    const providers: NotificationProviders = {
      websocket: vi.fn()
        .mockResolvedValueOnce({ kind: "retry" as const, error: "temporary" })
        .mockResolvedValue({ kind: "delivered" as const }),
      email: vi.fn(async () => ({ kind: "delivered" as const })),
    };

    const first = await processScheduledNotifications(source, store, providers, new Date(NOW));
    expect(first.retry).toBe(true);
    expect([...store.outbox.values()].some((row) => row.status === "pending")).toBe(true);

    const early = await processScheduledNotifications(source, store, providers, new Date(NOW + 1_000));
    expect(early.retry).toBe(true);
    expect(providers.websocket).toHaveBeenCalledTimes(2);

    const drained = await processScheduledNotifications(source, store, providers, new Date(NOW + 15_000));
    expect(drained.retry).toBe(false);
    expect(providers.websocket).toHaveBeenCalledTimes(3);
    expect([...store.outbox.values()].every((row) => row.status === "delivered")).toBe(true);
  });
});
