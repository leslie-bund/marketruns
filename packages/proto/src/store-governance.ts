import { z } from "zod";
import { TimestampSchema } from "./primitives.js";
import { GeoPointValueSchema } from "./primitives.js";

export const STORE_PROFILE_REVIEW_DELAY_MS = 120 * 60 * 60 * 1000;

export function normalizeShopItemName(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase("en-NG").replace(/\s+/g, " ");
}

export const PickupLocationSchema = z.object({
  address: z.string().trim().min(1).max(500),
  location: GeoPointValueSchema,
  instructions: z.string().trim().min(1).max(1000).optional(),
});
export type PickupLocation = z.infer<typeof PickupLocationSchema>;

export const StoreRevisionStatusSchema = z.enum(["pending", "approved", "rejected"]);
export type StoreRevisionStatus = z.infer<typeof StoreRevisionStatusSchema>;

export const StoreRevisionSchema = z.object({
  id: z.string().min(1),
  storeId: z.string().min(1),
  name: z.string().trim().min(1).max(200),
  pickupLocation: PickupLocationSchema,
  status: StoreRevisionStatusSchema,
  submittedAt: TimestampSchema,
  eligibleAt: TimestampSchema,
  reviewedBy: z.string().min(1).nullable().optional(),
  reviewedAt: TimestampSchema.nullable().optional(),
  reviewNote: z.string().min(1).nullable().optional(),
}).superRefine((revision, context) => {
  if (revision.eligibleAt !== revision.submittedAt + STORE_PROFILE_REVIEW_DELAY_MS) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Store revisions become eligible exactly 120 hours after latest submission" });
  }
  if (revision.status === "approved" && (revision.reviewedAt == null || revision.reviewedBy == null || revision.reviewedAt < revision.eligibleAt)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "approval requires an operator and may not precede the 120-hour cooling-off period" });
  }
  if (revision.status === "rejected" && (revision.reviewedAt == null || revision.reviewedBy == null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "rejection requires an operator and timestamp" });
  }
});
export type StoreRevision = z.infer<typeof StoreRevisionSchema>;

export const ShopItemDictionaryEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(200),
  normalizedName: z.string().trim().min(1).max(200),
  active: z.boolean(),
  mergedIntoId: z.string().min(1).nullable().optional(),
  createdBy: z.string().min(1),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  reviewedBy: z.string().min(1).nullable().optional(),
  reviewedAt: TimestampSchema.nullable().optional(),
});
export type ShopItemDictionaryEntry = z.infer<typeof ShopItemDictionaryEntrySchema>;

export const ShopItemRecordSchema = z.object({
  id: z.string().min(1),
  storeId: z.string().min(1),
  dictionaryId: z.string().min(1),
  name: z.string().trim().min(1).max(200),
  normalizedName: z.string().trim().min(1).max(200),
  active: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ShopItemRecord = z.infer<typeof ShopItemRecordSchema>;

export const ReservedGoodsSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(2000),
  evidenceRequirements: z.array(z.string().trim().min(1).max(500)).default([]),
  active: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ReservedGoods = z.infer<typeof ReservedGoodsSchema>;

/** Universal mapping for either a canonical Shop Item name or an alias. */
export const ReservedGoodsMappingSchema = z.object({
  id: z.string().min(1),
  reservedGoodsId: z.string().min(1),
  normalizedName: z.string().trim().min(1).max(200),
  createdBy: z.string().min(1),
  createdAt: TimestampSchema,
});
export type ReservedGoodsMapping = z.infer<typeof ReservedGoodsMappingSchema>;

export const ReservedGoodsClearanceStatusSchema = z.enum(["pending", "approved", "rejected", "expired", "revoked"]);
export type ReservedGoodsClearanceStatus = z.infer<typeof ReservedGoodsClearanceStatusSchema>;

export const ReservedGoodsClearanceSchema = z.object({
  id: z.string().min(1),
  sellerParticipantId: z.string().min(1),
  reservedGoodsId: z.string().min(1),
  status: ReservedGoodsClearanceStatusSchema,
  evidenceRefs: z.array(z.string().min(1)).default([]),
  submittedAt: TimestampSchema,
  reviewedBy: z.string().min(1).nullable().optional(),
  reviewedAt: TimestampSchema.nullable().optional(),
  revalidationDueAt: TimestampSchema.nullable().optional(),
  updatedAt: TimestampSchema,
}).superRefine((clearance, context) => {
  if (clearance.status === "approved" && (clearance.reviewedBy == null || clearance.reviewedAt == null || clearance.revalidationDueAt == null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "approved clearance requires review and revalidation deadline" });
  }
});
export type ReservedGoodsClearance = z.infer<typeof ReservedGoodsClearanceSchema>;

export const GovernanceAuditRecordSchema = z.object({
  id: z.string().min(1),
  actorId: z.string().min(1),
  entityType: z.enum([
    "participant-capability",
    "rider-association",
    "internal-runner-application",
    "mobility-verification",
    "internal-runner-pool",
    "pool-settlement-account",
    "store-revision",
    "shop-item",
    "reserved-goods",
    "reserved-goods-mapping",
    "reserved-goods-clearance",
    "muster-point",
    "muster-point-staff",
    "scale-calibration",
    "platform-delivery-payable",
  ]),
  entityId: z.string().min(1),
  action: z.string().trim().min(1).max(120),
  evidenceRefs: z.array(z.string().min(1)).default([]),
  metadata: z.record(z.unknown()).default({}),
  occurredAt: TimestampSchema,
});
export type GovernanceAuditRecord = z.infer<typeof GovernanceAuditRecordSchema>;
