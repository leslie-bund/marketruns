import type { PgTransaction } from "drizzle-orm/pg-core";
import type { CartRetired, IntentExpired, ProductRetired } from "@market-runs/proto";
import { archivedProducts, cartsArchive } from "../../../infra/drizzle/schema.js";
import { recordRetiredMedia } from "./media-retention.js";

export type ArchiveTx = PgTransaction<any, any, any>;
export const CART_SNAPSHOT_PREFIX = "snapshots/carts/";

const RETIREMENT_REASON_MAP: Record<ProductRetired["reason"], string> = {
  sold: "accepted",
  expired: "expired",
  withdrawn: "withdrawn",
  "cart-retired": "cart_expired",
};

export function productArchiveSnapshot(product: ProductRetired["snapshot"]): ProductRetired["snapshot"] {
  const { photoCaptureRef: _photo, videoCaptureRef: _video, ...snapshot } = product;
  return snapshot;
}

export function productRetiredRow(message: ProductRetired) {
  return {
    id: message.productId,
    intentId: message.intentId,
    cartId: message.cartId ?? null,
    storeId: message.snapshot.storeId ?? message.snapshot.sellerName,
    marketId: message.market ?? "unknown",
    buyerId: message.buyerId ?? null,
    sellerParticipantId: message.snapshot.sellerParticipantId ?? null,
    finalPriceKobo: message.snapshot.priceKobo,
    quantity: message.snapshot.quantity,
    retirementReason: RETIREMENT_REASON_MAP[message.reason],
    finalState: productArchiveSnapshot(message.snapshot),
    retiredAt: new Date(message.retiredAt),
  };
}

export function cartSnapshotKey(message: CartRetired): string {
  return `${CART_SNAPSHOT_PREFIX}${message.cartId}/${message.retiredAt}.json`;
}

export function cartArchiveSnapshot(message: CartRetired): CartRetired["snapshot"] {
  return { ...message.snapshot, products: message.snapshot.products.map(productArchiveSnapshot) };
}

export function cartRetiredRow(message: CartRetired) {
  return {
    id: `${message.cartId}:${message.retiredAt}`,
    cartId: message.cartId,
    marketId: message.market,
    buyerId: message.snapshot.buyerId ?? "buyer:anonymous",
    reason: message.reason,
    snapshot: cartArchiveSnapshot(message),
    retiredAt: new Date(message.retiredAt),
  };
}

export async function persistMessage(tx: ArchiveTx, message: ProductRetired | CartRetired | IntentExpired, bucket?: R2Bucket): Promise<void> {
  switch (message.type) {
    case "product.retired":
      await tx.insert(archivedProducts).values(productRetiredRow(message)).onConflictDoNothing();
      await recordRetiredMedia(tx, message);
      return;
    case "intent.expired":
      await recordRetiredMedia(tx, message);
      return;
    case "cart.retired": {
      await tx.insert(cartsArchive).values(cartRetiredRow(message)).onConflictDoNothing();
      if (!bucket) return;
      try {
        await bucket.put(cartSnapshotKey(message), JSON.stringify({ ...message, snapshot: cartArchiveSnapshot(message) }));
      } catch (error) {
        console.error(JSON.stringify({
          event: "archive.snapshot_failed",
          cartId: message.cartId,
          ...(message.requestId !== undefined ? { requestId: message.requestId } : {}),
          error: String(error),
        }));
      }
      return;
    }
  }
}
