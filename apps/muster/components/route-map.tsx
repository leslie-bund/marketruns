"use client";

import dynamic from "next/dynamic";
import { Component, type ReactNode } from "react";
import { tripRoute, type OperatorTrip } from "../src/lib/logistics";

const LeafletMap = dynamic(() => import("./leaflet-map"), {
  ssr: false,
  loading: () => <div className="map-fallback"><span className="map-grid" /><p>Loading route map…</p></div>,
});

class MapBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <div className="map-fallback"><span className="map-grid" /><p>The interactive map could not load. Trip data remains available in the table.</p></div>;
    return this.props.children;
  }
}

export function RouteMap({ trips }: { trips: OperatorTrip[] }) {
  if (!trips.length) {
    return <div className="map-fallback"><span className="map-grid" /><strong>No Trip coordinates returned</strong><p>The map appears when the edge returns Trip endpoints or planned route geometry.</p></div>;
  }
  return <div className="map-frame"><MapBoundary><LeafletMap trips={trips} /></MapBoundary><div className="map-legend"><span><i className="legend-point" />Trip endpoints</span><span><i className="legend-runner" />Planned route</span></div><p className="map-disclaimer">Planned geometry only; no live Runner position is shown. {trips.some((trip) => tripRoute(trip).length > 1) ? "Routes are edge-returned." : "No route polylines were returned."}</p></div>;
}
