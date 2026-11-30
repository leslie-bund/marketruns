import { z } from "zod";
import { TimestampSchema } from "./primitives.js";

const MusterGeoPointSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

export const MusterDeliveryChargePolicySchema = z.enum(["buyer", "platform"]);
export type MusterDeliveryChargePolicy = z.infer<typeof MusterDeliveryChargePolicySchema>;

export const MarketMusterPolicySchema = z.object({
  marketId: z.string().min(1),
  defaultChargePolicy: MusterDeliveryChargePolicySchema.default("buyer"),
  gigRunnersEligible: z.boolean().default(false),
  updatedBy: z.string().min(1),
  updatedAt: TimestampSchema,
});
export type MarketMusterPolicy = z.infer<typeof MarketMusterPolicySchema>;

export const MusterPointSchema = z.object({
  id: z.string().min(1),
  marketId: z.string().min(1),
  name: z.string().trim().min(1).max(200),
  location: MusterGeoPointSchema,
  partnerName: z.string().trim().min(1).max(200),
  partnerContactName: z.string().trim().min(1).max(120),
  partnerContactPhone: z.string().trim().min(1).max(40),
  partnerContactEmail: z.string().trim().email().optional(),
  collectionInstructions: z.string().trim().min(1).max(2000),
  chargePolicyOverride: MusterDeliveryChargePolicySchema.nullable().optional(),
  active: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type MusterPoint = z.infer<typeof MusterPointSchema>;

export const MusterPointSnapshotSchema = z.object({
  pointId: z.string().min(1),
  marketId: z.string().min(1),
  name: z.string().min(1),
  location: MusterGeoPointSchema,
  chargePolicy: MusterDeliveryChargePolicySchema,
  collectionInstructions: z.string().min(1),
});
export type MusterPointSnapshot = z.infer<typeof MusterPointSnapshotSchema>;

export const MusterPointStaffScopeSchema = z.object({
  id: z.string().min(1),
  pointId: z.string().min(1),
  operatorId: z.string().min(1),
  active: z.boolean(),
  scopedBy: z.string().min(1),
  createdAt: TimestampSchema,
  revokedAt: TimestampSchema.nullable().optional(),
});
export type MusterPointStaffScope = z.infer<typeof MusterPointStaffScopeSchema>;

export const MusterPointReceiptSchema = z.object({
  runId: z.string().min(1),
  cartId: z.string().min(1),
  pointId: z.string().min(1),
  challengeId: z.string().min(1),
  photoCaptureRef: z.string().min(1),
  receivedByOperatorId: z.string().min(1),
  receivedAt: TimestampSchema,
});
export type MusterPointReceipt = z.infer<typeof MusterPointReceiptSchema>;

export const BuyerCollectionSchema = z.object({
  runId: z.string().min(1),
  pointId: z.string().min(1),
  challengeId: z.string().min(1),
  photoCaptureRef: z.string().min(1),
  collectedByParticipantId: z.string().min(1).nullable().optional(),
  designatedReceiverName: z.string().trim().min(1).max(100).nullable().optional(),
  confirmedByOperatorId: z.string().min(1),
  collectedAt: TimestampSchema,
}).refine((value) => value.collectedByParticipantId != null || value.designatedReceiverName != null, {
  message: "Buyer Collection requires a buyer or designated receiver",
});
export type BuyerCollection = z.infer<typeof BuyerCollectionSchema>;

export const PackageMeasurementSchema = z.object({
  packageId: z.string().min(1),
  actualWeightKg: z.number().finite().positive(),
  dimensions: z.object({
    lengthCm: z.number().finite().positive(),
    widthCm: z.number().finite().positive(),
    heightCm: z.number().finite().positive(),
  }).optional(),
  notes: z.string().trim().min(1).max(1000).optional(),
});
export type PackageMeasurement = z.infer<typeof PackageMeasurementSchema>;

export const MusterPointMeasurementSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  pointId: z.string().min(1),
  packages: z.array(PackageMeasurementSchema).min(1),
  totalActualWeightKg: z.number().finite().positive(),
  scaleId: z.string().min(1),
  scaleDisplayCaptureRefs: z.array(z.string().min(1)).min(1),
  measuredByOperatorId: z.string().min(1),
  measuredAt: TimestampSchema,
  notes: z.string().trim().min(1).max(2000).optional(),
}).superRefine((measurement, context) => {
  const total = measurement.packages.reduce((sum, entry) => sum + entry.actualWeightKg, 0);
  if (Math.abs(total - measurement.totalActualWeightKg) > 0.000001) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "total actual weight must equal the package measurements" });
  }
});
export type MusterPointMeasurement = z.infer<typeof MusterPointMeasurementSchema>;

export const CalibratedScaleSchema = z.object({
  id: z.string().min(1),
  pointId: z.string().min(1),
  assetTag: z.string().trim().min(1).max(200),
  active: z.boolean(),
  calibrationDueAt: TimestampSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type CalibratedScale = z.infer<typeof CalibratedScaleSchema>;

export const ScaleCalibrationRecordSchema = z.object({
  id: z.string().min(1),
  scaleId: z.string().min(1),
  evidenceRefs: z.array(z.string().min(1)).min(1),
  calibratedBy: z.string().min(1),
  calibratedAt: TimestampSchema,
  validUntil: TimestampSchema,
}).refine((value) => value.validUntil > value.calibratedAt, { message: "calibration validity must be after calibration" });
export type ScaleCalibrationRecord = z.infer<typeof ScaleCalibrationRecordSchema>;

export const MUSTER_EVIDENCE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export function musterEvidenceDeleteAfter(receiptAt: number): number {
  return receiptAt + MUSTER_EVIDENCE_RETENTION_MS;
}

export const MusterEvidenceKindSchema = z.enum(["receipt", "collection", "scale-display"]);
export type MusterEvidenceKind = z.infer<typeof MusterEvidenceKindSchema>;

/** Private finite evidence; all deletion clocks start at Muster Point Receipt, including later images. */
export const MusterEvidenceRecordSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  kind: MusterEvidenceKindSchema,
  captureRef: z.string().min(1),
  capturedAt: TimestampSchema,
  receiptAt: TimestampSchema,
  deleteAfter: TimestampSchema,
  status: z.enum(["retained", "held", "deleting", "deleted"]),
  holdReason: z.string().min(1).nullable().optional(),
  heldBy: z.string().min(1).nullable().optional(),
  heldAt: TimestampSchema.nullable().optional(),
  deletedAt: TimestampSchema.nullable().optional(),
}).superRefine((evidence, context) => {
  if (evidence.deleteAfter !== musterEvidenceDeleteAfter(evidence.receiptAt)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Muster evidence is retained for 90 days from receipt" });
  }
  if (evidence.capturedAt < evidence.receiptAt) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Muster evidence cannot predate receipt" });
  }
  if (evidence.status === "held" && (evidence.holdReason == null || evidence.heldBy == null || evidence.heldAt == null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "held evidence requires a reason, operator, and timestamp" });
  }
});
export type MusterEvidenceRecord = z.infer<typeof MusterEvidenceRecordSchema>;
