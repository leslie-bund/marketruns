import { z } from "zod";
import { TimestampSchema } from "./primitives.js";
import { FulfillmentGeoPointSchema, FulfillmentKoboSchema } from "./fulfillment.js";

const IdSchema = z.string().trim().min(1).max(200);
const NonnegativeSchema = z.number().finite().nonnegative();

export const RouteRestrictionFieldsSchema = z.object({
  id: IdSchema.optional(),
  originPointId: IdSchema,
  destinationPointId: IdSchema,
  reason: z.string().trim().min(1).max(2000),
  active: z.boolean().default(true),
  effectiveFrom: TimestampSchema,
  effectiveTo: TimestampSchema.nullish(),
}).strict();
const routeEndpointsDiffer = (restriction: { originPointId: string; destinationPointId: string }) => restriction.originPointId !== restriction.destinationPointId;
export const RouteRestrictionMutationSchema = RouteRestrictionFieldsSchema.refine(routeEndpointsDiffer, {
  message: "Route Restriction endpoints must differ",
});
export const RouteRestrictionRecordSchema = RouteRestrictionFieldsSchema.extend({
  id: IdSchema,
  active: z.boolean(),
  currentlyEffective: z.boolean().optional(),
}).strict().refine(routeEndpointsDiffer, { message: "Route Restriction endpoints must differ" });
export type RouteRestrictionMutation = z.infer<typeof RouteRestrictionMutationSchema>;

export const MarketPalletPolicyMutationSchema = z.object({
  marketId: IdSchema,
  maxWeightKg: z.number().finite().positive(),
  maxVolumeCm3: z.number().finite().positive(),
  maxCartCount: z.number().int().positive().nullish(),
  maxBagCount: z.number().int().positive().nullish(),
}).strict();
export type MarketPalletPolicyMutation = z.infer<typeof MarketPalletPolicyMutationSchema>;

export const ExecutionPlanStopInputSchema = z.object({
  pointId: IdSchema,
  kind: z.enum(["sortation", "consolidation"]),
  loadPalletIds: z.array(IdSchema).default([]),
  unloadPalletIds: z.array(IdSchema).default([]),
}).strict();

export const ExecutionPlanCreateInputSchema = z.object({
  id: IdSchema.optional(),
  supersedesPlanId: IdSchema.optional(),
  originPointId: IdSchema,
  palletIds: z.array(IdSchema).min(1),
  stops: z.array(ExecutionPlanStopInputSchema).min(1),
  runnerId: IdSchema,
  reason: z.string().trim().min(1).max(2000),
  cancellationAmountKobo: z.number().int().positive().optional(),
}).strict();
export type ExecutionPlanCreateInput = z.infer<typeof ExecutionPlanCreateInputSchema>;

export const ExecutionPlanVersionInputSchema = z.object({
  planId: IdSchema,
  version: z.number().int().positive(),
}).strict();
export const ExecutionPlanVersionMutationSchema = ExecutionPlanVersionInputSchema.omit({ planId: true });
export const ExecutionAutomationInputSchema = z.object({ paused: z.boolean() }).strict();
export const HomeConsolidationReplanInputSchema = z.object({
  deliveryGroupId: IdSchema,
  nextPointId: IdSchema,
}).strict();
export const HomeConsolidationMutationSchema = HomeConsolidationReplanInputSchema.omit({ deliveryGroupId: true });

export const SellerTripSchema = z.object({
  tripId: IdSchema,
  status: z.enum(["assigned", "in-progress"]),
  marketIds: z.array(IdSchema).min(1),
  productIds: z.array(IdSchema).min(1),
  bagCount: z.number().int().positive(),
}).strict();
export type SellerTrip = z.infer<typeof SellerTripSchema>;
export const SellerTripListSchema = z.object({ trips: z.array(SellerTripSchema) }).strict();
export type SellerTripList = z.infer<typeof SellerTripListSchema>;

