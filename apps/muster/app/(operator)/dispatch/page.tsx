"use client";

import { useState, type FormEvent } from "react";
import { useOperator } from "../../../components/operator-context";
import { operatorPost } from "../../../src/lib/operator-api";
import { DispatchOfferSchema, RunsSchema, RunnerAssociationsSchema, type DispatchOffer } from "../../../src/lib/logistics";
import { PageHeader, StatePanel, Status, formatDate } from "../../../components/ui";
import { ScopeRequired, useLiveResource } from "../../../components/use-live-resource";

export default function DispatchPage() {
  const { scope, can } = useOperator();
  const associations = useLiveResource("runner-associations", scope, RunnerAssociationsSchema);
  const runs = useLiveResource("runs", scope, RunsSchema);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DispatchOffer | null>(null);
  const allowed = can("dispatch:manage");
  const eligibleTrips = (runs.data?.runs ?? []).filter((trip) => ["proposed", "dispatching"].includes(trip.status) && trip.kind !== "first-mile");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    setPending(true); setError(""); setResult(null);
    try {
      const response = await operatorPost("dispatch-offers", scope, {
        tripId: values.get("tripId"), runnerId: values.get("runnerId"),
      }, DispatchOfferSchema);
      setResult(response); form.reset(); runs.reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Dispatch offer failed.");
    } finally { setPending(false); }
  }

  return <>
    <PageHeader eyebrow="INTERNAL SUPPLY" title="Runner associations & dispatch" description="Create a Trip-specific Runner Offer. The edge validates eligibility; assignment occurs only if the Runner accepts." />
    {!scope ? <ScopeRequired /> : <>
      <div className="dispatch-grid">
        <section className="panel"><div className="panel-heading"><div><span className="eyebrow">RIDER ASSOCIATIONS</span><h2>Connected supply</h2></div><button className="text-button" onClick={associations.reload}>Refresh</button></div><StatePanel loading={associations.loading} error={associations.error} empty={!associations.loading && !associations.error && !associations.data?.associations.length}><div className="association-list">{associations.data?.associations.map((association) => <article key={association.id}><div><strong>{association.name}</strong><span className="mono">{association.id}</span></div><div><Status value={association.status} /><small>{association.runnerCount} runners</small></div></article>)}</div></StatePanel></section>
        <section className="panel dispatch-form"><span className="eyebrow">DISPATCH OFFER</span><h2>Offer a Trip to a Runner</h2><p>No assignment is created by this action. The returned offer has its own expiry and remains subject to Runner acceptance.</p><form className="stack-form" onSubmit={submit}><label>Trip ID<select name="tripId" required defaultValue=""><option value="" disabled>Select a proposed Trip</option>{eligibleTrips.map((trip) => <option key={trip.id} value={trip.id}>{trip.id} — {trip.kind}</option>)}</select></label>{!runs.loading && !runs.error && eligibleTrips.length === 0 && <p className="form-message">No proposed or dispatching second/last-mile Trips were returned.</p>}<label>Runner Participant ID<input name="runnerId" required className="mono" maxLength={200} /></label>{!allowed && <p className="form-message error">A dispatcher, manager, or owner Point Role is required.</p>}{error && <div className="form-result error" role="alert">{error}</div>}{result && <div className="form-result success" role="status"><strong>Runner Offer {result.status}</strong><p className="mono">{result.offerId}</p><p>Trip {result.tripId} · Runner {result.runnerId}</p><p>Expires {formatDate(result.expiresAt)}</p>{result.assignmentId && <p className="mono">Assignment {result.assignmentId}</p>}</div>}<button className="button" disabled={pending || !allowed || eligibleTrips.length === 0}>{pending ? "Creating offer…" : "Create dispatch offer"}</button></form></section>
      </div>
      <section className="panel table-panel"><div className="panel-heading"><div><span className="eyebrow">CURRENT TRIPS</span><h2>Offer context</h2></div><button className="text-button" onClick={runs.reload}>Refresh</button></div><StatePanel loading={runs.loading} error={runs.error} empty={!runs.loading && !runs.error && !runs.data?.runs.length}><div className="table-scroll"><table><thead><tr><th>Trip</th><th>Leg</th><th>Runner</th><th>Assignment</th><th>Status</th></tr></thead><tbody>{runs.data?.runs.map((trip) => <tr key={trip.id}><td className="mono">{trip.id}</td><td>{trip.kind}</td><td className="mono">{trip.runnerId ?? "Unassigned"}</td><td className="mono">{trip.assignmentId ?? "—"}</td><td><Status value={trip.status} /></td></tr>)}</tbody></table></div></StatePanel></section>
    </>}
  </>;
}
