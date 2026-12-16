import { useState } from "react";
import { AlertTriangle, Boxes, Route } from "lucide-react";
import { CopyValue, DetailGrid, DetailRow, EmptyState, LoadingState, StatusBadge } from "../ops";
import { dateTime, distance, duration, titleCase } from "../../lib/format";
import { routeLegGeometry, routePlanWarnings, summarizeRouteGeometry } from "./utils";
import type { LogisticsRouteLeg, LogisticsRoutePlan, RouteRunnerPreferenceChange, RunnerChannel } from "./types";
import "./logistics.css";

const legOrder = { "first-mile": 0, "second-mile": 1, "last-mile": 2 };

function GeometryDetails({ leg }: { leg: LogisticsRouteLeg }) {
  const geometry = routeLegGeometry(leg);
  if (geometry.length === 0) return <p className="logistics-inline-warning"><AlertTriangle size={14} />Complete geometry is unavailable for this leg.</p>;
  return <details className="technical-details logistics-geometry-details">
    <summary>Full geometry · {geometry.length} points</summary>
    <ol>{geometry.map((point, index) => <li key={`${index}:${point.latitude}:${point.longitude}`}><code>{point.latitude.toFixed(6)}, {point.longitude.toFixed(6)}</code></li>)}</ol>
  </details>;
}

export interface RoutePlanPanelProps {
  plan: LogisticsRoutePlan | null;
  loading?: boolean;
  now?: number;
  cutoffWarningMs?: number;
  readOnly?: boolean;
  onRunnerChannelPreferenceChange?: (change: RouteRunnerPreferenceChange) => void;
}

export default function RoutePlanPanel({
  plan,
  loading = false,
  now,
  cutoffWarningMs,
  readOnly = false,
  onRunnerChannelPreferenceChange,
}: RoutePlanPanelProps) {
  const [currentTime] = useState(Date.now);
  if (loading) return <section className="record-panel logistics-panel"><LoadingState label="Loading route plan…" /></section>;
  if (!plan) return <section className="record-panel logistics-panel"><EmptyState title="Select a planned route" icon={<Route size={24} />} /></section>;

  const summary = summarizeRouteGeometry(plan);
  const warnings = routePlanWarnings(plan, now ?? currentTime, cutoffWarningMs);
  const legs = [...plan.legs].sort((left, right) => legOrder[left.kind] - legOrder[right.kind]);
  const canChangePreference = !readOnly && Boolean(onRunnerChannelPreferenceChange);

  return <section className="record-panel logistics-panel logistics-route-plan">
    <div className="panel-heading"><div><h2>{plan.name ?? "Planned route"}</h2><span>{plan.marketId} · {plan.legs.length} legs</span></div><StatusBadge status={plan.active} /></div>
    <div className="detail-stack">
      <div className="detail-title-row"><div><span className="subtle-label">Route plan</span><CopyValue value={plan.id} display={plan.id} /></div><span className="logistics-geometry-status">{summary.complete ? "Complete geometry" : "Geometry needs attention"}</span></div>
      <DetailGrid>
        <DetailRow label="Routed distance">{distance(summary.totalDistanceMeters)}</DetailRow>
        <DetailRow label="Routed duration">{duration(summary.totalDurationMs)}</DetailRow>
        <DetailRow label="Geometry points">{summary.geometryPointCount}</DetailRow>
        <DetailRow label="Planned load">{plan.carts.length} carts · {plan.pallets.length} pallets · {plan.deliveryGroups.length} delivery groups</DetailRow>
      </DetailGrid>
      {warnings.length > 0 && <div className="logistics-warning-list" aria-label="Route plan warnings">{warnings.map((warning) => <div key={warning.id} className="failure-box"><AlertTriangle size={17} /><div><strong>{titleCase(warning.kind)} warning</strong><p>{warning.message}</p></div></div>)}</div>}

      <section className="detail-section"><div className="detail-section-heading"><div><h3>Complete leg sequence</h3><p>Every supplied geometry point is retained in the map and geometry details.</p></div></div>
        <div className="logistics-leg-list">{legs.map((leg) => <article key={leg.id} className={`logistics-leg-card ${leg.kind.replace("-mile", "")}`}>
          <header><span className={`logistics-leg-marker ${leg.kind.replace("-mile", "")}`} aria-hidden="true" /><div><strong>{leg.label ?? `${titleCase(leg.kind)} leg`}</strong><CopyValue value={leg.id} /></div><span>{titleCase(leg.kind)}</span></header>
          <div className="logistics-leg-endpoints"><div><span>From</span><strong>{leg.origin.name}</strong></div><div><span>To</span><strong>{leg.destination.name}</strong></div></div>
          <DetailGrid>
            <DetailRow label="Distance">{distance(leg.distanceMeters)}</DetailRow>
            <DetailRow label="Duration">{duration(leg.durationMs)}</DetailRow>
            <DetailRow label="Cutoff">{dateTime(leg.cutoffAt)}</DetailRow>
            <DetailRow label="Capacity">{leg.capacity ? `${leg.capacity.used} / ${leg.capacity.limit} ${leg.capacity.unit}` : "—"}</DetailRow>
          </DetailGrid>
          <label className="logistics-preference-field"><span>Runner assignment preference</span><select
            aria-label={`${leg.label ?? titleCase(leg.kind)} Runner assignment preference`}
            value={leg.runnerChannelPreference ?? ""}
            disabled={!canChangePreference}
            onChange={(event) => {
              const channel = event.target.value;
              if (channel === "internal" || channel === "gig") onRunnerChannelPreferenceChange?.({ routeId: plan.id, legId: leg.id, channel: channel as RunnerChannel });
            }}
          ><option value="" disabled>Not set</option><option value="internal">Internal Runner</option><option value="gig">Gig Runner</option></select></label>
          <GeometryDetails leg={leg} />
        </article>)}</div>
      </section>

      <section className="detail-section"><div className="detail-section-heading"><h3>Carts, pallets, and delivery groups</h3><Boxes size={17} /></div>
        <div className="logistics-load-grid">
          <div><h4>Carts</h4>{plan.carts.length === 0 ? <p className="muted-copy">No carts assigned.</p> : <ul>{plan.carts.map((cart) => <li key={cart.id}><CopyValue value={cart.id} display={cart.id} /><span>{cart.palletId ? `Pallet ${cart.palletId}` : "Not palletised"} · {cart.deliveryGroupId ? `Group ${cart.deliveryGroupId}` : "No delivery group"}</span></li>)}</ul>}</div>
          <div><h4>Pallets</h4>{plan.pallets.length === 0 ? <p className="muted-copy">No pallets assigned.</p> : <ul>{plan.pallets.map((pallet) => <li key={pallet.id}><CopyValue value={pallet.id} display={pallet.id} /><span>{pallet.cartIds.length} carts{pallet.cartIds.length > 0 ? `: ${pallet.cartIds.join(", ")}` : ""}</span></li>)}</ul>}</div>
          <div><h4>Delivery groups</h4>{plan.deliveryGroups.length === 0 ? <p className="muted-copy">No delivery groups assigned.</p> : <ul>{plan.deliveryGroups.map((group) => <li key={group.id}><strong>{group.name}</strong><CopyValue value={group.id} /><span>{group.destination} · {group.cartIds.length} carts</span></li>)}</ul>}</div>
        </div>
      </section>
    </div>
  </section>;
}
