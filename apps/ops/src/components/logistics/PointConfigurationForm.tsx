import { lazy, Suspense, useState, type FormEvent } from "react";
import useConfigurationForm from "./useConfigurationForm";
import type { LogisticsMarket } from "./types";
import type { PointConfiguration } from "./configuration-types";
import ConfigurationField from "./ConfigurationField";
import { PagedMultiOptionField } from "../PagedOptionField";

const PointLocationMap = lazy(() => import("../MarketLocationMap"));

export default function PointConfigurationForm({ markets, disabled, onSubmit }: {
  markets: readonly LogisticsMarket[];
  disabled: boolean;
  onSubmit: (value: PointConfiguration) => Promise<void>;
}) {
  const { value, update } = useConfigurationForm({
    kind: "sortation" as PointConfiguration["kind"], name: "", latitude: 6.4541, longitude: 3.3947,
    bagCapacity: 100, usableVolumeCm3: 1_000_000, dailyRentKobo: 0, minimumStorageKobo: 0,
    marginFixedKobo: 0, marginBps: 0, marketIds: [] as string[],
  });
  const [id] = useState(() => `point:${crypto.randomUUID()}`);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    await onSubmit({
      id, kind: value.kind, name: value.name.trim(),
      location: { latitude: value.latitude, longitude: value.longitude }, operationalState: "active",
      bagCapacity: value.bagCapacity, usableVolumeCm3: value.usableVolumeCm3,
      dailyRentKobo: value.dailyRentKobo, minimumStorageKobo: value.minimumStorageKobo,
      storageMargin: { fixedKobo: value.marginFixedKobo, bps: value.marginBps },
      verification: "pending", marketIds: value.marketIds,
    });
  };
  return <form className="form-stack" onSubmit={(event) => void submit(event)}>
    <p className="muted-copy">New Points start with pending verification. Use Property verification to review evidence before they become quote candidates.</p>
    <label>Point kind<select value={value.kind} onChange={(event) => update("kind", event.target.value as PointConfiguration["kind"])}><option value="sortation">Sortation</option><option value="consolidation">Consolidation</option></select></label>
    <ConfigurationField label="Point name" required value={value.name} onChange={(event) => update("name", event.target.value)} />
    <Suspense fallback={<p className="muted-copy">Loading location map…</p>}><PointLocationMap latitude={value.latitude} longitude={value.longitude} label="Network Point location map" onLocationChange={(latitude, longitude) => { update("latitude", latitude); update("longitude", longitude); }} /></Suspense>
    <div className="form-grid two">
      <ConfigurationField label="Latitude" required type="number" min={-90} max={90} step="0.0001" value={value.latitude} onChange={(event) => update("latitude", Number(event.target.value))} />
      <ConfigurationField label="Longitude" required type="number" min={-180} max={180} step="0.0001" value={value.longitude} onChange={(event) => update("longitude", Number(event.target.value))} />
    </div>
    <div className="form-grid two">
      <ConfigurationField label="Bag capacity" required type="number" min={1} step={1} value={value.bagCapacity} onChange={(event) => update("bagCapacity", Number(event.target.value))} />
      <ConfigurationField label="Usable volume (cm³)" required type="number" min={1} step="any" value={value.usableVolumeCm3} onChange={(event) => update("usableVolumeCm3", Number(event.target.value))} />
    </div>
    <div className="form-grid two">
      <ConfigurationField label="Daily rent (kobo)" required type="number" min={0} step={1} value={value.dailyRentKobo} onChange={(event) => update("dailyRentKobo", Number(event.target.value))} />
      <ConfigurationField label="Minimum storage (kobo)" required type="number" min={0} step={1} value={value.minimumStorageKobo} onChange={(event) => update("minimumStorageKobo", Number(event.target.value))} />
    </div>
    <div className="form-grid two">
      <ConfigurationField label="Storage fixed margin (kobo)" required type="number" min={0} step={1} value={value.marginFixedKobo} onChange={(event) => update("marginFixedKobo", Number(event.target.value))} />
      <ConfigurationField label="Storage margin (bps)" required type="number" min={0} max={10000} step={1} value={value.marginBps} onChange={(event) => update("marginBps", Number(event.target.value))} />
    </div>
    <PagedMultiOptionField label="Mapped Markets" options={markets.map((market) => ({ value: market.id, label: market.name }))} values={value.marketIds} onChange={(marketIds) => update("marketIds", marketIds)} disabled={disabled} emptyLabel="No Markets are available." />
    <button className="primary-button" disabled={disabled || value.marketIds.length === 0} type="submit">Create Point</button>
  </form>;
}
