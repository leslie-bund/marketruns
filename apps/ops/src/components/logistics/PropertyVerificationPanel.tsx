import { useEffect, useState, type FormEvent } from "react";
import { ClipboardCheck, FileCheck2, Home, ShieldCheck } from "lucide-react";
import { ActionNotice, CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, LoadingState, RefreshButton, StatusBadge } from "../ops";
import { dateTime, titleCase } from "../../lib/format";
import { lines, timestamp } from "../../lib/form";
import {
  confirmLogisticsPremisesInspection,
  getLogisticsVerificationDocuments,
  getLogisticsVerificationInspections,
  getLogisticsVerificationQueue,
  reviewLogisticsPremisesInspection,
  reviewLogisticsVerificationDocument,
  type DirectPremisesInspectionInput,
  type PremisesInspection,
  type PremisesInspectionReviewInput,
  type VerificationDocument,
  type VerificationDocumentReviewInput,
} from "../../lib/logistics-api";
import { missingLawfulControlRequirements, verificationDueLabel } from "./verification-utils";
import "./verification.css";

function useVerificationResource<T>(loader: () => Promise<T>) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ revision: number; data: T | null; error: string }>({ revision: -1, data: null, error: "" });
  useEffect(() => {
    let cancelled = false;
    void loader()
      .then((data) => { if (!cancelled) setState({ revision, data, error: "" }); })
      .catch((reason: unknown) => {
        if (!cancelled) setState({ revision, data: null, error: reason instanceof Error ? reason.message : "Could not load property verification records." });
      });
    return () => { cancelled = true; };
  }, [loader, revision]);
  const loading = state.revision !== revision;
  return {
    data: loading ? null : state.data,
    loading,
    error: loading ? "" : state.error,
    refresh: () => setRevision((value) => value + 1),
  };
}

function PrivateEvidenceRefs({ refs }: { refs: readonly string[] }) {
  if (refs.length === 0) return <span className="muted-copy">No private evidence references.</span>;
  return <ul className="verification-private-evidence">{refs.map((ref) => <li key={ref}><ShieldCheck size={13} /><code>{ref}</code></li>)}</ul>;
}

function assertReviewEvidence(reason: string, evidenceRef: string) {
  if (!reason.trim()) throw new Error("A review reason is required.");
  if (!evidenceRef.trim().startsWith("r2://archive/")) throw new Error("A private r2://archive/ review evidence reference is required.");
}

function DocumentReviewForm({ document, onSaved }: { document: VerificationDocument; onSaved: (message: string) => void }) {
  const [decision, setDecision] = useState<VerificationDocumentReviewInput["decision"]>("verified");
  const [reason, setReason] = useState("");
  const [evidenceRef, setEvidenceRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      assertReviewEvidence(reason, evidenceRef);
      const reviewed = await reviewLogisticsVerificationDocument(document.id, { decision, reason, evidenceRef });
      onSaved(`Verification Document ${reviewed.id} was reviewed by the edge.`);
    } catch (reasonValue) {
      setError(reasonValue instanceof Error ? reasonValue.message : "Document review failed.");
    } finally {
      setBusy(false);
    }
  };
  return <form className="form-stack verification-review-form" onSubmit={(event) => void submit(event)}>
    <label>Decision<select value={decision} onChange={(event) => setDecision(event.target.value as VerificationDocumentReviewInput["decision"])}><option value="verified">Verify document</option><option value="rejected">Reject document</option></select></label>
    <label>Review reason<textarea required rows={3} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
    <label>Private review evidence reference<input required maxLength={2048} pattern="r2://archive/.*" value={evidenceRef} onChange={(event) => setEvidenceRef(event.target.value)} /></label>
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="primary-button" type="submit" disabled={busy}>{busy ? "Submitting document review…" : "Submit document review"}</button>
  </form>;
}

