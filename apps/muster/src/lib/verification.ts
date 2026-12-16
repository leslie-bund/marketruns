import { z } from "zod";
import type { OperatorRole } from "./permissions";

const IdSchema = z.string().trim().min(1).max(200);
const TimestampSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const EvidenceRefSchema = z.string().trim().min(1).max(2048).refine((value) => value.startsWith("r2://archive/"), {
  message: "Evidence must use a private R2 reference",
});
export const PropertyDocumentKindSchema = z.enum(["deed", "lease", "land-use", "utility-bill"]);
export type PropertyDocumentKind = z.infer<typeof PropertyDocumentKindSchema>;
export const PremisesInspectionKindSchema = z.enum(["initial", "monthly"]);

export const VerificationDocumentSchema = z.object({
  id: IdSchema,
  pointId: IdSchema,
  organizationId: IdSchema,
  kind: PropertyDocumentKindSchema,
  evidenceRef: EvidenceRefSchema,
  submittedByUserId: IdSchema,
  submittedByParticipantId: IdSchema,
  submittedAt: TimestampSchema,
  validUntil: TimestampSchema.nullable(),
  status: z.enum(["pending", "verified", "rejected", "expired"]),
  reviewedBy: IdSchema.nullable(),
  reviewedAt: TimestampSchema.nullable(),
  reviewReason: z.string().min(1).nullable(),
  reviewEvidenceRef: EvidenceRefSchema.nullable(),
}).strict();
export type VerificationDocument = z.infer<typeof VerificationDocumentSchema>;

export const PremisesInspectionSchema = z.object({
  id: IdSchema,
  pointId: IdSchema,
  organizationId: IdSchema,
  kind: PremisesInspectionKindSchema,
  source: z.enum(["operator", "ops"]),
  evidenceRefs: z.array(EvidenceRefSchema),
  inspectorUserId: IdSchema,
  inspectorParticipantId: IdSchema.nullable(),
  inspectedAt: TimestampSchema,
  submittedByUserId: IdSchema,
  submittedByParticipantId: IdSchema,
  submittedAt: TimestampSchema,
  nextDueAt: TimestampSchema,
  note: z.string().min(1),
  status: z.enum(["pending", "confirmed", "rejected"]),
  confirmedBy: IdSchema.nullable(),
  confirmedAt: TimestampSchema.nullable(),
  reviewReason: z.string().min(1).nullable(),
  reviewEvidenceRef: EvidenceRefSchema.nullable(),
}).strict();
export type PremisesInspection = z.infer<typeof PremisesInspectionSchema>;

export const VerificationDocumentsSchema = z.object({ documents: z.array(VerificationDocumentSchema) }).strict();
export const PremisesInspectionsSchema = z.object({ inspections: z.array(PremisesInspectionSchema) }).strict();
export type VerificationDocuments = z.infer<typeof VerificationDocumentsSchema>;
export type PremisesInspections = z.infer<typeof PremisesInspectionsSchema>;

export const VerificationDocumentCreateInputSchema = z.object({
  kind: PropertyDocumentKindSchema,
  evidenceRef: EvidenceRefSchema,
  validUntil: TimestampSchema.optional(),
}).strict().superRefine((input, context) => {
  if (input.kind === "lease" && input.validUntil === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Lease validity is required" });
  }
  if (input.kind !== "lease" && input.validUntil !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Only a lease has document validity" });
  }
});
export const PremisesEvidenceCreateInputSchema = z.object({
  kind: PremisesInspectionKindSchema,
  inspectedAt: TimestampSchema,
  evidenceRefs: z.array(EvidenceRefSchema).min(1).max(20),
  note: z.string().trim().min(1).max(2000),
}).strict();

export const VerificationDocumentCreateResponseSchema = z.object({ document: VerificationDocumentSchema }).strict();
export const PremisesEvidenceCreateResponseSchema = z.object({ inspection: PremisesInspectionSchema }).strict();
export type PremisesEvidenceCreateResponse = z.infer<typeof PremisesEvidenceCreateResponseSchema>;
export const VerificationDocumentUploadSchema = z.object({
  document: VerificationDocumentSchema,
  ref: EvidenceRefSchema,
  bytes: z.number().int().positive().max(10 * 1024 * 1024),
  submittedAt: TimestampSchema,
}).strict();
export type VerificationDocumentUpload = z.infer<typeof VerificationDocumentUploadSchema>;
export const PremisesEvidenceUploadSchema = z.object({
  ref: EvidenceRefSchema,
  bytes: z.number().int().positive().max(10 * 1024 * 1024),
  submittedAt: TimestampSchema,
}).strict();
export type PremisesEvidenceUpload = z.infer<typeof PremisesEvidenceUploadSchema>;

export function canSubmitVerification(role: OperatorRole | null | undefined): boolean {
  return role === "owner" || role === "manager";
}

export function verificationRequirements(
  documents: Array<Pick<VerificationDocument, "kind" | "status" | "validUntil">>,
  now: number,
): Array<{ id: "deed-or-valid-lease" | "land-use" | "utility-bill"; label: string; satisfied: boolean }> {
  const verified = documents.filter((document) => document.status === "verified");
  return [
    {
      id: "deed-or-valid-lease",
      label: "Verified deed or valid lease",
      satisfied: verified.some((document) => document.kind === "deed") || verified.some((document) =>
        document.kind === "lease" && document.validUntil !== null && document.validUntil > now,
      ),
    },
    { id: "land-use", label: "Verified land-use evidence", satisfied: verified.some((document) => document.kind === "land-use") },
    { id: "utility-bill", label: "Verified utility bill", satisfied: verified.some((document) => document.kind === "utility-bill") },
  ];
}
