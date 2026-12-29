"use client";

import { useOperator } from "../../../components/operator-context";
import { RouteMap } from "../../../components/route-map";
import { PageHeader, StatePanel, Status } from "../../../components/ui";
import { ScopeRequired, useLiveResource } from "../../../components/use-live-resource";
import { RunsSchema } from "../../../src/lib/logistics";

export default function RunsPage() {
  const { scope } = useOperator();
  const { data, loading, error, reload } = useLiveResource("runs", scope, RunsSchema);
  const runs = data?.runs ?? [];
  return <>
    <PageHeader eyebrow="ROUTE & TRIP MONITORING" title="Trips, clearly assigned." description="Inspect edge-returned Trip state, assignment IDs, stops, and planned route geometry. Live Runner breadcrumbs are not returned by this endpoint." action={<button className="button secondary" onClick={reload}>Refresh Trips</button>} />
    {!scope ? <ScopeRequired /> : <StatePanel loading={loading} error={error}>
      <section className="panel map-panel run-monitor-map"><div className="panel-heading"><div><span className="eyebrow">PLANNED ROUTES</span><h2>Trip geometry</h2></div><span className="record-count">{runs.length} Trips returned</span></div><RouteMap trips={runs} /></section>
      <section className="panel table-panel"><StatePanel loading={false} error="" empty={runs.length === 0}><div className="table-scroll"><table><thead><tr><th>Trip</th><th>Leg</th><th>Route</th><th>Runner / assignment</th><th>Distance</th><th>Stops</th><th>Status</th></tr></thead><tbody>{runs.map((trip) => <tr key={trip.id}><td className="mono">{trip.id}</td><td><Status value={trip.kind} /></td><td><strong>{trip.origin.name} → {trip.destination.name}</strong><small>{trip.geometry ? "Route geometry available" : "No route geometry returned"}</small></td><td><span className="mono">{trip.runnerId ?? "Unassigned"}</span><small className="mono">{trip.assignmentId ?? "No assignment"}</small></td><td>{(trip.distanceMeters / 1000).toFixed(2)} km</td><td>{trip.stops.length}<details><summary>Manifests</summary><ol>{trip.stops.map((stop) => <li key={stop.id}><strong>{stop.pointId ?? stop.id}</strong>{stop.manifest ? <small>Load {stop.manifest.loadPalletIds.join(", ") || "—"} · Unload {stop.manifest.unloadPalletIds.join(", ") || "—"} · Through {stop.manifest.throughPalletIds.join(", ") || "—"}</small> : null}</li>)}</ol></details></td><td><Status value={trip.status} /></td></tr>)}</tbody></table></div></StatePanel></section>
    </StatePanel>}
  </>;
}
