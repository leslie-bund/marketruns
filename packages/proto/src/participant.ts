import { z } from "zod";
import { TimestampSchema } from "./primitives.js";
import { KycVerificationStatusSchema } from "./payments.js";
import { CONSUMER_POLICY_VERSION } from "./consumer-policy.js";
import { ParticipantCapabilitySchema } from "./capabilities.js";

/**
 * Participant identity (ADR-0004 universal KYC, ADR-0015 auth seam). Every
 * participant — buyer, seller, runner — onboards with a BVN or NIN plus a
 * facial capture before transacting. Vendor neutrality (ADR-0009): the wire
 * speaks in verifications and documents, never in any KYC vendor's shapes.
 */
export const ParticipantRoleSchema = z.enum(["buyer", "seller", "runner"]);
export type ParticipantRole = z.infer<typeof ParticipantRoleSchema>;

/** Nigerian identity document families accepted at onboarding. */
export const IdDocumentTypeSchema = z.enum(["bvn", "nin"]);
export type IdDocumentType = z.infer<typeof IdDocumentTypeSchema>;

export const ParticipantSchema = z.object({
  id: z.string().min(1),
  role: ParticipantRoleSchema,
  displayName: z.string().min(1),
  /** Receipts/security only; never an account-recovery channel. */
  email: z.string().email().optional(),
  verifiedLegalName: z.string().min(1).optional(),
  kycStatus: KycVerificationStatusSchema,
  idDocumentType: IdDocumentTypeSchema,
  /** Keyed HMAC-SHA256 of the document number — the raw BVN/NIN is never stored. */
  idDocumentHash: z.string().min(1),
  consentAt: TimestampSchema.optional(),
  consentVersion: z.string().min(1).optional(),
  consumerPolicyAcceptedAt: TimestampSchema.optional(),
  consumerPolicyVersion: z.string().min(1).optional(),
  /** Signed R2 reference of the onboarding facial capture. */
  facialCaptureRef: z.string().min(1).optional(),
  /** Markets this participant has joined. */
  markets: z.array(z.string().min(1)),
  /** Optional for legacy profiles; role remains the legacy active-capability projection. */
  capabilities: z.array(ParticipantCapabilitySchema).optional(),
  createdAt: TimestampSchema,
});
export type Participant = z.infer<typeof ParticipantSchema>;

/** Self-only client profile. Document hashes, captures, and consent receipts stay server-side. */
export const ParticipantSelfSchema = z.object({
  id: z.string().min(1),
  role: ParticipantRoleSchema,
  displayName: z.string().min(1),
  email: z.string().email().optional(),
  verifiedLegalName: z.string().min(1).optional(),
  kycStatus: KycVerificationStatusSchema,
  idDocumentType: IdDocumentTypeSchema,
  consumerPolicyAcceptedAt: TimestampSchema.optional(),
  consumerPolicyVersion: z.string().min(1).optional(),
  markets: z.array(z.string().min(1)),
  capabilities: z.array(ParticipantCapabilitySchema).optional(),
  createdAt: TimestampSchema,
});
export type ParticipantSelf = z.infer<typeof ParticipantSelfSchema>;
export const ParticipantSelfResponseSchema = z.object({ participant: ParticipantSelfSchema });
export type ParticipantSelfResponse = z.infer<typeof ParticipantSelfResponseSchema>;

/**
 * Client → edge: onboard a new participant. The raw document number is in
 * transit only — the edge verifies it through the identity-verifier seam and
 * stores its keyed hash. Biometric frames never ride this command or R2.
 */
export const ParticipantOnboardedSchema = z.object({
  type: z.literal("participant.onboarded"),
  participantId: z.string().min(1).max(128),
  role: ParticipantRoleSchema,
  displayName: z.string().trim().min(1).max(120),
  email: z.string().trim().email(),
  consentAt: TimestampSchema,
  consentVersion: z.string().min(1),
  consumerPolicyVersion: z.literal(CONSUMER_POLICY_VERSION),
  idDocumentType: IdDocumentTypeSchema,
  idDocument: z.string().regex(/^\d{11}$/),
  /** The market the participant joins at onboarding. */
  market: z.string().trim().min(1).max(120),
});
export type ParticipantOnboarded = z.infer<typeof ParticipantOnboardedSchema>;

/** Edge → participant: durable outcome plus an optional short-lived enrollment proof. */
export const ParticipantRecordedSchema = z.object({
  type: z.literal("participant.recorded"),
  participant: ParticipantSchema,
  enrollmentProof: z.string().min(32).max(256).optional(),
});
export type ParticipantRecorded = z.infer<typeof ParticipantRecordedSchema>;

/** Client → edge: join a market (all roles). Idempotent per participant. */
export const MarketJoinedSchema = z.object({
  type: z.literal("market.joined"),
  market: z.string().min(1),
  participantId: z.string().min(1),
  role: ParticipantRoleSchema,
});
export type MarketJoined = z.infer<typeof MarketJoinedSchema>;

/** Edge → market: a participant joined; the markets index learned the zone. */
export const MarketMemberRecordedSchema = z.object({
  type: z.literal("market.member-recorded"),
  market: z.string().min(1),
  participantId: z.string().min(1),
  role: ParticipantRoleSchema,
  joinedAt: TimestampSchema,
});
export type MarketMemberRecorded = z.infer<typeof MarketMemberRecordedSchema>;
