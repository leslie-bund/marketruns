"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useOperator } from "./operator-context";

const navigation = [
  { href: "/dashboard", label: "Overview", icon: "M4 13h6V4H4v9Zm0 7h6v-4H4v4Zm10 0h6v-9h-6v9Zm0-16v4h6V4h-6Z" },
  { href: "/incoming-carts", label: "Incoming carts", icon: "M3 6h18l-2 9H7L3 6Zm4 13h.01M17 19h.01M7 6l1-3h8l1 3" },
  { href: "/custody", label: "Custody", icon: "M8 11V7a4 4 0 0 1 8 0v4M5 11h14v10H5V11Zm7 4v2" },
  { href: "/dispatch", label: "Runner dispatch", icon: "M4 17V7l8-4 8 4v10l-8 4-8-4Zm0-10 8 4 8-4M12 11v10" },
  { href: "/execution", label: "Execution planning", icon: "M4 18c4-8 6-10 10-8s5 0 6-6M4 18h.01M20 4h.01" },
  { href: "/runs", label: "Trips", icon: "M4 18c4-8 6-10 10-8s5 0 6-6M4 18h.01M20 4h.01" },
  { href: "/loads", label: "Load sealing", icon: "M4 7h16v13H4V7Zm3-3h10v3H7V4Zm1 8h8M8 15h8" },
  { href: "/inventory", label: "Inventory", icon: "M4 7h16v13H4V7Zm3-3h10v3H7V4Zm1 8h8M8 15h8" },
  { href: "/members", label: "Organization", icon: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm8 0 2 2 3-4" },
  { href: "/discrepancies", label: "Discrepancies", icon: "M14 2H6v20h12V6l-4-4Zm0 0v4h4M9 15l2 2 4-5" },
  { href: "/verification", label: "Verification", icon: "M6 3h12v18H6V3Zm3 4h6M9 11h6M9 15l2 2 4-4" },
];

function NavIcon({ path }: { path: string }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>;
}

export function OperatorShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const {
    session,
    loading,
    error,
    points,
    pointsLoading,
    pointsError,
    pointId,
    permissions,
    permissionsError,
    selectPoint,
    selectOrganization,
    signOut,
  } = useOperator();
  if (loading && !session) return <main className="boot-screen"><div className="brand-mark">m</div><p>Opening your operations workspace…</p></main>;
  if (!session) return <main className="boot-screen"><div className="brand-mark">m</div><p>{error || "Redirecting to sign in…"}</p><Link href="/sign-in">Go to sign in</Link></main>;
  const initials = session.user.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
  return (
    <div className="operator-layout">
      <aside className="sidebar">
        <Link className="operator-brand" href="/dashboard"><span className="brand-mark">m</span><span>muster<small>by market·runs</small></span></Link>
        <div className="workspace-label">OPERATIONS WORKSPACE</div>
        <nav aria-label="Operator navigation">
          {navigation.map((item) => <Link key={item.href} href={item.href} className={pathname === item.href ? "active" : ""}><NavIcon path={item.icon} /><span>{item.label}</span></Link>)}
        </nav>
        <div className="sidebar-foot"><span className="live-indicator" />Edge-authoritative operations<small>No local fulfillment records</small></div>
      </aside>
      <div className="workspace">
        <header className="workspace-topbar">
          <div className="selectors">
            <label><span>Operator business</span><select value={session.organization?.id ?? ""} onChange={(event) => void selectOrganization(event.target.value)}><option value="" disabled>Select business</option>{session.organizations.map((organization) => <option key={organization.id} value={organization.id}>{organization.name}</option>)}</select></label>
            <label><span>Muster Point</span><select value={pointId} disabled={pointsLoading || points.length === 0} onChange={(event) => selectPoint(event.target.value)}><option value="">{pointsLoading ? "Loading Points…" : points.length === 0 ? "No mapped Points" : "Select Point"}</option>{points.map((point) => <option key={point.id} value={point.id}>{point.name} · {point.kind}</option>)}</select></label>
          </div>
          <div className="account-menu"><span className="avatar">{initials || "OP"}</span><div><strong>{session.user.name}</strong><small>Organization: {session.membership?.role ?? "member"}{pointId ? ` · Point: ${permissions?.role ?? "unresolved"}` : ""}</small></div><button className="text-button" onClick={() => void signOut()}>Sign out</button></div>
        </header>
        {error && <div className="global-notice error" role="alert">{error}</div>}
        {pointsError && <div className="global-notice error" role="alert">Muster Points unavailable: {pointsError} No fallback Point ID entry is offered.</div>}
        {permissionsError && <div className="global-notice error" role="alert">Point permissions unavailable: {permissionsError} Write controls remain disabled.</div>}
        {!session.organization && <div className="global-notice">Accept an operator business invitation to access a workspace. <Link href="/members">Organization</Link></div>}
        {session.organization && !pointsLoading && !pointsError && points.length === 0 && pathname !== "/members" && <div className="global-notice">No Muster Point is mapped to this operator business. Ask an Ops admin to map a Point in Logistics → Configuration.</div>}
        {session.organization && points.length > 0 && !pointId && pathname !== "/members" && <div className="global-notice">Select a Muster Point above to load operational data.</div>}
        <main className="workspace-main">{children}</main>
      </div>
    </div>
  );
}
