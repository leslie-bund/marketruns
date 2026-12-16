"use client";

import Link from "next/link";
import { useOperator } from "../../../components/operator-context";
import { RouteMap } from "../../../components/route-map";
import { Metric, PageHeader, StatePanel, Status, formatDate } from "../../../components/ui";
import { ScopeRequired, useLiveResource } from "../../../components/use-live-resource";
import { OperatorDashboardSchema, RunsSchema } from "../../../src/lib/logistics";

export default function DashboardPage() {
  const { scope, session } = useOperator();
  const dashboard = useLiveResource("dashboard", scope, OperatorDashboardSchema);
  const routes = useLiveResource("runs", scope, RunsSchema);
  const data = dashboard.data;
  const reload = () => { dashboard.reload(); routes.reload(); };
  return <>
    <PageHeader eyebrow="CONTROL TOWER" title="Good operations start with clarity." description={`Live sortation and consolidation for ${session?.organization?.name ?? "your operator business"}.`} action={<button className="button secondary" onClick={reload}>Refresh live view</button>} />
    {!scope ? <ScopeRequired /> : <>
      <section className="metric-grid">
        <Metric label="Incoming carts" value={data?.incomingCarts} detail="Awaiting Muster Point Receipt" />
        <Metric label="In storage" value={data?.storedCarts} detail="Received into inventory" />
        <Metric label="Buyer collection" value={data?.awaitingCollection} detail="Ready for a separate collection handoff" />
        <Metric label="Active route plans" value={data?.activeRuns} detail="Plans not completed or cancelled" />
      </section>
      <StatePanel loading={dashboard.loading || routes.loading} error={dashboard.error || routes.error}>
        <div className="dashboard-grid">
          <section className="panel map-panel"><div className="panel-heading"><div><span className="eyebrow">PLANNED NETWORK</span><h2>{data?.pointId ?? "Muster Point routes"}</h2></div><Link href="/runs">Open Trip monitor</Link></div><RouteMap trips={routes.data?.runs ?? []} /></section>
          <section className="panel exceptions-panel"><div className="panel-heading"><div><span className="eyebrow">ATTENTION</span><h2>Operational exceptions</h2></div></div>{data?.exceptions.length ? <div className="exception-list">{data.exceptions.map((item) => <article key={item.id}><div><Status value={item.status} /><time>{formatDate(item.createdAt)}</time></div><strong>{item.kind.replace(/_/g, " ")}</strong><p>{item.message}</p></article>)}</div> : <div className="quiet-state"><span className="quiet-check">Clear</span><strong>No exceptions returned</strong><p>The current edge response contains no operational exceptions.</p></div>}</section>
        </div>
        <section className="quick-actions panel"><div><span className="eyebrow">NEXT ACTION</span><h2>Keep custody moving.</h2></div><div><Link className="button" href="/custody">Confirm a handoff</Link><Link className="button secondary" href="/incoming-carts">Review incoming carts</Link></div></section>
      </StatePanel>
    </>}
  </>;
}
