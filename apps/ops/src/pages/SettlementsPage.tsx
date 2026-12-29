import { useState } from "react";
import { ArrowRight, RefreshCcw, Scale } from "lucide-react";
import ConfirmDialog from "../components/ConfirmDialog";
import { ActionNotice, CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, LoadingState, PageHeader, Pager, RefreshButton, SearchField, SelectField, StatusBadge } from "../components/ops";
import { useOpsUser } from "../lib/ops-context";
import { addQuery, dateTime, includesQuery, money, relativeTime } from "../lib/format";
import { redriveSettlement } from "../lib/ops-api";
import { usePagedResource, useResource } from "../hooks/use-resource";
import type { FinalOrderSettlement, OpsMarket } from "../lib/types";

export default function SettlementsPage() {
  const user = useOpsUser();
  const [market, setMarket] = useState("");
  const [query, setQuery] = useState("");
  const [selectedIdState, setSelectedId] = useState("");
  const [redrive, setRedrive] = useState(false);
  const [notice, setNotice] = useState("");
  const markets = useResource<{ markets: OpsMarket[] }>("/ops/api/markets");
  const resource = usePagedResource<FinalOrderSettlement>(addQuery("/ops/api/logistics/final-order-settlements", { marketId: market || undefined }), 40);
  const items = (resource.data?.items ?? []).filter((item) => includesQuery([item.id, item.cartId, item.deliveryGroupId, item.marketId], query));
  const selectedId = items.some((item) => item.id === selectedIdState) ? selectedIdState : items[0]?.id ?? "";
  const selected = items.find((item) => item.id === selectedId) ?? null;
  const totals = items.reduce((sum, item) => ({
    goods: sum.goods + item.goodsKobo,
    runner: sum.runner + item.outcome.runnerKobo,
    platform: sum.platform + item.outcome.platformKobo,
    refunds: sum.refunds + item.outcome.buyerRefundKobo,
  }), { goods: 0, runner: 0, platform: 0, refunds: 0 });

  return <div className="page-stack">
    <PageHeader title="Final-order Settlements" actions={<RefreshButton loading={resource.loading} onClick={resource.refresh} />} />
    <section className="metric-grid four compact-metrics"><div className="metric-card"><span>Goods on this page</span><strong>{money(totals.goods)}</strong></div><div className="metric-card"><span>Runner allocation</span><strong>{money(totals.runner)}</strong></div><div className="metric-card"><span>Platform allocation</span><strong>{money(totals.platform)}</strong></div><div className="metric-card"><span>Buyer refunds</span><strong>{money(totals.refunds)}</strong></div></section>
    <section className="filter-bar"><SearchField value={query} onChange={setQuery} placeholder="Settlement, Cart, Delivery Group, or Market" /><SelectField label="Market" value={market} onChange={setMarket}><option value="">All markets</option>{markets.data?.markets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</SelectField></section>
    <ActionNotice message={notice} />
    <div className="master-detail-layout">
      <section className="record-panel master-panel"><div className="panel-heading"><div><h2>Canonical decisions</h2><span>{resource.data?.total ?? 0} Settlement records</span></div></div>
        {resource.loading && <LoadingState label="Loading final-order Settlements…" />}{resource.error && <ErrorState error={resource.error} onRetry={resource.refresh} />}
        {!resource.loading && !resource.error && items.length === 0 && <EmptyState title="No Settlements found" icon={<Scale size={24} />} />}
        {items.length > 0 && <div className="table-scroll"><table className="data-table"><thead><tr><th>Settlement</th><th>Market</th><th>Goods</th><th>Refunded</th><th>Released</th><th /></tr></thead><tbody>{items.map((item) => <tr key={item.id} className={selectedId === item.id ? "selected" : ""}><td><button className="record-link" type="button" onClick={() => setSelectedId(item.id)}>{item.id}</button><span className="cell-subtitle">Cart · {item.cartId}</span></td><td>{item.marketId}</td><td className="money-cell">{money(item.goodsKobo)}</td><td className="money-cell">{money(item.outcome.buyerRefundKobo)}</td><td title={dateTime(item.createdAt)}>{relativeTime(item.createdAt)}</td><td><button className="icon-button" type="button" aria-label={`Inspect ${item.id}`} onClick={() => setSelectedId(item.id)}><ArrowRight size={16} /></button></td></tr>)}</tbody></table></div>}
        <Pager data={resource.data} page={resource.page} setPage={resource.setPage} pageSize={resource.pageSize} />
      </section>
      <aside className="record-panel detail-panel"><div className="panel-heading"><div><h2>Settlement inspector</h2></div>{selected && <StatusBadge status={selected.disputeId ? "reviewed" : "completed"} />}</div>
        {!selected && <EmptyState title="Select a Settlement" />}
        {selected && <div className="detail-stack"><div className="detail-title-row"><span className="subtle-label">Settlement record</span><CopyValue value={selected.id} /></div><DetailGrid><DetailRow label="Cart"><CopyValue value={selected.cartId} /></DetailRow><DetailRow label="Delivery Group"><CopyValue value={selected.deliveryGroupId} /></DetailRow><DetailRow label="Market">{selected.marketId}</DetailRow><DetailRow label="Created">{dateTime(selected.createdAt)}</DetailRow><DetailRow label="Dispute">{selected.disputeId ?? "None"}</DetailRow></DetailGrid>
          <section className="detail-section"><h3>Money allocation</h3><div className="money-breakdown"><div><span>Goods total</span><strong>{money(selected.goodsKobo)}</strong></div><div><span>Delivery</span><strong>{money(selected.deliveryKobo)}</strong></div><div><span>Platform</span><strong>{money(selected.outcome.platformKobo)}</strong></div><div><span>Buyer refund</span><strong>{money(selected.outcome.buyerRefundKobo)}</strong></div><div className={selected.outcome.platformLossKobo > 0 ? "loss" : ""}><span>Platform loss</span><strong>{money(selected.outcome.platformLossKobo)}</strong></div></div></section>
          <section className="detail-section"><h3>Seller proceeds</h3>{selected.outcome.sellers.map((seller) => <DetailRow key={seller.sellerId} label={seller.sellerId}>{money(seller.amountKobo)}</DetailRow>)}</section>
          {user.role === "admin" && <button className="secondary-button full-width" type="button" onClick={() => { setNotice(""); setRedrive(true); }}><RefreshCcw size={15} />Re-drive payment execution</button>}
        </div>}
      </aside>
    </div>
    {redrive && selected && <ConfirmDialog title="Re-drive payment execution?" description={`Re-drive the stored payment decision for Settlement ${selected.id}. Amounts and provider legs remain unchanged.`} confirmLabel="Re-drive payments" onClose={() => setRedrive(false)} onConfirm={async () => { await redriveSettlement(selected.id); setRedrive(false); setNotice(`Payment execution was re-driven for ${selected.id}.`); resource.refresh(); }} />}
  </div>;
}
