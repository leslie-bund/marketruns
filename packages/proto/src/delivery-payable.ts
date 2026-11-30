import { z } from "zod";
import { KoboSchema, TimestampSchema } from "./primitives.js";
import { PoolSettlementAccountSchema, RunnerKindSchema } from "./capabilities.js";

const DeliveryFundingSplitFieldsSchema = z.object({
  runnerDeliveryBasisKobo: KoboSchema,
  buyerDeliveryChargeKobo: KoboSchema,
  platformDeliveryFundingKobo: KoboSchema,
});
export const DeliveryFundingSplitSchema = DeliveryFundingSplitFieldsSchema.refine((split) => split.runnerDeliveryBasisKobo === split.buyerDeliveryChargeKobo + split.platformDeliveryFundingKobo, {
  message: "gross Runner basis must equal buyer charge plus platform funding",
});
export type DeliveryFundingSplit = z.infer<typeof DeliveryFundingSplitSchema>;

export const RunDeliveryPricingSchema = DeliveryFundingSplitFieldsSchema.extend({
  deliveryMarginKobo: KoboSchema,
  netRunnerPayableKobo: KoboSchema,
}).superRefine((pricing, context) => {
  if (pricing.runnerDeliveryBasisKobo !== pricing.buyerDeliveryChargeKobo + pricing.platformDeliveryFundingKobo) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "gross Runner basis must equal buyer charge plus platform funding" });
  }
  if (pricing.runnerDeliveryBasisKobo !== pricing.deliveryMarginKobo + pricing.netRunnerPayableKobo) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "gross Runner basis must equal delivery margin plus net Runner payable" });
  }
});
export type RunDeliveryPricing = z.infer<typeof RunDeliveryPricingSchema>;

/** Legacy events had one buyer-funded deliveryPrice/floor basis and no platform funding. */
export function legacyDeliveryFunding(deliveryPriceKobo: number): DeliveryFundingSplit {
  return DeliveryFundingSplitSchema.parse({
    runnerDeliveryBasisKobo: deliveryPriceKobo,
    buyerDeliveryChargeKobo: deliveryPriceKobo,
    platformDeliveryFundingKobo: 0,
  });
}

export function legacyDeliveryPricing(deliveryPriceKobo: number, deliveryMarginKobo: number): RunDeliveryPricing {
  return RunDeliveryPricingSchema.parse({
    runnerDeliveryBasisKobo: deliveryPriceKobo,
    buyerDeliveryChargeKobo: deliveryPriceKobo,
    platformDeliveryFundingKobo: 0,
    deliveryMarginKobo,
    netRunnerPayableKobo: deliveryPriceKobo - deliveryMarginKobo,
  });
}

export function resolveRunDeliveryPricing(
  pricing: RunDeliveryPricing | undefined,
  legacyBasisKobo: number,
  legacyMarginKobo: number,
): RunDeliveryPricing {
  return pricing === undefined ? legacyDeliveryPricing(legacyBasisKobo, legacyMarginKobo) : RunDeliveryPricingSchema.parse(pricing);
}

export const RunRecipientSnapshotSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pool"),
    runnerKind: z.literal("internal"),
    runnerId: z.string().min(1),
    poolId: z.string().min(1),
    poolSettlementAccount: PoolSettlementAccountSchema,
  }),
  z.object({
    kind: z.literal("participant"),
    runnerKind: z.literal("gig"),
    runnerId: z.string().min(1),
    payoutAccount: z.object({
      bankCode: z.string().min(1),
      accountNumber: z.string().min(1),
      accountName: z.string().min(1),
      verifiedAt: TimestampSchema,
    }),
  }),
]);
export type RunRecipientSnapshot = z.infer<typeof RunRecipientSnapshotSchema>;

export const PlatformDeliveryPayableStatusSchema = z.enum(["unpaid", "resolved"]);
export type PlatformDeliveryPayableStatus = z.infer<typeof PlatformDeliveryPayableStatusSchema>;

/** Explicit manual obligation, never a provider Dispatch leg. */
export const PlatformDeliveryPayableSchema = z.object({
  id: z.string().min(1),
  settlementRecordId: z.string().min(1),
  runId: z.string().min(1),
  runnerId: z.string().min(1),
  runnerKind: RunnerKindSchema,
  poolId: z.string().min(1).nullable().optional(),
  recipient: RunRecipientSnapshotSchema,
  amountKobo: KoboSchema.positive(),
  status: PlatformDeliveryPayableStatusSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type PlatformDeliveryPayable = z.infer<typeof PlatformDeliveryPayableSchema>;

/** Write-once reviewed external payment evidence; it cannot change the Settlement or amount. */
export const PlatformDeliveryPayableResolutionSchema = z.object({
  payableId: z.string().min(1),
  externalReference: z.string().trim().min(1).max(255),
  evidenceRef: z.string().trim().min(1).max(2048),
  note: z.string().trim().min(1).max(2000),
  resolvedBy: z.string().trim().min(1).max(200),
  resolvedAt: TimestampSchema,
}).strict();
export type PlatformDeliveryPayableResolution = z.infer<typeof PlatformDeliveryPayableResolutionSchema>;

export const PlatformDeliveryPayableViewSchema = PlatformDeliveryPayableSchema.extend({
  resolution: PlatformDeliveryPayableResolutionSchema.nullable(),
});
export type PlatformDeliveryPayableView = z.infer<typeof PlatformDeliveryPayableViewSchema>;
