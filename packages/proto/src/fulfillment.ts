import { z } from "zod";
import { TimestampSchema } from "./primitives.js";

const IdSchema = z.string().min(1);
export const FulfillmentKoboSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export type FulfillmentKobo = z.infer<typeof FulfillmentKoboSchema>;

export const RunnerLegSchema = z.enum(["first-mile", "second-mile", "last-mile"]);
export type RunnerLeg = z.infer<typeof RunnerLegSchema>;

export const RunnerChannelSchema = z.enum(["internal", "gig"]);
export type RunnerChannel = z.infer<typeof RunnerChannelSchema>;

export const RunnerChannelPreferenceSchema = z.enum(["internal", "gig", "any"]);
export type RunnerChannelPreference = z.infer<typeof RunnerChannelPreferenceSchema>;

export const SellerListingFulfillmentSchema = z.enum(["runner-pickup", "seller-self-submit"]);
export type SellerListingFulfillment = z.infer<typeof SellerListingFulfillmentSchema>;

export const SellerListingStateSchema = z.enum(["active", "inactive", "restock"]);
export type SellerListingState = z.infer<typeof SellerListingStateSchema>;

export const SellerListingSchema = z.object({
  id: IdSchema,
  sellerId: IdSchema,
  storeId: IdSchema,
  marketId: IdSchema,
  name: z.string().trim().min(1).max(200),
  fulfillment: SellerListingFulfillmentSchema,
  bagCategoryId: IdSchema,
  state: SellerListingStateSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type SellerListing = z.infer<typeof SellerListingSchema>;

export const BagCategorySchema = z.object({
  id: IdSchema,
  name: z.string().trim().min(1).max(200),
  lengthCm: z.number().finite().positive(),
  widthCm: z.number().finite().positive(),
  heightCm: z.number().finite().positive(),
  maxWeightKg: z.number().finite().positive(),
  referenceWeightKg: z.number().finite().positive(),
  svgRef: z.string().trim().min(1).max(2048),
  active: z.boolean(),
  version: z.number().int().positive(),
}).refine((category) => category.referenceWeightKg <= category.maxWeightKg, {
  message: "reference weight cannot exceed maximum Bag weight",
});
export type BagCategory = z.infer<typeof BagCategorySchema>;

export const PackagingSnapshotSchema = z.object({
  bagCategoryId: IdSchema,
  bagCategoryVersion: z.number().int().positive(),
  bagCount: z.number().int().positive(),
  lengthCm: z.number().finite().positive(),
  widthCm: z.number().finite().positive(),
  heightCm: z.number().finite().positive(),
  maxWeightKg: z.number().finite().positive(),
  referenceWeightKg: z.number().finite().positive(),
  svgRef: z.string().min(1),
});
export type PackagingSnapshot = z.infer<typeof PackagingSnapshotSchema>;

export const AcceptedProductFulfillmentSchema = z.object({
  productId: IdSchema,
  packaging: PackagingSnapshotSchema,
});
export type AcceptedProductFulfillment = z.infer<typeof AcceptedProductFulfillmentSchema>;

export const FulfillmentGeoPointSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
});
export type FulfillmentGeoPoint = z.infer<typeof FulfillmentGeoPointSchema>;

export const RouteGeometrySchema = z.object({
  type: z.literal("LineString"),
  coordinates: z.array(z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)])).min(2),
});
export type RouteGeometry = z.infer<typeof RouteGeometrySchema>;

const LogisticsRouteStopBaseSchema = z.object({
  id: IdSchema,
  sequence: z.number().int().positive(),
  kind: z.enum(["pickup", "sortation", "consolidation", "delivery", "collection"]),
  pointId: IdSchema.optional(),
  deliveryGroupId: IdSchema.optional(),
  location: FulfillmentGeoPointSchema,
  instructions: z.string().trim().min(1).max(2000).optional(),
});
export const PalletStopManifestSchema = z.object({
  loadPalletIds: z.array(IdSchema),
  unloadPalletIds: z.array(IdSchema),
  throughPalletIds: z.array(IdSchema),
}).superRefine((manifest, context) => {
  const ids = [...manifest.loadPalletIds, ...manifest.unloadPalletIds, ...manifest.throughPalletIds];
  if (new Set(ids).size !== ids.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Pallet stop actions must be disjoint" });
  }
});
export type PalletStopManifest = z.infer<typeof PalletStopManifestSchema>;

