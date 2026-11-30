import type {
  BuyerCollection,
  CalibratedScale,
  MobilityVerification,
  MusterAssignment,
  MusterPointMeasurement,
  MusterPointReceipt,
  ParticipantCapability,
  PlatformDeliveryPayable,
  ReservedGoodsClearance,
  RevalidationAlert,
  RevalidationAlertThreshold,
  TripAuctionOffer,
  TripAuctionSelection,
} from "@market-runs/proto";
import type { NotificationDraft } from "./drafts.js";
import { deliverNotifications } from "./consumer.js";
import { mapOperationalEvent, operationalEventFromRevalidationAlert, type OperationalNotificationEvent } from "./operational.js";
import type { NotificationProviders } from "./provider.js";
import type { NotificationStore } from "./store.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const REVALIDATION_THRESHOLDS: Array<{ threshold: RevalidationAlertThreshold; offsetMs: number }> = [
  { threshold: "30-days", offsetMs: 30 * DAY_MS },
  { threshold: "7-days", offsetMs: 7 * DAY_MS },
  { threshold: "1-day", offsetMs: DAY_MS },
  { threshold: "overdue", offsetMs: 0 },
];

export interface NotificationScheduleSnapshot {
  operatorIds: string[];
  offers: Array<{ offer: TripAuctionOffer; buyerId: string }>;
  selections: TripAuctionSelection[];
  assignments: Array<{ assignment: MusterAssignment; buyerId: string }>;
  receipts: Array<{ receipt: MusterPointReceipt; buyerId: string; runnerId: string }>;
  collections: Array<{ collection: BuyerCollection; buyerId: string; runnerId: string }>;
  measurements: Array<{ measurement: MusterPointMeasurement; buyerId: string; runnerId: string }>;
  mobilityVerifications: MobilityVerification[];
  reservedGoodsClearances: ReservedGoodsClearance[];
  scales: CalibratedScale[];
  scaleRecipientIds: Record<string, string[]>;
  sellerSuspensions: ParticipantCapability[];
  payables: PlatformDeliveryPayable[];
}

export interface NotificationScheduleSource {
  load(now: Date): Promise<NotificationScheduleSnapshot>;
  recordRevalidationAlerts(alerts: RevalidationAlert[]): Promise<void>;
}

export interface ScheduledNotificationPlan {
  drafts: NotificationDraft[];
  revalidationAlerts: RevalidationAlert[];
}

export function revalidationThresholdsDue(dueAt: number, now: number): RevalidationAlertThreshold[] {
  return REVALIDATION_THRESHOLDS.filter(({ offsetMs }) => now >= dueAt - offsetMs).map(({ threshold }) => threshold);
}

function scheduledSourceEventId(event: OperationalNotificationEvent, entityId: string): string {
  return `schedule:${event.type}:${entityId}`;
}

function mapScheduled(plans: NotificationDraft[], event: OperationalNotificationEvent, entityId: string, occurredAt: number): void {
  plans.push(...mapOperationalEvent(scheduledSourceEventId(event, entityId), occurredAt, event));
}

function revalidationPlan(
  drafts: NotificationDraft[],
  alerts: RevalidationAlert[],
  now: number,
  subjectType: RevalidationAlert["subjectType"],
  subjectId: string,
  dueAt: number,
  recipientIds: string[],
  participantId?: string,
): void {
  for (const threshold of revalidationThresholdsDue(dueAt, now)) {
    for (const recipientId of new Set(recipientIds)) {
      const alert: RevalidationAlert = {
        id: `revalidation:${subjectType}:${subjectId}:${threshold}:${recipientId}`,
        subjectType,
        subjectId,
        threshold,
        recipientId,
        occurredAt: now,
      };
      alerts.push(alert);
      const event = operationalEventFromRevalidationAlert(alert, dueAt, participantId);
      mapScheduled(drafts, event, alert.id, now);
    }
  }
}

