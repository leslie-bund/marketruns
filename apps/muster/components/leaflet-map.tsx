"use client";

import { Fragment, useEffect } from "react";
import { divIcon, latLngBounds } from "leaflet";
import { MapContainer, Marker, Polyline, TileLayer, useMap } from "react-leaflet";
import { tripRoute, type GeoPoint, type OperatorTrip } from "../src/lib/logistics";
import "leaflet/dist/leaflet.css";

const originIcon = divIcon({ className: "point-map-marker", html: "<span>O</span>", iconSize: [34, 34], iconAnchor: [17, 17] });
const destinationIcon = divIcon({ className: "point-map-marker", html: "<span>D</span>", iconSize: [34, 34], iconAnchor: [17, 17] });
const coordinate = (point: GeoPoint) => [point.latitude, point.longitude] as [number, number];

function FitMap({ trips }: { trips: OperatorTrip[] }) {
  const map = useMap();
  useEffect(() => {
    const coordinates = trips.flatMap((trip) => [
      coordinate(trip.origin.location),
      coordinate(trip.destination.location),
      ...tripRoute(trip).map(coordinate),
    ]);
    if (coordinates.length > 1) map.fitBounds(latLngBounds(coordinates), { padding: [36, 36], maxZoom: 15, animate: false });
    else if (coordinates[0]) map.setView(coordinates[0], 14, { animate: false });
  }, [map, trips]);
  return null;
}

export default function LeafletMap({ trips }: { trips: OperatorTrip[] }) {
  const first = trips[0]?.origin.location;
  if (!first) return null;
  return (
    <MapContainer className="live-map" center={coordinate(first)} zoom={13} scrollWheelZoom={false} worldCopyJump>
      <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
      <FitMap trips={trips} />
      {trips.map((trip) => {
        const route = tripRoute(trip).map(coordinate);
        return <Fragment key={trip.id}>
          {route.length > 1 && <Polyline positions={route} pathOptions={{ color: "#176b52", weight: 4, opacity: 0.72 }} />}
          <Marker position={coordinate(trip.origin.location)} icon={originIcon} />
          <Marker position={coordinate(trip.destination.location)} icon={destinationIcon} />
        </Fragment>;
      })}
    </MapContainer>
  );
}
