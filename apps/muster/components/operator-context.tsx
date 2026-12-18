"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { OperatorSession } from "../src/lib/types";
import { roleCan, type OperatorPermission } from "../src/lib/permissions";
import { participantAuthClient } from "../src/lib/auth-client";
import { operatorGet, type OperatorScope } from "../src/lib/operator-api";
import { OperatorPermissionsSchema, type OperatorPermissions } from "../src/lib/logistics";
import { OperatorPointsResponseSchema, type OperatorPoint } from "../src/lib/operator-points";

interface OperatorContextValue {
  session: OperatorSession | null;
  loading: boolean;
  error: string;
  scope: OperatorScope | null;
  points: OperatorPoint[];
  pointsLoading: boolean;
  pointsError: string;
  pointId: string;
  permissions: OperatorPermissions | null;
  permissionsError: string;
  selectPoint(pointId: string): void;
  selectOrganization(organizationId: string): Promise<void>;
  refresh(): Promise<void>;
  signOut(): Promise<void>;
  can(permission: OperatorPermission): boolean;
}

const OperatorContext = createContext<OperatorContextValue | null>(null);

function clearStoredPoint() {
  window.localStorage.removeItem("muster.point");
}

export function OperatorProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [session, setSession] = useState<OperatorSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [points, setPoints] = useState<OperatorPoint[]>([]);
  const [pointsLoading, setPointsLoading] = useState(false);
  const [pointsError, setPointsError] = useState("");
  const [pointsRevision, setPointsRevision] = useState(0);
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
      if (!body.session) {
        clearStoredPoint();
        setPointIdState("");
        router.replace("/sign-in");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your operator session could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    let active = true;
    setPoints([]);
    setPointsError("");
    setPermissions(null);
    setPermissionsError("");
    if (!organizationId) {
      setPointsLoading(false);
      setPointIdState("");
      return;
    }
    setPointsLoading(true);
    fetch(`/api/operator/points?organizationId=${encodeURIComponent(organizationId)}`, {
      credentials: "same-origin",
      cache: "no-store",
    }).then(async (response) => {
      const body = await response.json().catch(() => null) as unknown;
      if (!response.ok) {
        const message = body && typeof body === "object" && "message" in body
          ? String((body as { message?: unknown }).message ?? "Muster Points could not be loaded.")
          : "Muster Points could not be loaded.";
        throw new Error(message);
      }
      const parsed = OperatorPointsResponseSchema.safeParse(body);
      if (!parsed.success) throw new Error("The edge returned an invalid Muster Point list.");
      return parsed.data.points;
    }).then((nextPoints) => {
      if (!active) return;
      setPoints(nextPoints);
      setPointIdState((current) => {
        const stored = window.localStorage.getItem("muster.point");
        const next = [current, stored].find((candidate) =>
          candidate && nextPoints.some((point) => point.id === candidate)) ??
          (nextPoints.length === 1 ? nextPoints[0]!.id : "");
        if (next) window.localStorage.setItem("muster.point", next);
        else clearStoredPoint();
        return next;
      });
    }).catch((cause) => {
      if (!active) return;
      setPoints([]);
      clearStoredPoint();
      setPointIdState("");
      setPointsError(cause instanceof Error ? cause.message : "Muster Points could not be loaded.");
    }).finally(() => {
      if (active) setPointsLoading(false);
    });
    return () => { active = false; };
  }, [organizationId, pointsRevision]);

  const activePointId = points.some((point) => point.id === pointId) ? pointId : "";

  useEffect(() => {
    let active = true;
    setPermissions(null);
    setPermissionsError("");
    if (!organizationId || !activePointId) return;
    const scope = { organizationId, pointId: activePointId };
    operatorGet("permissions", scope, OperatorPermissionsSchema).then((result) => {
      if (result.organizationId !== scope.organizationId || result.pointId !== scope.pointId) {
        throw new Error("The edge returned permissions for a different operating scope.");
      }
      if (active) setPermissions(result);
    }).catch((cause) => {
      if (active) setPermissionsError(cause instanceof Error ? cause.message : "Point permissions could not be loaded.");
    });
    return () => { active = false; };
  }, [organizationId, activePointId]);

  const value = useMemo<OperatorContextValue>(() => ({
    session,
    loading,
    error,
    scope: organizationId && activePointId ? { organizationId, pointId: activePointId } : null,
    points,
    pointsLoading,
    pointsError,
    pointId: activePointId,
    permissions,
    permissionsError,
    selectPoint(value) {
      if (!value) {
        setPointIdState("");
        clearStoredPoint();
        return;
      }
      if (!points.some((point) => point.id === value)) return;
      setPointIdState(value);
      window.localStorage.setItem("muster.point", value);
    },
    async selectOrganization(nextOrganizationId) {
      setLoading(true);
      setPointIdState("");
      setPermissions(null);
      clearStoredPoint();
      window.localStorage.setItem("muster.organization", nextOrganizationId);
      await load(nextOrganizationId);
    },
    async refresh() {
      setPointsRevision((value) => value + 1);
      await load(organizationId);
    },
    async signOut() {
      await participantAuthClient.signOut();
      window.localStorage.removeItem("muster.organization");
      clearStoredPoint();
      setPointIdState("");
      setPoints([]);
      router.replace("/sign-in");
    },
    can(permission) {
      if (permission === "member:manage") return session?.membership ? roleCan(session.membership.role, permission) : false;
      return permissions ? roleCan(permissions.role, permission) : false;
    },
  }), [session, loading, error, organizationId, activePointId, points, pointsLoading, pointsError, permissions, permissionsError, load, router]);

  return <OperatorContext.Provider value={value}>{children}</OperatorContext.Provider>;
}

export function useOperator(): OperatorContextValue {
  const value = useContext(OperatorContext);
  if (!value) throw new Error("useOperator must be used inside OperatorProvider");
  return value;
}
