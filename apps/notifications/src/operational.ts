import { z } from "zod";
import {
  NotificationTransitionSchema,
  ParticipantCapabilitySchema,
  RevalidationAlertSchema,
  RevalidationNotificationDataSchema,
  RunnerRiskAlertSchema,
  type NotificationCategory,
  type RevalidationAlert,
} from "@market-runs/proto";
import type { NotificationDraft } from "./drafts.js";

const opsRecipientIds = z.array(z.string().min(1)).max(100).default([]);

/** Trusted worker inputs. Recipient attribution comes from the emitter or worker-side Ops authorization lookups, never a client. */
export const OperationalNotificationEventSchema = z.discriminatedUnion("type", [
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

function runLink(_runId: string, role: "buyer" | "runner", _extra: Record<string, string | number> = {}): string {
  return role === "buyer" ? "/buyer/fulfillment" : "/runner/trips";
}

function opsRunLink(runId: string, runnerId?: string, contactParticipantId?: string): string {
  const parameters = new URLSearchParams({ runId });
  if (runnerId) parameters.set("runnerId", runnerId);
  if (contactParticipantId) parameters.set("contactParticipantId", contactParticipantId);
  return `/logistics?${parameters.toString()}`;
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
  }
}


export function operationalEventFromRevalidationAlert(alert: RevalidationAlert, dueAt?: number | null, participantId?: string): Extract<OperationalNotificationEvent, { type: "revalidation.alerted" }> {
  return { type: "revalidation.alerted", alert, ...(dueAt !== undefined ? { dueAt } : {}), ...(participantId ? { participantId } : {}) };
}
