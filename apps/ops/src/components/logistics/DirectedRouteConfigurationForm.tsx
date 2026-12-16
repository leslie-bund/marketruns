import { useState, type FormEvent } from "react";
import useConfigurationForm from "./useConfigurationForm";
import type { LogisticsFacility } from "./types";
import type { DirectedRouteConfiguration } from "./configuration-types";
import ConfigurationField from "./ConfigurationField";

function sharesMarkets(origin: LogisticsFacility, destination: LogisticsFacility): string[] {
  const destinations = new Set(destination.marketIds ?? []);
  return (origin.marketIds ?? []).filter((id) => destinations.has(id));
}

function sameLocation(left: [number, number], right: { latitude: number; longitude: number }): boolean {
  return Math.abs(left[0] - right.longitude) <= 0.000001 && Math.abs(left[1] - right.latitude) <= 0.000001;
}

export default function DirectedRouteConfigurationForm({ facilities, disabled, onSubmit }: {
  facilities: readonly LogisticsFacility[];
  disabled: boolean;
  onSubmit: (value: DirectedRouteConfiguration) => Promise<void>;
}) {
  const { value, update } = useConfigurationForm({ id: "", version: 1, originPointId: "", destinationPointId: "", distanceMeters: 0, durationMs: 0, geometry: "" });
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    setError("");
    try {
      const origin = facilities.find((facility) => facility.id === value.originPointId);
      const destination = facilities.find((facility) => facility.id === value.destinationPointId);
      if (!origin || !destination || origin.id === destination.id) throw new Error("Choose distinct origin and destination Points.");
      const marketIds = sharesMarkets(origin, destination);
      if (marketIds.length === 0) throw new Error("The endpoints need an explicitly shared Market mapping.");
      const geometry = JSON.parse(value.geometry) as DirectedRouteConfiguration["geometry"];
      if (geometry.type !== "LineString" || !Array.isArray(geometry.coordinates) || geometry.coordinates.length < 2) {
        throw new Error("Paste the complete OSRM LineString geometry, including every vertex.");
      }
      if (!sameLocation(geometry.coordinates[0]!, origin.location) || !sameLocation(geometry.coordinates.at(-1)!, destination.location)) {
        throw new Error("OSRM geometry must start at the origin and end at the destination coordinates.");
      }
      await onSubmit({
        id: value.id.trim(), version: value.version, leg: "second-mile",
        originPointId: origin.id, destinationPointId: destination.id, geometry,
        distanceMeters: value.distanceMeters, durationMs: value.durationMs,
        stops: [
          { id: `stop:${value.id.trim()}:1`, sequence: 1, kind: origin.kind, pointId: origin.id, location: origin.location },
          { id: `stop:${value.id.trim()}:2`, sequence: 2, kind: destination.kind, pointId: destination.id, location: destination.location },
        ],
        active: true, marketIds,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Invalid Directed Route configuration.");
    }
  };
  return <form className="form-stack" onSubmit={(event) => void submit(event)}>
    <p className="muted-copy">Use the geometry, distance, and duration returned by your local OSRM service. This form never creates straight-line quote geometry.</p>
    <div className="form-grid two">
      <ConfigurationField label="Directed Route id" required value={value.id} onChange={(event) => update("id", event.target.value)} />
      <ConfigurationField label="Route version" required type="number" min={1} step={1} value={value.version} onChange={(event) => update("version", Number(event.target.value))} />
    </div>
    <div className="form-grid two">
      <label>Origin Point<select required value={value.originPointId} onChange={(event) => update("originPointId", event.target.value)}><option value="">Choose origin</option>{facilities.map((facility) => <option key={facility.id} value={facility.id}>{facility.name} · {facility.kind}</option>)}</select></label>
      <label>Destination Point<select required value={value.destinationPointId} onChange={(event) => update("destinationPointId", event.target.value)}><option value="">Choose destination</option>{facilities.map((facility) => <option key={facility.id} value={facility.id}>{facility.name} · {facility.kind}</option>)}</select></label>
    </div>
    <div className="form-grid two">
      <ConfigurationField label="OSRM distance (meters)" required type="number" min={0} step="any" value={value.distanceMeters} onChange={(event) => update("distanceMeters", Number(event.target.value))} />
      <ConfigurationField label="OSRM duration (milliseconds)" required type="number" min={0} step={1} value={value.durationMs} onChange={(event) => update("durationMs", Number(event.target.value))} />
    </div>
    <label>Complete OSRM GeoJSON LineString<textarea required rows={7} value={value.geometry} onChange={(event) => update("geometry", event.target.value)} placeholder='{"type":"LineString","coordinates":[[3.39,6.45],[3.40,6.46]]}' /></label>
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="primary-button" disabled={disabled || facilities.length < 2} type="submit">Create Directed Route</button>
  </form>;
}
