import { z } from "zod";
import {
  IntentSchema,
  KoboSchema,
  LocationFixSchema,
  ProductRetirementReasonSchema,
  ProductSchema,
  TimestampSchema,
  RunnerTelemetrySchema,
  RunnerOperationalStatusSchema,
  RunnerKindSchema,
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
   * Market geography supports configured pickup locations and geofence checks.
   * Replacement checkout still requires fresh OSRM results; missing geography
   * or routing never authorizes a static or straight-line quote.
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

/** MarketDO → buyers: the live discovery index for an intent. */
export const IntentProductsResponseSchema = z.object({
  productIds: z.array(z.string().min(1)),
});
export type IntentProductsResponse = z.infer<typeof IntentProductsResponseSchema>;

/** A seller's offer of a Product in response to an Intent (store route → ProductDO /offer). */
export const OfferProductRequestSchema = ProductSchema.pick({
  shopItem: true,
  shopItemDictionaryId: true,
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
