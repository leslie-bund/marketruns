import { type FormEvent } from "react";
import useConfigurationForm from "./useConfigurationForm";
import type { BagCategoryConfiguration } from "./configuration-types";
import ConfigurationField from "./ConfigurationField";

const initial: BagCategoryConfiguration = {
  id: "", version: 1, name: "", lengthCm: 40, widthCm: 30, heightCm: 20,
  maxWeightKg: 20, referenceWeightKg: 10, svgRef: "", active: true,
};

export default function BagCategoryConfigurationForm({ disabled, onSubmit }: { disabled: boolean; onSubmit: (value: BagCategoryConfiguration) => Promise<void> }) {
  const { value, update } = useConfigurationForm(initial);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!disabled) await onSubmit(value);
  };
  return <form className="form-stack" onSubmit={(event) => void submit(event)}>
    <div className="form-grid two">
      <ConfigurationField label="Bag Category id" required value={value.id} onChange={(event) => update("id", event.target.value)} />
      <ConfigurationField label="Version" required type="number" min={1} step={1} value={value.version} onChange={(event) => update("version", Number(event.target.value))} />
    </div>
    <ConfigurationField label="Display name" required value={value.name} onChange={(event) => update("name", event.target.value)} />
    <div className="form-grid three">
      <ConfigurationField label="Length (cm)" required type="number" min={0.01} step="any" value={value.lengthCm} onChange={(event) => update("lengthCm", Number(event.target.value))} />
      <ConfigurationField label="Width (cm)" required type="number" min={0.01} step="any" value={value.widthCm} onChange={(event) => update("widthCm", Number(event.target.value))} />
      <ConfigurationField label="Height (cm)" required type="number" min={0.01} step="any" value={value.heightCm} onChange={(event) => update("heightCm", Number(event.target.value))} />
    </div>
    <div className="form-grid two">
      <ConfigurationField label="Maximum weight (kg)" required type="number" min={0.01} step="any" value={value.maxWeightKg} onChange={(event) => update("maxWeightKg", Number(event.target.value))} />
      <ConfigurationField label="Reference weight (kg)" required type="number" min={0.01} step="any" value={value.referenceWeightKg} onChange={(event) => update("referenceWeightKg", Number(event.target.value))} />
    </div>
    <ConfigurationField label="SVG asset reference" required value={value.svgRef} onChange={(event) => update("svgRef", event.target.value)} />
    <label className="checkbox-field"><input type="checkbox" checked={value.active} onChange={(event) => update("active", event.target.checked)} /><span>Active for new packaging declarations</span></label>
    <button className="primary-button" disabled={disabled} type="submit">Save Bag Category</button>
  </form>;
}
