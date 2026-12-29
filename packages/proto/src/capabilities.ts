import { z } from "zod";
import { LocationFixSchema, TimestampSchema } from "./primitives.js";

export const ParticipantCapabilityKindSchema = z.enum(["buyer", "seller", "runner"]);
export type ParticipantCapabilityKind = z.infer<typeof ParticipantCapabilityKindSchema>;

export const CapabilityAdmissionSchema = z.enum(["not-requested", "pending", "admitted", "rejected"]);
export type CapabilityAdmission = z.infer<typeof CapabilityAdmissionSchema>;

export const RunnerKindSchema = z.enum(["internal", "gig"]);
export type RunnerKind = z.infer<typeof RunnerKindSchema>;

export const ParticipantCapabilitySchema = z.object({
  participantId: z.string().min(1),
  capability: ParticipantCapabilityKindSchema,
  admission: CapabilityAdmissionSchema,
  suspendedAt: TimestampSchema.nullable().optional(),
  suspendedBy: z.string().min(1).nullable().optional(),
  suspensionReason: z.string().min(1).nullable().optional(),
  runnerKind: RunnerKindSchema.nullable().optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
}).superRefine((capability, context) => {
  if (capability.capability !== "runner" && capability.runnerKind != null) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "runnerKind is only valid for the Runner capability" });
  }
  if ((capability.suspendedAt == null) !== (capability.suspendedBy == null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "suspension actor and timestamp must be recorded together" });
  }
});
export type ParticipantCapability = z.infer<typeof ParticipantCapabilitySchema>;

export const ParticipantCapabilityHistorySchema = z.object({
  id: z.string().min(1),
  participantId: z.string().min(1),
  capability: ParticipantCapabilityKindSchema,
  action: z.enum(["admission-requested", "admitted", "rejected", "suspended", "restored", "runner-kind-changed"]),
  actorId: z.string().min(1),
  reason: z.string().min(1).optional(),
  occurredAt: TimestampSchema,
});
export type ParticipantCapabilityHistory = z.infer<typeof ParticipantCapabilityHistorySchema>;

/** Input only: the edge must re-check active pool membership and both capability states. */
export const ParticipantCapabilitySwitchRequestSchema = z.object({
  participantId: z.string().min(1),
  from: z.enum(["seller", "runner"]),
  to: z.enum(["seller", "runner"]),
  marketId: z.string().min(1),
  internalRunnerPoolId: z.string().min(1),
}).refine((value) => value.from !== value.to, { message: "capability switch must change capability" });
export type ParticipantCapabilitySwitchRequest = z.infer<typeof ParticipantCapabilitySwitchRequestSchema>;

export const RiderAssociationStatusSchema = z.enum(["contracted", "suspended", "ended"]);
export type RiderAssociationStatus = z.infer<typeof RiderAssociationStatusSchema>;

export const RiderAssociationSchema = z.object({
  id: z.string().min(1),
  legalName: z.string().trim().min(1).max(200),
  contractRef: z.string().trim().min(1).max(2048),
  status: RiderAssociationStatusSchema,
  contactName: z.string().trim().min(1).max(120),
  contactPhone: z.string().trim().min(1).max(40),
  contactEmail: z.string().trim().email().optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type RiderAssociation = z.infer<typeof RiderAssociationSchema>;

export const InternalRunnerApplicationStatusSchema = z.enum(["pending", "approved", "rejected"]);
export type InternalRunnerApplicationStatus = z.infer<typeof InternalRunnerApplicationStatusSchema>;

export const InternalRunnerApplicationSchema = z.object({
  id: z.string().min(1),
  participantId: z.string().min(1),
  riderAssociationId: z.string().min(1),
  marketId: z.string().min(1),
  status: InternalRunnerApplicationStatusSchema,
  evidenceRefs: z.array(z.string().min(1)).default([]),
  submittedAt: TimestampSchema,
  reviewedBy: z.string().min(1).nullable().optional(),
  reviewedAt: TimestampSchema.nullable().optional(),
  reviewNote: z.string().min(1).nullable().optional(),
}).superRefine((application, context) => {
  if (application.status !== "pending" && (application.reviewedBy == null || application.reviewedAt == null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "reviewed applications require reviewer and timestamp" });
  }
});
export type InternalRunnerApplication = z.infer<typeof InternalRunnerApplicationSchema>;

export const TransportModeSchema = z.enum(["walking", "bicycle", "motorcycle", "car"]);
export type TransportMode = z.infer<typeof TransportModeSchema>;

export const TransportVerificationPolicySchema = z.object({
  marketId: z.string().min(1),
  transportMode: TransportModeSchema,
  requiresMobilityVerification: z.boolean(),
  updatedBy: z.string().min(1),
  updatedAt: TimestampSchema,
});
export type TransportVerificationPolicy = z.infer<typeof TransportVerificationPolicySchema>;

export const MobilityVerificationStatusSchema = z.enum([
  "not-required",
  "pending",
  "approved",
  "rejected",
  "expired",
  "revoked",
]);
export type MobilityVerificationStatus = z.infer<typeof MobilityVerificationStatusSchema>;

export const MobilityVerificationSchema = z.object({
  participantId: z.string().min(1),
  transportMode: TransportModeSchema,
  status: MobilityVerificationStatusSchema,
  evidenceRefs: z.array(z.string().min(1)).default([]),
  submittedAt: TimestampSchema.nullable().optional(),
  reviewedBy: z.string().min(1).nullable().optional(),
  reviewedAt: TimestampSchema.nullable().optional(),
  revalidationDueAt: TimestampSchema.nullable().optional(),
  updatedAt: TimestampSchema,
}).superRefine((verification, context) => {
  if (verification.status === "approved") {
    if (verification.evidenceRefs.length === 0 || verification.reviewedBy == null || verification.reviewedAt == null || verification.revalidationDueAt == null) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "approved Mobility Verification requires evidence, review, and revalidation deadline" });
    }
  }
  if (verification.status === "not-required" && verification.evidenceRefs.length > 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "vehicle evidence is not collected when verification is not required" });
  }
});
export type MobilityVerification = z.infer<typeof MobilityVerificationSchema>;

