"use client";

import { useState, type FormEvent } from "react";
import { useOperator } from "../../../components/operator-context";
import { PageHeader, StatePanel, Status, formatDate } from "../../../components/ui";
import { ScopeRequired, useLiveResource } from "../../../components/use-live-resource";
import {
  operatorPost,
  operatorPremisesEvidenceUpload,
  operatorVerificationDocumentUpload,
} from "../../../src/lib/operator-api";
import {
  PremisesEvidenceCreateResponseSchema,
  PremisesInspectionsSchema,
  VerificationDocumentsSchema,
  canSubmitVerification,
  verificationRequirements,
  type PremisesInspection,
  type PropertyDocumentKind,
  type VerificationDocument,
} from "../../../src/lib/verification";

const documentKinds: Array<{ id: PropertyDocumentKind; label: string }> = [
  { id: "deed", label: "Deed" },
  { id: "lease", label: "Lease" },
  { id: "land-use", label: "Land-use evidence" },
  { id: "utility-bill", label: "Utility bill" },
];

export default function VerificationPage() {
  const { scope, permissions } = useOperator();
  const documents = useLiveResource("verification-documents", scope, VerificationDocumentsSchema);
  const premises = useLiveResource("verification-premises", scope, PremisesInspectionsSchema);
  const allowed = canSubmitVerification(permissions?.role);
  const [documentKind, setDocumentKind] = useState<PropertyDocumentKind>("deed");
  const [documentPending, setDocumentPending] = useState(false);
  const [documentError, setDocumentError] = useState("");
  const [documentResult, setDocumentResult] = useState<VerificationDocument | null>(null);
  const [premisesPhase, setPremisesPhase] = useState<"" | "uploading" | "creating">("");
  const [premisesError, setPremisesError] = useState("");
  const [premisesResult, setPremisesResult] = useState<PremisesInspection | null>(null);
  const requirements = verificationRequirements(documents.data?.documents ?? [], Date.now());
  const reload = () => { documents.reload(); premises.reload(); };

  async function submitDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope || !allowed) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const file = values.get("file");
    if (!(file instanceof File)) return;
    const validUntil = documentKind === "lease" ? new Date(String(values.get("validUntil") ?? "")).getTime() : undefined;
    if (documentKind === "lease" && (!validUntil || !Number.isFinite(validUntil))) {
      setDocumentError("Enter the lease validity date and time.");
      return;
    }
    setDocumentPending(true); setDocumentError(""); setDocumentResult(null);
    try {
      const result = await operatorVerificationDocumentUpload(scope, file, documentKind, validUntil);
      setDocumentResult(result.document); form.reset(); setDocumentKind("deed"); documents.reload();
    } catch (cause) {
      setDocumentError(cause instanceof Error ? cause.message : "Property document submission failed.");
    } finally { setDocumentPending(false); }
  }

  async function submitPremises(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope || !allowed) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const input = form.elements.namedItem("evidence");
    if (!(input instanceof HTMLInputElement) || !input.files) return;
    const files = Array.from(input.files);
    const inspectedAt = new Date(String(values.get("inspectedAt") ?? "")).getTime();
    if (files.length === 0 || files.length > 20 || !Number.isFinite(inspectedAt)) {
      setPremisesError("Select 1–20 evidence files and enter the in-person inspection time.");
      return;
    }
    setPremisesPhase("uploading"); setPremisesError(""); setPremisesResult(null);
    try {
      const uploads = await Promise.all(files.map((file) => operatorPremisesEvidenceUpload(scope, file)));
      setPremisesPhase("creating");
      const result = await operatorPost("verification-premises-create", scope, {
        kind: values.get("kind"),
        inspectedAt,
        evidenceRefs: uploads.map((upload) => upload.ref),
        note: values.get("note"),
      }, PremisesEvidenceCreateResponseSchema);
      setPremisesResult(result.inspection); form.reset(); premises.reload();
    } catch (cause) {
      setPremisesError(cause instanceof Error ? cause.message : "Premises verification submission failed.");
    } finally { setPremisesPhase(""); }
  }

  return <>
    <PageHeader eyebrow="PROPERTY ASSURANCE" title="Control, evidenced and independently reviewed." description="Submit lawful-control documents and in-person premises evidence. Operators cannot verify their own submissions; only independent Ops review can change verification state." action={<button className="button secondary" onClick={reload}>Refresh verification</button>} />
    {!scope ? <ScopeRequired /> : <>
      <section className="panel"><div className="panel-heading"><div><span className="eyebrow">LAWFUL CONTROL</span><h2>What independent verification still needs</h2></div></div><div className="verification-requirements">{requirements.map((requirement) => <article key={requirement.id}><span className={`requirement-state ${requirement.satisfied ? "satisfied" : "required"}`}>{requirement.satisfied ? "Satisfied" : "Required"}</span><strong>{requirement.label}</strong><p>{requirement.id === "deed-or-valid-lease" ? "A pending, rejected, or expired document does not satisfy this requirement. A lease must remain valid." : "Only a verified edge record satisfies this requirement."}</p></article>)}</div></section>
      <div className="verification-grid">
        <section className="panel"><span className="eyebrow">PROPERTY DOCUMENT</span><h2>Submit deed, lease, land-use, or utility evidence</h2>{allowed ? <form className="stack-form" onSubmit={submitDocument}><label>Document kind<select value={documentKind} onChange={(event) => { setDocumentKind(event.target.value as PropertyDocumentKind); setDocumentError(""); }}>{documentKinds.map((kind) => <option key={kind.id} value={kind.id}>{kind.label}</option>)}</select></label>{documentKind === "lease" && <label>Lease valid until<input name="validUntil" type="datetime-local" required /><small>The edge rejects a lease whose validity is not in the future at submission.</small></label>}<label>PDF or image evidence<input name="file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" required /><small>Upload PDF, JPEG, PNG, or WebP up to 10 MB. The edge stores the actual bytes privately and creates a pending record.</small></label>{documentError && <div className="form-result error" role="alert">{documentError}</div>}{documentResult && <div className="form-result success" role="status"><strong>Document {documentResult.id}: {documentResult.status}</strong><p>Submitted {formatDate(documentResult.submittedAt)}. Independent Ops review is still required.</p></div>}<button className="button" disabled={documentPending}>{documentPending ? "Uploading and submitting…" : "Submit property document"}</button></form> : <div className="state-panel"><strong>Read-only Point Role</strong><p>Your {permissions?.role ?? "unresolved"} role can view property evidence and review outcomes. Only an Organization owner or manager can submit verification evidence.</p></div>}</section>
        <section className="panel"><span className="eyebrow">IN-PERSON PREMISES</span><h2>Submit an initial or monthly inspection</h2>{allowed ? <form className="stack-form" onSubmit={submitPremises}><label>Inspection kind<select name="kind" defaultValue="initial"><option value="initial">Initial in-person inspection</option><option value="monthly">Monthly in-person inspection</option></select></label><label>Inspected at<input name="inspectedAt" type="datetime-local" required /><small>Enter when the submitting operator physically inspected the premises. The edge binds inspector identity from the authenticated Participant link.</small></label><label>Inspection note<textarea name="note" rows={4} minLength={1} maxLength={2000} required placeholder="What was inspected and observed in person" /></label><label>Private premises evidence<input name="evidence" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" multiple required /><small>Select 1–20 files. Each file is uploaded before the inspection is created; no client references or inspector/reviewer fields are accepted.</small></label>{premisesError && <div className="form-result error" role="alert">{premisesError}</div>}{premisesResult && <div className="form-result success" role="status"><strong>Inspection {premisesResult.id}: {premisesResult.status}</strong><p>Next due {formatDate(premisesResult.nextDueAt)}. Independent Ops confirmation is required.</p></div>}<button className="button" disabled={premisesPhase !== ""}>{premisesPhase === "uploading" ? "Uploading private evidence…" : premisesPhase === "creating" ? "Creating pending inspection…" : "Submit premises inspection"}</button></form> : <div className="state-panel"><strong>Submission unavailable</strong><p>Receiver, dispatcher, and viewer roles cannot submit premises evidence or set inspection outcomes. Records and next due dates remain visible below.</p></div>}</section>
      </div>
      <section className="panel table-panel"><div className="panel-heading"><div><span className="eyebrow">DOCUMENT REGISTER</span><h2>Edge-returned statuses and independent review</h2></div></div><StatePanel loading={documents.loading} error={documents.error} empty={!documents.loading && !documents.error && !documents.data?.documents.length}><div className="table-scroll"><table><thead><tr><th>Document</th><th>Kind</th><th>Submitted</th><th>Validity</th><th>Status</th><th>Independent review</th></tr></thead><tbody>{documents.data?.documents.map((document) => <tr key={document.id}><td><span className="mono">{document.id}</span><small className="mono">{document.evidenceRef}</small></td><td>{document.kind}</td><td>{formatDate(document.submittedAt)}<small className="mono">{document.submittedByUserId}</small></td><td>{document.kind === "lease" ? formatDate(document.validUntil) : "Not applicable"}</td><td><Status value={document.status} /></td><td>{document.reviewedBy ? <><span className="mono">{document.reviewedBy}</span><small>{formatDate(document.reviewedAt)} · {document.reviewReason}</small></> : "Awaiting independent Ops review"}</td></tr>)}</tbody></table></div></StatePanel></section>
      <section className="panel table-panel"><div className="panel-heading"><div><span className="eyebrow">PREMISES REGISTER</span><h2>Inspection evidence and next due dates</h2></div></div><StatePanel loading={premises.loading} error={premises.error} empty={!premises.loading && !premises.error && !premises.data?.inspections.length}><div className="table-scroll"><table><thead><tr><th>Inspection</th><th>Kind / source</th><th>Inspected</th><th>Next due</th><th>Status</th><th>Inspector / confirmation</th></tr></thead><tbody>{premises.data?.inspections.map((inspection) => <tr key={inspection.id}><td><span className="mono">{inspection.id}</span><small>{inspection.note}</small></td><td>{inspection.kind}<small>{inspection.source} submission · {inspection.evidenceRefs.length} evidence files</small></td><td>{formatDate(inspection.inspectedAt)}</td><td>{formatDate(inspection.nextDueAt)}</td><td><Status value={inspection.status} /></td><td><span className="mono">{inspection.inspectorUserId}</span><small>{inspection.confirmedBy ? `Confirmed by ${inspection.confirmedBy} · ${formatDate(inspection.confirmedAt)}` : "Awaiting independent Ops confirmation"}</small></td></tr>)}</tbody></table></div></StatePanel></section>
    </>}
  </>;
}
