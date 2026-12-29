import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { DetailGrid, DetailRow, EmptyState, ErrorState, LoadingState, StatusBadge } from "../ops";
import { dateTime, distance, duration, titleCase } from "../../lib/format";
import MusterPerformanceMap from "./MusterPerformanceMap";
import PointPerformancePanel from "./PointPerformancePanel";
import LastMileSavingsPanel from "./LastMileSavingsPanel";
import {
  filterLastMileEconomics,
  filterPerformancePoints,
  performanceRouteGeometry,
  performanceSelectionLabel,
} from "./performance-utils";
import type { LogisticsPerformanceData, PerformanceSelection } from "./performance-types";
import "./performance.css";

export interface LogisticsPerformanceDashboardProps {
  data: LogisticsPerformanceData | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
}

export default function LogisticsPerformanceDashboard({ data, loading, error, onRetry }: LogisticsPerformanceDashboardProps) {
  const [selectionState, setSelection] = useState<PerformanceSelection>(null);
  const selection = data && selectionState && (selectionState.kind === "point"
    ? data.points.some((point) => point.id === selectionState.id)
    : data.routes.some((route) => route.id === selectionState.id)) ? selectionState : null;
  const points = useMemo(() => data ? filterPerformancePoints(data.points, data.routes, selection) : [], [data, selection]);
  const economics = useMemo(() => data ? filterLastMileEconomics(data.lastMileEconomics, data.routes, selection) : [], [data, selection]);
  const selectedRoute = selection?.kind === "route" ? data?.routes.find((route) => route.id === selection.id) ?? null : null;
  const selectedPointId = selection?.kind === "point" ? selection.id : null;

  if (loading) return <section className="record-panel performance-dashboard-state"><LoadingState label="Loading Muster performance…" /></section>;
  if (error) return <section className="record-panel performance-dashboard-state"><ErrorState title="Muster performance unavailable" error={error} onRetry={onRetry} /></section>;
  if (!data || (data.points.length === 0 && data.routes.length === 0 && data.metrics.length === 0 && data.lastMileEconomics.length === 0)) {
    return <section className="record-panel performance-dashboard-state"><EmptyState title="No Muster performance data" /></section>;
  }

  const markets = data.points.filter((point) => point.kind === "market");
  const musterPoints = data.points.filter((point) => point.kind !== "market");
  const overdueCount = data.points.filter((point) => point.overdue).length + data.routes.filter((route) => route.overdue).length;
  const selectedLabel = performanceSelectionLabel(data, selection);
  const selectedOrigin = selectedRoute ? data.points.find((point) => point.id === selectedRoute.originPointId) : null;
  const selectedDestination = selectedRoute ? data.points.find((point) => point.id === selectedRoute.destinationPointId) : null;

  const selectPoint = (pointId: string) => setSelection({ kind: "point", id: pointId });

  return <div className="performance-dashboard">
    <p className="performance-readonly-note">Read-only Ops oversight. Select a map node or directed edge to filter point and route economics; no network or finance records are changed.</p>
    <div className="metric-grid four compact-metrics performance-summary">
      <section className="metric-card"><span>Onboarded Markets</span><strong>{markets.length}</strong></section>
      <section className="metric-card"><span>Muster points</span><strong>{musterPoints.length}</strong></section>
      <section className="metric-card"><span>Execution routes</span><strong>{data.routes.length}</strong></section>
      <section className={`metric-card${overdueCount > 0 ? " attention" : ""}`}><span>Overdue records</span><strong>{overdueCount}</strong></section>
    </div>
    {selection && <div className="performance-filter" role="status"><span>Filtered by {selection.kind}: <strong>{selectedLabel}</strong></span><button type="button" className="secondary-button compact-button" onClick={() => setSelection(null)}><X size={14} />Clear filter</button></div>}
    <MusterPerformanceMap points={data.points} routes={data.routes} selection={selection} onSelect={setSelection} />
    {selectedRoute && <section className="record-panel performance-route-detail">
      <div className="panel-heading"><div><h2>{selectedRoute.label ?? selectedRoute.id}</h2><span>{titleCase(selectedRoute.kind)} · {performanceRouteGeometry(selectedRoute).length} geometry points</span></div><div className="performance-statuses"><StatusBadge status={selectedRoute.operationalState} />{selectedRoute.overdue && <StatusBadge status="overdue" />}</div></div>
      <DetailGrid>
        <DetailRow label="Execution route">{selectedOrigin?.name ?? selectedRoute.originPointId} → {selectedDestination?.name ?? selectedRoute.destinationPointId}</DetailRow>
        <DetailRow label="Capacity">{selectedRoute.capacity ? `${selectedRoute.capacity.used} / ${selectedRoute.capacity.limit} ${selectedRoute.capacity.unit}` : "No data"}</DetailRow>
        <DetailRow label="Distance">{selectedRoute.distanceMeters === null ? "No data" : distance(selectedRoute.distanceMeters)}</DetailRow>
        <DetailRow label="Duration">{selectedRoute.durationMs === null ? "No data" : duration(selectedRoute.durationMs)}</DetailRow>
        <DetailRow label="Cutoff">{selectedRoute.cutoffAt === null ? "No data" : dateTime(selectedRoute.cutoffAt)}</DetailRow>
        <DetailRow label="Route ID"><code>{selectedRoute.id}</code></DetailRow>
      </DetailGrid>
    </section>}
    <PointPerformancePanel points={points} metrics={data.metrics} selectedPointId={selectedPointId} onPointSelect={selectPoint} />
    <LastMileSavingsPanel items={economics} />
  </div>;
}
