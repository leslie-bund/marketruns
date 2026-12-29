import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";
import { useActiveMarket } from "./active-market";
import { clearCheckoutPaymentState } from "./payment-state";

const STORAGE_KEY = "market-runs:cart-state";

interface MarketCartState {
  cartId?: string;
}
type CartStateMap = Record<string, MarketCartState>;

let cache: CartStateMap = {};
let loaded = false;
const listeners = new Set<() => void>();

async function ensureLoaded(): Promise<void> {
  if (loaded) return;
  const raw = await AsyncStorage.getItem(STORAGE_KEY).catch(() => null);
  cache = raw ? (JSON.parse(raw) as CartStateMap) : {};
  loaded = true;
}

export function getStoredCartId(market: string): string | null {
  return cache[market]?.cartId ?? null;
}

async function mutate(market: string, change: (state: MarketCartState) => void): Promise<void> {
  await ensureLoaded();
  const next: MarketCartState = { ...cache[market] };
  change(next);
  cache = { ...cache, [market]: next };
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(cache)).catch(() => undefined);
  for (const listener of listeners) listener();
}

export async function recordCartId(market: string, cartId: string): Promise<void> {
  await mutate(market, (state) => {
    state.cartId = cartId;
  });
}

export async function clearCartId(market: string): Promise<void> {
  await mutate(market, (state) => {
    delete state.cartId;
  });
}

export async function clearCartState(): Promise<void> {
  cache = {};
  loaded = true;
  await Promise.all([
    AsyncStorage.removeItem(STORAGE_KEY).catch(() => undefined),
    clearCheckoutPaymentState(),
  ]);
  for (const listener of listeners) listener();
}

export function useActiveCartIds(): { cartId: string | null; loading: boolean } {
  const market = useActiveMarket();
  const [ready, setReady] = useState(loaded);
  const [, setTick] = useState(0);

  useEffect(() => {
    void ensureLoaded().then(() => {
      setReady(true);
      setTick((tick) => tick + 1);
    });
    const listener = () => setTick((tick) => tick + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  return { cartId: getStoredCartId(market), loading: !ready };
}
