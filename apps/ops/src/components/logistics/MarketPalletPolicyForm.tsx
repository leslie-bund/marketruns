import { useState, type FormEvent } from "react";
import type { MarketPalletPolicyConfiguration } from "./configuration-types";
import type { LogisticsMarket } from "./types";
import ConfigurationField from "./ConfigurationField";

export default function MarketPalletPolicyForm({ markets, disabled, onSubmit }: {
  markets: readonly LogisticsMarket[];
  disabled: boolean;
  onSubmit: (value: MarketPalletPolicyConfiguration) => Promise<void>;
}) {
  const [marketId, setMarketId] = useState("");
  const [maxWeightKg, setMaxWeightKg] = useState(500);
  const [maxVolumeCm3, setMaxVolumeCm3] = useState(100_000);
  const [maxCartCount, setMaxCartCount] = useState("");
  const [maxBagCount, setMaxBagCount] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    await onSubmit({
      marketId,
      maxWeightKg,
      maxVolumeCm3,
      maxCartCount: maxCartCount ? Number(maxCartCount) : null,
      maxBagCount: maxBagCount ? Number(maxBagCount) : null,
    });
  }
  return <form className="form-stack" onSubmit={(event) => void submit(event)}>
    <label>Market<select required value={marketId} onChange={(event) => setMarketId(event.target.value)}><option value="" disabled>Choose Market</option>{markets.map((market) => <option key={market.id} value={market.id}>{market.name}</option>)}</select></label>
    <div className="form-grid two">
      <ConfigurationField label="Maximum Pallet weight (kg)" required type="number" min={0.001} step="any" value={maxWeightKg} onChange={(event) => setMaxWeightKg(Number(event.target.value))} />
      <ConfigurationField label="Maximum Pallet volume (cm³)" required type="number" min={1} step="any" value={maxVolumeCm3} onChange={(event) => setMaxVolumeCm3(Number(event.target.value))} />
      <ConfigurationField label="Maximum whole Carts (optional)" type="number" min={1} step={1} value={maxCartCount} onChange={(event) => setMaxCartCount(event.target.value)} />
      <ConfigurationField label="Maximum Bags (optional)" type="number" min={1} step={1} value={maxBagCount} onChange={(event) => setMaxBagCount(event.target.value)} />
    </div>
    <button className="primary-button" disabled={disabled || !marketId || maxWeightKg <= 0 || maxVolumeCm3 <= 0}>Save Market Pallet limits</button>
  </form>;
}
