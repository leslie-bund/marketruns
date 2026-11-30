import { z } from "zod";
import {
  BuyerCollectionSchema,
  MusterAssignmentSchema,
  MusterCustodyNotificationDataSchema,
  MusterPointMeasurementSchema,
  MusterPointReceiptSchema,
  NotificationTransitionSchema,
  ParticipantCapabilitySchema,
  PlatformDeliveryPayableNotificationDataSchema,
  PlatformDeliveryPayableSchema,
  RevalidationAlertSchema,
  RevalidationNotificationDataSchema,
  RunnerRiskAlertSchema,
  TripAuctionOfferSchema,
  TripAuctionSelectionSchema,
  type NotificationCategory,
  type RevalidationAlert,
} from "@market-runs/proto";
import type { NotificationDraft } from "./drafts.js";

const opsRecipientIds = z.array(z.string().min(1)).max(100).default([]);
const buyerAttribution = { buyerId: z.string().min(1) } as const;
const runAttribution = { ...buyerAttribution, runnerId: z.string().min(1) } as const;

/** Trusted worker inputs. Recipient attribution comes from the emitter or worker-side Ops authorization lookups, never a client. */
export const OperationalNotificationEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("trip-auction.offer-recorded"), ...buyerAttribution, offer: TripAuctionOfferSchema }),
  z.object({ type: z.literal("trip-auction.selection-recorded"), selection: TripAuctionSelectionSchema }),
  z.object({ type: z.literal("trip-auction.offer-expired"), ...buyerAttribution, offer: TripAuctionOfferSchema }),
  z.object({ type: z.literal("muster.assignment-recorded"), ...buyerAttribution, assignment: MusterAssignmentSchema }),
  z.object({ type: z.literal("muster.receipt-recorded"), ...runAttribution, receipt: MusterPointReceiptSchema }),
  z.object({ type: z.literal("muster.collection-ready"), ...buyerAttribution, receipt: MusterPointReceiptSchema }),
  z.object({ type: z.literal("muster.collection-reminder"), ...buyerAttribution, receipt: MusterPointReceiptSchema }),
  z.object({ type: z.literal("muster.collection-escalation"), receipt: MusterPointReceiptSchema, opsRecipientIds }),
  z.object({ type: z.literal("muster.collection-recorded"), ...runAttribution, collection: BuyerCollectionSchema }),
  z.object({ type: z.literal("muster.measurement-recorded"), ...runAttribution, measurement: MusterPointMeasurementSchema }),
  z.object({
    type: z.literal("runner.risk-alerted"),
    alert: RunnerRiskAlertSchema,
    runnerContactParticipantId: z.string().min(1),
    opsRecipientIds,
  }),
  z.object({
    type: z.literal("revalidation.alerted"),
    alert: RevalidationAlertSchema,
    participantId: z.string().min(1).optional(),
    dueAt: z.number().int().nonnegative().nullable().optional(),
  }),
  z.object({
    type: z.literal("participant-capability.suspended"),
    capability: ParticipantCapabilitySchema,
    opsRecipientIds,
  }),
  z.object({
    type: z.literal("platform-delivery-payable.attention"),
    payable: PlatformDeliveryPayableSchema,
    opsRecipientIds,
  }),
]);
export type OperationalNotificationEvent = z.infer<typeof OperationalNotificationEventSchema>;

function recipients(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value) && value !== "anonymous" && value !== "buyer:anonymous" && value !== "platform"))];
}

function notificationDraft(
  sourceEventId: string,
  event: OperationalNotificationEvent,
  recipientId: string,
  dedupeKey: string,
  occurredAt: number,
  content: {
    category?: NotificationCategory;
    title: string;
    body: string;
    deepLink: string;
    data: Record<string, unknown>;
    email?: "receipt" | "security";
  },
): NotificationDraft {
  return NotificationTransitionSchema.parse({
    sourceEventId,
    sourceEventType: event.type,
    recipientId,
    dedupeKey: `${dedupeKey}:${recipientId}`,
    category: content.category ?? "marketplace",
    title: content.title,
    body: content.body,
    deepLink: content.deepLink,
    data: content.data,
    occurredAt,
    ...(content.email ? { email: content.email } : {}),
  });
}

function operationalDrafts(
  sourceEventId: string,
  event: OperationalNotificationEvent,
  dedupeKey: string,
  occurredAt: number,
  recipientContent: Array<{
    recipientId: string | null | undefined;
    category?: NotificationCategory;
    title: string;
    body: string;
    deepLink: string;
    data: Record<string, unknown>;
    email?: "receipt" | "security";
  }>,
): NotificationDraft[] {
  return recipientContent.flatMap((content) => content.recipientId && recipients([content.recipientId]).length === 1
    ? [notificationDraft(sourceEventId, event, content.recipientId, dedupeKey, occurredAt, {
        ...(content.category ? { category: content.category } : {}),
        title: content.title,
        body: content.body,
        deepLink: content.deepLink,
        data: content.data,
        ...(content.email ? { email: content.email } : {}),
      })]
    : []);
}

