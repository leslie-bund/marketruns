import { EmptyState, StatusBadge } from "../ops";
import { money } from "../../lib/format";
import { calculatedPlatformVariance, runnerPayableDelta } from "./performance-utils";
import type { LastMileEconomics } from "./performance-types";

function signedMoney(value: number): string {
  if (value === 0) return money(0);
  return `${value > 0 ? "+" : "−"}${money(Math.abs(value))}`;
}

function varianceLabel(value: number): string {
  if (value > 0) return "Platform gain";
  if (value < 0) return "Platform loss";
  return "No platform variance";
}

export interface LastMileSavingsPanelProps {
  items: readonly LastMileEconomics[];
}

export default function LastMileSavingsPanel({ items }: LastMileSavingsPanelProps) {
  return <section className="record-panel performance-economics-panel">
    <div className="panel-heading"><div><h2>Last-Mile route savings</h2><span>Standalone projections compared with one optimized Runner Trip</span></div><StatusBadge status="ops-only" label="Ops only" /></div>
    <p className="performance-economics-note">Customer charges are not repriced to make allocations tie. Positive variance is a platform gain; negative variance is absorbed by the platform.</p>
    {items.length === 0 ? <EmptyState title="No Last-Mile economics for this filter" /> : <div className="performance-economics-list">{items.map((item) => {
      const payableDelta = runnerPayableDelta(item);
      const reconciles = calculatedPlatformVariance(item) === item.platformVarianceKobo;
      return <article key={item.id}>
        <header><div><h3>{item.label ?? item.id}</h3><p>{item.deliveryGroupIds.length} Delivery Group{item.deliveryGroupIds.length === 1 ? "" : "s"}{item.routeId ? ` · ${item.routeId}` : ""}</p></div><StatusBadge status={item.platformVarianceKobo > 0 ? "active" : item.platformVarianceKobo < 0 ? "failed" : "neutral"} label={varianceLabel(item.platformVarianceKobo)} /></header>
        <dl className="performance-economics-grid">
          <div><dt>Standalone customer quotes</dt><dd>{money(item.standaloneCustomerTotalKobo)}</dd></div>
          <div><dt>Standalone Runner projections</dt><dd>{money(item.standaloneRunnerTotalKobo)}</dd></div>
          <div><dt>Optimized customer quotes</dt><dd>{money(item.optimizedCustomerTotalKobo)}</dd></div>
          <div><dt>Optimized one-trip Runner payable</dt><dd>{money(item.optimizedRunnerPayableKobo)}</dd></div>
          <div><dt>Runner payable reduction</dt><dd className={payableDelta < 0 ? "performance-negative" : "performance-positive"}>{signedMoney(payableDelta)}</dd></div>
          <div><dt>Platform gain / loss</dt><dd className={item.platformVarianceKobo < 0 ? "performance-negative" : "performance-positive"}>{signedMoney(item.platformVarianceKobo)}</dd></div>
        </dl>
        {!reconciles && <p className="performance-reconciliation-warning" role="alert">Supplied platform variance does not reconcile with the customer and Runner totals.</p>}
      </article>;
    })}</div>}
  </section>;
}
