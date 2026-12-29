import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  CalibratedScaleSchema,
  MobilityVerificationSchema,
  ParticipantCapabilitySchema,
  ReservedGoodsClearanceSchema,
  type RevalidationAlert,
} from "@market-runs/proto";
import {
  calibratedScales,
  mobilityVerifications,
  musterPointStaffScopes,
  opsUsers,
  participantCapabilities,
  reservedGoodsClearances,
  revalidationAlerts,
} from "../../../infra/drizzle/schema.js";
import type { createDatabase } from "./db.js";
import type { NotificationScheduleSnapshot, NotificationScheduleSource } from "./scheduler.js";

type Database = ReturnType<typeof createDatabase>["db"];
const SCHEDULE_SCAN_LIMIT = 1000;
const millis = (value: Date | null): number | null => value?.getTime() ?? null;

export class PostgresNotificationScheduleSource implements NotificationScheduleSource {
  constructor(private readonly db: Database) {}

  async load(_now: Date): Promise<NotificationScheduleSnapshot> {
    const [operators, mobilityRows, clearanceRows, scaleRows, staffRows, suspensionRows] = await Promise.all([
      this.db.select({ id: opsUsers.id }).from(opsUsers).where(and(inArray(opsUsers.role, ["operator", "admin"]), eq(opsUsers.banned, false))).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select().from(mobilityVerifications).where(and(inArray(mobilityVerifications.status, ["approved", "expired"]), isNotNull(mobilityVerifications.revalidationDueAt))).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select().from(reservedGoodsClearances).where(and(inArray(reservedGoodsClearances.status, ["approved", "expired"]), isNotNull(reservedGoodsClearances.revalidationDueAt))).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select().from(calibratedScales).where(eq(calibratedScales.active, true)).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select({ pointId: musterPointStaffScopes.pointId, operatorId: musterPointStaffScopes.operatorId }).from(musterPointStaffScopes).where(and(eq(musterPointStaffScopes.active, true), isNull(musterPointStaffScopes.revokedAt))).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select().from(participantCapabilities).where(and(eq(participantCapabilities.capability, "seller"), isNotNull(participantCapabilities.suspendedAt))).limit(SCHEDULE_SCAN_LIMIT),
    ]);

    const scalePointIds = new Map(scaleRows.map((scale) => [scale.id, scale.pointId]));
    const scaleRecipientIds: Record<string, string[]> = {};
    for (const staff of staffRows) {
      for (const [scaleId, pointId] of scalePointIds) {
        if (pointId === staff.pointId) (scaleRecipientIds[scaleId] ??= []).push(staff.operatorId);
      }
    }

    return {
      operatorIds: operators.map(({ id }) => id),
      mobilityVerifications: mobilityRows.map((row) => MobilityVerificationSchema.parse({
        ...row,
        submittedAt: millis(row.submittedAt),
        reviewedAt: millis(row.reviewedAt),
        revalidationDueAt: millis(row.revalidationDueAt),
        updatedAt: row.updatedAt.getTime(),
      })),
      reservedGoodsClearances: clearanceRows.map((row) => ReservedGoodsClearanceSchema.parse({
        ...row,
        submittedAt: row.submittedAt.getTime(),
        reviewedAt: millis(row.reviewedAt),
        revalidationDueAt: millis(row.revalidationDueAt),
        updatedAt: row.updatedAt.getTime(),
      })),
      scales: scaleRows.map((row) => CalibratedScaleSchema.parse({
        ...row,
        calibrationDueAt: row.calibrationDueAt.getTime(),
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
      })),
      scaleRecipientIds,
      sellerSuspensions: suspensionRows.map((row) => ParticipantCapabilitySchema.parse({
        ...row,
        suspendedAt: millis(row.suspendedAt),
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
      })),
    };
  }

  async recordRevalidationAlerts(alerts: RevalidationAlert[]): Promise<void> {
    if (alerts.length === 0) return;
    await this.db.insert(revalidationAlerts).values(alerts.map((alert) => ({
      id: alert.id,
      subjectType: alert.subjectType,
      subjectId: alert.subjectId,
      threshold: alert.threshold,
      recipientId: alert.recipientId,
      occurredAt: new Date(alert.occurredAt),
    }))).onConflictDoNothing({
      target: [revalidationAlerts.subjectType, revalidationAlerts.subjectId, revalidationAlerts.threshold, revalidationAlerts.recipientId],
    });
  }
}
