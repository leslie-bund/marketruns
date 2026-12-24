import { useState, type FormEvent } from "react";
import useConfigurationForm from "./useConfigurationForm";
import type { RunnerContractConfiguration, RunnerOption } from "./configuration-types";
import ConfigurationField from "./ConfigurationField";

export default function RunnerContractConfigurationForm({ runners, disabled, onSubmit }: { runners: readonly RunnerOption[]; disabled: boolean; onSubmit: (value: RunnerContractConfiguration) => Promise<void> }) {
  const [id] = useState(() => `runner-contract:${crypto.randomUUID()}`);
  const { value, update } = useConfigurationForm({
    id: "", runnerId: "", leg: "first-mile" as RunnerContractConfiguration["leg"], channel: "internal" as RunnerContractConfiguration["channel"],
    active: true, effectiveFrom: "", effectiveTo: "",
    fixedConsignmentFeeKobo: 0, rateAmountKobo: 0, weightAmount: 100, weightUnitKg: 100, distanceKm: 1,
    baseKobo: 0, perKilometerKobo: 0, perMinuteKobo: 0, bagCapacity: "",
  });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    const effectiveFrom = Date.parse(value.effectiveFrom);
    const effectiveTo = value.effectiveTo ? Date.parse(value.effectiveTo) : null;
    await onSubmit({
      id, runnerId: value.runnerId, leg: value.leg, channel: value.channel,
      active: value.active, effectiveFrom, ...(effectiveTo !== null ? { effectiveTo } : {}),
      ...(value.leg === "first-mile" ? { fixedConsignmentFeeKobo: value.fixedConsignmentFeeKobo } : {}),
      ...(value.leg === "second-mile" ? { rate: {
        amountKobo: value.rateAmountKobo, weightAmount: value.weightAmount,
        weightUnitKg: value.weightUnitKg, distanceKm: value.distanceKm,
      } } : {}),
      ...(value.leg === "last-mile" ? { floorRate: {
        baseKobo: value.baseKobo, perKilometerKobo: value.perKilometerKobo, perMinuteKobo: value.perMinuteKobo,
      } } : {}),
      ...(value.bagCapacity ? { bagCapacity: Number(value.bagCapacity) } : {}),
    });
  };
  return <form className="form-stack" onSubmit={(event) => void submit(event)}>
    <label>Runner Participant<select required value={value.runnerId} onChange={(event) => update("runnerId", event.target.value)}><option value="">{runners.length === 0 ? "No active Runner Pool members available" : "Choose a runner"}</option>{runners.map((runner) => <option key={`${runner.poolId}:${runner.id}`} value={runner.id}>{runner.id} · {runner.poolName} · {runner.marketId}</option>)}</select></label>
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
    <ConfigurationField label="Bag capacity (optional)" type="number" min={1} step={1} value={value.bagCapacity} onChange={(event) => update("bagCapacity", event.target.value)} />
    <label className="checkbox-field"><input type="checkbox" checked={value.active} onChange={(event) => update("active", event.target.checked)} /><span>Active contract</span></label>
    <button className="primary-button" disabled={disabled || runners.length === 0} type="submit">Save Runner Contract</button>
  </form>;
}
