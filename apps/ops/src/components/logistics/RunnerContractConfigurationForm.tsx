import { useState, type FormEvent } from "react";
import useConfigurationForm from "./useConfigurationForm";
import type { RunnerContractConfiguration, RunnerOption } from "./configuration-types";
import ConfigurationField from "./ConfigurationField";
import PagedOptionField from "../PagedOptionField";
import { localInput } from "../../lib/form";

export default function RunnerContractConfigurationForm({
  runners,
  disabled,
  onSubmit,
  contract = null,
  duplicate = false,
}: {
  runners: readonly RunnerOption[];
  disabled: boolean;
  onSubmit: (value: RunnerContractConfiguration) => Promise<void>;
  contract?: RunnerContractConfiguration | null;
  duplicate?: boolean;
}) {
  const [generatedId] = useState(() => `runner-contract:${crypto.randomUUID()}`);
  const [createdAt] = useState(Date.now);
  const editing = contract !== null && !duplicate;
  const { value, update } = useConfigurationForm({
    id: "", runnerId: contract?.runnerId ?? "", leg: contract?.leg ?? "first-mile" as RunnerContractConfiguration["leg"], channel: contract?.channel ?? "internal" as RunnerContractConfiguration["channel"],
    active: contract?.active ?? true,
    effectiveFrom: localInput(contract && !duplicate ? contract.effectiveFrom : createdAt),
    effectiveTo: localInput(contract && !duplicate ? contract.effectiveTo : undefined),
    fixedConsignmentFeeKobo: contract?.fixedConsignmentFeeKobo ?? 0,
    rateAmountKobo: contract?.rate?.amountKobo ?? 0,
    weightAmount: contract?.rate?.weightAmount ?? 100,
    weightUnitKg: contract?.rate?.weightUnitKg ?? 100,
    distanceKm: contract?.rate?.distanceKm ?? 1,
    baseKobo: contract?.floorRate?.baseKobo ?? 0,
    perKilometerKobo: contract?.floorRate?.perKilometerKobo ?? 0,
    perMinuteKobo: contract?.floorRate?.perMinuteKobo ?? 0,
    bagCapacity: contract?.bagCapacity == null ? "" : contract.bagCapacity,
    weightCapacityKg: contract?.weightCapacityKg == null ? "" : contract.weightCapacityKg,
    volumeCapacityCm3: contract?.volumeCapacityCm3 == null ? "" : contract.volumeCapacityCm3,
  });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    const effectiveFrom = Date.parse(value.effectiveFrom);
    const effectiveTo = value.effectiveTo ? Date.parse(value.effectiveTo) : null;
    await onSubmit({
      id: editing && contract ? contract.id : generatedId,
      runnerId: value.runnerId,
      leg: value.leg,
      channel: value.channel,
      active: value.active,
      effectiveFrom,
      ...(effectiveTo !== null ? { effectiveTo } : {}),
      ...(value.leg === "first-mile" ? { fixedConsignmentFeeKobo: value.fixedConsignmentFeeKobo } : {}),
      ...(value.leg === "second-mile" ? { rate: {
        amountKobo: value.rateAmountKobo,
        weightAmount: value.weightAmount,
        weightUnitKg: value.weightUnitKg,
        distanceKm: value.distanceKm,
      }, weightCapacityKg: Number(value.weightCapacityKg), volumeCapacityCm3: Number(value.volumeCapacityCm3) } : {}),
      ...(value.leg === "last-mile" ? { floorRate: {
        baseKobo: value.baseKobo,
        perKilometerKobo: value.perKilometerKobo,
        perMinuteKobo: value.perMinuteKobo,
      } } : {}),
      ...(value.leg === "last-mile" && value.bagCapacity !== "" ? { bagCapacity: Number(value.bagCapacity) } : {}),
    });
  };
  return <form className="form-stack" onSubmit={(event) => void submit(event)}>
    <PagedOptionField
      label="Runner Participant"
      options={runners.map((runner) => ({ value: runner.id, label: runner.id, description: `${runner.poolName} · ${runner.marketId}` }))}
      value={value.runnerId}
      onChange={(runnerId) => update("runnerId", runnerId)}
      disabled={disabled || contract !== null}
      emptyLabel="No active Runner Pool members are available."
    />
    <div className="form-grid two">
      <label>Delivery Leg<select value={value.leg} onChange={(event) => update("leg", event.target.value as RunnerContractConfiguration["leg"])}><option value="first-mile">First Mile</option><option value="second-mile">Second Mile</option><option value="last-mile">Last Mile</option></select></label>
      <label>Runner channel<select value={value.channel} onChange={(event) => update("channel", event.target.value as RunnerContractConfiguration["channel"])}><option value="internal">Internal</option><option value="gig">Gig</option></select></label>
    </div>
    <div className="form-grid two">
      <ConfigurationField label="Effective from" required type="datetime-local" value={value.effectiveFrom} onChange={(event) => update("effectiveFrom", event.target.value)} />
      <ConfigurationField label="Effective to (optional)" type="datetime-local" value={value.effectiveTo} onChange={(event) => update("effectiveTo", event.target.value)} />
    </div>
    {value.leg === "first-mile" && <ConfigurationField label="Fixed fee per consignment (kobo)" required type="number" min={0} step={1} value={value.fixedConsignmentFeeKobo} onChange={(event) => update("fixedConsignmentFeeKobo", Number(event.target.value))} />}
    {value.leg === "second-mile" && <div className="form-grid two">
      <ConfigurationField label="Rate amount (kobo)" required type="number" min={0} step={1} value={value.rateAmountKobo} onChange={(event) => update("rateAmountKobo", Number(event.target.value))} />
      <ConfigurationField label="Weight amount" required type="number" min={0.000001} step="any" value={value.weightAmount} onChange={(event) => update("weightAmount", Number(event.target.value))} />
      <ConfigurationField label="Weight unit (kg)" required type="number" min={0.000001} step="any" value={value.weightUnitKg} onChange={(event) => update("weightUnitKg", Number(event.target.value))} />
      <ConfigurationField label="Distance unit (km)" required type="number" min={0.000001} step="any" value={value.distanceKm} onChange={(event) => update("distanceKm", Number(event.target.value))} />
    </div>}
    {value.leg === "last-mile" && <div className="form-grid three">
      <ConfigurationField label="Floor Rate base (kobo)" required type="number" min={0} step={1} value={value.baseKobo} onChange={(event) => update("baseKobo", Number(event.target.value))} />
      <ConfigurationField label="Per kilometre (kobo)" required type="number" min={0} step={1} value={value.perKilometerKobo} onChange={(event) => update("perKilometerKobo", Number(event.target.value))} />
      <ConfigurationField label="Per minute (kobo)" required type="number" min={0} step={1} value={value.perMinuteKobo} onChange={(event) => update("perMinuteKobo", Number(event.target.value))} />
    </div>}
    {value.leg === "second-mile" && <div className="form-grid two">
      <ConfigurationField label="Maximum actual load weight (kg)" required type="number" min={0.001} step="any" value={value.weightCapacityKg} onChange={(event) => update("weightCapacityKg", event.target.value)} />
      <ConfigurationField label="Maximum actual load volume (cm³)" required type="number" min={1} step="any" value={value.volumeCapacityCm3} onChange={(event) => update("volumeCapacityCm3", event.target.value)} />
    </div>}
    {value.leg === "last-mile" && <ConfigurationField label="Bag capacity (optional)" type="number" min={1} step={1} value={value.bagCapacity} onChange={(event) => update("bagCapacity", event.target.value)} />}
    <label className="checkbox-field"><input type="checkbox" checked={value.active} onChange={(event) => update("active", event.target.checked)} /><span>Enabled contract</span></label>
    <button className="primary-button" disabled={disabled || runners.length === 0} type="submit">{editing ? "Update Runner Contract" : duplicate ? "Duplicate Runner Contract" : "Create Runner Contract"}</button>
  </form>;
}