function InspectionReviewForm({ inspection, onSaved }: { inspection: PremisesInspection; onSaved: (message: string) => void }) {
  const [decision, setDecision] = useState<PremisesInspectionReviewInput["decision"]>("confirmed");
  const [reason, setReason] = useState("");
  const [evidenceRef, setEvidenceRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      assertReviewEvidence(reason, evidenceRef);
      const reviewed = await reviewLogisticsPremisesInspection(inspection.id, { decision, reason, evidenceRef });
      onSaved(`Premises inspection ${reviewed.id} was reviewed by the edge.`);
    } catch (reasonValue) {
      setError(reasonValue instanceof Error ? reasonValue.message : "Inspection review failed.");
    } finally {
      setBusy(false);
    }
  };
  return <form className="form-stack verification-review-form" onSubmit={(event) => void submit(event)}>
    <label>Decision<select value={decision} onChange={(event) => setDecision(event.target.value as PremisesInspectionReviewInput["decision"])}><option value="confirmed">Confirm inspection</option><option value="rejected">Reject inspection</option></select></label>
    <label>Review reason<textarea required rows={3} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
    <label>Private review evidence reference<input required maxLength={2048} pattern="r2://archive/.*" value={evidenceRef} onChange={(event) => setEvidenceRef(event.target.value)} /></label>
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="primary-button" type="submit" disabled={busy}>{busy ? "Submitting inspection review…" : "Submit inspection review"}</button>
  </form>;
}

function DirectInspectionForm({ onSaved }: { onSaved: (message: string) => void }) {
  const [pointId, setPointId] = useState("");
  const [organizationId, setOrganizationId] = useState("");
  const [kind, setKind] = useState<DirectPremisesInspectionInput["kind"]>("initial");
  const [inspectedAt, setInspectedAt] = useState("");
  const [evidence, setEvidence] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (!pointId.trim() || !organizationId.trim()) throw new Error("Point and Organization are required.");
      const inspectedAtTimestamp = timestamp(inspectedAt, "Inspection time");
      if (inspectedAtTimestamp > Date.now()) throw new Error("In-person inspection time cannot be in the future.");
      const evidenceRefs = lines(evidence);
      if (evidenceRefs.length === 0 || evidenceRefs.length > 20 || evidenceRefs.some((ref) => !ref.startsWith("r2://archive/"))) {
        throw new Error("Provide 1–20 private r2://archive/ inspection evidence references.");
      }
      if (!reason.trim()) throw new Error("An inspection reason is required.");
      const inspection = await confirmLogisticsPremisesInspection(pointId.trim(), {
        organizationId: organizationId.trim(), kind, inspectedAt: inspectedAtTimestamp, evidenceRefs, reason,
      });
      setEvidence("");
      setReason("");
      onSaved(`Premises inspection ${inspection.id} was confirmed by the edge. Next monthly due: ${dateTime(inspection.nextDueAt)}.`);
    } catch (reasonValue) {
      setError(reasonValue instanceof Error ? reasonValue.message : "Direct inspection failed.");
    } finally {
      setBusy(false);
    }
  };
  return <form className="form-stack verification-direct-form" onSubmit={(event) => void submit(event)}>
    <div className="form-grid two"><label>Point ID<input required maxLength={200} value={pointId} onChange={(event) => setPointId(event.target.value)} /></label><label>Organization ID<input required maxLength={200} value={organizationId} onChange={(event) => setOrganizationId(event.target.value)} /></label><label>Inspection kind<select value={kind} onChange={(event) => setKind(event.target.value as DirectPremisesInspectionInput["kind"])}><option value="initial">Initial in-person inspection</option><option value="monthly">Monthly in-person inspection</option></select></label><label>Inspected at<input required type="datetime-local" value={inspectedAt} onChange={(event) => setInspectedAt(event.target.value)} /></label></div>
    <label>Private inspection evidence references<textarea required rows={4} maxLength={40960} value={evidence} onChange={(event) => setEvidence(event.target.value)} /><small>One private r2://archive/ reference per line; 1–20 distinct references.</small></label>
    <label>Inspection reason<textarea required rows={3} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
    <p className="muted-copy">The edge calculates the next calendar-month due date. No verification is created or confirmed locally.</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="primary-button" type="submit" disabled={busy}><Home size={15} />{busy ? "Confirming with the edge…" : "Submit in-person inspection"}</button>
  </form>;
}

