import { z } from "zod";
import { DeliverySchema, KoboSchema, TimestampSchema } from "./primitives.js";
import { ProductSchema } from "./negotiation.js";
import { DeliveryReceiverSchema } from "./run.js";
import { RunDeliveryPricingSchema } from "./delivery-payable.js";
import { MusterPointSnapshotSchema } from "./muster.js";

/**
 * The Cart's single shared lap-timer deadline (ADR-0003): 30 min from the
 * first acceptance, +10 min per additional acceptance, 60-min hard ceiling.
 * On expiry the whole Cart retires atomically — products are never
 * resurrected piecemeal.
 */
export const CartStatusSchema = z.enum(["open", "checked-out", "retired"]);
export type CartStatus = z.infer<typeof CartStatusSchema>;

export const CartPaymentStateSchema = z.enum(["unpaid", "pending", "ambiguous", "paid"]);
export type CartPaymentState = z.infer<typeof CartPaymentStateSchema>;

export const CartSchema = z.object({
  id: z.string().min(1),
  market: z.string().min(1),
  products: z.array(ProductSchema),
  firstAcceptedAt: TimestampSchema,
  acceptanceCount: z.number().int().nonnegative(),
  deadline: TimestampSchema,
  status: CartStatusSchema,
  /** Edge-resolved cart owner; optional only for legacy anonymous carts. */
  buyerId: z.string().min(1).optional(),
  /** Server-authoritative payment lock; absent on legacy stored carts means unpaid. */
  paymentStatus: CartPaymentStateSchema.optional(),
});
export type Cart = z.infer<typeof CartSchema>;

/** Buyer → edge: accept a Product into the Cart. Accept-once is enforced by the ProductDO. */
export const ProductAcceptedSchema = z.object({
  type: z.literal("product.accepted"),
  productId: z.string().min(1),
});
export type ProductAccepted = z.infer<typeof ProductAcceptedSchema>;

/** Edge → buyer: Cart state after any acceptance, extension, or retirement. */
export const CartUpdatedSchema = z.object({
  type: z.literal("cart.updated"),
  cart: CartSchema,
});
export type CartUpdated = z.infer<typeof CartUpdatedSchema>;

/** Authenticated, read-only price quote for collection before checkout. */
export const CartQuoteRequestSchema = z.object({
  delivery: DeliverySchema,
});
export type CartQuoteRequest = z.infer<typeof CartQuoteRequestSchema>;

export const CartQuoteSchema = z.object({
  quoteId: z.string().min(1),
  cartId: z.string().min(1),
  delivery: DeliverySchema,
  goodsKobo: KoboSchema,
  deliveryKobo: KoboSchema,
  totalKobo: KoboSchema,
  deliveryPricing: RunDeliveryPricingSchema.optional(),
  musterPoint: MusterPointSnapshotSchema.optional(),
  expiresAt: TimestampSchema,
});
export type CartQuote = z.infer<typeof CartQuoteSchema>;

export const CartDeliveryOptionsSchema = z.object({
  musterPoints: z.array(z.string().min(1)),
});
export type CartDeliveryOptions = z.infer<typeof CartDeliveryOptionsSchema>;

/** Buyer → edge: lock the Cart and commit to delivery. */
export const CheckoutRequestedSchema = z.object({
  type: z.literal("checkout.requested"),
  cartId: z.string().min(1),
  delivery: DeliverySchema,
  /** Server-issued routed quote reused at checkout to avoid repricing/rerouting divergence. */
  quoteId: z.string().min(1).optional(),
  /**
   * Buyer identity, client-supplied until participant auth lands on the wire
   * (documented proto gap). Absent → the run is anchored to "buyer:anonymous"
   * and reputation/ledger attribution is limited accordingly.
   */
  buyerId: z.string().min(1).optional(),
  /**
   * Payment hold reference (the checkout charge's txRef), required when the
   * edge runs with PAYMENTS_REQUIRED on: checkout is gated on a verified hold
   * covering the checkout total. Absent → unpaid dev checkout (dev default).
   */
  paymentRef: z.string().min(1).optional(),
  /** Additional held collections (for example an exact shortfall top-up); summed with paymentRef. */
  paymentRefs: z.array(z.string().min(1)).max(20).optional(),
  /** Buyer-judged buyer-location auction's initial proposed delivery price. */
  proposedDeliveryPriceKobo: KoboSchema.optional(),
  receiver: DeliveryReceiverSchema.default({ kind: "buyer" }),
});
export type CheckoutRequested = z.infer<typeof CheckoutRequestedSchema>;

/** The delivery code is returned only on the buyer's authenticated checkout/read response, never broadcast. */
export const CheckoutAcceptedSchema = z.object({
  type: z.literal("checkout.accepted"),
  cartId: z.string().min(1),
  runId: z.string().min(1),
  floorRateKobo: KoboSchema,
  proposedDeliveryPriceKobo: KoboSchema.optional(),
  deliveryPricing: RunDeliveryPricingSchema.optional(),
  musterPoint: MusterPointSnapshotSchema.optional(),
  delivery: DeliverySchema,
  receiver: DeliveryReceiverSchema.optional(),
  deliveryCode: z.string().regex(/^\d{6}$/).optional(),
  deliveryCodeExpiresAt: TimestampSchema.optional(),
  buyerId: z.string().min(1).optional(),
  runnerId: z.string().min(1).nullable().optional(),
});
export type CheckoutAccepted = z.infer<typeof CheckoutAcceptedSchema>;