export const LogisticsRouteStopSchema = LogisticsRouteStopBaseSchema.extend({
  manifest: PalletStopManifestSchema.optional(),
});
export type LogisticsRouteStop = z.infer<typeof LogisticsRouteStopSchema>;

export const LogisticsRouteSchema = z.object({
  id: IdSchema,
  version: z.number().int().positive(),
  leg: RunnerLegSchema,
  originPointId: IdSchema,
  destinationPointId: IdSchema.optional(),
  geometry: RouteGeometrySchema,
  distanceMeters: z.number().finite().nonnegative(),
  durationMs: z.number().finite().nonnegative(),
  stops: z.array(LogisticsRouteStopSchema),
  active: z.boolean(),
}).superRefine((route, context) => {
  if (new Set(route.stops.map((stop) => stop.sequence)).size !== route.stops.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "route stop sequence must be unique" });
  }
});
export type LogisticsRoute = z.infer<typeof LogisticsRouteSchema>;

export const LogisticsNetworkPointSchema = z.object({
  id: IdSchema,
  kind: z.enum(["sortation", "consolidation"]),
  name: z.string().trim().min(1).max(200),
  location: FulfillmentGeoPointSchema,
  operationalState: z.enum(["active", "paused", "closed"]),
  bagCapacity: z.number().int().positive(),
  usableVolumeCm3: z.number().finite().positive(),
  verification: z.enum(["pending", "verified", "suspended"]),
});
export type LogisticsNetworkPoint = z.infer<typeof LogisticsNetworkPointSchema>;

export const RouteRestrictionSchema = z.object({
  id: IdSchema,
  originPointId: IdSchema,
  destinationPointId: IdSchema,
  reason: z.string().trim().min(1).max(2000),
  active: z.boolean(),
  effectiveFrom: TimestampSchema,
  effectiveTo: TimestampSchema.nullable(),
}).refine((restriction) => restriction.originPointId !== restriction.destinationPointId, {
  message: "Route Restriction endpoints must differ",
});
export type RouteRestriction = z.infer<typeof RouteRestrictionSchema>;

export const MarketPalletPolicySchema = z.object({
  marketId: IdSchema,
  maxWeightKg: z.number().finite().positive(),
  maxVolumeCm3: z.number().finite().positive(),
  maxCartCount: z.number().int().positive().nullable(),
  maxBagCount: z.number().int().positive().nullable(),
});
export type MarketPalletPolicy = z.infer<typeof MarketPalletPolicySchema>;

export const DeliveryModeSchema = z.enum(["collection", "home"]);
export type DeliveryMode = z.infer<typeof DeliveryModeSchema>;

export const DeliveryDestinationSchema = z.object({
  mode: DeliveryModeSchema,
  address: z.string().trim().min(1).max(1000),
  plusCode: z.string().trim().min(1).max(100).optional(),
  collectionPointId: IdSchema.optional(),
  sortationPointId: IdSchema.optional(),
  instructions: z.string().trim().min(1).max(2000).optional(),
}).superRefine((destination, context) => {
  if (destination.mode === "collection" && destination.collectionPointId === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "collection requires a collection point" });
  }
  if (destination.mode === "home" && destination.collectionPointId !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "home delivery cannot name a collection point" });
  }
});
export type DeliveryDestination = z.infer<typeof DeliveryDestinationSchema>;

export const FulfillmentCartSchema = z.object({
  cartId: IdSchema,
  marketId: IdSchema,
  buyerId: IdSchema,
  paymentStatus: z.enum(["pending", "paid"]),
  preparationStatus: z.enum(["being-prepared", "ready-for-collection"]),
  bagCount: z.number().int().positive(),
  declaredBagVolumeCm3: z.number().finite().positive(),
});
export type FulfillmentCart = z.infer<typeof FulfillmentCartSchema>;

