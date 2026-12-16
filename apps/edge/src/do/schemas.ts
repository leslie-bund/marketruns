import { z } from "zod";
import {
  GeoPointValueSchema,
  HandoffInitiatedSchema,
  IntentSchema,
  KoboSchema,
  LocationFixSchema,
  ProductRetirementReasonSchema,
  ProductSchema,
  RunRouteSchema,
  DeliveryReceiverSchema,
  TimestampSchema,
  RunDeliveryPricingSchema,
  RunKindSchema,
  RunRecipientSnapshotSchema,
  MusterPointSnapshotSchema,
  RunnerTelemetrySchema,
  RunnerOperationalStatusSchema,
  RunnerKindSchema,
  PackageMeasurementSchema,
  PackagingSnapshotSchema,
  SellerListingFulfillmentSchema,
} from "@market-runs/proto";

/**
 * Internal DO-to-DO request/response shapes. Every field type is borrowed
 * from @market-runs/proto schemas — these are routing payloads, not a
 * parallel client wire.
 */

/** A named place in the market with coordinates — routing resolves names to these. */
export const GeoPointSchema = z.object({
  name: z.string().min(1),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
export type GeoPoint = z.infer<typeof GeoPointSchema>;

/** Per-market operational config: close gate, trip estimate, floor-rate and settlement coefficients. */
export const MarketConfigSchema = z.object({
  /** Next market close, epoch ms. Checkout requires close − now > estTrip + buffer. */
  closeAt: TimestampSchema,
  /**
   * Dev-stage rollover marker (ADR-0013): true once ops has written the
   * config — an ops-set close is deliberate and never rolls forward. Absent/
   * false means auto-generated; an expired auto-generated closeAt lazily
   * rolls forward by MARKET_OPEN_WINDOW_MS when next evaluated (MarketDO.config()).
   */
  opsConfigured: z.boolean().optional(),
  estTripMs: z.number().int().nonnegative(),
  bufferMs: z.number().int().nonnegative(),
  /** Floor Rate inputs (domain floorRate); real distance/duration come from routing at checkout. */
  floorRate: z.object({
    distanceMeters: z.number().nonnegative(),
    estimatedDurationMs: z.number().nonnegative(),
    baseKobo: KoboSchema,
    perKilometerKobo: KoboSchema,
    perMinuteKobo: KoboSchema,
  }),
  settlement: z.object({
    goodsCommissionBps: z.number().int().min(0).max(10_000),
    deliveryMarginKobo: KoboSchema,
  }),
  /**
   * Market geography for routing at checkout: the center is the runner's
   * start and the reference for short Plus Codes; exchange/muster points
   * resolve stop and delivery names to coordinates. Optional so configs
   * written before routing landed keep parsing — routing falls back to the
   * static floor-rate inputs when it is absent.
   */
  geo: z
    .object({
      center: GeoPointSchema.omit({ name: true }),
      radiusMeters: z.number().int().positive().default(750),
      exchangePoints: z.array(GeoPointSchema),
      musterPoints: z.array(GeoPointSchema),
    })
    .optional(),
});
export type MarketConfig = z.infer<typeof MarketConfigSchema>;

/**
 * The default market open window (ADR-0013 dev stage): an auto-generated
 * config closes 8h after creation, and an expired one lazily rolls forward
 * by this same window so a dev/stage market never expires permanently.
 */
export const MARKET_OPEN_WINDOW_MS = 8 * 60 * 60 * 1000;

/** A sensible default so a market works before ops configures it. Values are tunable per market. */
export function defaultMarketConfig(now: number, center = { latitude: 6.4541, longitude: 3.3947 }): MarketConfig {
  return {
    closeAt: now + MARKET_OPEN_WINDOW_MS,
    opsConfigured: false,
    estTripMs: 20 * 60 * 1000,
    bufferMs: 5 * 60 * 1000,
    floorRate: {
      distanceMeters: 3_000,
      estimatedDurationMs: 20 * 60 * 1000,
      baseKobo: 100_000,
      perKilometerKobo: 20_000,
      perMinuteKobo: 500,
    },
    settlement: { goodsCommissionBps: 1_000, deliveryMarginKobo: 10_000 },
    // Balogun Market, Lagos Island — demo geography until ops configures the
    // real exchange points. All within a few hundred metres of the market.
    geo: {
      center,
      radiusMeters: 750,
      exchangePoints: [
        { name: "Balogun Market, Stall B14", latitude: 6.4544, longitude: 3.3949 },
        { name: "Balogun Market, Stall A02", latitude: 6.4536, longitude: 3.394 },
        { name: "Balogun Market, Stall C21", latitude: 6.4548, longitude: 3.3941 },
      ],
      musterPoints: [
        { name: "Balogun Market Partner", latitude: 6.4556, longitude: 3.3962 },
      ],
    },
  };
}

export const CloseGateResponseSchema = z.object({
  ok: z.boolean(),
  refusal: z.string().nullable(),
  closeAt: z.number(),
  now: z.number(),
  estTripMs: z.number(),
  bufferMs: z.number(),
});
export type CloseGateResponse = z.infer<typeof CloseGateResponseSchema>;

export const IntentLookupResponseSchema = z.discriminatedUnion("found", [
  z.object({ found: z.literal(false) }),
  z.object({
    found: z.literal(true),
    intent: IntentSchema,
    /** The intent's TTL deadline in the MarketDO. */
    expiresAt: TimestampSchema,
  }),
]);
export type IntentLookupResponse = z.infer<typeof IntentLookupResponseSchema>;

/** ProductDO → MarketDO at offer time: index the product under its intent. */
export const IntentProductRequestSchema = z.object({
  intentId: z.string().min(1),
  productId: z.string().min(1),
});
export type IntentProductRequest = z.infer<typeof IntentProductRequestSchema>;

/** A shop-item vocabulary string (ADR-0006): a trimmed display name, 1–64 chars. */
export const VocabularyItemSchema = z.string().trim().min(1).max(64);

/**
 * Ops console → MarketDO vocabulary moderation (ADR-0006: the platform
 * curates normalization and synonyms, not a canon). `remove` drops the item
 * from every store's shop items; `rename` rewrites it in place — the
 * normalization lever. Matching inside the DO is case-insensitive, the same
 * semantics as the /intents scope filter.
 */
export const ModerateVocabularyRequestSchema = z
  .discriminatedUnion("action", [
    z.object({ action: z.literal("remove"), item: VocabularyItemSchema }),
    z.object({ action: z.literal("rename"), from: VocabularyItemSchema, to: VocabularyItemSchema }),
  ])
  .refine((data) => data.action !== "rename" || data.from !== data.to, {
    message: "rename from and to must differ",
    path: ["to"],
  });
export type ModerateVocabularyRequest = z.infer<typeof ModerateVocabularyRequestSchema>;

/** MarketDO → ops console: the post-action vocabulary plus every store the action touched. */
export const ModerateVocabularyResponseSchema = z.object({
  vocabulary: z.array(z.string()),
  affectedStores: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type ModerateVocabularyResponse = z.infer<typeof ModerateVocabularyResponseSchema>;

/** MarketDO → buyers: the live discovery index for an intent. */
export const IntentProductsResponseSchema = z.object({
  productIds: z.array(z.string().min(1)),
});
export type IntentProductsResponse = z.infer<typeof IntentProductsResponseSchema>;

/** A seller's offer of a Product in response to an Intent (store route → ProductDO /offer). */
export const OfferProductRequestSchema = ProductSchema.pick({
  shopItem: true,
  quantity: true,
  unit: true,
  priceKobo: true,
  sellerName: true,
  storeId: true,
  sellerParticipantId: true,
  sellerListingId: true,
  bagCategoryId: true,
  bagCount: true,
  packaging: true,
  fulfillment: true,
  exchangePoint: true,
  photoCaptureRef: true,
  videoCaptureRef: true,
}).extend({
  productId: z.string().min(1),
  intentId: z.string().min(1),
  /** The offering store's market; determines which MarketDO holds the intent. */
  market: z.string().min(1),
});
export type OfferProductRequest = z.infer<typeof OfferProductRequestSchema>;

/** ProductDO → CartDO after a successful accept. */
export const CartAppendRequestSchema = z.object({
  cartId: z.string().min(1),
  market: z.string().min(1),
  /** The accepting buyer's identity (resolved at the auth seam, ADR-0015) — the cart's owner. */
  buyerId: z.string().min(1),
  product: ProductSchema,
});
export type CartAppendRequest = z.infer<typeof CartAppendRequestSchema>;

export const RetireProductRequestSchema = z.object({
  reason: ProductRetirementReasonSchema,
});
export type RetireProductRequest = z.infer<typeof RetireProductRequestSchema>;

export const ProductPackagingRequestSchema = z.object({
  productId: z.string().min(1),
  packaging: PackagingSnapshotSchema,
  submissionMethod: SellerListingFulfillmentSchema.optional(),
});
export type ProductPackagingRequest = z.infer<typeof ProductPackagingRequestSchema>;

export const CartProductPackagingRequestSchema = z.object({ product: ProductSchema });
export type CartProductPackagingRequest = z.infer<typeof CartProductPackagingRequestSchema>;

export const CartPaymentStateRequestSchema = z.object({
  paymentStatus: z.enum(["unpaid", "pending", "ambiguous", "paid"]),
});
export type CartPaymentStateRequest = z.infer<typeof CartPaymentStateRequestSchema>;

export const CancelCartRequestSchema = z.object({
  cartId: z.string().min(1),
  /** Server-resolved owner when called from an authenticated Participant route. */
  buyerId: z.string().min(1).optional(),
});
export type CancelCartRequest = z.infer<typeof CancelCartRequestSchema>;

export const RematchListingCommandSchema = z.object({
  market: z.string().min(1),
  sellerListingId: z.string().min(1),
  previousProductId: z.string().min(1),
  previousIntentId: z.string().min(1),
  product: ProductSchema,
});
export type RematchListingCommand = z.infer<typeof RematchListingCommandSchema>;

export const RematchListingRequestSchema = z.object({ sellerListingId: z.string().min(1).optional() });
export type RematchListingRequest = z.infer<typeof RematchListingRequestSchema>;

export const InitiateHandoffRequestSchema = HandoffInitiatedSchema.pick({
  handoffId: true,
  handoffType: true,
  exchangePointId: true,
  storeId: true,
  counterparty: true,
});
export type InitiateHandoffRequest = z.infer<typeof InitiateHandoffRequestSchema>;

export const HandoffRefRequestSchema = z.object({
  handoffId: z.string().min(1),
  /** Edge-resolved attribution; never accepted from a client body. */
  confirmedBy: z.string().min(1),
});
export type HandoffRefRequest = z.infer<typeof HandoffRefRequestSchema>;

/** CartDO → RunDO at checkout: the Run projection plus its settlement legs and coefficients. */
export const SeedRunRequestSchema = z.object({
  run: z.object({
    id: z.string().min(1),
    market: z.string().min(1),
    status: z.enum(["unassigned", "assigned", "collecting", "delivering", "delivered", "closed", "aborted"]),
    kind: RunKindSchema.optional(),
    floorRateKobo: KoboSchema,
    deliveryPricing: RunDeliveryPricingSchema.optional(),
    musterPoint: MusterPointSnapshotSchema.optional(),
    auctionExpiresAt: TimestampSchema.optional(),
    delivery: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("plus-code"), plusCode: z.string().min(1) }),
      z.object({ kind: z.literal("muster-point"), name: z.string().min(1) }),
    ]),
    receiver: DeliveryReceiverSchema.default({ kind: "buyer" }),
    delegatedByParticipantId: z.string().min(1).optional(),
    stops: z.array(z.object({
      sellerName: z.string().min(1),
      storeId: z.string().min(1).optional(),
      sellerParticipantId: z.string().min(1).optional(),
      exchangePoint: z.string().min(1),
      shopItems: z.array(z.string().min(1)),
      status: z.enum(["next", "upcoming", "completed"]),
      legDistanceMeters: z.number().nonnegative().optional(),
      legDurationSeconds: z.number().nonnegative().optional(),
      location: GeoPointValueSchema.optional(),
    })),
    /** Routed trip path + totals when OSRM was reachable at checkout; absent otherwise. */
    route: RunRouteSchema.optional(),
  }),
  legs: z.array(z.object({
    /** Participant id remains the payout identity; Store id keys stop completion. */
    sellerId: z.string().min(1),
    amountKobo: KoboSchema,
    storeId: z.string().min(1).optional(),
  })).min(1),
  settlement: z.object({
    goodsCommissionBps: z.number().int().min(0).max(10_000),
    deliveryMarginKobo: KoboSchema,
  }),
  /** Durable identities carried from checkout through to the archive records. */
  buyerId: z.string().min(1),
  runnerId: z.string().min(1).nullable(),
  sellerParticipantIds: z.array(z.string().min(1)).optional(),
  /** Actual confirmed holds only; omitted in the legacy unpaid development posture. */
  buyerHoldKobo: KoboSchema.optional(),
  proposedDeliveryPriceKobo: KoboSchema.optional(),
  paymentRefs: z.array(z.string().min(1)).default([]),
});
export type SeedRunRequest = z.infer<typeof SeedRunRequestSchema>;

