import { z } from "zod";
import { TimestampSchema } from "./primitives.js";
import { PickupLocationSchema, ShopItemRecordSchema, StoreRevisionSchema } from "./store-governance.js";

/**
 * A Store is a seller's virtual storefront registered to one market
 * (GLOSSARY.md). Its Shop Items link global dictionary entries to the Store
 * and determine which entries Buyers can select in that Market (ADR-0006).
 */
export const StoreSchema = z.object({
  id: z.string().min(1),
  market: z.string().min(1),
  name: z.string().min(1),
  /** Authoritative payout/authorization owner; never a client-asserted display name. */
  sellerParticipantId: z.string().min(1),
  exchangePoint: z.string().min(1),
  /** Canonical structured location; absent on legacy rows with no reliable GPS pin. */
  pickupLocation: PickupLocationSchema.optional(),
  /** Active display-name projection of the Store's dictionary-linked Shop Items. */
  shopItems: z.array(z.string().min(1)),
  shopItemRecords: z.array(ShopItemRecordSchema),
  pendingRevision: StoreRevisionSchema.optional(),
  joinedAt: TimestampSchema,
});
export type Store = z.infer<typeof StoreSchema>;

/** Seller → edge: register a store when joining a market. `storeId` is the idempotency key. */
export const StoreRegisteredSchema = z.object({
  type: z.literal("store.registered"),
  storeId: z.string().min(1),
  market: z.string().min(1),
  name: z.string().min(1),
  /** Edge-owned on authenticated writes; optional only for legacy direct-DO dev fixtures. */
  sellerParticipantId: z.string().min(1).optional(),
  exchangePoint: z.string().min(1),
  pickupLocation: PickupLocationSchema.optional(),
  shopItemDictionaryIds: z.array(z.string().min(1)).min(1),
});
export type StoreRegistered = z.infer<typeof StoreRegisteredSchema>;

/** Edge → market: the store is registered; the vocabulary may have grown. */
export const StoreRecordedSchema = z.object({
  type: z.literal("store.recorded"),
  store: StoreSchema,
});
export type StoreRecorded = z.infer<typeof StoreRecordedSchema>;
