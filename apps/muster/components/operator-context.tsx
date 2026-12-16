"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { OperatorSession } from "../src/lib/types";
import { roleCan, type OperatorPermission } from "../src/lib/permissions";
import { participantAuthClient } from "../src/lib/auth-client";
import { operatorGet, type OperatorScope } from "../src/lib/operator-api";
import { OperatorPermissionsSchema, type OperatorPermissions } from "../src/lib/logistics";

interface OperatorContextValue {
  session: OperatorSession | null;
  loading: boolean;
  error: string;
  scope: OperatorScope | null;
  pointId: string;
  permissions: OperatorPermissions | null;
  permissionsError: string;
  setPointId(pointId: string): void;
  selectOrganization(organizationId: string): Promise<void>;
  refresh(): Promise<void>;
  signOut(): Promise<void>;
  can(permission: OperatorPermission): boolean;
}

const OperatorContext = createContext<OperatorContextValue | null>(null);

export function OperatorProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [session, setSession] = useState<OperatorSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [pointId, setPointIdState] = useState("");
  const [permissions, setPermissions] = useState<OperatorPermissions | null>(null);
  const [permissionsError, setPermissionsError] = useState("");

  const load = useCallback(async (requestedOrganization?: string | null) => {
    setError("");
    try {
      const stored = requestedOrganization !== undefined ? requestedOrganization : window.localStorage.getItem("muster.organization");
      const query = stored ? `?organizationId=${encodeURIComponent(stored)}` : "";
      const response = await fetch(`/api/session${query}`, { credentials: "same-origin", cache: "no-store" });
      const body = await response.json() as { session: OperatorSession | null; message?: string };
      if (!response.ok) throw new Error(body.message ?? "Your operator session could not be loaded.");
      setSession(body.session);
      setOrganizationId(body.session?.organization?.id ?? null);
      const storedPoint = window.localStorage.getItem("muster.point");
      if (storedPoint) setPointIdState(storedPoint);
      if (!body.session) router.replace("/sign-in");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your operator session could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    let active = true;
    setPermissions(null); setPermissionsError("");
    if (!organizationId || !pointId.trim()) return;
    const scope = { organizationId, pointId: pointId.trim() };
    operatorGet("permissions", scope, OperatorPermissionsSchema).then((result) => {
      if (result.organizationId !== scope.organizationId || result.pointId !== scope.pointId) {
        throw new Error("The edge returned permissions for a different operating scope.");
      }
      if (active) setPermissions(result);
    }).catch((cause) => {
      if (active) setPermissionsError(cause instanceof Error ? cause.message : "Point permissions could not be loaded.");
    });
    return () => { active = false; };
  }, [organizationId, pointId]);

  const value = useMemo<OperatorContextValue>(() => ({
    session,
    loading,
    error,
    scope: organizationId && pointId.trim() ? { organizationId, pointId: pointId.trim() } : null,
    pointId,
    permissions,
    permissionsError,
    setPointId(value) {
      setPointIdState(value);
      if (value.trim()) window.localStorage.setItem("muster.point", value.trim());
      else window.localStorage.removeItem("muster.point");
    },
    async selectOrganization(nextOrganizationId) {
      setLoading(true);
      window.localStorage.setItem("muster.organization", nextOrganizationId);
      await load(nextOrganizationId);
    },
    refresh: () => load(organizationId),
    async signOut() {
      await participantAuthClient.signOut();
      window.localStorage.removeItem("muster.organization");
      router.replace("/sign-in");
    },
    can(permission) {
      if (permission === "member:manage") return session?.membership ? roleCan(session.membership.role, permission) : false;
      return permissions ? roleCan(permissions.role, permission) : false;
    },
  }), [session, loading, error, organizationId, pointId, permissions, permissionsError, load, router]);

  return <OperatorContext.Provider value={value}>{children}</OperatorContext.Provider>;
}

export function useOperator(): OperatorContextValue {
  const value = useContext(OperatorContext);
  if (!value) throw new Error("useOperator must be used inside OperatorProvider");
  return value;
}