export const ClaimRunRequestSchema = z.object({ participantId: z.string().min(1), location: LocationFixSchema.optional() });
export type ClaimRunRequest = z.infer<typeof ClaimRunRequestSchema>;

export const RunnerTelemetryRequestSchema = RunnerTelemetrySchema;
export type RunnerTelemetryRequest = z.infer<typeof RunnerTelemetryRequestSchema>;

export const RunnerAssignmentRequestSchema = z.object({
  runnerId: z.string().min(1),
  runId: z.string().min(1),
  destination: RunKindSchema,
});
export type RunnerAssignmentRequest = z.infer<typeof RunnerAssignmentRequestSchema>;

export const RunnerAssignmentResponseSchema = z.object({
  runnerId: z.string().min(1),
  runnerKind: RunnerKindSchema,
  poolId: z.string().min(1).optional(),
  recipient: RunRecipientSnapshotSchema.optional(),
  operationalStatus: RunnerOperationalStatusSchema,
  telemetry: RunnerTelemetrySchema,
  batteryLevel: z.number().int().min(0).max(100),
});
export type RunnerAssignmentResponse = z.infer<typeof RunnerAssignmentResponseSchema>;

export const RunnerReleaseRequestSchema = z.object({ runnerId: z.string().min(1), runId: z.string().min(1) });
export type RunnerReleaseRequest = z.infer<typeof RunnerReleaseRequestSchema>;

