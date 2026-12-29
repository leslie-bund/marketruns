import { z } from "zod";
import { RequestIdSchema, TimestampSchema } from "./primitives.js";
import { ProductSchema, SellerListingSnapshotSchema } from "./negotiation.js";
import { PackagingSnapshotSchema } from "./fulfillment.js";
import { CartSchema } from "./cart.js";

export const ProductRetirementReasonSchema = z.enum(["sold", "expired", "withdrawn", "cart-retired"]);
export type ProductRetirementReason = z.infer<typeof ProductRetirementReasonSchema>;

export const ProductRetiredSchema = z.object({
  type: z.literal("product.retired"),
  productId: z.string().min(1),
  intentId: z.string().min(1),
  reason: ProductRetirementReasonSchema,
  retiredAt: TimestampSchema,
  snapshot: ProductSchema,
  sellerListing: SellerListingSnapshotSchema.optional(),
  packaging: PackagingSnapshotSchema.optional(),
  market: z.string().min(1).optional(),
  buyerId: z.string().min(1).optional(),
  cartId: z.string().min(1).optional(),
  requestId: RequestIdSchema.optional(),
});
export type ProductRetired = z.infer<typeof ProductRetiredSchema>;

export const CartRetirementReasonSchema = z.enum(["deadline-expired", "checked-out", "aborted"]);
export type CartRetirementReason = z.infer<typeof CartRetirementReasonSchema>;

export const CartRetiredSchema = z.object({
  type: z.literal("cart.retired"),
  cartId: z.string().min(1),
  market: z.string().min(1),
  reason: CartRetirementReasonSchema,
  retiredAt: TimestampSchema,
  snapshot: CartSchema,
  requestId: RequestIdSchema.optional(),
});
export type CartRetired = z.infer<typeof CartRetiredSchema>;
