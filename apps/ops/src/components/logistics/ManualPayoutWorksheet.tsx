import { useState, type FormEvent } from "react";
import { FileCheck2, ShieldCheck } from "lucide-react";
import { CopyValue, DetailGrid, DetailRow, EmptyState, EvidenceList, LoadingState, StatusBadge } from "../ops";
import { money, titleCase } from "../../lib/format";
import { createManualPayoutSubmission } from "./utils";
import type { ManualPayoutDraft, ManualPayoutSubmission, ManualPayoutWorksheetData } from "./types";
import "./logistics.css";

const emptyDraft: ManualPayoutDraft = {
  adjustmentReason: "",
  approvalReference: "",
  approvalEvidenceRef: "",
  externalReference: "",
  externalEvidenceRef: "",
};

export interface ManualPayoutWorksheetProps {
  worksheet: ManualPayoutWorksheetData | null;
  loading?: boolean;
  onSubmit?: (submission: ManualPayoutSubmission) => void | Promise<void>;
}

export default function ManualPayoutWorksheet({ worksheet, loading = false, onSubmit }: ManualPayoutWorksheetProps) {
  if (loading) return <section className="record-panel logistics-panel"><LoadingState label="Loading manual payout worksheet…" /></section>;
  if (!worksheet) return <section className="record-panel logistics-panel"><EmptyState title="Select a second-mile or consolidation worksheet" /></section>;
  return <WorksheetForm key={worksheet.id} worksheet={worksheet} onSubmit={onSubmit} />;
}

function WorksheetForm({ worksheet, onSubmit }: { worksheet: ManualPayoutWorksheetData; onSubmit?: ManualPayoutWorksheetProps["onSubmit"] }) {
  const [draft, setDraft] = useState<ManualPayoutDraft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof ManualPayoutDraft, value: string) => setDraft((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onSubmit) return;
    setBusy(true);
    setError("");
    try {
      await onSubmit(createManualPayoutSubmission(worksheet, draft));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The manual worksheet could not be submitted.");
    } finally {
      setBusy(false);
    }
  };

  return <section className="record-panel logistics-panel logistics-payout-worksheet">
    <div className="panel-heading"><div><h2>Runner and consolidation worksheet</h2><span>{titleCase(worksheet.category)} · calculated source review</span></div><StatusBadge status="manual" label={worksheet.category === "second-mile" ? "Same-day payout" : "Manual only"} /></div>
    <div className="logistics-panel-note"><ShieldCheck size={17} /><p>{worksheet.category === "second-mile"
      ? "Review preserves the accepted whole-trip Runner payable. Eligible approval creates canonical Settlement for automatic same-day provider Dispatch; actual differences remain reconciliation facts."
      : "Consolidation review records write-once external payment evidence without creating provider Dispatch."} Sortation has no payable or Dispatch action here.</p></div>
    <div className="detail-stack">
      <div className="detail-title-row"><div><span className="subtle-label">Worksheet</span><CopyValue value={worksheet.id} display={worksheet.id} /></div><StatusBadge status={worksheet.category} label={titleCase(worksheet.category)} /></div>
      <DetailGrid>
        <DetailRow label="Market">{worksheet.marketId}</DetailRow>
        <DetailRow label="Recipient">{worksheet.recipientLabel}<CopyValue value={worksheet.recipientId} /></DetailRow>
        <DetailRow label="Route">{worksheet.routeId ?? "—"}</DetailRow>
        <DetailRow label="Leg">{worksheet.legId ?? "—"}</DetailRow>
        <DetailRow label={worksheet.category === "second-mile" ? "Accepted whole-trip payable" : "Calculated amount"} wide><strong className="logistics-calculated-amount">{money(worksheet.calculation.calculatedAmountKobo)}</strong></DetailRow>
      </DetailGrid>
      <section className="detail-section"><div className="detail-section-heading"><h3>Calculated source fields</h3><FileCheck2 size={16} /></div>
        <DetailGrid>{worksheet.calculation.sourceFields.map((field) => <DetailRow key={field.label} label={field.label}>{field.value ?? "—"}{field.unit && field.value !== null ? ` ${field.unit}` : ""}</DetailRow>)}</DetailGrid>
        <div className="logistics-formula"><span>Calculation</span><code>{worksheet.calculation.formula}</code></div>
        <EvidenceList refs={[...(worksheet.sourceEvidenceRefs ?? [])]} />
      </section>
      <form className="form-stack logistics-worksheet-form" onSubmit={(event) => void submit(event)}>
        <fieldset disabled={busy || !onSubmit}>
          <label>Adjustment reason<textarea required rows={4} maxLength={2000} value={draft.adjustmentReason} onChange={(event) => set("adjustmentReason", event.target.value)} /></label>
          <div className="form-grid two">
            <label>Approval reference<input required maxLength={255} value={draft.approvalReference} onChange={(event) => set("approvalReference", event.target.value)} /></label>
            <label>Approval evidence reference<input required maxLength={2048} value={draft.approvalEvidenceRef} onChange={(event) => set("approvalEvidenceRef", event.target.value)} /></label>
            {worksheet.category === "consolidation" && <>
              <label>External payment reference<input required maxLength={255} value={draft.externalReference} onChange={(event) => set("externalReference", event.target.value)} /></label>
              <label>External payment evidence reference<input required maxLength={2048} value={draft.externalEvidenceRef} onChange={(event) => set("externalEvidenceRef", event.target.value)} /></label>
            </>}
          </div>
        </fieldset>
        {error && <p className="form-error" role="alert">{error}</p>}
        {onSubmit ? <button className="primary-button full-width" type="submit" disabled={busy}>{busy ? "Submitting worksheet…" : "Submit manual worksheet"}</button> : <p className="muted-copy">Read-only: no worksheet submission handler is connected.</p>}
      </form>
    </div>
  </section>;
}