export const TripAuctionOfferRequestSchema = z.object({
  offerId: z.string().min(1),
  runnerId: z.string().min(1),
  deliveryPriceKobo: KoboSchema,
});
export type TripAuctionOfferRequest = z.infer<typeof TripAuctionOfferRequestSchema>;

export const TripAuctionSelectionRequestSchema = z.object({
  offerId: z.string().min(1),
  buyerId: z.string().min(1),
  /** Confirmed additional hold references; amounts and ownership are read from payments. */
  paymentRefs: z.array(z.string().min(1)).max(20).default([]),
});
export type TripAuctionSelectionRequest = z.infer<typeof TripAuctionSelectionRequestSchema>;

export const MusterAcceptRequestSchema = z.object({ runnerId: z.string().min(1) });
export type MusterAcceptRequest = z.infer<typeof MusterAcceptRequestSchema>;

export const MusterReceiptRequestSchema = z.object({
  challengeId: z.string().min(1),
  challenge: z.string().min(6).max(1000),
  photoCaptureRef: z.string().min(1),
  receivedByOperatorId: z.string().min(1),
});
export type MusterReceiptRequest = z.infer<typeof MusterReceiptRequestSchema>;

export const BuyerCollectionRequestSchema = z.object({
  challengeId: z.string().min(1),
  challenge: z.string().min(6).max(1000),
  photoCaptureRef: z.string().min(1),
  collectedByParticipantId: z.string().min(1).nullable().optional(),
  designatedReceiverName: z.string().trim().min(1).max(100).nullable().optional(),
  confirmedByOperatorId: z.string().min(1),
});
export type BuyerCollectionRequest = z.infer<typeof BuyerCollectionRequestSchema>;

