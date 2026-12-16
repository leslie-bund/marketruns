import { type FormEvent } from "react";
import type { SellerPenaltyReviewInput } from "./configuration-types";
import ConfigurationField from "./ConfigurationField";
import useConfigurationForm from "./useConfigurationForm";

const initial = { id: "", sellerId: "", marketId: "", discrepancyId: "", amountKobo: 0, reason: "", evidence: "" };

export default function SellerPenaltyReviewForm({ disabled, onSubmit }: { disabled: boolean; onSubmit: (value: SellerPenaltyReviewInput) => Promise<void> }) {
  const { value, update } = useConfigurationForm(initial);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    await onSubmit({
      id: value.id.trim(), sellerId: value.sellerId.trim(), marketId: value.marketId.trim(),
      ...(value.discrepancyId.trim() ? { discrepancyId: value.discrepancyId.trim() } : {}),
      amountKobo: value.amountKobo, reason: value.reason.trim(),
      evidenceRefs: value.evidence.split("\n").map((entry) => entry.trim()).filter(Boolean),
    });
  };
  return <form className="form-stack" onSubmit={(event) => void submit(event)}>
    <p className="muted-copy">Creates a separate reviewed ledger entry. It never deducts Settlement, changes a buyer quote, or creates provider Dispatch.</p>
    <div className="form-grid two">
      <ConfigurationField label="Review id / idempotency key" required value={value.id} onChange={(event) => update("id", event.target.value)} />
      <ConfigurationField label="Seller Participant id" required value={value.sellerId} onChange={(event) => update("sellerId", event.target.value)} />
    </div>
    <div className="form-grid two">
      <ConfigurationField label="Market id" required value={value.marketId} onChange={(event) => update("marketId", event.target.value)} />
      <ConfigurationField label="Packaging discrepancy id (optional)" value={value.discrepancyId} onChange={(event) => update("discrepancyId", event.target.value)} />
    </div>
    <ConfigurationField label="Penalty amount (kobo)" required type="number" min={1} step={1} value={value.amountKobo} onChange={(event) => update("amountKobo", Number(event.target.value))} />
    <label>Review reason<textarea required rows={3} maxLength={2000} value={value.reason} onChange={(event) => update("reason", event.target.value)} /></label>
    <label>Evidence references (one per line)<textarea required rows={3} value={value.evidence} onChange={(event) => update("evidence", event.target.value)} /></label>
    <button className="primary-button" disabled={disabled} type="submit">Record Seller Penalty</button>
  </form>;
}
