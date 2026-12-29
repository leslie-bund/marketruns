"use client";

import { useState, type FormEvent } from "react";
import { useOperator } from "../../../components/operator-context";
import { operatorPost } from "../../../src/lib/operator-api";
import {
  ExecutionPlanCreateInputSchema,
  ExecutionPlanListSchema,
} from "../../../src/lib/logistics";
import { PageHeader, StatePanel, Status, formatDate } from "../../../components/ui";
import { ScopeRequired, useLiveResource } from "../../../components/use-live-resource";
import { z } from "zod";

const Id = z.string();
const Version = z.number();
const MutationResultSchema = z.object({ executionPlanId: Id, version: Version }).passthrough();

export default function ExecutionPage() {
  const { scope, can } = useOperator();
  const plans = useLiveResource("execution-plans", scope, ExecutionPlanListSchema);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const allowed = can("dispatch:manage");

  async function mutate(operation: string, input: Record<string, unknown>, message: string) {
    if (!scope) return;
    setPending(true); setError(""); setResult("");
    try {
      const response = await operatorPost(operation, scope, input, MutationResultSchema);
      setResult(`${message}: ${response.executionPlanId ?? scope.pointId}`);
      plans.reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Execution Plan mutation failed.");
    } finally { setPending(false); }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope) return;
    const values = new FormData(event.currentTarget);
    try {
      const stops = ExecutionPlanCreateInputSchema.shape.stops.parse(JSON.parse(String(values.get("stops"))));
      await mutate("execution-plan-create", {
        originPointId: scope.pointId,
        palletIds: String(values.get("palletIds")).split(",").map((id) => id.trim()).filter(Boolean),
        stops,
        runnerId: values.get("runnerId"),
        reason: values.get("reason"),
        ...(Number(values.get("cancellationAmountKobo")) > 0 ? { cancellationAmountKobo: Number(values.get("cancellationAmountKobo")) } : {}),
      }, "Execution Plan drafted");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Enter a valid stop manifest.");
    }
  }

  async function homeReplan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    await mutate("home-consolidation-replan", {
      deliveryGroupId: values.get("deliveryGroupId"),
      nextPointId: values.get("nextPointId"),
    }, "Home Consolidation updated without a charge change");
  }

  return <>
    <PageHeader eyebrow="EXECUTION PLANNING" title="Coordinate pallets before assignment" description="Draft a versioned multi-stop manifest, collect exchange-point approval, then explicitly publish the fixed whole-trip Runner offer. Ready-Pallet and Market-close automation can be paused for manual handling." />
    {!scope ? <ScopeRequired /> : <>
      <section className="panel dispatch-form"><span className="eyebrow">MANUAL EXCHANGE PLAN</span><h2>Draft an Execution Plan</h2>
        <form className="stack-form" onSubmit={create}>
          <label>Pallet IDs<input name="palletIds" required placeholder="load:a, load:b" /></label>
          <label>Preferred Second-Mile Runner<input name="runnerId" required className="mono" /></label>
          <label>Ordered stop manifests<textarea name="stops" required rows={7} placeholder='[{"pointId":"sort:b","kind":"sortation","loadPalletIds":["load:d"],"unloadPalletIds":["load:c"]},{"pointId":"consol:d","kind":"consolidation","loadPalletIds":[],"unloadPalletIds":["load:d"]}]' /></label>
          <label>Reason<input name="reason" required maxLength={2000} placeholder="Same-day delivery coordination" /></label>
          <label>Optional cancellation amount (kobo)<input name="cancellationAmountKobo" type="number" min="0" step="1" defaultValue="0" /></label>
          {!allowed && <p className="form-message error">A dispatcher, manager, or owner Point Role is required.</p>}
          <button className="button" disabled={pending || !allowed}>{pending ? "Working…" : "Draft with OSRM and fixed payable"}</button>
        </form>
      </section>
      <section className="panel dispatch-form"><span className="eyebrow">HOME DELIVERY</span><h2>Change Consolidation before Last Mile</h2>
        <form className="stack-form" onSubmit={homeReplan}>
          <label>Delivery Group ID<input name="deliveryGroupId" required className="mono" /></label>
          <label>New Consolidation Point ID<input name="nextPointId" required className="mono" /></label>
          <p>Every Cart must be received at the current Point. OSRM must confirm an arrival no later than the original quote. The buyer charge stays fixed.</p>
          <button className="button" disabled={pending || !allowed}>Validate and change Consolidation</button>
        </form>
      </section>
      <section className="panel"><div className="panel-heading"><div><span className="eyebrow">AUTOMATION</span><h2>Ready Pallets and Market close</h2></div></div><div className="route-preview-actions"><button className="secondary-button" disabled={pending || !allowed} onClick={() => void mutate("execution-automation", { paused: true }, "Automation paused")}>Pause automatic offers</button><button className="secondary-button" disabled={pending || !allowed} onClick={() => void mutate("execution-automation", { paused: false }, "Automation resumed")}>Resume automatic offers</button></div></section>
      {error && <div className="form-result error" role="alert">{error}</div>}
      {result && <div className="form-result success" role="status">{result}</div>}
      <StatePanel loading={plans.loading} error={plans.error} empty={!plans.loading && !plans.error && !plans.data?.items.length}>
        <div className="inventory-grid">{plans.data?.items.map((plan) => <article className="panel" key={`${plan.id}:${plan.version}`}>
          <div className="panel-heading"><div><span className="eyebrow">VERSION {plan.version}</span><h2 className="mono">{plan.id}</h2></div><Status value={plan.status} /></div>
          <p>{plan.reason}</p><p className="mono">{plan.tripId ?? plan.deliveryGroupId ?? "No published Trip"}</p>
          {plan.plan ? <>
            <p><strong>Fixed Runner payable:</strong> ₦{((plan.runnerPayableKobo ?? 0) / 100).toFixed(2)} · <span className="mono">{plan.runnerId}</span></p>
            <p><strong>Pallets:</strong> {plan.plan.palletIds.join(", ")}</p>
            <ol>{plan.plan.stops.map((stop) => <li key={`${stop.pointId}:${stop.kind}`}><strong>{stop.pointId}</strong> · {stop.kind}<small>Load {stop.loadPalletIds.join(", ") || "—"} · Unload {stop.unloadPalletIds.join(", ") || "—"} · Through {stop.throughPalletIds.join(", ") || "—"}</small></li>)}</ol>
          </> : <p>Home-delivery Delivery Group <span className="mono">{plan.deliveryGroupId}</span> changed Consolidation with no charge change.</p>}
          {!plan.deliveryGroupId && <div className="route-preview-actions">
            {plan.status === "draft" && <button className="secondary-button" disabled={pending || !allowed} onClick={() => void mutate("execution-plan-approve", { planId: plan.id, version: plan.version }, "Exchange approved")}>Approve exchange</button>}
            {["draft", "approved"].includes(plan.status) && <button className="button" disabled={pending || !allowed} onClick={() => void mutate("execution-plan-publish", { planId: plan.id, version: plan.version }, "Runner offer published")}>Publish offer</button>}
            {!["completed", "cancelled"].includes(plan.status) && <button className="text-button" disabled={pending || !allowed} onClick={() => void mutate("execution-plan-cancel", { planId: plan.id, version: plan.version }, "Execution Plan cancelled")}>Withdraw / cancel</button>}
          </div>}
          <small>Created {formatDate(plan.createdAt)}</small>
        </article>)}</div>
      </StatePanel>
    </>}
  </>;
}