export const MusterMeasurementRequestSchema = z.object({
  id: z.string().min(1),
  pointId: z.string().min(1),
  packages: z.array(PackageMeasurementSchema).min(1),
  totalActualWeightKg: z.number().finite().positive(),
  scaleId: z.string().min(1),
  scaleDisplayCaptureRefs: z.array(z.string().min(1)).min(1),
  measuredByOperatorId: z.string().min(1),
  notes: z.string().trim().min(1).max(2000).optional(),
});
export type MusterMeasurementRequest = z.infer<typeof MusterMeasurementRequestSchema>;

export const MusterFollowUpRequestSchema = z.object({
  runId: z.string().min(1),
  pointId: z.string().min(1),
  receivedAt: TimestampSchema,
});
export type MusterFollowUpRequest = z.infer<typeof MusterFollowUpRequestSchema>;

export const RunTelemetryRequestSchema = z.object({
  location: LocationFixSchema.optional(),
  heartbeatAt: TimestampSchema,
  batteryLevel: z.number().int().min(0).max(100),
  batteryObservedAt: TimestampSchema,
});
export type RunTelemetryRequest = z.infer<typeof RunTelemetryRequestSchema>;


export const DisputeRunRequestSchema = z.object({
  reason: z.string().min(1),
  /** The disputing participant, adopted from the identity headers at the edge route (ADR-0015). */
  raisedByParticipantId: z.string().min(1).optional(),
  /**
   * Evidence the raiser attaches (ADR-0007: disputes resolve evidence-first).
   * The RunDO merges these with every handoff photo reference the run holds.
   */
  evidenceRefs: z.array(z.string().min(1)).optional(),
});
export type DisputeRunRequest = z.infer<typeof DisputeRunRequestSchema>;

/**
 * Ops console → RunDO settle-only adjustment (ADR-0013). The adjustment is
 * expressed entirely as settlement-function inputs; `reason` is human context
 * echoed in the response, not a side channel.
 */
export const OpsSettleRequestSchema = z.object({
  mode: z.enum(["completed", "aborted", "disputed"]),
  /** Disputed mode: whether the evidence was ambiguous (loss absorbed, capped). */
  ambiguous: z.boolean().optional(),
  requestedPlatformLossKobo: KoboSchema.optional(),
  reason: z.string().min(1).optional(),
});
export type OpsSettleRequest = z.infer<typeof OpsSettleRequestSchema>;
