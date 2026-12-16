"use client";

import { useState, type FormEvent } from "react";
import { useOperator } from "../../../components/operator-context";
import { operatorPost } from "../../../src/lib/operator-api";
import { InventoryMovementSchema, InventorySchema } from "../../../src/lib/logistics";
import { Metric, PageHeader, StatePanel, Status, formatDate } from "../../../components/ui";
import { ScopeRequired, useLiveResource } from "../../../components/use-live-resource";

export default function InventoryPage() {
  const { scope, can } = useOperator();
  const { data, loading, error, reload } = useLiveResource("inventory", scope, InventorySchema);
  const [pending, setPending] = useState(false);
  const [mutationError, setMutationError] = useState("");
  const [message, setMessage] = useState("");
  const allowed = can("inventory:manage");

  async function move(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    setPending(true); setMutationError(""); setMessage("");
    try {
      const movement = await operatorPost("inventory-movements", scope, {
        cartId: values.get("cartId"), fromLocation: values.get("fromLocation"), toLocation: values.get("toLocation"),
        ...(values.get("note") ? { note: values.get("note") } : {}),
      }, InventoryMovementSchema);
      setMessage(`Storage movement ${movement.id} accepted by the edge.`); form.reset(); reload();
    } catch (cause) { setMutationError(cause instanceof Error ? cause.message : "Storage movement failed."); }
    finally { setPending(false); }
  }

  return <>
    <PageHeader eyebrow="SORTATION & STORAGE" title="Every cart has a place." description="Keep received inventory visible and storage movements explicit. Measurements never rewrite cart charges." action={<button className="button secondary" onClick={reload}>Refresh inventory</button>} />
    {!scope ? <ScopeRequired /> : <>
      <section className="metric-grid three"><Metric label="Storage locations" value={data?.locations.length} detail="Locations returned by edge" /><Metric label="Occupied capacity" value={data?.capacity.occupied} detail={data?.capacity.unit ?? "Edge-reported units"} /><Metric label="Total capacity" value={data?.capacity.total} detail={data?.capacity.unit ?? "Edge-reported units"} /></section>
      <div className="inventory-grid"><section className="panel"><span className="eyebrow">STORAGE MAP</span><h2>Locations</h2><StatePanel loading={loading} error={error} empty={!loading && !error && !data?.locations.length}><div className="location-grid">{data?.locations.map((location) => <article key={location.id}><div><strong>{location.name}</strong><span className="mono">{location.id}</span></div><small>{location.occupied} stored carts</small></article>)}</div></StatePanel></section>
        <section className="panel"><span className="eyebrow">STORAGE MOVEMENT</span><h2>Move a received cart</h2><form className="stack-form" onSubmit={move}><label>Cart ID<input name="cartId" required className="mono" /></label><div className="field-row"><label>From location<input name="fromLocation" required /></label><label>To location<input name="toLocation" required /></label></div><label>Reason or note<textarea name="note" rows={3} maxLength={1000} /></label>{!allowed && <p className="form-message error">A receiver, manager, or owner Point Role is required.</p>}{mutationError && <div className="form-result error" role="alert">{mutationError}</div>}{message && <div className="form-result success" role="status">{message}</div>}<button className="button" disabled={pending || !allowed}>{pending ? "Sending movement…" : "Record storage movement"}</button></form></section></div>
      <section className="panel table-panel"><div className="panel-heading"><div><span className="eyebrow">ON HAND</span><h2>Stored carts</h2></div></div><StatePanel loading={loading} error={error} empty={!loading && !error && !data?.items.length}><div className="table-scroll"><table><thead><tr><th>Cart</th><th>Location</th><th>Packages</th><th>Measured weight</th><th>Received</th><th>Last moved</th><th>Status</th></tr></thead><tbody>{data?.items.map((item) => <tr key={item.cartId}><td className="mono">{item.cartId}</td><td>{item.storageLocation ?? "Unassigned"}</td><td>{item.packageCount}</td><td>{item.measuredWeightKg === undefined ? "—" : `${item.measuredWeightKg} kg`}</td><td>{formatDate(item.receivedAt)}</td><td>{formatDate(item.movedAt)}</td><td><Status value={item.status} /></td></tr>)}</tbody></table></div></StatePanel></section>
    </>}
  </>;
}