function runLink(runId: string, role: "buyer" | "runner", extra: Record<string, string | number> = {}): string {
  const parameters = new URLSearchParams({ runId, ...Object.fromEntries(Object.entries(extra).map(([key, value]) => [key, String(value)])) });
  return `${role === "buyer" ? "/buyer/run" : "/runner"}?${parameters.toString()}`;
}

function opsRunLink(runId: string, runnerId?: string, contactParticipantId?: string): string {
  const parameters = new URLSearchParams({ runId });
  if (runnerId) parameters.set("runnerId", runnerId);
  if (contactParticipantId) parameters.set("contactParticipantId", contactParticipantId);
  return `/runs?${parameters.toString()}`;
}

function revalidationDraft(sourceEventId: string, occurredAt: number, event: Extract<OperationalNotificationEvent, { type: "revalidation.alerted" }>): NotificationDraft[] {
  const { alert } = event;
  const data = RevalidationNotificationDataSchema.parse({
    subjectType: alert.subjectType,
    subjectId: alert.subjectId,
    threshold: alert.threshold,
    dueAt: event.dueAt,
  });
  const subject = alert.subjectType === "mobility-verification"
    ? "Mobility Verification"
    : alert.subjectType === "reserved-goods-clearance" ? "Reserved Goods clearance" : "Scale calibration";
  const timing = alert.threshold === "overdue" ? "is overdue" : `requires attention at the ${alert.threshold.replace("-", " ")} threshold`;
  const participantId = event.participantId ?? (alert.subjectType === "mobility-verification" ? alert.subjectId : undefined);
  const isOps = alert.subjectType === "scale-calibration" || participantId !== undefined && alert.recipientId !== participantId;
  const deepLink = alert.subjectType === "mobility-verification"
    ? isOps ? `/participants?participantId=${encodeURIComponent(alert.subjectId)}&mobilityVerification=revalidation` : "/runner"
    : alert.subjectType === "reserved-goods-clearance"
      ? isOps ? `/participants?participantId=${encodeURIComponent(participantId ?? alert.recipientId)}&reservedGoodsClearanceId=${encodeURIComponent(alert.subjectId)}` : "/seller"
      : `/markets?scaleId=${encodeURIComponent(alert.subjectId)}`;
  return operationalDrafts(sourceEventId, event, `revalidation:${alert.id}`, occurredAt, [{
    recipientId: alert.recipientId,
    category: "system",
    title: `${subject} revalidation`,
    body: `${subject} ${timing}.`,
    deepLink,
    data,
  }]);
}

