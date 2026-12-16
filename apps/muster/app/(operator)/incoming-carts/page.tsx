"use client";

import { useMemo, useState } from "react";
import { useOperator } from "../../../components/operator-context";
import { operatorPost } from "../../../src/lib/operator-api";
import { DeliveryGroupLockSchema, IncomingCartsSchema, type DeliveryGroupLock } from "../../../src/lib/logistics";
import { PageHeader, StatePanel, Status } from "../../../components/ui";
import { ScopeRequired, useLiveResource } from "../../../components/use-live-resource";

export default function IncomingCartsPage() {
  const { scope, can } = useOperator();
  const { data, loading, error, reload } = useLiveResource("incoming-carts", scope, IncomingCartsSchema);
  const [query, setQuery] = useState("");
  const [pendingGroup, setPendingGroup] = useState("");
  const [mutationError, setMutationError] = useState("");
  const [lockResult, setLockResult] = useState<DeliveryGroupLock | null>(null);
  const allowed = can("point:manage");
  const carts = useMemo(() => (data?.items ?? []).filter((cart) =>
    `${cart.cartId} ${cart.deliveryGroupId} ${cart.marketId} ${cart.buyerId} ${cart.paymentStatus} ${cart.preparationStatus}`.toLowerCase().includes(query.toLowerCase()),
  ), [data, query]);

  async function lockGroup(deliveryGroupId: string) {
    if (!scope) return;
    setPendingGroup(deliveryGroupId); setMutationError(""); setLockResult(null);
    try {
      const result = await operatorPost("delivery-group-lock", scope, { deliveryGroupId }, DeliveryGroupLockSchema);
      setLockResult(result); reload();
    } catch (cause) {
      setMutationError(cause instanceof Error ? cause.message : "Delivery Group readiness lock failed.");
    } finally { setPendingGroup(""); }
  }

  return <>
    <PageHeader eyebrow="INBOUND FLOW" title="Incoming carts" description="Track paid Cart preparation and lock a Delivery Group only when every Cart is ready." action={<button className="button secondary" onClick={reload}>Refresh</button>} />
    {!scope ? <ScopeRequired /> : <section className="panel table-panel">
      <div className="table-tools"><label className="search-field"><span>Search incoming</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Cart, group, Market, Buyer, or status" /></label><span className="record-count">{carts.length} visible</span></div>
      {mutationError && <div className="form-result error" role="alert">{mutationError}</div>}
      {lockResult && <div className="form-result success" role="status"><strong>Delivery Group {lockResult.deliveryGroupId}: {lockResult.status}</strong><p>{lockResult.carts.length} carts returned by the edge.</p></div>}
      <StatePanel loading={loading} error={error} empty={!loading && !error && carts.length === 0}>
        <div className="table-scroll"><table><thead><tr><th>Cart</th><th>Delivery Group</th><th>Market</th><th>Buyer Participant</th><th>Bags / volume</th><th>Preparation</th><th>Payment</th><th>Readiness</th></tr></thead><tbody>{carts.map((cart) => <tr key={cart.cartId}><td><strong className="mono">{cart.cartId}</strong><small>{cart.mode}</small></td><td className="mono">{cart.deliveryGroupId}</td><td className="mono">{cart.marketId}</td><td className="mono">{cart.buyerId}</td><td>{cart.bagCount}<small>{cart.declaredBagVolumeCm3} cm³ declared</small></td><td><Status value={cart.preparationStatus} /></td><td><Status value={cart.paymentStatus} /></td><td>{allowed ? <button className="text-button" disabled={pendingGroup !== ""} onClick={() => void lockGroup(cart.deliveryGroupId)}>{pendingGroup === cart.deliveryGroupId ? "Locking…" : "Lock group"}</button> : "Owner or manager"}</td></tr>)}</tbody></table></div>
      </StatePanel>
    </section>}
  </>;
}
