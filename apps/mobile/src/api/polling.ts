export type PollingControllerOptions<T> = {
  load: () => Promise<T>;
  intervalMs: number;
  isForeground: () => boolean;
  subscribeToForeground: (listener: () => void) => () => void;
  onData: (data: T) => void;
  onError: (error: unknown) => void;
  setTimer?: (callback: () => void, intervalMs: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
};

export function createPollingController<T>({
  load,
  intervalMs,
  isForeground,
  subscribeToForeground,
  onData,
  onError,
  setTimer = (callback, delay) => setTimeout(callback, delay),
  clearTimer = (timer) => clearTimeout(timer),
}: PollingControllerOptions<T>) {
  let active = isForeground();
  let busy = false;
  let queued = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearPendingTimer = () => {
    if (timer === undefined) return;
    clearTimer(timer);
    timer = undefined;
  };

  const poll = async () => {
    if (disposed || !active) return;
    if (busy) {
      queued = true;
      return;
    }
    busy = true;
    queued = false;
    clearPendingTimer();
    try {
      const result = await load();
      if (!disposed) onData(result);
    } catch (error) {
      if (!disposed) onError(error);
    } finally {
      busy = false;
      if (disposed || !active) return;
      if (queued) {
        queued = false;
        void poll();
      } else {
        timer = setTimer(() => {
          timer = undefined;
          void poll();
        }, intervalMs);
      }
    }
  };

  const refresh = () => {
    if (disposed || !active) return;
    clearPendingTimer();
    void poll();
  };

  const unsubscribe = subscribeToForeground(() => {
    if (disposed) return;
    const nextActive = isForeground();
    if (nextActive === active) return;
    active = nextActive;
    clearPendingTimer();
    queued = false;
    if (active) void poll();
  });

  if (active) void poll();

  return {
    refresh,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      clearPendingTimer();
      unsubscribe();
    },
  };
}
