import { useState } from "react";
import { ArrowRight, CircleX, MapPin, RadioTower, Scale } from "lucide-react";
import { Link } from "react-router";
import { useResource } from "../hooks/use-resource";
import { addQuery, dateTime, money, relativeTime } from "../lib/format";
import type { FinalOrderDispute, FinalOrderSettlement, ListEnvelope, OpsMarket, TelemetryItem } from "../lib/types";
import { EmptyState, ErrorState, LoadingState, PageHeader, RefreshButton, SelectField, StatusBadge } from "../components/ops";

export default function Overview() {
  const markets = useResource<{ markets: OpsMarket[] }>("/ops/api/markets");
  const [selectedMarket, setMarket] = useState("");
  const market = selectedMarket || markets.data?.markets[0]?.id || "";
  const disputes = useResource<ListEnvelope<FinalOrderDispute>>(addQuery("/ops/api/logistics/final-order-disputes", { status: "open", limit: 5 }));
  const settlements = useResource<ListEnvelope<FinalOrderSettlement>>(addQuery("/ops/api/logistics/final-order-settlements", { marketId: market || undefined, limit: 5 }));
  const telemetry = useResource<{ items: TelemetryItem[] }>(addQuery("/ops/api/telemetry", { market: market || undefined }));

  const refresh = () => {
    markets.refresh();
    disputes.refresh();
    settlements.refresh();
    telemetry.refresh();
  };
  const busy = markets.loading || disputes.loading || settlements.loading || telemetry.loading;
  const liveObjects = telemetry.data?.items.filter((item) => item.live).length ?? 0;
  const activeMarkets = markets.data?.markets.filter((item) => item.active).length ?? 0;

  return <div className="page-stack">
    <PageHeader title="Overview" actions={<RefreshButton loading={busy} onClick={refresh} />} />
    <section className="metric-grid three" aria-label="Operational summary">
      <Link to="/disputes" className="metric-card attention"><div><span>Open final-order disputes</span><Scale size={18} /></div><strong>{disputes.data?.total ?? "—"}</strong></Link>
      <Link to="/markets" className="metric-card"><div><span>Active Markets</span><MapPin size={18} /></div><strong>{markets.data ? `${activeMarkets}/${markets.data.markets.length}` : "—"}</strong></Link>
      <Link to="/telemetry" className="metric-card"><div><span>Live objects · 45s</span><RadioTower size={18} /></div><strong>{telemetry.data ? liveObjects : "—"}</strong></Link>
    </section>
    <section className="content-section"><div className="section-heading inline"><div><h2>Market filter</h2></div><SelectField label="Market" value={market} onChange={setMarket}>{(markets.data?.markets ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</SelectField></div>
      {markets.error && <ErrorState title="Could not load the Market registry" error={markets.error} onRetry={markets.refresh} />}
      {!markets.error && !market && !markets.loading && <EmptyState title="No Market selected" />}
    </section>
    <div className="overview-columns">
      <section className="content-section"><div className="section-heading inline"><div><h2>Open disputes</h2></div><Link className="text-link" to="/disputes">View all<ArrowRight size={14} /></Link></div>
        {disputes.loading && <LoadingState />}{disputes.error && <ErrorState error={disputes.error} onRetry={disputes.refresh} />}{disputes.data && disputes.data.items.length === 0 && <EmptyState title="No open disputes" />}
        <div className="compact-record-list">{disputes.data?.items.map((dispute) => <Link to="/disputes" key={dispute.id} className="compact-record"><div><StatusBadge status={dispute.status} /><strong>{dispute.marketId}</strong><span>{relativeTime(dispute.openedAt)}</span></div><p>{dispute.reason}</p><footer><span>{dispute.evidenceRefs.length} evidence items</span><span>{dispute.settlementId ? "Settlement preserved" : "Settlement pending"}</span></footer></Link>)}</div>
      </section>
      <section className="content-section"><div className="section-heading inline"><div><h2>Recent final-order Settlements</h2></div><Link className="text-link" to="/settlements">View all<ArrowRight size={14} /></Link></div>
        {settlements.loading && <LoadingState />}{settlements.error && <ErrorState error={settlements.error} onRetry={settlements.refresh} />}{settlements.data && settlements.data.items.length === 0 && <EmptyState title="No Settlements yet" />}
        <div className="compact-record-list">{settlements.data?.items.map((settlement) => <Link to="/settlements" key={settlement.id} className="compact-record"><div><StatusBadge status={settlement.disputeId ? "reviewed" : "completed"} /><strong>{settlement.marketId}</strong><span title={dateTime(settlement.createdAt)}>{relativeTime(settlement.createdAt)}</span></div><div className="settlement-mini-grid"><span>Goods<strong>{money(settlement.goodsKobo)}</strong></span><span>Platform<strong>{money(settlement.outcome.platformKobo)}</strong></span><span>Refunded<strong>{money(settlement.outcome.buyerRefundKobo)}</strong></span></div></Link>)}</div>
      </section>
    </div>
    {telemetry.error && <div className="subtle-error"><CircleX size={15} />Live object count unavailable: {telemetry.error}</div>}
  </div>;
}
