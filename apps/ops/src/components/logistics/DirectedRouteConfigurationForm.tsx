import { lazy, Suspense, useState, type FormEvent } from "react";
import { MapPinned } from "lucide-react";
import useConfigurationForm from "./useConfigurationForm";
import type { LogisticsFacility } from "./types";
import type { DirectedRouteConfiguration, DirectedRoutePreview } from "./configuration-types";
import ConfigurationField from "./ConfigurationField";
import PagedOptionField from "../PagedOptionField";
import { previewDirectedRoute } from "../../lib/logistics-configuration-api";
import { dateTime, distance, duration } from "../../lib/format";

const DirectedRoutePreviewMap = lazy(() => import("./DirectedRoutePreviewMap"));

export default function DirectedRouteConfigurationForm({ facilities, disabled, onSubmit }: {
  facilities: readonly LogisticsFacility[];
  disabled: boolean;
  onSubmit: (value: DirectedRouteConfiguration) => Promise<void>;
}) {
  const { value, update } = useConfigurationForm({ version: 1, originPointId: "", destinationPointId: "" });
  const [id] = useState(() => `route:${crypto.randomUUID()}`);
  const [preview, setPreview] = useState<DirectedRoutePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState("");
  const eligibleFacilities = facilities.filter((facility) => facility.candidateForNewRoutes !== false);
  const origin = eligibleFacilities.find((facility) => facility.id === value.originPointId);
  const destination = eligibleFacilities.find((facility) => facility.id === value.destinationPointId);
  const options = eligibleFacilities.map((facility) => ({ value: facility.id, label: facility.name, description: `${facility.kind === "sortation" ? "Sortation" : "Consolidation"} · ${(facility.marketIds ?? []).join(", ")}` }));
  const choose = (key: "originPointId" | "destinationPointId", pointId: string) => {
    update(key, pointId);
    setPreview(null);
    setError("");
  };
  const showPreview = async () => {
    if (!origin || !destination || origin.id === destination.id) {
      setError("Choose two distinct Points before requesting a route preview.");
      return;
    }
    setPreviewing(true);
    setError("");
    try {
      setPreview(await previewDirectedRoute({ originPointId: origin.id, destinationPointId: destination.id }));
    } catch (reason) {
      setPreview(null);
      setError(reason instanceof Error ? reason.message : "The road route preview could not be created.");
    } finally {
      setPreviewing(false);
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    setError("");
    if (!origin || !destination || !preview || preview.originPointId !== origin.id || preview.destinationPointId !== destination.id) {
      setError("Preview the road route for the selected Points before saving.");
      return;
    }
    if (preview.expiresAt <= Date.now()) {
      setPreview(null);
      setError("The route preview expired. Request a fresh OSRM route before saving.");
      return;
    }
    await onSubmit({
      id, version: value.version, leg: "second-mile",
      originPointId: origin.id, destinationPointId: destination.id,
      geometry: preview.geometry, distanceMeters: preview.distanceMeters, durationMs: preview.durationMs,
      stops: [
        { id: `stop:${id}:1`, sequence: 1, kind: origin.kind, pointId: origin.id, location: origin.location },
        { id: `stop:${id}:2`, sequence: 2, kind: destination.kind, pointId: destination.id, location: destination.location },
      ],
      active: true, marketIds: preview.marketIds,
    });
  };
  return <form className="form-stack" onSubmit={(event) => void submit(event)}>
    <p className="muted-copy">Choose two verified Points and preview the current OSRM road route. The map, distance, duration, and geometry come from the routing service.</p>
    <ConfigurationField label="Route version" required type="number" min={1} step={1} value={value.version} onChange={(event) => update("version", Number(event.target.value))} />
    <div className="form-grid two">
      <PagedOptionField label="Origin Point" options={options} value={value.originPointId} onChange={(pointId) => choose("originPointId", pointId)} disabled={disabled} emptyLabel="No verified Points are available." />
      <PagedOptionField label="Destination Point" options={options} value={value.destinationPointId} onChange={(pointId) => choose("destinationPointId", pointId)} disabled={disabled} emptyLabel="No verified Points are available." />
    </div>
    <Suspense fallback={<p className="muted-copy">Loading map preview…</p>}><DirectedRoutePreviewMap origin={origin} destination={destination} preview={preview} /></Suspense>
    <div className="route-preview-actions">
      <button className="secondary-button" type="button" disabled={disabled || previewing || !origin || !destination || origin.id === destination.id} onClick={() => void showPreview()}><MapPinned size={15} />{previewing ? "Requesting OSRM route…" : preview ? "Refresh road route" : "Preview road route"}</button>
      {preview && <span className="muted-copy">Route valid until {dateTime(preview.expiresAt)}</span>}
    </div>
    {preview && <p className="route-preview-summary" role="status"><span>Distance <strong>{distance(preview.distanceMeters)}</strong></span><span>Estimated drive time <strong>{duration(preview.durationMs)}</strong></span><span>Markets <strong>{preview.marketIds.join(", ")}</strong></span></p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="primary-button" disabled={disabled || previewing || !preview} type="submit">Create Directed Route</button>
  </form>;
}