export const ExecutionPlanListSchema = z.object({
  items: z.array(z.object({
    id: IdSchema,
    version: z.number().int().positive(),
    originPointId: IdSchema,
    tripId: IdSchema.nullable(),
    deliveryGroupId: IdSchema.nullable().optional(),
    status: z.string().min(1),
    reason: z.string().min(1),
    createdAt: TimestampSchema,
    plan: z.object({
      palletIds: z.array(IdSchema),
      stops: z.array(z.object({
        pointId: IdSchema,
        kind: z.enum(["sortation", "consolidation"]),
        loadPalletIds: z.array(IdSchema),
        unloadPalletIds: z.array(IdSchema),
        throughPalletIds: z.array(IdSchema),
      })),
    }).optional(),
    runnerId: IdSchema.optional(),
    runnerPayableKobo: NonnegativeSchema.optional(),
    cancellationAmountKobo: NonnegativeSchema.optional(),
  })),
});
export type ExecutionPlanList = z.infer<typeof ExecutionPlanListSchema>;

const PublicAmountFields = {
  goodsKobo: FulfillmentKoboSchema,
  deliveryKobo: FulfillmentKoboSchema,
  totalKobo: FulfillmentKoboSchema,
};

function validatePublicTotals(value: z.infer<z.ZodObject<typeof PublicAmountFields>>, context: z.RefinementCtx): void {
  if (!Number.isSafeInteger(value.goodsKobo + value.deliveryKobo) || value.totalKobo !== value.goodsKobo + value.deliveryKobo) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Public totals are inconsistent" });
  }
}

export const BuyerEtaRangeSchema = z.object({
  earliestAt: TimestampSchema,
  latestAt: TimestampSchema,
}).strict().refine((range) => range.latestAt >= range.earliestAt, {
  message: "ETA range is inverted",
});

const PublicEstimateFields = {
  ...PublicAmountFields,
  estimateExpiresAt: TimestampSchema,
  etaRange: BuyerEtaRangeSchema,
  sortationPoint: z.object({ id: IdSchema, name: z.string().trim().min(1).max(200) }).strict().optional(),
};

export const BuyerDeliveryOptionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("home"), ...PublicEstimateFields }).strict(),
  z.object({
    kind: z.literal("collection"),
    ...PublicEstimateFields,
    collectionPoint: z.object({
      id: IdSchema,
      name: z.string().trim().min(1).max(200),
      location: FulfillmentGeoPointSchema.strict(),
      collectionHours: z.record(z.unknown()),
      instructions: z.string().trim().min(1).max(2000).optional(),
    }).strict(),
  }).strict(),
]).superRefine(validatePublicTotals);
export type BuyerDeliveryOption = z.infer<typeof BuyerDeliveryOptionSchema>;
export type BuyerDeliveryEstimate = Omit<BuyerDeliveryOption, "kind" | "collectionPoint">;

export const BuyerDeliveryOptionsResponseSchema = z.object({
  cartId: IdSchema,
  quoteRequired: z.literal(true),
  options: z.array(BuyerDeliveryOptionSchema),
  unavailableCount: z.number().int().nonnegative(),
}).strict();
export type BuyerDeliveryOptions = z.infer<typeof BuyerDeliveryOptionsResponseSchema>;

export const BuyerCheckoutQuoteResponseSchema = z.object({
  quoteId: IdSchema,
  cartId: IdSchema,
  deliveryGroupId: IdSchema,
  ...PublicAmountFields,
  expiresAt: TimestampSchema,
}).strict().superRefine(validatePublicTotals);
export type BuyerCheckoutQuote = z.infer<typeof BuyerCheckoutQuoteResponseSchema>;

export const BuyerCheckoutConfirmationResponseSchema = z.object({
  deliveryGroupId: IdSchema,
  status: z.literal("confirmed"),
  ...PublicAmountFields,
}).strict().superRefine(validatePublicTotals);
export type BuyerCheckoutConfirmation = z.infer<typeof BuyerCheckoutConfirmationResponseSchema>;
