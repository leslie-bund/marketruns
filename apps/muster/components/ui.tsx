import type { ReactNode } from "react";

export function PageHeader({ eyebrow, title, description, action }: {
  eyebrow: string;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{description}</p></div>
      {action && <div className="page-action">{action}</div>}
    </header>
  );
}

export function StatePanel({ loading, error, empty, children }: {
  loading: boolean;
  error: string;
  empty?: boolean;
  children: ReactNode;
}) {
  if (loading) return <div className="state-panel"><span className="loading-line" /><p>Loading live operator data…</p></div>;
  if (error) return <div className="state-panel error" role="alert"><strong>Live data unavailable</strong><p>{error}</p><span>No fallback records or simulated updates are shown.</span></div>;
  if (empty) return <div className="state-panel"><strong>Nothing here yet</strong><p>The connected edge returned no records for this view.</p></div>;
  return children;
}

export function Status({ value }: { value: string }) {
  return <span className={`status status-${value.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}>{value.replace(/_/g, " ")}</span>;
}

export function Metric({ label, value, detail }: { label: string; value: string | number | null | undefined; detail: string }) {
  return <article className="metric"><span>{label}</span><strong>{value ?? "—"}</strong><small>{detail}</small></article>;
}

export function formatDate(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(date);
}
