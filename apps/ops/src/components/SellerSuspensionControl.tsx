import { useState } from "react";
import { Ban, CheckCircle2 } from "lucide-react";
import ConfirmDialog from "./ConfirmDialog";
import { ErrorState, StatusBadge } from "./ops";
import { setSellerSuspension } from "../lib/ops-api";
import { useResource } from "../hooks/use-resource";
import type { ParticipantGovernance } from "../lib/types";

export default function SellerSuspensionControl({ participantId, onChanged }: { participantId: string; onChanged: () => void }) {
  const resource = useResource<ParticipantGovernance>(`/ops/api/participant-capabilities/${encodeURIComponent(participantId)}`);
  const [suspending, setSuspending] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [reason, setReason] = useState("");
  const capability = resource.data?.capabilities.find((entry) => entry.capability === "seller");
  const suspended = Boolean(capability?.suspendedAt);
  const done = () => { setSuspending(false); setRestoring(false); setReason(""); resource.refresh(); onChanged(); };
  return <div className="seller-control">{resource.error && <ErrorState error={resource.error} onRetry={resource.refresh} />}{capability && <StatusBadge status={suspended ? "suspended" : capability.admission} />}{capability && (suspended ? <button className="secondary-button compact-button" type="button" onClick={() => setRestoring(true)}><CheckCircle2 size={14} />Restore Seller</button> : <button className="danger-button compact-button" type="button" onClick={() => setSuspending(true)}><Ban size={14} />Suspend Seller</button>)}{suspending && <ConfirmDialog destructive title="Suspend Seller?" description="New Seller work stops across every Store. Accepted Products and in-flight Runs remain governed." confirmLabel="Suspend Seller" onClose={() => setSuspending(false)} onConfirm={async () => { if (!reason.trim()) throw new Error("Suspension reason is required."); await setSellerSuspension(participantId, reason.trim()); done(); }}><label className="dialog-field">Reason<textarea autoFocus required rows={4} value={reason} onChange={(event) => setReason(event.target.value)} /></label></ConfirmDialog>}{restoring && <ConfirmDialog title="Restore Seller?" confirmLabel="Restore Seller" onClose={() => setRestoring(false)} onConfirm={async () => { await setSellerSuspension(participantId); done(); }} />}</div>;
}
