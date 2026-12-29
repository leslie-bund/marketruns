import { useState, type FormEvent } from "react";
import { ArrowRight, FileCheck2, Scale } from "lucide-react";
import { ActionNotice, CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, EvidenceList, LoadingState, PageHeader, Pager, RefreshButton, SearchField, SelectField, StatusBadge } from "../components/ops";
import { addQuery, dateTime, includesQuery, relativeTime } from "../lib/format";
import { useOpsUser } from "../lib/ops-context";
import { usePagedResource } from "../hooks/use-resource";
import { resolveFinalOrderDispute } from "../lib/ops-api";
import type { FinalOrderDispute } from "../lib/types";

export default function DisputesPage() {
  const user = useOpsUser();
  const [status, setStatus] = useState("open");
  const [query, setQuery] = useState("");
  const [selectedIdState, setSelectedId] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"completed" | "aborted" | "disputed" | "expired">("completed");
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState("");
  const resource = usePagedResource<FinalOrderDispute>(addQuery("/ops/api/logistics/final-order-disputes", { status: status || undefined }), 40);
  const items = (resource.data?.items ?? []).filter((item) => includesQuery([item.id, item.cartId, item.deliveryGroupId, item.marketId, item.openedBy, item.reason], query));
  const selectedId = items.some((item) => item.id === selectedIdState) ? selectedIdState : items[0]?.id ?? "";
  const selected = items.find((item) => item.id === selectedId) ?? null;

  const resolve = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected) return;
    setBusy(true);
    setError("");
    try {
      await resolveFinalOrderDispute(selected.cartId, {
        resolution: { mode },
        reason,
        evidenceRefs: evidence.split("\n").map((value) => value.trim()).filter(Boolean),
      });
      setNotice(`Dispute ${selected.id} resolved without changing an existing Settlement.`);
      setReason("");
      setEvidence("");
      resource.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return <div className="page-stack">
    <PageHeader title="Final-order disputes" actions={<RefreshButton loading={resource.loading} onClick={resource.refresh} />} />
    <section className="filter-bar"><SearchField value={query} onChange={setQuery} placeholder="Dispute, Cart, Delivery Group, Market, or reason" /><SelectField label="Status" value={status} onChange={setStatus}><option value="open">Open</option><option value="resolved">Resolved</option><option value="">All disputes</option></SelectField></section>
    <ActionNotice message={notice} />
    <div className="master-detail-layout">
      <section className="record-panel master-panel"><div className="panel-heading"><div><h2>Intervention queue</h2><span>{resource.data?.total ?? 0} records</span></div></div>
        {resource.loading && <LoadingState label="Loading final-order disputes…" />}{resource.error && <ErrorState error={resource.error} onRetry={resource.refresh} />}
        {!resource.loading && !resource.error && items.length === 0 && <EmptyState title="No disputes found" icon={<Scale size={24} />} />}
        <div className="dispute-list">{items.map((item) => <button type="button" key={item.id} className={`dispute-row${selectedId === item.id ? " selected" : ""}`} onClick={() => setSelectedId(item.id)}><div className="dispute-row-top"><StatusBadge status={item.status} /><span>{item.marketId}</span><time title={dateTime(item.openedAt)}>{relativeTime(item.openedAt)}</time><ArrowRight size={15} /></div><strong>{item.cartId}</strong><p>{item.reason}</p><footer><span>{item.evidenceRefs.length} evidence items</span>{item.settlementId && <span>Settlement preserved</span>}</footer></button>)}</div>
        <Pager data={resource.data} page={resource.page} setPage={resource.setPage} pageSize={resource.pageSize} />
      </section>
      <aside className="record-panel detail-panel"><div className="panel-heading"><div><h2>Dispute inspector</h2></div>{selected && <StatusBadge status={selected.status} />}</div>
        {!selected && <EmptyState title="Select a dispute" />}
        {selected && <div className="detail-stack"><div className="detail-title-row"><span className="subtle-label">Dispute</span><CopyValue value={selected.id} /></div><DetailGrid><DetailRow label="Cart"><CopyValue value={selected.cartId} /></DetailRow><DetailRow label="Delivery Group"><CopyValue value={selected.deliveryGroupId} /></DetailRow><DetailRow label="Market">{selected.marketId}</DetailRow><DetailRow label="Opened by"><CopyValue value={selected.openedBy} /></DetailRow><DetailRow label="Opened">{dateTime(selected.openedAt)}</DetailRow><DetailRow label="Settlement">{selected.settlementId ?? "Not yet released"}</DetailRow></DetailGrid>
          <section className="detail-section"><h3>Participant claim</h3><blockquote className="dispute-quote">{selected.reason}</blockquote><EvidenceList refs={selected.evidenceRefs} /></section>
          {selected.status === "resolved" ? <div className="resolution-banner"><FileCheck2 size={18} /><div><strong>{selected.resolution?.mode ?? "Resolved"}</strong><p>{selected.resolution?.reason}</p></div></div> : user.role === "admin" ? <form className="form-stack" onSubmit={(event) => void resolve(event)}><SelectField label="Resolution mode" value={mode} onChange={(value) => setMode(value as typeof mode)}><option value="completed">Completed</option><option value="aborted">Aborted</option><option value="disputed">Disputed</option><option value="expired">Expired</option></SelectField><label>Resolution reason<textarea required rows={3} value={reason} onChange={(event) => setReason(event.target.value)} /></label><label>Resolution evidence references<textarea required rows={3} value={evidence} onChange={(event) => setEvidence(event.target.value)} placeholder="One reference per line" /></label>{error && <p className="form-error" role="alert">{error}</p>}<button className="primary-button" disabled={busy}>{busy ? "Resolving…" : "Resolve dispute"}</button></form> : <p className="muted-copy">An administrator must resolve this dispute.</p>}
        </div>}
      </aside>
    </div>
  </div>;
}
