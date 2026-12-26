import { useEffect, useMemo } from "react";
import { DivIcon, latLngBounds, type LatLngExpression } from "leaflet";
import { MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from "react-leaflet";
import { EmptyState } from "../ops";
import type { DirectedRoutePreview } from "./configuration-types";
import type { LogisticsFacility } from "./types";
import "./logistics.css";

const originIcon = new DivIcon({ className: "logistics-map-marker sortation", html: '<span aria-hidden="true">A</span>', iconSize: [32, 32], iconAnchor: [16, 16] });
const destinationIcon = new DivIcon({ className: "logistics-map-marker consolidation", html: '<span aria-hidden="true">B</span>', iconSize: [32, 32], iconAnchor: [16, 16] });

function position(point: { latitude: number; longitude: number }): LatLngExpression {
  return [point.latitude, point.longitude];
}

function FitPreview({ points }: { points: LatLngExpression[] }) {
  const map = useMap();
  useEffect(() => {
    if (points.length > 1) map.fitBounds(latLngBounds(points), { animate: false, maxZoom: 15, padding: [32, 32] });
  }, [map, points]);
  return null;
}

export default function DirectedRoutePreviewMap({ origin, destination, preview }: {
  origin?: LogisticsFacility;
  destination?: LogisticsFacility;
  preview: DirectedRoutePreview | null;
}) {
  const points = useMemo<LatLngExpression[]>(() => [
    ...(origin ? [position(origin.location)] : []),
    ...(destination ? [position(destination.location)] : []),
    ...(preview?.geometry.coordinates.map(([longitude, latitude]) => [latitude, longitude] as LatLngExpression) ?? []),
  ], [destination, origin, preview]);
  if (!origin || !destination) return <div className="route-preview-empty"><EmptyState title="Choose an origin and destination to see the route map" /></div>;
  return <div className="route-preview-map" aria-label="Directed Route map preview">
    <MapContainer className="route-preview-canvas" center={position(origin.location)} zoom={13} scrollWheelZoom={false}>
      <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
      <FitPreview points={points} />
      <Marker position={position(origin.location)} icon={originIcon} title={`${origin.name} origin`}><Popup>{origin.name} · origin</Popup></Marker>
      <Marker position={position(destination.location)} icon={destinationIcon} title={`${destination.name} destination`}><Popup>{destination.name} · destination</Popup></Marker>
      {preview && <Polyline positions={preview.geometry.coordinates.map(([longitude, latitude]) => [latitude, longitude] as LatLngExpression)} pathOptions={{ color: "#176345", weight: 5, opacity: 0.9 }} />}
    </MapContainer>
  </div>;
}
