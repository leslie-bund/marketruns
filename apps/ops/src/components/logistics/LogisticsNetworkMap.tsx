import { Fragment, useEffect, useMemo } from "react";
import { DivIcon, latLngBounds, type LatLngExpression } from "leaflet";
import { Circle, MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import { EmptyState, ErrorState, LoadingState, StatusBadge } from "../ops";
import { titleCase } from "../../lib/format";
import { isLogisticsCoordinate, routeLegGeometry } from "./utils";
import type { LogisticsFacility, LogisticsLegKind, LogisticsMarket, LogisticsRouteLeg, PlannedLogisticsRoute } from "./types";
import "./logistics.css";

const legStyles: Record<LogisticsLegKind, { color: string; weight: number; dashArray?: string }> = {
  "first-mile": { color: "#176345", weight: 6 },
  "second-mile": { color: "#a46b16", weight: 5, dashArray: "12 8" },
  "last-mile": { color: "#485aa8", weight: 5, dashArray: "2 7" },
};

function nodeIcon(kind: "market" | "sortation" | "consolidation", active: boolean): DivIcon {
  const letter = kind === "market" ? "M" : kind === "sortation" ? "S" : "C";
  return new DivIcon({
    className: `logistics-map-marker ${kind}${active ? "" : " inactive"}`,
    html: `<span aria-hidden="true">${letter}</span>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    popupAnchor: [0, -16],
  });
}

function position(point: { latitude: number; longitude: number }): LatLngExpression {
  return [point.latitude, point.longitude];
}

function FitNetwork({ points }: { points: LatLngExpression[] }) {
  const map = useMap();
  useEffect(() => {
    if (points.length === 1) map.setView(points[0]!, 14, { animate: false });
    else if (points.length > 1) map.fitBounds(latLngBounds(points), { animate: false, maxZoom: 15, padding: [34, 34] });
  }, [map, points]);
  return null;
}

function RouteLeg({ route, leg, selected, onSelect }: {
  route: PlannedLogisticsRoute;
  leg: LogisticsRouteLeg;
  selected: boolean;
  onSelect?: (routeId: string) => void;
}) {
  const geometry = routeLegGeometry(leg);
  if (geometry.length === 0) return null;
  const style = legStyles[leg.kind];
  return <Polyline
    positions={geometry.map(position)}
    pathOptions={{
      ...style,
      className: `logistics-route-leg logistics-route-${leg.kind}${route.active ? "" : " inactive"}${selected ? " selected" : ""}`,
      opacity: route.active ? 0.9 : 0.35,
      weight: selected ? style.weight + 2 : style.weight,
      lineCap: "round",
    }}
    eventHandlers={{ click: () => onSelect?.(route.id) }}
  >
    <Popup>
      <div className="logistics-map-popup">
        <strong>{route.name ?? route.id}</strong>
        <span>{titleCase(leg.kind)} leg · {leg.origin.name} → {leg.destination.name}</span>
        {onSelect && <button type="button" onClick={() => onSelect(route.id)}>Inspect planned route</button>}
      </div>
    </Popup>
  </Polyline>;
}

export interface LogisticsNetworkMapProps {
  markets: readonly LogisticsMarket[];
  facilities: readonly LogisticsFacility[];
  routes: readonly PlannedLogisticsRoute[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  selectedRouteId?: string | null;
  onMarketSelect?: (marketId: string) => void;
  onFacilitySelect?: (facilityId: string) => void;
  onRouteSelect?: (routeId: string) => void;
  label?: string;
}

export default function LogisticsNetworkMap({
  markets,
  facilities,
  routes,
  loading = false,
  error = null,
  onRetry,
  selectedRouteId = null,
  onMarketSelect,
  onFacilitySelect,
  onRouteSelect,
  label = "Logistics network map",
}: LogisticsNetworkMapProps) {
  const validMarkets = useMemo(() => markets.filter((market) => isLogisticsCoordinate(market.location)), [markets]);
  const validFacilities = useMemo(() => facilities.filter((facility) => isLogisticsCoordinate(facility.location)), [facilities]);
  const routeGeometries = useMemo(() => routes.flatMap((route) => route.legs.map((leg) => routeLegGeometry(leg))), [routes]);
  const points = useMemo<LatLngExpression[]>(() => [
    ...validMarkets.map((market) => position(market.location)),
    ...validFacilities.map((facility) => position(facility.location)),
    ...routeGeometries.flatMap((geometry) => geometry.map(position)),
  ], [routeGeometries, validFacilities, validMarkets]);
  const invalidRecordCount = markets.length + facilities.length - validMarkets.length - validFacilities.length
    + routeGeometries.filter((geometry) => geometry.length === 0).length;

  if (loading) return <section className="record-panel logistics-map-panel"><LoadingState label="Loading logistics network…" /></section>;
  if (error) return <section className="record-panel logistics-map-panel"><ErrorState title="Logistics network unavailable" error={error} onRetry={onRetry} /></section>;
  if (points.length === 0) return <section className="record-panel logistics-map-panel"><EmptyState title="No mapped logistics network data" /></section>;

  return <section className="record-panel logistics-map-panel" aria-label={label}>
    <div className="panel-heading"><div><h2>Logistics network</h2><span>{validMarkets.length} Markets · {validFacilities.length} facilities · {routes.length} planned routes</span></div></div>
    {invalidRecordCount > 0 && <p className="logistics-map-data-warning" role="status">{invalidRecordCount} record{invalidRecordCount === 1 ? "" : "s"} could not be drawn because coordinates or geometry are incomplete.</p>}
    <div className="logistics-map-wrap">
      <MapContainer className="logistics-map-canvas" center={points[0]!} zoom={13} scrollWheelZoom worldCopyJump>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <FitNetwork points={points} />
        {validMarkets.map((market) => <Fragment key={market.id}>
          {market.radiusMeters !== null && market.radiusMeters !== undefined && market.radiusMeters > 0 && <Circle
            center={position(market.location)}
            radius={market.radiusMeters}
            pathOptions={{ color: market.active ? "#176345" : "#7a867f", fillColor: market.active ? "#d8ef72" : "#cbd2cd", fillOpacity: 0.12, weight: 1.5 }}
          />}
          <Marker position={position(market.location)} icon={nodeIcon("market", market.active)} title={`${market.name} Market`}>
            <Popup><div className="logistics-map-popup"><strong>{market.name}</strong><span>Onboarded Market · {market.active ? "Active" : "Inactive"}</span>{onMarketSelect && <button type="button" onClick={() => onMarketSelect(market.id)}>Inspect Market</button>}</div></Popup>
          </Marker>
        </Fragment>)}
        {validFacilities.map((facility) => <Marker key={facility.id} position={position(facility.location)} icon={nodeIcon(facility.kind, facility.active)} title={`${facility.name} ${titleCase(facility.kind)}`}>
          <Popup><div className="logistics-map-popup"><strong>{facility.name}</strong><span>{titleCase(facility.kind)} point · {facility.active ? "Active" : "Inactive"}</span>{facility.marketIds && facility.marketIds.length > 0 && <span>Markets: {facility.marketIds.join(", ")}</span>}{onFacilitySelect && <button type="button" onClick={() => onFacilitySelect(facility.id)}>Inspect facility</button>}</div></Popup>
        </Marker>)}
        {routes.flatMap((route) => route.legs.map((leg) => <RouteLeg key={`${route.id}:${leg.id}`} route={route} leg={leg} selected={selectedRouteId === route.id} onSelect={onRouteSelect} />))}
      </MapContainer>
    </div>
    <div className="logistics-map-legend" aria-label="Map legend">
      <span><i className="logistics-legend-node market">M</i>Market</span>
      <span><i className="logistics-legend-node sortation">S</i>Sortation</span>
      <span><i className="logistics-legend-node consolidation">C</i>Consolidation</span>
      <span><i className="logistics-legend-line first" />First Mile</span>
      <span><i className="logistics-legend-line second" />Second Mile</span>
      <span><i className="logistics-legend-line last" />Last Mile</span>
      <StatusBadge status={false} label="Inactive shown dimmed" />
    </div>
    <ul className="sr-only">
      {validMarkets.map((market) => <li key={market.id}>{market.name}, Market, {market.active ? "active" : "inactive"}</li>)}
      {validFacilities.map((facility) => <li key={facility.id}>{facility.name}, {facility.kind}, {facility.active ? "active" : "inactive"}</li>)}
      {routes.flatMap((route) => route.legs.map((leg) => <li key={`${route.id}:${leg.id}`}>{route.name ?? route.id}, {leg.kind} leg, {leg.origin.name} to {leg.destination.name}</li>))}
    </ul>
  </section>;
}
