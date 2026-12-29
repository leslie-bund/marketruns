import { useState, type FormEvent } from "react";
import type { RouteRestrictionConfiguration } from "./configuration-types";
import type { LogisticsFacility } from "./types";
import ConfigurationField from "./ConfigurationField";
import PagedOptionField from "../PagedOptionField";

export default function RouteRestrictionConfigurationForm({ facilities, disabled, onSubmit }: {
  facilities: readonly LogisticsFacility[];
  disabled: boolean;
  onSubmit: (value: RouteRestrictionConfiguration) => Promise<void>;
}) {
  const [originPointId, setOriginPointId] = useState("");
  const [destinationPointId, setDestinationPointId] = useState("");
  const [reason, setReason] = useState("");
  const eligible = facilities.filter((facility) => facility.candidateForNewRoutes !== false);
  const options = eligible.map((facility) => ({ value: facility.id, label: facility.name, description: facility.kind }));
  async function submit(event: FormEvent) {
    event.preventDefault();
    await onSubmit({ originPointId, destinationPointId, reason, effectiveFrom: Date.now(), active: true });
    setReason("");
  }
  return <form className="form-stack" onSubmit={(event) => void submit(event)}>
    <PagedOptionField label="Origin Point" options={options} value={originPointId} onChange={setOriginPointId} disabled={disabled} emptyLabel="No eligible Points are available." />
    <PagedOptionField label="Restricted destination Point" options={options.filter((option) => option.value !== originPointId)} value={destinationPointId} onChange={setDestinationPointId} disabled={disabled || !originPointId} emptyLabel="Choose an origin first." />
    <ConfigurationField label="Restriction reason" required maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} />
    <button className="primary-button" disabled={disabled || !originPointId || !destinationPointId || !reason.trim()}>Create Route Restriction</button>
  </form>;
}