export default function PropertyVerificationPanel({ isAdmin }: { isAdmin: boolean }) {
  const queue = useVerificationResource(getLogisticsVerificationQueue);
  const documents = useVerificationResource(getLogisticsVerificationDocuments);
  const inspections = useVerificationResource(getLogisticsVerificationInspections);
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now);
  const loading = queue.loading || documents.loading || inspections.loading;
  const refresh = () => {
    setNow(Date.now());
    queue.refresh();
    documents.refresh();
    inspections.refresh();
  };
  const saved = (message: string) => {
    setNotice(message);
    refresh();
  };
  const allDocuments = documents.data ?? [];
  const allInspections = inspections.data ?? [];

  return <div className="page-stack verification-panel">
    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Property verification</h2><span>Private documents and in-person premises inspection</span></div><div className="inline-actions"><StatusBadge status={isAdmin ? "admin" : "read-only"} label={isAdmin ? "Admin review" : "Read-only"} /><RefreshButton loading={loading} onClick={refresh} /></div></div>
      <div className="logistics-panel-note"><FileCheck2 size={17} /><p>Confirmation requires a verified deed or valid verified lease, plus verified land-use and utility-bill evidence. Document and review evidence remains private R2 metadata; no public document URLs are exposed.</p></div>
      {notice && <div className="verification-notice"><ActionNotice message={notice} /></div>}
      {queue.data && <div className="metric-grid four compact-metrics verification-metrics"><div className="metric-card"><span>Pending documents</span><strong>{queue.data.documents.length}</strong></div><div className="metric-card"><span>Pending inspections</span><strong>{queue.data.inspections.length}</strong></div><div className="metric-card attention"><span>Due within 14 days</span><strong>{queue.data.points.length}</strong></div><div className="metric-card attention"><span>Overdue</span><strong>{queue.data.points.filter((point) => point.overdue).length}</strong></div></div>}
    </section>

    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Next monthly verification due</h2><span>14-day, 7-day, 1-day, and overdue queue</span></div><ClipboardCheck size={18} /></div>
      {queue.loading && <LoadingState label="Loading pending and overdue verification…" />}
      {queue.error && <ErrorState title="Verification queue unavailable" error={queue.error} onRetry={queue.refresh} />}
      {!queue.loading && !queue.error && queue.data?.points.length === 0 && <EmptyState title="No points due within 14 days" />}
      {queue.data && queue.data.points.length > 0 && <div className="verification-point-list">{queue.data.points.map((point) => {
        const missing = missingLawfulControlRequirements(point.pointId, point.organizationId, allDocuments, now);
        return <article key={point.pointId}><header><div><strong>{point.name}</strong><CopyValue value={point.pointId} display={point.pointId} /></div><StatusBadge status={point.overdue ? "overdue" : point.alertThreshold ?? "current"} label={verificationDueLabel(point.verificationDueAt, now)} /></header><DetailGrid><DetailRow label="Organization">{point.organizationId ?? "—"}</DetailRow><DetailRow label="Next monthly due">{dateTime(point.verificationDueAt)}</DetailRow><DetailRow label="Operational state">{titleCase(point.operationalState)}</DetailRow><DetailRow label="New route eligibility"><StatusBadge status={point.eligibleForNewRoutes} label={point.eligibleForNewRoutes ? "Eligible" : "Blocked"} /></DetailRow><DetailRow label="Lawful-control requirements" wide>{missing.length === 0 ? <span className="verification-requirements-met">Deed-or-valid-lease + land-use + utility-bill satisfied</span> : <span className="verification-requirements-missing">Missing: {missing.join(" + ")}</span>}</DetailRow></DetailGrid></article>;
      })}</div>}
    </section>

    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Pending document reviews</h2><span>Write-once admin decisions</span></div></div>
      {queue.loading && <LoadingState label="Loading pending documents…" />}
      {queue.error && <ErrorState error={queue.error} onRetry={queue.refresh} />}
      {!queue.loading && !queue.error && queue.data?.documents.length === 0 && <EmptyState title="No pending document reviews" />}
      <div className="verification-review-list">{queue.data?.documents.map((document) => <article key={document.id}><header><div><strong>{titleCase(document.kind)}</strong><CopyValue value={document.id} display={document.id} /></div><StatusBadge status={document.status} /></header><DetailGrid><DetailRow label="Point">{document.pointId}</DetailRow><DetailRow label="Organization">{document.organizationId}</DetailRow><DetailRow label="Submitted">{dateTime(document.submittedAt)}</DetailRow><DetailRow label="Lease valid until">{document.kind === "lease" ? dateTime(document.validUntil) : "Not applicable"}</DetailRow><DetailRow label="Private submitted evidence" wide><PrivateEvidenceRefs refs={[document.evidenceRef]} /></DetailRow></DetailGrid>{isAdmin && <details className="technical-details"><summary>Review document</summary><DocumentReviewForm document={document} onSaved={saved} /></details>}</article>)}</div>
    </section>

    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Pending inspection reviews</h2><span>Independent confirmation of operator evidence</span></div></div>
      {queue.loading && <LoadingState label="Loading pending inspections…" />}
      {queue.error && <ErrorState error={queue.error} onRetry={queue.refresh} />}
      {!queue.loading && !queue.error && queue.data?.inspections.length === 0 && <EmptyState title="No pending inspection reviews" />}
      <div className="verification-review-list">{queue.data?.inspections.map((inspection) => <article key={inspection.id}><header><div><strong>{titleCase(inspection.kind)} in-person inspection</strong><CopyValue value={inspection.id} display={inspection.id} /></div><StatusBadge status={inspection.status} /></header><DetailGrid><DetailRow label="Point">{inspection.pointId}</DetailRow><DetailRow label="Organization">{inspection.organizationId}</DetailRow><DetailRow label="Inspected">{dateTime(inspection.inspectedAt)}</DetailRow><DetailRow label="Next monthly due">{dateTime(inspection.nextDueAt)} · {verificationDueLabel(inspection.nextDueAt, now)}</DetailRow><DetailRow label="Operator note" wide>{inspection.note}</DetailRow><DetailRow label="Private premises evidence" wide><PrivateEvidenceRefs refs={inspection.evidenceRefs} /></DetailRow></DetailGrid>{isAdmin && <details className="technical-details"><summary>Review inspection</summary><InspectionReviewForm inspection={inspection} onSaved={saved} /></details>}</article>)}</div>
    </section>

    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Verification document register</h2><span>Pending, verified, rejected, and expired records</span></div></div>
      {documents.loading && <LoadingState label="Loading verification documents…" />}
      {documents.error && <ErrorState title="Verification documents unavailable" error={documents.error} onRetry={documents.refresh} />}
      {!documents.loading && !documents.error && allDocuments.length === 0 && <EmptyState title="No verification documents" />}
      {allDocuments.length > 0 && <div className="table-scroll"><table className="data-table verification-register-table"><thead><tr><th>Document</th><th>Point / Organization</th><th>Kind</th><th>Status</th><th>Submitted</th><th>Private evidence</th></tr></thead><tbody>{allDocuments.map((document) => <tr key={document.id}><td><CopyValue value={document.id} display={document.id} /></td><td>{document.pointId}<span className="cell-subtitle">{document.organizationId}</span></td><td>{titleCase(document.kind)}</td><td><StatusBadge status={document.status} /></td><td>{dateTime(document.submittedAt)}</td><td><code className="verification-table-ref">{document.evidenceRef}</code></td></tr>)}</tbody></table></div>}
    </section>

    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Premises inspection register</h2><span>Initial and monthly inspection history</span></div></div>
      {inspections.loading && <LoadingState label="Loading premises inspections…" />}
      {inspections.error && <ErrorState title="Premises inspections unavailable" error={inspections.error} onRetry={inspections.refresh} />}
      {!inspections.loading && !inspections.error && allInspections.length === 0 && <EmptyState title="No premises inspections" />}
      {allInspections.length > 0 && <div className="verification-review-list">{allInspections.map((inspection) => <article key={inspection.id}><header><div><strong>{titleCase(inspection.kind)} · {titleCase(inspection.source)}</strong><CopyValue value={inspection.id} display={inspection.id} /></div><StatusBadge status={inspection.status} /></header><DetailGrid><DetailRow label="Point">{inspection.pointId}</DetailRow><DetailRow label="Organization">{inspection.organizationId}</DetailRow><DetailRow label="Inspected">{dateTime(inspection.inspectedAt)}</DetailRow><DetailRow label="Next monthly due">{dateTime(inspection.nextDueAt)} · {verificationDueLabel(inspection.nextDueAt, now)}</DetailRow><DetailRow label="Private evidence" wide><PrivateEvidenceRefs refs={inspection.evidenceRefs} /></DetailRow></DetailGrid></article>)}</div>}
    </section>

    {isAdmin && <section className="record-panel logistics-panel"><div className="panel-heading"><div><h2>Record initial or monthly in-person inspection</h2><span>Direct admin confirmation through the edge</span></div><StatusBadge status="admin" label="Admin only" /></div><div className="detail-stack"><DirectInspectionForm onSaved={saved} /></div></section>}
  </div>;
}
