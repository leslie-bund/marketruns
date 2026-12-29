import { Fragment, useEffect, useMemo } from "react";
import { DivIcon, latLngBounds, type LatLngExpression } from "leaflet";
import { MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import { EmptyState, StatusBadge } from "../ops";
import { distance, duration, titleCase } from "../../lib/format";
import { isLogisticsCoordinate } from "./utils";
import { performanceRouteGeometry } from "./performance-utils";
import type {
  MusterPerformancePoint,
  MusterPerformanceRoute,
  MusterPerformanceRouteKind,
  PerformanceSelection,
} from "./performance-types";
import "./performance.css";

const routeStyles: Record<MusterPerformanceRouteKind, { color: string; weight: number; dashArray?: string }> = {
  "first-mile": { color: "#176345", weight: 5 },
  "second-mile": { color: "#a46b16", weight: 5, dashArray: "12 7" },
  "last-mile": { color: "#485aa8", weight: 5, dashArray: "2 7" },
  "sortation-transfer": { color: "#87529b", weight: 5, dashArray: "8 5 2 5" },
};

function position(point: { latitude: number; longitude: number }): LatLngExpression {
  return [point.latitude, point.longitude];
}

function nodeIcon(point: MusterPerformancePoint, selected: boolean): DivIcon {
  const letter = point.kind === "market" ? "M" : point.kind === "sortation" ? "S" : "C";
  const capacity = point.capacity && point.capacity.limit > 0 && point.capacity.used >= point.capacity.limit ? " at-capacity" : "";
  return new DivIcon({
    className: `performance-map-marker ${point.kind} ${point.operationalState}${point.overdue ? " overdue" : ""}${capacity}${selected ? " selected" : ""}`,
    html: `<span aria-hidden="true">${letter}</span>`,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    popupAnchor: [0, -17],
  });
}

function FitPerformanceNetwork({ points }: { points: LatLngExpression[] }) {
  const map = useMap();
  useEffect(() => {
    if (points.length === 1) map.setView(points[0]!, 14, { animate: false });
    else if (points.length > 1) map.fitBounds(latLngBounds(points), { animate: false, maxZoom: 15, padding: [36, 36] });
  }, [map, points]);
  return null;
}

function DirectionMarkers({ route, selected }: { route: MusterPerformanceRoute; selected: boolean }) {
  const geometry = performanceRouteGeometry(route);
  return geometry.slice(1).map((point, index) => {
    const previous = geometry[index]!;
    const angle = Math.atan2(point.longitude - previous.longitude, point.latitude - previous.latitude) * 180 / Math.PI;
    const icon = new DivIcon({
      className: `performance-route-arrow ${route.kind}${selected ? " selected" : ""}`,
      html: `<span aria-hidden="true" style="transform:rotate(${angle}deg)"></span>`,
      iconSize: [16, 16],
      iconAnchor: [8, 8],
    });
    return <Marker
      key={`${route.id}:direction:${index}`}
      position={[(point.latitude + previous.latitude) / 2, (point.longitude + previous.longitude) / 2]}
      icon={icon}
      interactive={false}
      keyboard={false}
    />;
  });
}

function PointPopup({ point, onSelect }: { point: MusterPerformancePoint; onSelect: (id: string) => void }) {
  return <div className="logistics-map-popup">
    <strong>{point.name}</strong>
    <span>{titleCase(point.kind)} · {titleCase(point.operationalState)}{point.overdue ? " · Overdue" : ""}</span>
    {point.capacity
      ? <span>Capacity: {point.capacity.used} / {point.capacity.limit} {point.capacity.unit}</span>
      : <span>Capacity: No data</span>}
    {point.kind !== "market" && <span>Verification: {point.verificationStatus ? titleCase(point.verificationStatus) : "No data"}</span>}
    <button type="button" onClick={() => onSelect(point.id)}>Filter point details</button>
  </div>;
}

export interface MusterPerformanceMapProps {
  points: readonly MusterPerformancePoint[];
  routes: readonly MusterPerformanceRoute[];
  selection: PerformanceSelection;
  onSelect: (selection: PerformanceSelection) => void;
}

export default function MusterPerformanceMap({ points, routes, selection, onSelect }: MusterPerformanceMapProps) {
  const validPoints = useMemo(() => points.filter((point) => isLogisticsCoordinate(point.location)), [points]);
  const pointById = useMemo(() => new Map(points.map((point) => [point.id, point])), [points]);
  const geometries = useMemo(() => routes.map(performanceRouteGeometry), [routes]);
  const mapPoints = useMemo<LatLngExpression[]>(() => [
    ...validPoints.map((point) => position(point.location)),
    ...geometries.flatMap((geometry) => geometry.map(position)),
  ], [geometries, validPoints]);
  const invalidCount = points.length - validPoints.length + geometries.filter((geometry) => geometry.length === 0).length;
  const marketCount = validPoints.filter((point) => point.kind === "market").length;

  if (mapPoints.length === 0) return <section className="record-panel performance-map-panel"><EmptyState title="No mapped Muster performance data" /></section>;

  return <section className="record-panel performance-map-panel" aria-label="Muster performance network map">
    <div className="panel-heading"><div><h2>Muster performance network</h2><span>{marketCount} onboarded Markets · {validPoints.length - marketCount} points · {routes.length} actual/proposed routes</span></div></div>
    {invalidCount > 0 && <p className="logistics-map-data-warning" role="status">{invalidCount} record{invalidCount === 1 ? "" : "s"} could not be drawn because coordinates or geometry are incomplete.</p>}
    <div className="performance-map-wrap">
      <MapContainer className="performance-map-canvas" center={mapPoints[0]!} zoom={13} scrollWheelZoom worldCopyJump>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <FitPerformanceNetwork points={mapPoints} />
        {validPoints.map((point) => <Marker
          key={point.id}
          position={position(point.location)}
          icon={nodeIcon(point, selection?.kind === "point" && selection.id === point.id)}
          title={`${point.name} · ${titleCase(point.operationalState)}`}
          eventHandlers={{ click: () => onSelect({ kind: "point", id: point.id }) }}
        >
          <Popup><PointPopup point={point} onSelect={(id) => onSelect({ kind: "point", id })} /></Popup>
        </Marker>)}
        {routes.map((route) => <Fragment key={route.id}>
          {performanceRouteGeometry(route).length > 0 && <Polyline
            positions={performanceRouteGeometry(route).map(position)}
            pathOptions={{
              ...routeStyles[route.kind],
              className: `performance-route ${route.operationalState}${route.overdue ? " overdue" : ""}${selection?.kind === "route" && selection.id === route.id ? " selected" : ""}`,
              opacity: route.operationalState === "active" ? 0.9 : 0.4,
              weight: selection?.kind === "route" && selection.id === route.id ? routeStyles[route.kind].weight + 3 : routeStyles[route.kind].weight,
              lineCap: "round",
            }}
            eventHandlers={{ click: () => onSelect({ kind: "route", id: route.id }) }}
          >
            <Popup><div className="logistics-map-popup">
              <strong>{route.label ?? route.id}</strong>
              <span>{titleCase(route.kind)} · {pointById.get(route.originPointId)?.name ?? route.originPointId} → {pointById.get(route.destinationPointId)?.name ?? route.destinationPointId}</span>
              <span>{titleCase(route.operationalState)}{route.overdue ? " · Overdue" : ""} · {distance(route.distanceMeters)} · {duration(route.durationMs)}</span>
              <span>Capacity: {route.capacity ? `${route.capacity.used} / ${route.capacity.limit} ${route.capacity.unit}` : "No data"}</span>
              <button type="button" onClick={() => onSelect({ kind: "route", id: route.id })}>Filter route details</button>
            </div></Popup>
          </Polyline>}
          <DirectionMarkers route={route} selected={selection?.kind === "route" && selection.id === route.id} />
        </Fragment>)}
      </MapContainer>
    </div>
    <div className="performance-map-legend" aria-label="Performance map legend">
      <span><i className="logistics-legend-node market">M</i>Market</span>
      <span><i className="logistics-legend-node sortation">S</i>Sortation</span>
      <span><i className="logistics-legend-node consolidation">C</i>Consolidation</span>
      <span><i className="performance-legend-line transfer" />Sortation transfer</span>
      <StatusBadge status="active" />
      <StatusBadge status="paused" />
      <StatusBadge status="closed" />
      <StatusBadge status="overdue" />
      <span>Full/hatched marker border: at or over capacity</span>
    </div>
    <ul className="sr-only">
      {validPoints.map((point) => <li key={point.id}>{point.name}, {point.kind}, {point.operationalState}{point.overdue ? ", overdue" : ""}</li>)}
      {routes.map((route) => <li key={route.id}>{route.label ?? route.id}, {route.kind}, {pointById.get(route.originPointId)?.name ?? route.originPointId} to {pointById.get(route.destinationPointId)?.name ?? route.destinationPointId}</li>)}
    </ul>
  </section>;
}
