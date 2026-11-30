import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  BuyerCollectionSchema,
  CalibratedScaleSchema,
  MobilityVerificationSchema,
  MusterAssignmentSchema,
  MusterPointMeasurementSchema,
  MusterPointReceiptSchema,
  ParticipantCapabilitySchema,
  PlatformDeliveryPayableSchema,
  ReservedGoodsClearanceSchema,
  TripAuctionOfferSchema,
  TripAuctionSelectionSchema,
  type RevalidationAlert,
} from "@market-runs/proto";
import {
  buyerCollections,
  calibratedScales,
  liveRuns,
  mobilityVerifications,
  musterAssignments,
  musterPointMeasurements,
  musterPointReceipts,
  musterPointStaffScopes,
  opsUsers,
  participantCapabilities,
  platformDeliveryPayables,
  reservedGoodsClearances,
  revalidationAlerts,
  tripAuctionOffers,
  tripAuctionSelections,
} from "../../../infra/drizzle/schema.js";
import type { createDatabase } from "./db.js";
import type { NotificationScheduleSnapshot, NotificationScheduleSource } from "./scheduler.js";

type Database = ReturnType<typeof createDatabase>["db"];
const SCHEDULE_SCAN_LIMIT = 1000;
const millis = (value: Date | null): number | null => value?.getTime() ?? null;

/** Reads authoritative registry/archive state; notification rows remain the only delivery decision here. */
export class PostgresNotificationScheduleSource implements NotificationScheduleSource {
  constructor(private readonly db: Database) {}

  async load(_now: Date): Promise<NotificationScheduleSnapshot> {
    const [
      operators,
      offerRows,
      selectionRows,
      assignmentRows,
      receiptRows,
      collectionRows,
      measurementRows,
      mobilityRows,
      clearanceRows,
      scaleRows,
      staffRows,
      suspensionRows,
      payableRows,
    ] = await Promise.all([
      this.db.select({ id: opsUsers.id }).from(opsUsers).where(and(inArray(opsUsers.role, ["operator", "admin"]), eq(opsUsers.banned, false))).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select({ offer: tripAuctionOffers, buyerId: liveRuns.buyerId }).from(tripAuctionOffers).innerJoin(liveRuns, eq(tripAuctionOffers.runId, liveRuns.runId)).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select().from(tripAuctionSelections).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select({ assignment: musterAssignments, buyerId: liveRuns.buyerId }).from(musterAssignments).innerJoin(liveRuns, eq(musterAssignments.runId, liveRuns.runId)).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select({ receipt: musterPointReceipts, buyerId: liveRuns.buyerId, runnerId: liveRuns.runnerId }).from(musterPointReceipts).innerJoin(liveRuns, eq(musterPointReceipts.runId, liveRuns.runId)).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select({ collection: buyerCollections, buyerId: liveRuns.buyerId, runnerId: liveRuns.runnerId }).from(buyerCollections).innerJoin(liveRuns, eq(buyerCollections.runId, liveRuns.runId)).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select({ measurement: musterPointMeasurements, buyerId: liveRuns.buyerId, runnerId: liveRuns.runnerId }).from(musterPointMeasurements).innerJoin(liveRuns, eq(musterPointMeasurements.runId, liveRuns.runId)).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select().from(mobilityVerifications).where(and(inArray(mobilityVerifications.status, ["approved", "expired"]), isNotNull(mobilityVerifications.revalidationDueAt))).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select().from(reservedGoodsClearances).where(and(inArray(reservedGoodsClearances.status, ["approved", "expired"]), isNotNull(reservedGoodsClearances.revalidationDueAt))).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select().from(calibratedScales).where(eq(calibratedScales.active, true)).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select({ pointId: musterPointStaffScopes.pointId, operatorId: musterPointStaffScopes.operatorId }).from(musterPointStaffScopes).where(and(eq(musterPointStaffScopes.active, true), isNull(musterPointStaffScopes.revokedAt))).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select().from(participantCapabilities).where(and(eq(participantCapabilities.capability, "seller"), isNotNull(participantCapabilities.suspendedAt))).limit(SCHEDULE_SCAN_LIMIT),
      this.db.select().from(platformDeliveryPayables).limit(SCHEDULE_SCAN_LIMIT),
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
      offers: offerRows.map((row) => ({
        buyerId: row.buyerId,
        offer: TripAuctionOfferSchema.parse({
          ...row.offer,
          createdAt: row.offer.createdAt.getTime(),
          expiresAt: row.offer.expiresAt.getTime(),
          selectedAt: millis(row.offer.selectedAt),
        }),
      })),
      selections: selectionRows.map((row) => TripAuctionSelectionSchema.parse({
        runId: row.runId,
        offerId: row.offerId,
        buyerId: row.buyerId,
        runnerId: row.runnerId,
        runnerKind: row.runnerKind,
        deliveryPriceKobo: row.deliveryPriceKobo,
        funding: {
          selectedPriceKobo: row.deliveryPriceKobo,
          heldDeliveryKobo: row.heldDeliveryKobo,
          requiredTopUpKobo: row.requiredTopUpKobo,
          overHoldKobo: row.overHoldKobo,
        },
        recipient: row.recipientSnapshot,
        selectedAt: row.selectedAt.getTime(),
      })),
      assignments: assignmentRows.map((row) => ({
        buyerId: row.buyerId,
        assignment: MusterAssignmentSchema.parse({
          ...row.assignment,
          poolId: row.assignment.poolId,
          recipient: row.assignment.recipientSnapshot,
          acceptedAt: row.assignment.acceptedAt.getTime(),
        }),
      })),
      receipts: receiptRows.map((row) => {
        if (!row.runnerId) throw new Error(`Muster Receipt ${row.receipt.runId} has no assigned Runner attribution`);
        return {
          buyerId: row.buyerId,
          runnerId: row.runnerId,
          receipt: MusterPointReceiptSchema.parse({ ...row.receipt, receivedAt: row.receipt.receivedAt.getTime() }),
        };
      }),
      collections: collectionRows.map((row) => {
        if (!row.runnerId) throw new Error(`Buyer Collection ${row.collection.runId} has no assigned Runner attribution`);
        return {
          buyerId: row.buyerId,
          runnerId: row.runnerId,
          collection: BuyerCollectionSchema.parse({ ...row.collection, collectedAt: row.collection.collectedAt.getTime() }),
        };
      }),
      measurements: measurementRows.map((row) => {
        if (!row.runnerId) throw new Error(`Muster Measurement ${row.measurement.id} has no assigned Runner attribution`);
        return {
          buyerId: row.buyerId,
          runnerId: row.runnerId,
          measurement: MusterPointMeasurementSchema.parse({ ...row.measurement, measuredAt: row.measurement.measuredAt.getTime() }),
        };
      }),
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
      payables: payableRows.map((row) => PlatformDeliveryPayableSchema.parse({
        ...row,
        poolId: row.poolId,
        recipient: row.recipientSnapshot,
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
