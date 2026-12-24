import { useState, type FormEvent } from "react";
import type { SellerPenaltyReviewInput, SellerOption } from "./configuration-types";
import type { LogisticsMarket, PackagingDiscrepancy } from "./types";
import ConfigurationField from "./ConfigurationField";
import useConfigurationForm from "./useConfigurationForm";

const initial = { sellerId: "", marketId: "", discrepancyId: "", amountKobo: 0, reason: "", evidence: "" };

export default function SellerPenaltyReviewForm({ sellers, markets, discrepancies, disabled, onSubmit }: { sellers: readonly SellerOption[]; markets: readonly LogisticsMarket[]; discrepancies: readonly PackagingDiscrepancy[]; disabled: boolean; onSubmit: (value: SellerPenaltyReviewInput) => Promise<void> }) {
  const { value, update } = useConfigurationForm(initial);
  const [id] = useState(() => `seller-penalty:${crypto.randomUUID()}`);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    await onSubmit({
      id, sellerId: value.sellerId, marketId: value.marketId,
      ...(value.discrepancyId.trim() ? { discrepancyId: value.discrepancyId.trim() } : {}),
      amountKobo: value.amountKobo, reason: value.reason.trim(),
      evidenceRefs: value.evidence.split("\n").map((entry) => entry.trim()).filter(Boolean),
    });
  };
  return <form className="form-stack" onSubmit={(event) => void submit(event)}>
    <p className="muted-copy">Creates a separate reviewed ledger entry. It never deducts Settlement, changes a buyer quote, or creates provider Dispatch.</p>
    <div className="form-grid two">
      <label>Seller Participant<select required value={value.sellerId} onChange={(event) => {
        const sellerId = event.target.value;
        const seller = sellers.find((entry) => entry.id === sellerId);
        update("sellerId", sellerId);
        if (seller && markets.some((market) => market.id === seller.marketId)) update("marketId", seller.marketId);
      }}><option value="">{sellers.length === 0 ? "No seller Stores available" : "Choose a seller"}</option>{sellers.map((seller) => <option key={seller.storeId} value={seller.id}>{seller.storeName} · {seller.id} · {seller.marketId}</option>)}</select></label>
      <label>Market<select required value={value.marketId} onChange={(event) => update("marketId", event.target.value)}><option value="">Choose a Market</option>{markets.map((market) => <option key={market.id} value={market.id}>{market.name}</option>)}</select></label>
    </div>
    <label>Packaging discrepancy (optional)<select value={value.discrepancyId} onChange={(event) => update("discrepancyId", event.target.value)}><option value="">No linked discrepancy</option>{discrepancies.map((discrepancy) => <option key={discrepancy.id} value={discrepancy.id}>{discrepancy.label ?? discrepancy.subjectId} · {discrepancy.id}</option>)}</select></label>
    <ConfigurationField label="Penalty amount (kobo)" required type="number" min={1} step={1} value={value.amountKobo} onChange={(event) => update("amountKobo", Number(event.target.value))} />
    <label>Review reason<textarea required rows={3} maxLength={2000} value={value.reason} onChange={(event) => update("reason", event.target.value)} /></label>
    <label>Evidence references (one per line)<textarea required rows={3} value={value.evidence} onChange={(event) => update("evidence", event.target.value)} /></label>
    <button className="primary-button" disabled={disabled || sellers.length === 0 || markets.length === 0} type="submit">Record Seller Penalty</button>
  </form>;
}
