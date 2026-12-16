import { Clock3, UsersRound } from "lucide-react";
import { EmptyState, LoadingState, StatusBadge } from "../ops";
import { titleCase } from "../../lib/format";
import type { RunnerLegDispatchPolicy, RunnerMarketDispatchPolicy } from "./types";
import "./logistics.css";

const legOrder = { "first-mile": 0, "second-mile": 1, "last-mile": 2 };

export interface RunnerDispatchPolicyControlProps {
  markets: readonly RunnerMarketDispatchPolicy[];
  loading?: boolean;
  disabled?: boolean;
  onChange?: (policy: RunnerLegDispatchPolicy) => void;
}

export default function RunnerDispatchPolicyControl({ markets, loading = false, disabled = false, onChange }: RunnerDispatchPolicyControlProps) {
  if (loading) return <section className="record-panel logistics-panel"><LoadingState label="Loading Runner assignment policies…" /></section>;
  return <section className="record-panel logistics-panel logistics-runner-policy">
    <div className="panel-heading"><div><h2>Runner assignment policy</h2><span>Per Market and route leg</span></div><UsersRound size={19} /></div>
    <div className="logistics-panel-note"><Clock3 size={17} /><p>The preferred channel receives the advantage window first. The open window follows it and allows either eligible channel. These are assignment-offer settings, not payment Dispatch controls.</p></div>
    {markets.length === 0 ? <EmptyState title="No Market Runner policies" /> : <div className="logistics-policy-markets">{markets.map((market) => <section key={market.marketId}>
      <header><div><h3>{market.marketName}</h3><span>{market.marketId}</span></div><StatusBadge status="policy" label={`${market.policies.length} leg policies`} /></header>
      <div className="logistics-policy-list">{[...market.policies].sort((left, right) => legOrder[left.legKind] - legOrder[right.legKind]).map((policy) => {
        const update = (change: Partial<RunnerLegDispatchPolicy>) => onChange?.({ ...policy, ...change, marketId: market.marketId });
        const unavailable = disabled || !onChange;
        return <article key={policy.legKind}>
          <div className="logistics-policy-leg"><span className={`logistics-leg-marker ${policy.legKind.replace("-mile", "")}`} aria-hidden="true" /><strong>{titleCase(policy.legKind)} leg</strong></div>
          <label><span>Preferred channel</span><select value={policy.preferredChannel} disabled={unavailable} onChange={(event) => {
            const preferredChannel = event.target.value;
            if (preferredChannel === "internal" || preferredChannel === "gig") update({ preferredChannel });
          }}><option value="internal">Internal Runner</option><option value="gig">Gig Runner</option></select></label>
          <label><span>Advantage window (minutes)</span><input type="number" min={1} step={1} value={policy.advantageWindowMs / 60_000} disabled={unavailable} onChange={(event) => update({ advantageWindowMs: Math.max(1, Number(event.target.value)) * 60_000 })} /><small>Preferred-channel exclusivity.</small></label>
          <label><span>Open window (minutes)</span><input type="number" min={1} step={1} value={policy.openWindowMs / 60_000} disabled={unavailable} onChange={(event) => update({ openWindowMs: Math.max(1, Number(event.target.value)) * 60_000 })} /><small>Duration after the advantage window.</small></label>
        </article>;
      })}</div>
    </section>)}</div>}
    {!onChange && !disabled && <p className="logistics-readonly-note">Read-only: no policy change handler is connected.</p>}
  </section>;
}
