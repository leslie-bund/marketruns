import { useState } from "react";
import ConfirmDialog from "./ConfirmDialog";
import { resolvePlatformDeliveryPayable } from "../lib/ops-api";

export default function PayableResolutionDialog({ payableId, onClose, onResolved }: { payableId: string; onClose: () => void; onResolved: () => void }) {
  const [externalReference, setExternalReference] = useState("");
  const [evidenceRef, setEvidenceRef] = useState("");
  const [note, setNote] = useState("");
  return <ConfirmDialog title="Resolve Platform Delivery Payable" description={`Record one write-once external payment resolution for ${payableId}.`} confirmLabel="Record resolution" onClose={onClose} onConfirm={async () => { if (!externalReference.trim() || !evidenceRef.trim() || !note.trim()) throw new Error("External reference, evidence, and note are required."); await resolvePlatformDeliveryPayable(payableId, { externalReference: externalReference.trim(), evidenceRef: evidenceRef.trim(), note: note.trim() }); onResolved(); }}><div className="form-stack"><label>External reference<input autoFocus required maxLength={255} value={externalReference} onChange={(event) => setExternalReference(event.target.value)} /></label><label>Evidence reference<input required maxLength={2048} value={evidenceRef} onChange={(event) => setEvidenceRef(event.target.value)} /></label><label>Resolution note<textarea required rows={4} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} /></label></div></ConfirmDialog>;
}
