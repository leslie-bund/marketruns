import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";

const STORAGE_KEY = "market-runs:auction-cart-ids";

export async function rememberAuctionCart(runId: string, cartId: string): Promise<void> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY).catch(() => null);
  let current: Record<string, string> = {};
  try { current = raw ? JSON.parse(raw) as Record<string, string> : {}; } catch { current = {}; }
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ ...current, [runId]: cartId })).catch(() => undefined);
}

export function useAuctionCartId(runId: string, routeCartId?: string): string | null {
  const [stored, setStored] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (routeCartId) void rememberAuctionCart(runId, routeCartId);
    void AsyncStorage.getItem(STORAGE_KEY).then((raw) => {
      if (!active) return;
      try {
        const values = raw ? JSON.parse(raw) as Record<string, string> : {};
        setStored(values[runId] ?? routeCartId ?? null);
      } catch { setStored(routeCartId ?? null); }
    }).catch(() => { if (active) setStored(routeCartId ?? null); });
    return () => { active = false; };
  }, [runId, routeCartId]);
  return routeCartId ?? stored;
}