/** Maps only trusted ADR-0033–0037 inputs and allowlists every persisted data field. */
export function mapOperationalEvent(sourceEventId: string, occurredAt: number, input: unknown): NotificationDraft[] {
  const parsed = OperationalNotificationEventSchema.safeParse(input);
  if (!parsed.success) throw new Error(`unsupported operational notification event: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  const event = parsed.data;
  switch (event.type) {
    case "trip-auction.offer-recorded":
    case "trip-auction.offer-expired": {
      const expired = event.type === "trip-auction.offer-expired";
      const action = expired ? "expired" : "recorded";
      return operationalDrafts(sourceEventId, event, `trip-auction.offer-${action}:${event.offer.id}`, occurredAt, [
        {
          recipientId: event.buyerId,
          title: expired ? "Private Run offer expired" : "New private Run offer",
          body: expired ? "The offer expired without automatic Runner selection." : "A Runner made a private delivery offer for your Run.",
          deepLink: runLink(event.offer.runId, "buyer", { offerId: event.offer.id }),
          data: { runId: event.offer.runId, offerId: event.offer.id, runnerId: event.offer.runnerId, deliveryPriceKobo: event.offer.deliveryPriceKobo, expiresAt: event.offer.expiresAt },
        },
        {
          recipientId: event.offer.runnerId,
          title: expired ? "Your Run offer expired" : "Your private Run offer is binding",
          body: expired ? "Your offer expired; no automatic assignment was made." : "Only you and the buyer can see this offer.",
          deepLink: runLink(event.offer.runId, "runner", { offerId: event.offer.id }),
          data: { runId: event.offer.runId, offerId: event.offer.id, deliveryPriceKobo: event.offer.deliveryPriceKobo, expiresAt: event.offer.expiresAt },
        },
      ]);
    }
    case "trip-auction.selection-recorded": {
      const { selection } = event;
      const data = { runId: selection.runId, offerId: selection.offerId, runnerId: selection.runnerId, deliveryPriceKobo: selection.deliveryPriceKobo };
      return operationalDrafts(sourceEventId, event, `trip-auction.selection-recorded:${selection.runId}`, selection.selectedAt, [
        { recipientId: selection.buyerId, title: "Runner selected", body: "Your selected Runner is assigned to the Run.", deepLink: runLink(selection.runId, "buyer", { offerId: selection.offerId }), data },
        { recipientId: selection.runnerId, title: "Run offer selected", body: "The buyer selected your private offer.", deepLink: runLink(selection.runId, "runner", { offerId: selection.offerId }), data },
      ]);
    }
    case "muster.assignment-recorded": {
      const { assignment } = event;
      const data = { runId: assignment.runId, marketId: assignment.marketId, runnerId: assignment.runnerId };
      return operationalDrafts(sourceEventId, event, `muster.assignment:${assignment.runId}`, assignment.acceptedAt, [
        { recipientId: assignment.runnerId, title: "Muster Point Run assigned", body: "You are assigned to deliver this Run to its Muster Point.", deepLink: runLink(assignment.runId, "runner"), data },
        { recipientId: event.buyerId, title: "Muster Point Runner assigned", body: "A Runner assignment has been recorded for your Muster Point Run.", deepLink: runLink(assignment.runId, "buyer"), data },
      ]);
    }
    case "muster.receipt-recorded": {
      const { receipt } = event;
      const data = MusterCustodyNotificationDataSchema.parse({ runId: receipt.runId, cartId: receipt.cartId, pointId: receipt.pointId });
      return operationalDrafts(sourceEventId, event, `muster.receipt:${receipt.runId}`, receipt.receivedAt, [
        { recipientId: event.buyerId, title: "Muster Point Receipt confirmed", body: "Authorized point staff received your goods with fresh photo evidence.", deepLink: runLink(receipt.runId, "buyer", { pointId: receipt.pointId }), data },
        { recipientId: event.runnerId, title: "Muster Point Receipt confirmed", body: "The point confirmed receipt; Buyer Collection remains a separate custody event.", deepLink: runLink(receipt.runId, "runner", { pointId: receipt.pointId }), data },
      ]);
    }
    case "muster.collection-ready": {
      const { receipt } = event;
      return operationalDrafts(sourceEventId, event, `muster.collection-ready:${receipt.runId}`, receipt.receivedAt, [{
        recipientId: event.buyerId,
        title: "Your cart is ready for collection",
        body: "Your goods are ready at the Muster Point. Collection requires a fresh challenge and photo.",
        deepLink: runLink(receipt.runId, "buyer", { pointId: receipt.pointId }),
        data: MusterCustodyNotificationDataSchema.parse({ runId: receipt.runId, cartId: receipt.cartId, pointId: receipt.pointId }),
      }]);
    }
    case "muster.collection-reminder": {
      const { receipt } = event;
      return operationalDrafts(sourceEventId, event, `muster.collection-reminder-24h:${receipt.runId}`, occurredAt, [{
        recipientId: event.buyerId,
        category: "system",
        title: "Collection reminder: 24 hours",
        body: "Your goods remain at the Muster Point. Elapsed time has not collected, returned, or disposed of them.",
        deepLink: runLink(receipt.runId, "buyer", { pointId: receipt.pointId }),
        data: MusterCustodyNotificationDataSchema.parse({ runId: receipt.runId, cartId: receipt.cartId, pointId: receipt.pointId }),
      }]);
    }
    case "muster.collection-escalation": {
      const { receipt } = event;
      const data = MusterCustodyNotificationDataSchema.parse({ runId: receipt.runId, cartId: receipt.cartId, pointId: receipt.pointId });
      return operationalDrafts(sourceEventId, event, `muster.collection-escalation-72h:${receipt.runId}`, occurredAt, event.opsRecipientIds.map((recipientId) => ({
        recipientId,
        category: "system" as const,
        title: "Uncollected Muster cart: 72 hours",
        body: "Review uncollected point custody. No automatic collection, return, resale, or disposal occurred.",
        deepLink: opsRunLink(receipt.runId),
        data,
      })));
    }
    case "muster.collection-recorded": {
      const { collection } = event;
      const data = MusterCustodyNotificationDataSchema.parse({ runId: collection.runId, pointId: collection.pointId });
      return operationalDrafts(sourceEventId, event, `muster.collection:${collection.runId}`, collection.collectedAt, [
        { recipientId: event.buyerId, title: "Buyer Collection confirmed", body: "Collection was confirmed with a fresh challenge and photo.", deepLink: runLink(collection.runId, "buyer", { pointId: collection.pointId }), data },
        { recipientId: event.runnerId, title: "Buyer Collection confirmed", body: "The later point-to-buyer custody event is complete.", deepLink: runLink(collection.runId, "runner", { pointId: collection.pointId }), data },
      ]);
    }
    case "muster.measurement-recorded": {
      const { measurement } = event;
      const data = {
        ...MusterCustodyNotificationDataSchema.parse({ runId: measurement.runId, pointId: measurement.pointId, measurementId: measurement.id }),
        totalActualWeightKg: measurement.totalActualWeightKg,
        scaleId: measurement.scaleId,
      };
      return operationalDrafts(sourceEventId, event, `muster.measurement:${measurement.id}`, measurement.measuredAt, [
        { recipientId: event.buyerId, title: "Muster Point measurement recorded", body: `Actual measured weight: ${measurement.totalActualWeightKg} kg. This does not change your quote or Settlement.`, deepLink: runLink(measurement.runId, "buyer", { measurementId: measurement.id }), data },
        { recipientId: event.runnerId, title: "Muster Point measurement recorded", body: `Actual measured weight: ${measurement.totalActualWeightKg} kg.`, deepLink: runLink(measurement.runId, "runner", { measurementId: measurement.id }), data },
      ]);
    }
    case "runner.risk-alerted": {
      const { alert } = event;
      const presence = alert.kind === "presence-lost";
      const base = { runId: alert.runId, runnerId: alert.runnerId, kind: alert.kind };
      return operationalDrafts(sourceEventId, event, `runner.risk:${alert.id}`, alert.observedAt, [
        {
          recipientId: alert.runnerId,
          category: "system",
          title: presence ? "Run Presence needs attention" : "Run battery needs attention",
          body: presence ? "Presence was lost during your assigned Run. No automatic reassignment was made." : "Battery crossed below 50% during your assigned Run. No automatic reassignment or Settlement change was made.",
          deepLink: runLink(alert.runId, "runner", { runnerId: alert.runnerId, contactParticipantId: event.runnerContactParticipantId }),
          data: { ...base, contactParticipantId: event.runnerContactParticipantId },
        },
        ...event.opsRecipientIds.map((recipientId) => ({
          recipientId,
          category: "system" as const,
          title: presence ? "Assigned Run Presence risk" : "Assigned Run battery risk",
          body: presence ? "Review the assigned Run and authorized Runner contact. No automatic reassignment was made." : "Review the assigned Run and authorized Runner contact. No Settlement change was made.",
          deepLink: opsRunLink(alert.runId, alert.runnerId, alert.runnerId),
          data: { ...base, contactParticipantId: alert.runnerId },
        })),
      ]);
    }
    case "revalidation.alerted":
      return revalidationDraft(sourceEventId, occurredAt, event);
    case "participant-capability.suspended": {
      const { capability } = event;
      if (capability.capability !== "seller" || capability.suspendedAt == null) return [];
      const data = { participantId: capability.participantId, capability: capability.capability, suspendedAt: capability.suspendedAt };
      return operationalDrafts(sourceEventId, event, `seller.suspension:${capability.participantId}:${capability.suspendedAt}`, capability.suspendedAt, [
        { recipientId: capability.participantId, category: "security", title: "Seller capability suspended", body: "New Seller work is blocked across your Stores. Existing obligations require explicit Ops handling.", deepLink: "/seller", data, email: "security" },
        ...event.opsRecipientIds.map((recipientId) => ({ recipientId, category: "security" as const, title: "Seller suspension requires review", body: "Review accepted Products and in-flight Run obligations explicitly; they were not automatically cancelled.", deepLink: `/participants?participantId=${encodeURIComponent(capability.participantId)}&capability=seller`, data })),
      ]);
    }
    case "platform-delivery-payable.attention": {
      const { payable } = event;
      const data = PlatformDeliveryPayableNotificationDataSchema.parse({ payableId: payable.id, runId: payable.runId, amountKobo: payable.amountKobo, status: payable.status });
      const resolved = payable.status === "resolved";
      return operationalDrafts(sourceEventId, event, `platform-delivery-payable:${payable.id}:${payable.status}`, payable.updatedAt, event.opsRecipientIds.map((recipientId) => ({
        recipientId,
        category: "payment" as const,
        title: resolved ? "Platform Delivery Payable resolved" : "Unpaid Platform Delivery Payable",
        body: resolved ? "Reviewed manual resolution evidence is recorded. Settlement was not rewritten." : "Manual review and resolution are required. No automatic provider Dispatch was created.",
        deepLink: `/payments?payableId=${encodeURIComponent(payable.id)}&runId=${encodeURIComponent(payable.runId)}`,
        data,
      })));
    }
  }
}

export function operationalEventFromRevalidationAlert(alert: RevalidationAlert, dueAt?: number | null, participantId?: string): Extract<OperationalNotificationEvent, { type: "revalidation.alerted" }> {
  return { type: "revalidation.alerted", alert, ...(dueAt !== undefined ? { dueAt } : {}), ...(participantId ? { participantId } : {}) };
}
