import { z } from "zod";
import { KoboSchema, RequestIdSchema, TimestampSchema } from "./primitives.js";
import { RunDeliveryPricingSchema } from "./delivery-payable.js";

/**
 * The computation performed when a Run closes (GLOSSARY.md). All money
 * movement is expressed ONLY through this message — no ad-hoc transfers or
 * side-channel refunds (ADR-0007, ADR-0008). Amounts are integer kobo and
 * mirror `SettlementOutcome` in @market-runs/domain.
 */
export const SettlementModeSchema = z.enum(["completed", "aborted", "disputed", "expired"]);
export type SettlementMode = z.infer<typeof SettlementModeSchema>;

export const SellerSettlementSchema = z.object({
  sellerId: z.string().min(1),
  amountKobo: KoboSchema,
});
export type SellerSettlement = z.infer<typeof SellerSettlementSchema>;

/** Edge → participants (post dispute window): payment released per the mode's rules. */
export const SettlementReleasedSchema = z.object({
  type: z.literal("settlement.released"),
  runId: z.string().min(1),
  /** Durable identities for the ledger capture leg and reputation (archive consumer). */
  buyerId: z.string().min(1),
  runnerId: z.string().min(1),
  mode: SettlementModeSchema,
  sellers: z.array(SellerSettlementSchema),
  runnerKobo: KoboSchema,
  platformKobo: KoboSchema,
  buyerRefundKobo: KoboSchema,
  platformLossKobo: KoboSchema,
  /** Included in buyerRefundKobo; disclosed separately for an original-hold overage. */
  excessHoldRefundKobo: KoboSchema.optional(),
  /** Net manual Runner/pool obligation when platform delivery funding is present. */
  platformDeliveryPayableKobo: KoboSchema.optional(),
  /** Unused platform funding retained by the platform, never refunded to the buyer. */
  platformDeliveryRetainedKobo: KoboSchema.optional(),
  deliveryPricing: RunDeliveryPricingSchema.optional(),
  releasedAt: TimestampSchema,
  /**
   * The full SettlementInput the settlement function was called with,
   * verbatim — the archive consumer stores this as settlement_records.inputs
   * so the durable record shows exactly what was computed and why (ADR-0011).
   */
  inputs: z.object({
    mode: SettlementModeSchema,
    sellers: z.array(z.object({
      sellerId: z.string().min(1),
      amountKobo: KoboSchema,
      stopCompleted: z.boolean(),
    })),
    deliveryPriceKobo: KoboSchema.optional(),
    /** New split fields are all-or-none; absent means buyer-funded deliveryPriceKobo. */
    runnerDeliveryBasisKobo: KoboSchema.optional(),
    buyerDeliveryChargeKobo: KoboSchema.optional(),
    platformDeliveryFundingKobo: KoboSchema.optional(),
    deliveryMarginKobo: KoboSchema,
    goodsCommissionBps: z.number().int().min(0).max(10_000),
    /** Actual verified buyer hold; excess over goods plus buyer delivery is refunded canonically. */
    buyerHoldKobo: KoboSchema.optional(),
    abortSplit: z
      .object({
        disruptionCompensationBps: z.number().int().min(0).max(10_000),
        platformFeeBps: z.number().int().min(0).max(10_000),
        ambiguousLossCapKobo: KoboSchema.max(Number.MAX_SAFE_INTEGER),
      })
      .refine((split) => split.disruptionCompensationBps + split.platformFeeBps <= 10_000, {
        message: "disruptionCompensationBps + platformFeeBps must be <= 10000",
      })
      .optional(),
    dispute: z
      .object({ ambiguous: z.boolean(), requestedPlatformLossKobo: KoboSchema.optional() })
      .optional(),
  }).superRefine((inputs, context) => {
    const splits = [inputs.runnerDeliveryBasisKobo, inputs.buyerDeliveryChargeKobo, inputs.platformDeliveryFundingKobo];
    if (splits.every((value) => value === undefined) && inputs.deliveryPriceKobo === undefined) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "legacy deliveryPriceKobo or the complete delivery split is required" });
    } else if (splits.some((value) => value !== undefined) && splits.some((value) => value === undefined)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "delivery split fields must be supplied together" });
    } else if (inputs.runnerDeliveryBasisKobo !== undefined && inputs.runnerDeliveryBasisKobo !== inputs.buyerDeliveryChargeKobo! + inputs.platformDeliveryFundingKobo!) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Runner basis must equal buyer charge plus platform funding" });
    }
  }),
  /** Correlation id of the request that released the settlement; absent on timer releases. Append-only. */
  requestId: RequestIdSchema.optional(),
});
export type SettlementReleased = z.infer<typeof SettlementReleasedSchema>;
