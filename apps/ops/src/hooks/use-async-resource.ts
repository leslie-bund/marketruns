import { useCallback, useEffect, useState } from "react";

export function useAsyncResource<T>(loader: () => Promise<T>) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ revision: number; data: T | null; error: string }>({ revision: -1, data: null, error: "" });
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    let cancelled = false;
    void loader()
      .then((data) => { if (!cancelled) setState({ revision, data, error: "" }); })
      .catch((reason: unknown) => {
        if (!cancelled) setState({ revision, data: null, error: reason instanceof Error ? reason.message : "Could not load records." });
      });
    return () => { cancelled = true; };
  }, [loader, revision]);

  const loading = state.revision !== revision;
  return { data: loading ? null : state.data, loading, error: loading ? "" : state.error, refresh };
}
