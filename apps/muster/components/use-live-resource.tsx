"use client";

import { useCallback, useEffect, useState } from "react";
import type { ZodType } from "zod";
import { operatorGet, type OperatorScope } from "../src/lib/operator-api";

export function useLiveResource<T>(operation: string, scope: OperatorScope | null, schema: ZodType<T>) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    let active = true;
    if (!scope) { setData(null); setError(""); setLoading(false); return; }
    setLoading(true); setError("");
    operatorGet(operation, scope, schema).then((result) => {
      if (active) setData(result);
    }).catch((cause) => {
      if (active) { setData(null); setError(cause instanceof Error ? cause.message : "Live data could not be loaded."); }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [operation, scope?.organizationId, scope?.pointId, schema, version]);
  return { data, loading, error, reload };
}

export function ScopeRequired() {
  return <div className="state-panel"><strong>Select an operating context</strong><p>Choose an operator business and enter its edge-issued Muster Point ID to continue.</p></div>;
}