export const DeliveryGroupSchema = z.object({
  id: IdSchema,
  buyerId: IdSchema,
  consolidationPointId: IdSchema,
  destination: DeliveryDestinationSchema,
  carts: z.array(FulfillmentCartSchema).min(1),
  lockedAt: TimestampSchema.optional(),
}).superRefine((group, context) => {
  if (new Set(group.carts.map((cart) => cart.cartId)).size !== group.carts.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Delivery Group cannot contain duplicate Carts" });
  }
  if (group.carts.some((cart) => cart.buyerId !== group.buyerId)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Delivery Group requires exactly one Buyer" });
  }
  if (group.lockedAt !== undefined && !group.carts.every((cart) =>
    cart.paymentStatus === "paid" && cart.preparationStatus === "ready-for-collection"
  )) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Delivery Group locks only when every Cart is paid and ready" });
  }
});
export type DeliveryGroup = z.infer<typeof DeliveryGroupSchema>;

export const SecondMileLoadSchema = z.object({
  id: IdSchema,
  palletId: IdSchema,
  consolidationPointId: IdSchema,
  cartIds: z.array(IdSchema).min(1),
  status: z.enum(["building", "sealed", "in-transit", "received"]),
  marketId: IdSchema.optional(),
  volumeCapacityCm3: z.number().finite().positive().nullable().optional(),
  readyAt: TimestampSchema.nullable().optional(),
  offerTrigger: z.enum(["manual", "pallet-ready", "market-close"]).optional(),
}).refine((load) => new Set(load.cartIds).size === load.cartIds.length, {
  message: "second-mile load cannot contain the same whole Cart twice",
});
export type SecondMileLoad = z.infer<typeof SecondMileLoadSchema>;

export const FulfillmentTripSchema = z.object({
  id: IdSchema,
  planId: IdSchema,
  leg: RunnerLegSchema,
  proposedRoute: LogisticsRouteSchema,
  secondMileLoadId: IdSchema.optional(),
  executionPlanId: IdSchema.optional(),
  executionPlanVersion: z.number().int().positive().optional(),
  offerTrigger: z.enum(["manual", "pallet-ready", "market-close"]).optional(),
  fixedRunnerPayableKobo: FulfillmentKoboSchema.optional(),
  assignmentId: IdSchema.optional(),
  status: z.enum(["proposed", "dispatching", "assigned", "in-progress", "completed", "cancelled"]),
}).superRefine((trip, context) => {
  if ((trip.leg === "second-mile") !== (trip.secondMileLoadId !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "second-mile Trips require an anchor Pallet/load; additional Pallets use stop manifests" });
  }
  if (trip.proposedRoute.leg !== trip.leg) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Trip and proposed route legs must match" });
  }
});
export type FulfillmentTrip = z.infer<typeof FulfillmentTripSchema>;

export const FulfillmentPlanSchema = z.object({
  id: IdSchema,
  deliveryGroupIds: z.array(IdSchema).min(1),
  tripIds: z.array(IdSchema),
  secondMileLoadIds: z.array(IdSchema),
  status: z.enum(["draft", "locked", "dispatching", "in-progress", "completed", "cancelled"]),
  createdAt: TimestampSchema,
}).refine((plan) => new Set(plan.deliveryGroupIds).size === plan.deliveryGroupIds.length, {
  message: "Fulfillment Plan cannot contain a duplicate Delivery Group",
});
export type FulfillmentPlan = z.infer<typeof FulfillmentPlanSchema>;

export const RunnerWeightDistanceRateSchema = z.object({
  amountKobo: FulfillmentKoboSchema,
  weightAmount: z.number().finite().positive(),
  weightUnitKg: z.number().finite().positive(),
  distanceKm: z.number().finite().positive(),
});
export type RunnerWeightDistanceRate = z.infer<typeof RunnerWeightDistanceRateSchema>;

const RunnerContractBase = {
  id: IdSchema,
  runnerId: IdSchema,
  channel: RunnerChannelSchema,
  active: z.boolean(),
  version: z.number().int().positive().optional(),
  effectiveFrom: TimestampSchema.optional(),
  effectiveTo: TimestampSchema.nullable().optional(),
};

export const FirstMileRunnerContractSchema = z.object({
  ...RunnerContractBase,
  leg: z.literal("first-mile"),
  fixedConsignmentFeeKobo: FulfillmentKoboSchema,
});
export type FirstMileRunnerContract = z.infer<typeof FirstMileRunnerContractSchema>;

