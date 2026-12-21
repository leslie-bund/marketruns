import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { createPollingController } from "./polling";

/**
 * Poll a read endpoint while the screen is mounted and foregrounded. Live
 * updates broadcast over WebSockets, while polling is the fallback — refresh
 * errors are surfaced, not swallowed.
 */
export function usePoll<T>(load: () => Promise<T>, intervalMs = 3000): {
  data: T | null;
  error: string | null;
  refreshing: boolean;
  refresh: () => void;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  const controllerRef = useRef<ReturnType<typeof createPollingController<T>> | null>(null);
  loadRef.current = load;

  const refresh = useCallback(() => {
    setTick((value) => value + 1);
    controllerRef.current?.refresh();
  }, []);

  useEffect(() => {
    const controller = createPollingController({
      load: () => loadRef.current(),
      intervalMs,
      isForeground: () => AppState.currentState === "active",
      subscribeToForeground: (listener) => {
        const subscription = AppState.addEventListener("change", listener);
        return () => subscription.remove();
      },
      onData: (result) => {
        setData(result);
        setError(null);
      },
      onError: (cause) => setError(cause instanceof Error ? cause.message : String(cause)),
    });
    controllerRef.current = controller;
    return () => {
      controller.dispose();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [intervalMs]);

  return { data, error, refreshing: tick > 0 && data === null, refresh };
}
