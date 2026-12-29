import { z } from "zod";
import { TimestampSchema } from "./primitives.js";
import { ProductSchema } from "./negotiation.js";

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
  buyerId: z.string().min(1).optional(),
  paymentStatus: CartPaymentStateSchema.optional(),
});
export type Cart = z.infer<typeof CartSchema>;

export const ProductAcceptedSchema = z.object({
  type: z.literal("product.accepted"),
  productId: z.string().min(1),
});
export type ProductAccepted = z.infer<typeof ProductAcceptedSchema>;

export const CartUpdatedSchema = z.object({
  type: z.literal("cart.updated"),
  cart: CartSchema,
});
export type CartUpdated = z.infer<typeof CartUpdatedSchema>;