export const SecondMileRunnerContractSchema = z.object({
  ...RunnerContractBase,
  leg: z.literal("second-mile"),
  rate: RunnerWeightDistanceRateSchema,
  weightCapacityKg: z.number().finite().positive(),
  volumeCapacityCm3: z.number().finite().positive(),
});
export type SecondMileRunnerContract = z.infer<typeof SecondMileRunnerContractSchema>;

export const LastMileRunnerContractSchema = z.object({
  ...RunnerContractBase,
  leg: z.literal("last-mile"),
  floorRate: z.object({
    baseKobo: FulfillmentKoboSchema,
    perKilometerKobo: FulfillmentKoboSchema,
    perMinuteKobo: FulfillmentKoboSchema,
  }),
});
export type LastMileRunnerContract = z.infer<typeof LastMileRunnerContractSchema>;

export const RunnerContractSchema = z.discriminatedUnion("leg", [
  FirstMileRunnerContractSchema,
  SecondMileRunnerContractSchema,
  LastMileRunnerContractSchema,
]);
export type RunnerContract = z.infer<typeof RunnerContractSchema>;

export const DispatchPolicySchema = z.object({
  id: IdSchema,
  marketId: IdSchema,
  leg: RunnerLegSchema,
  preferredChannel: RunnerChannelSchema.default("internal"),
  gigEnabled: z.boolean().default(false),
  preferredWindowMs: z.number().int().positive().default(2 * 60_000),
  allRunnerWindowMs: z.number().int().positive().default(8 * 60_000),
  active: z.boolean(),
}).refine((policy) => policy.preferredChannel === "internal" || policy.gigEnabled, {
  message: "Gig preference requires Gig supply to be enabled",
});
export type DispatchPolicy = z.infer<typeof DispatchPolicySchema>;

export const RouteAwareRunnerOfferSchema = z.object({
  id: IdSchema,
  tripId: IdSchema,
  runnerId: IdSchema,
  runnerChannel: RunnerChannelSchema,
  channelPreference: RunnerChannelPreferenceSchema,
  route: LogisticsRouteSchema,
  fixedRunnerPayableKobo: FulfillmentKoboSchema.optional(),
  payableSnapshot: z.object({
    contractIds: z.array(IdSchema).min(1),
    normalizedAverageRate: z.number().finite().nonnegative(),
    distanceMeters: z.number().finite().nonnegative(),
    durationMs: z.number().finite().nonnegative(),
  }).optional(),
  offeredAt: TimestampSchema,
  expiresAt: TimestampSchema,
  status: z.enum(["open", "accepted", "expired", "rejected", "withdrawn"]),
}).refine((offer) => offer.expiresAt > offer.offeredAt, { message: "offer expiry must follow offer creation" });
export type RouteAwareRunnerOffer = z.infer<typeof RouteAwareRunnerOfferSchema>;

export const CustodySubjectsSchema = z.object({
  productIds: z.array(IdSchema).optional(),
  cartIds: z.array(IdSchema).optional(),
  palletIds: z.array(IdSchema).optional(),
});
export type CustodySubjects = z.infer<typeof CustodySubjectsSchema>;

export const CustodyProofSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("qr"), challengeId: IdSchema }),
  z.object({
    kind: z.literal("short-code"),
    codeHash: IdSchema,
    expiresAt: TimestampSchema,
    consumedAt: TimestampSchema.optional(),
  }),
]);
export type CustodyProof = z.infer<typeof CustodyProofSchema>;

export const CustodyEventSchema = z.object({
  id: IdSchema,
  actorId: IdSchema,
  action: z.enum(["pickup", "sortation-receipt", "load", "consolidation-receipt", "delivery", "collection"]),
  subjects: CustodySubjectsSchema,
  proof: CustodyProofSchema,
  photoRefs: z.array(z.string().min(1)).min(1),
  connectivity: z.enum(["online", "offline"]),
  state: z.enum(["pending", "confirmed"]),
  occurredAt: TimestampSchema,
}).superRefine((event, context) => {
  const subjectCount = (event.subjects.productIds?.length ?? 0) +
    (event.subjects.cartIds?.length ?? 0) + (event.subjects.palletIds?.length ?? 0);
  if (subjectCount === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Custody Event requires a Product, Cart, or Pallet subject" });
  }
  if (event.connectivity === "offline" && event.state === "confirmed") {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "offline Custody Events remain pending and never confirm" });
  }
  if (event.proof.kind === "short-code") {
    if (event.proof.expiresAt <= event.occurredAt) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "one-time short-code must expire after the custody attempt" });
    }
    if (event.state === "confirmed" && event.proof.consumedAt === undefined) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "confirmed short-code custody requires consumption" });
    }
  }
});
export type CustodyEvent = z.infer<typeof CustodyEventSchema>;