/** Rebuilds due mappings from durable state; notification and alert uniqueness absorbs cron/queue overlap. */
export function scheduledNotificationDrafts(snapshot: NotificationScheduleSnapshot, now: number): ScheduledNotificationPlan {
  const drafts: NotificationDraft[] = [];
  const revalidationAlerts: RevalidationAlert[] = [];

  for (const { offer, buyerId } of snapshot.offers) {
    const offered: OperationalNotificationEvent = { type: "trip-auction.offer-recorded", buyerId, offer };
    mapScheduled(drafts, offered, offer.id, offer.createdAt);
    if (offer.status !== "selected" && (offer.status === "expired" || offer.expiresAt <= now)) {
      const expired: OperationalNotificationEvent = { type: "trip-auction.offer-expired", buyerId, offer: { ...offer, status: "expired" } };
      mapScheduled(drafts, expired, offer.id, offer.expiresAt);
    }
  }
  for (const selection of snapshot.selections) {
    mapScheduled(drafts, { type: "trip-auction.selection-recorded", selection }, selection.runId, selection.selectedAt);
  }
  for (const { assignment, buyerId } of snapshot.assignments) {
    mapScheduled(drafts, { type: "muster.assignment-recorded", buyerId, assignment }, assignment.runId, assignment.acceptedAt);
  }

  const collectedRunIds = new Set(snapshot.collections.map(({ collection }) => collection.runId));
  for (const { receipt, buyerId, runnerId } of snapshot.receipts) {
    mapScheduled(drafts, { type: "muster.receipt-recorded", buyerId, runnerId, receipt }, receipt.runId, receipt.receivedAt);
    mapScheduled(drafts, { type: "muster.collection-ready", buyerId, receipt }, receipt.runId, receipt.receivedAt);
    if (!collectedRunIds.has(receipt.runId) && now >= receipt.receivedAt + DAY_MS) {
      mapScheduled(drafts, { type: "muster.collection-reminder", buyerId, receipt }, receipt.runId, receipt.receivedAt + DAY_MS);
    }
    if (!collectedRunIds.has(receipt.runId) && now >= receipt.receivedAt + 3 * DAY_MS) {
      mapScheduled(drafts, { type: "muster.collection-escalation", receipt, opsRecipientIds: snapshot.operatorIds }, receipt.runId, receipt.receivedAt + 3 * DAY_MS);
    }
  }
  for (const { collection, buyerId, runnerId } of snapshot.collections) {
    mapScheduled(drafts, { type: "muster.collection-recorded", buyerId, runnerId, collection }, collection.runId, collection.collectedAt);
  }
  for (const { measurement, buyerId, runnerId } of snapshot.measurements) {
    mapScheduled(drafts, { type: "muster.measurement-recorded", buyerId, runnerId, measurement }, measurement.id, measurement.measuredAt);
  }

  for (const verification of snapshot.mobilityVerifications) {
    if (verification.revalidationDueAt != null && ["approved", "expired"].includes(verification.status)) {
      revalidationPlan(drafts, revalidationAlerts, now, "mobility-verification", verification.participantId, verification.revalidationDueAt, [verification.participantId, ...snapshot.operatorIds], verification.participantId);
    }
  }
  for (const clearance of snapshot.reservedGoodsClearances) {
    if (clearance.revalidationDueAt != null && ["approved", "expired"].includes(clearance.status)) {
      revalidationPlan(drafts, revalidationAlerts, now, "reserved-goods-clearance", clearance.id, clearance.revalidationDueAt, [clearance.sellerParticipantId, ...snapshot.operatorIds], clearance.sellerParticipantId);
    }
  }
  for (const scale of snapshot.scales) {
    if (scale.active) {
      revalidationPlan(drafts, revalidationAlerts, now, "scale-calibration", scale.id, scale.calibrationDueAt, [...snapshot.operatorIds, ...(snapshot.scaleRecipientIds[scale.id] ?? [])]);
    }
  }
  for (const capability of snapshot.sellerSuspensions) {
    if (capability.capability === "seller" && capability.suspendedAt != null) {
      mapScheduled(drafts, { type: "participant-capability.suspended", capability, opsRecipientIds: snapshot.operatorIds }, `${capability.participantId}:${capability.suspendedAt}`, capability.suspendedAt);
    }
  }
  for (const payable of snapshot.payables) {
    mapScheduled(drafts, { type: "platform-delivery-payable.attention", payable, opsRecipientIds: snapshot.operatorIds }, `${payable.id}:${payable.status}:${payable.updatedAt}`, payable.updatedAt);
  }

  return { drafts, revalidationAlerts };
}

/** Cron has no queue message to retry: durable rows/outbox remain pending and the next cron drains them. */
export async function processScheduledNotifications(
  source: NotificationScheduleSource,
  store: NotificationStore,
  providers: NotificationProviders,
  now = new Date(),
): Promise<{ drafts: number; revalidationAlerts: number; retry: boolean }> {
  const snapshot = await source.load(now);
  const plan = scheduledNotificationDrafts(snapshot, now.getTime());
  await source.recordRevalidationAlerts(plan.revalidationAlerts);
  const notifications = await store.ingest(plan.drafts);
  const delivery = await deliverNotifications(store, providers, notifications, now.getTime(), 5, true);
  return { drafts: plan.drafts.length, revalidationAlerts: plan.revalidationAlerts.length, retry: delivery.retry };
}
