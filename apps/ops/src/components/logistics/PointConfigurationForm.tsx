import { type FormEvent } from "react";
import useConfigurationForm from "./useConfigurationForm";
import type { LogisticsMarket } from "./types";
import type { PointConfiguration } from "./configuration-types";
import ConfigurationField from "./ConfigurationField";

export default function PointConfigurationForm({ markets, disabled, onSubmit }: {
  markets: readonly LogisticsMarket[];
  disabled: boolean;
  onSubmit: (value: PointConfiguration) => Promise<void>;
}) {
  const { value, update } = useConfigurationForm({
    id: "", kind: "sortation" as PointConfiguration["kind"], name: "", latitude: 0, longitude: 0,
    bagCapacity: 100, usableVolumeCm3: 1_000_000, dailyRentKobo: 0, minimumStorageKobo: 0,
    marginFixedKobo: 0, marginBps: 0, organizationId: "", marketIds: [] as string[],
  });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    await onSubmit({
      id: value.id.trim(), kind: value.kind, name: value.name.trim(),
      location: { latitude: value.latitude, longitude: value.longitude }, operationalState: "active",
      bagCapacity: value.bagCapacity, usableVolumeCm3: value.usableVolumeCm3,
      dailyRentKobo: value.dailyRentKobo, minimumStorageKobo: value.minimumStorageKobo,
      storageMargin: { fixedKobo: value.marginFixedKobo, bps: value.marginBps },
      verification: "pending", marketIds: value.marketIds,
      ...(value.organizationId.trim() ? { organizationId: value.organizationId.trim() } : {}),
    });
  };
  return <form className="form-stack" onSubmit={(event) => void submit(event)}>
    <p className="muted-copy">New Points start with pending verification. Use Property verification to review evidence before they become quote candidates.</p>
    <div className="form-grid two">
      <ConfigurationField label="Point id" required value={value.id} onChange={(event) => update("id", event.target.value)} />
      <label>Point kind<select value={value.kind} onChange={(event) => update("kind", event.target.value as PointConfiguration["kind"])}><option value="sortation">Sortation</option><option value="consolidation">Consolidation</option></select></label>
    </div>
    <ConfigurationField label="Point name" required value={value.name} onChange={(event) => update("name", event.target.value)} />
    <div className="form-grid two">
      <ConfigurationField label="Latitude" required type="number" min={-90} max={90} step="0.000001" value={value.latitude} onChange={(event) => update("latitude", Number(event.target.value))} />
      <ConfigurationField label="Longitude" required type="number" min={-180} max={180} step="0.000001" value={value.longitude} onChange={(event) => update("longitude", Number(event.target.value))} />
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
    <ConfigurationField label="Organization id (optional)" value={value.organizationId} onChange={(event) => update("organizationId", event.target.value)} />
    <fieldset><legend>Mapped Markets</legend>{markets.map((market) => <label className="checkbox-field" key={market.id}><input type="checkbox" checked={value.marketIds.includes(market.id)} onChange={(event) => update("marketIds", event.target.checked ? [...value.marketIds, market.id] : value.marketIds.filter((id) => id !== market.id))} /><span>{market.name}</span></label>)}</fieldset>
    <button className="primary-button" disabled={disabled || value.marketIds.length === 0} type="submit">Create Point</button>
  </form>;
}