export const RevalidationAlertThresholdSchema = z.enum(["30-days", "7-days", "1-day", "overdue"]);
export type RevalidationAlertThreshold = z.infer<typeof RevalidationAlertThresholdSchema>;

export const RevalidationAlertSchema = z.object({
  id: z.string().min(1),
  subjectType: z.enum(["mobility-verification", "reserved-goods-clearance", "scale-calibration"]),
  subjectId: z.string().min(1),
  threshold: RevalidationAlertThresholdSchema,
  recipientId: z.string().min(1),
  occurredAt: TimestampSchema,
});
export type RevalidationAlert = z.infer<typeof RevalidationAlertSchema>;

export const RunnerReferralCodeSchema = z.object({
  code: z.string().regex(/^MR-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{20}$/),
  runnerId: z.string().min(1),
  issuedAt: TimestampSchema,
});
export type RunnerReferralCode = z.infer<typeof RunnerReferralCodeSchema>;

/** Write-once Seller attribution; it grants no access and creates no money leg. */
export const SellerReferralAttributionSchema = z.object({
  sellerParticipantId: z.string().min(1),
  referrerRunnerId: z.string().min(1),
  referralCode: z.string().trim().min(1).max(120),
  attributedAt: TimestampSchema,
}).refine((value) => value.sellerParticipantId !== value.referrerRunnerId, { message: "self-referral is invalid" });
export type SellerReferralAttribution = z.infer<typeof SellerReferralAttributionSchema>;

export const InternalRunnerPoolSchema = z.object({
  id: z.string().min(1),
  marketId: z.string().min(1),
  riderAssociationId: z.string().min(1).nullable().optional(),
  name: z.string().trim().min(1).max(200),
  active: z.boolean(),
  approvedBy: z.string().min(1).nullable().optional(),
  approvedAt: TimestampSchema.nullable().optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type InternalRunnerPool = z.infer<typeof InternalRunnerPoolSchema>;

export const RunnerPoolMembershipSchema = z.object({
  poolId: z.string().min(1),
  marketId: z.string().min(1),
  runnerId: z.string().min(1),
  active: z.boolean(),
  joinedAt: TimestampSchema,
  endedAt: TimestampSchema.nullable().optional(),
});
export type RunnerPoolMembership = z.infer<typeof RunnerPoolMembershipSchema>;

/** Ops-only bank destination. Never include this schema in participant self/run responses. */
export const PoolSettlementAccountSchema = z.object({
  id: z.string().min(1),
  poolId: z.string().min(1),
  bankCode: z.string().min(1),
  accountNumber: z.string().min(1),
  accountName: z.string().min(1),
  resolvedAt: TimestampSchema,
  createdBy: z.string().min(1),
  createdAt: TimestampSchema,
  revokedAt: TimestampSchema.nullable().optional(),
});
export type PoolSettlementAccount = z.infer<typeof PoolSettlementAccountSchema>;

/** Buyer-safe comparison facts; precise location, battery, and contact details are deliberately absent. */
export const RunnerOperationalStatusSchema = z.object({
  runnerId: z.string().min(1),
  available: z.boolean(),
  transportMode: TransportModeSchema,
  mobilityVerification: MobilityVerificationStatusSchema,
  reputationBps: z.number().int().min(0).max(10_000),
  completedRunCount: z.number().int().nonnegative(),
  currentWorkload: z.number().int().nonnegative(),
});
export type RunnerOperationalStatus = z.infer<typeof RunnerOperationalStatusSchema>;

/** Best-effort eligibility/risk evidence. Missing or stale evidence blocks new work, never reassigns existing Runs. */
export const RunnerTelemetrySchema = z.object({
  runnerId: z.string().min(1),
  marketId: z.string().min(1),
  location: LocationFixSchema,
  batteryLevel: z.number().int().min(0).max(100),
  batteryObservedAt: TimestampSchema,
  heartbeatAt: TimestampSchema,
  currentRunId: z.string().min(1).nullable().optional(),
});
export type RunnerTelemetry = z.infer<typeof RunnerTelemetrySchema>;

export const RunnerRiskAlertSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  runnerId: z.string().min(1),
  kind: z.enum(["presence-lost", "battery-below-50"]),
  observedAt: TimestampSchema,
});
export type RunnerRiskAlert = z.infer<typeof RunnerRiskAlertSchema>;

export const RUNNER_MINIMUM_NEW_WORK_BATTERY_PERCENT = 50;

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