export const BuyerFulfillmentStatusValueSchema = z.enum([
  "confirmed",
  "being-prepared",
  "ready-for-collection",
  "out-for-delivery",
  "delayed",
  "completed",
]);
export type BuyerFulfillmentStatusValue = z.infer<typeof BuyerFulfillmentStatusValueSchema>;

export const BuyerSafeDestinationSchema = z.object({
  mode: DeliveryModeSchema,
  label: z.string().trim().min(1).max(200),
  address: z.string().trim().min(1).max(1000),
  plusCode: z.string().trim().min(1).max(100).optional(),
}).strict();
export type BuyerSafeDestination = z.infer<typeof BuyerSafeDestinationSchema>;

export const BuyerFulfillmentChargesSchema = z.object({
  goodsKobo: FulfillmentKoboSchema,
  deliveryKobo: FulfillmentKoboSchema,
  totalKobo: FulfillmentKoboSchema,
  outstandingDemurrageKobo: FulfillmentKoboSchema.default(0),
}).strict();
export type BuyerFulfillmentCharges = z.infer<typeof BuyerFulfillmentChargesSchema>;

export const BuyerFulfillmentStatusSchema = z.object({
  deliveryGroupId: IdSchema,
  status: BuyerFulfillmentStatusValueSchema,
  destination: BuyerSafeDestinationSchema,
  charges: BuyerFulfillmentChargesSchema,
  etaRange: z.object({ earliestAt: TimestampSchema, latestAt: TimestampSchema }).refine((range) => range.latestAt >= range.earliestAt).nullable().optional(),
  instructions: z.string().trim().min(1).max(2000).optional(),
  collectionAvailableFrom: TimestampSchema.nullable().optional(),
  prepaidStorageEndsAt: TimestampSchema.nullable().optional(),
  actionRequired: z.enum(["none", "collect", "pay-demurrage", "await-triage"]).optional(),
  updatedAt: TimestampSchema,
}).strict();
export type BuyerFulfillmentStatus = z.infer<typeof BuyerFulfillmentStatusSchema>;

export const OperatorRouteAssignmentSchema = z.object({
  tripId: IdSchema,
  runnerId: IdSchema,
  runnerChannel: RunnerChannelSchema,
  contractId: IdSchema,
  runnerPayableKobo: FulfillmentKoboSchema,
});
export type OperatorRouteAssignment = z.infer<typeof OperatorRouteAssignmentSchema>;

export const OperatorFulfillmentRouteSchema = z.object({
  planId: IdSchema,
  routes: z.array(LogisticsRouteSchema),
  trips: z.array(FulfillmentTripSchema),
  loads: z.array(SecondMileLoadSchema),
  assignments: z.array(OperatorRouteAssignmentSchema),
  sellerContacts: z.array(z.object({ sellerId: IdSchema, displayName: z.string().min(1), phone: z.string().min(1) })),
  economics: z.object({
    runnerPayableKobo: FulfillmentKoboSchema,
    customerChargesKobo: FulfillmentKoboSchema,
    platformGainLossKobo: z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
    deliveryMarginKobo: FulfillmentKoboSchema,
  }),
});
export type OperatorFulfillmentRoute = z.infer<typeof OperatorFulfillmentRouteSchema>;

export const PackagingDiscrepancySchema = z.object({
  id: IdSchema,
  productId: IdSchema,
  expected: PackagingSnapshotSchema,
  observed: z.object({
    bagCount: z.number().int().positive(),
    verifiedWeightKg: z.number().finite().positive().optional(),
    lengthCm: z.number().finite().positive().optional(),
    widthCm: z.number().finite().positive().optional(),
    heightCm: z.number().finite().positive().optional(),
  }),
  evidenceRefs: z.array(z.string().min(1)).min(1),
  status: z.enum(["open", "accepted", "resolved"]),
  recordedAt: TimestampSchema,
});
export type PackagingDiscrepancy = z.infer<typeof PackagingDiscrepancySchema>;
