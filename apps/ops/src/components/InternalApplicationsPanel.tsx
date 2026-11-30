import { useState } from "react";
import { CheckCircle2, XCircle } from "lucide-react";
import ConfirmDialog from "./ConfirmDialog";
import { ActionNotice, CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, EvidenceList, LoadingState, RefreshButton, SearchField, SelectField, StatusBadge } from "./ops";
import { addQuery, dateTime, includesQuery, titleCase } from "../lib/format";
import { reviewInternalRunnerApplication } from "../lib/ops-api";
import { useResource } from "../hooks/use-resource";
import type { InternalRunnerApplication, OpsMarket } from "../lib/types";

export default function InternalApplicationsPanel({ markets, canManage }: { markets: OpsMarket[]; canManage: boolean }) {
  const [marketId, setMarketId] = useState("");
  const [status, setStatus] = useState("pending");
  const [query, setQuery] = useState("");
  const [selectedState, setSelectedState] = useState("");
  const [reviewing, setReviewing] = useState<"approved" | "rejected" | null>(null);
  const [notice, setNotice] = useState("");
  const resource = useResource<{ items: InternalRunnerApplication[] }>(addQuery("/ops/api/internal-runner-applications", { marketId: marketId || undefined, status: status || undefined }));
  const items = (resource.data?.items ?? []).filter((application) => includesQuery([
    application.id, application.participantId, application.riderAssociationId, application.marketId,
  ], query));
  const selectedId = items.some((application) => application.id === selectedState) ? selectedState : items[0]?.id ?? "";
  const selected = items.find((application) => application.id === selectedId) ?? null;

  return <section className="record-panel governance-panel">
    <div className="panel-heading"><div><h2>Internal Runner Applications</h2><span>{resource.data?.items.length ?? 0} applications</span></div><RefreshButton loading={resource.loading} onClick={resource.refresh} /></div>
    <ActionNotice message={notice} />
    <section className="filter-bar"><SearchField value={query} onChange={setQuery} placeholder="Application, participant, association, or Market" /><SelectField label="Market" value={marketId} onChange={setMarketId}><option value="">All Markets</option>{markets.map((market) => <option key={market.id} value={market.id}>{market.name}</option>)}</SelectField><SelectField label="Status" value={status} onChange={setStatus}><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="">All statuses</option></SelectField></section>
    {resource.loading && <LoadingState label="Loading Internal Runner Applications…" />}
    {resource.error && <ErrorState title="Internal Runner Applications unavailable" error={resource.error} onRetry={resource.refresh} />}
    {!resource.loading && !resource.error && <div className="master-detail-layout association-layout">
      <div className="governance-list">{items.length === 0 ? <EmptyState title="No Internal Runner Applications found" /> : items.map((application) => <button type="button" key={application.id} className={selectedId === application.id ? "selected" : ""} onClick={() => setSelectedState(application.id)}><div><strong>{application.participantId}</strong><span>{application.marketId}</span></div><StatusBadge status={application.status} /></button>)}</div>
      <div className="governance-detail">{!selected ? <EmptyState title="Select an Internal Runner Application" /> : <div className="detail-stack"><div className="detail-title-row"><div><span className="subtle-label">{selected.marketId}</span><CopyValue value={selected.id} display={selected.id} /></div><StatusBadge status={selected.status} /></div><DetailGrid><DetailRow label="Participant"><CopyValue value={selected.participantId} display={selected.participantId} /></DetailRow><DetailRow label="Rider Association"><CopyValue value={selected.riderAssociationId} display={selected.riderAssociationId} /></DetailRow><DetailRow label="Submitted">{dateTime(selected.submittedAt)}</DetailRow><DetailRow label="Reviewed by">{selected.reviewedBy ?? "—"}</DetailRow><DetailRow label="Reviewed">{dateTime(selected.reviewedAt)}</DetailRow></DetailGrid><section className="detail-section"><h3>Application evidence</h3><EvidenceList refs={selected.evidenceRefs} /></section>{selected.reviewNote && <p className="record-memo">{selected.reviewNote}</p>}{canManage && selected.status === "pending" && <div className="decision-buttons"><button className="primary-button" type="button" onClick={() => setReviewing("approved")}><CheckCircle2 size={15} />Approve</button><button className="danger-button" type="button" onClick={() => setReviewing("rejected")}><XCircle size={15} />Reject</button></div>}</div>}</div>
    </div>}
    {reviewing && selected && <ApplicationReviewDialog application={selected} status={reviewing} onClose={() => setReviewing(null)} onSaved={() => { setReviewing(null); setNotice(`${selected.id} was ${reviewing}.`); resource.refresh(); }} />}
  </section>;
}

function ApplicationReviewDialog({ application, status, onClose, onSaved }: { application: InternalRunnerApplication; status: "approved" | "rejected"; onClose: () => void; onSaved: () => void }) {
  const [reviewNote, setReviewNote] = useState("");
  return <ConfirmDialog title={`${titleCase(status)} Internal Runner Application?`} description="Application review is write-once. Runner capability admission remains a separate decision." destructive={status === "rejected"} confirmLabel={titleCase(status)} onClose={onClose} onConfirm={async () => {
    await reviewInternalRunnerApplication(application.id, { status, ...(reviewNote.trim() ? { reviewNote: reviewNote.trim() } : {}) });
    onSaved();
  }}><label className="dialog-field">Review note<textarea autoFocus rows={4} maxLength={2000} value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} /></label></ConfirmDialog>;
}
