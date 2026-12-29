import { useState } from "react";
import type { Intent, Product, Store } from "@market-runs/proto";
import { useActiveMarket, useActiveStore } from "../../api";
import { discoverIntentsForItems, listSellerTrips } from "../../api";
import { useLiveEvents, usePoll } from "../../api";

/**
 * Open demand in the market, scoped to the store's shop items (GLOSSARY: an
 * intent is visible to stores whose shop items match it; the vocabulary is
 * the room — ADR-0006). One filtered discovery call, no fan-out; live over
 * the market's WebSocket on the `intents` topic, so this device only ever
 * hears intent lifecycle events.
 */
export function useOpenIntents(shopItems?: string[] | null, storeId?: string) {
  const market = useActiveMarket();
  const [presenceError, setPresenceError] = useState<string | null>(null);
  const poll = usePoll(async () => {
    if (!shopItems || shopItems.length === 0) return [] as Intent[];
    const entries = await discoverIntentsForItems(shopItems, storeId);
    return entries.map((entry) => entry.intent);
  }, 15000);
  useLiveEvents(
    `/markets/${encodeURIComponent(market)}`,
    () => poll.refresh(),
    () => poll.refresh(),
    ["intents"],
    { ...(storeId ? { storeId } : {}), heartbeat: Boolean(storeId), onPresenceError: setPresenceError },
  );
  return { ...poll, presenceError };
}

/**
 * The store's live products: everything offered across the market by THIS
 * store. Store id is authoritative; sellerName is used only for legacy
 * products that predate it. One discovery call scoped
 * to the store's shop items (from the active-store cache) returns the matching
 * intents with their products inline — no all-intents fetch, no per-intent
 * lookups.
 */
export function sellerOwnsProduct(product: Pick<Product, "sellerName" | "storeId">, store: Store | null, legacyStoreName?: string): boolean {
  return product.storeId !== undefined
    ? product.storeId === store?.id
    : product.sellerName === (store?.name ?? legacyStoreName);
}

export function useSellerProducts(storeName: string | undefined, intervalMs = 4000): {
  products: Product[];
  loading: boolean;
  refresh: () => void;
} {
  const { store } = useActiveStore();
  const shopItems = store?.shopItemRecords.filter((item) => item.active).map((item) => item.dictionaryId) ?? null;
  const { data, refresh, error } = usePoll(async () => {
    if (!storeName || !shopItems || shopItems.length === 0) return [] as Product[];
    const entries = await discoverIntentsForItems(shopItems, store?.id);
    return entries
      .flatMap((entry) => entry.products)
      .filter(
        (product) =>
          sellerOwnsProduct(product, store, storeName) &&
          // Accepted stays visible: it is the seller's door into the trip
          // carrying their product (view trip → handoff QR).
          (product.status === "available" || product.status === "negotiating" || product.status === "accepted"),
      );
  }, intervalMs);
  void error;
  return { products: data ?? [], loading: data === null, refresh };
}

export function useSellerBadges(store: Store | null): { demand: number; threads: number; trip: number } {
  const intents = useOpenIntents(store?.shopItemRecords.filter((item) => item.active).map((item) => item.dictionaryId) ?? null, store?.id);
  const mine = useSellerProducts(store?.name);
  const trips = usePoll(listSellerTrips, 15_000);

  const demand = intents.data?.filter((intent) => intent.status === "open").length ?? 0;
  const threads = mine.products.filter((product) => product.status === "negotiating").length;
  return { demand, threads, trip: trips.data?.filter((trip) => trip.status === "assigned").length ?? 0 };
}
