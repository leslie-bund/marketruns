import { useState } from "react";
import { AlertTriangle, Camera, History, PackageCheck, Plus, Scale, Trash2 } from "lucide-react";
import ConfirmDialog from "./ConfirmDialog";
import GovernanceAuditDialog from "./GovernanceAuditDialog";
import { CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, EvidenceList, LoadingState, StatusBadge } from "./ops";
import { dateTime, relativeTime } from "../lib/format";
import { lines } from "../lib/form";
import { recordCustodyException, recordMeasurement, type MeasurementInput } from "../lib/ops-api";
import { useResource } from "../hooks/use-resource";
import type { CalibratedScale, OpsRunDetail, PackageMeasurement } from "../lib/types";
import { collectionFollowUpState } from "../lib/muster";

export default function MusterCustody({ detail, canManage, isAdmin, onChanged }: { detail: OpsRunDetail; canManage: boolean; isAdmin: boolean; onChanged: () => void }) {
  const [measuring, setMeasuring] = useState(false);
  const [exception, setException] = useState(false);
  const [auditing, setAuditing] = useState(false);
  const [notice, setNotice] = useState("");
  const [now] = useState(Date.now);
  const run = detail.run;
  const receipt = detail.musterReceipt;
  const collection = detail.buyerCollection;
  const measurements = detail.measurements ?? [];
  const pointId = receipt?.pointId ?? run?.musterPoint?.pointId ?? (run?.delivery.kind === "muster-point" ? run.delivery.musterPointId : undefined);
  const scales = useResource<{ items: CalibratedScale[] }>(receipt ? `/ops/api/admin/muster/points/${encodeURIComponent(receipt.pointId)}/scales` : null);
  if (!run || !pointId) return null;
  const followUp = receipt ? collectionFollowUpState(receipt.receivedAt, Boolean(collection), now) : "pending";
  const escalation = followUp === "escalation";
  const reminder = followUp === "reminder";

  return <section className="detail-section muster-custody"><div className="detail-section-heading"><h3>Muster custody</h3><div className="inline-actions"><StatusBadge status={collection ? "collected" : receipt ? "awaiting-collection" : "awaiting-receipt"} /><button className="icon-button" type="button" aria-label="Audit Muster custody" onClick={() => setAuditing(true)}><History size={15} /></button></div></div>
    <ActionMessage message={notice} />
    {escalation && <div className="failure-box" role="alert"><AlertTriangle size={17} /><div><strong>Collection escalation</strong><p>Received {relativeTime(receipt?.receivedAt)}. Buyer Collection remains unconfirmed.</p></div></div>}
    {reminder && <div className="safeguard-note" role="alert"><AlertTriangle size={17} /><p>Collection reminder due. Receipt was {relativeTime(receipt?.receivedAt)}.</p></div>}
    {receipt ? <article className="custody-event"><div><PackageCheck size={17} /><strong>Muster Point Receipt</strong><StatusBadge status="confirmed" /></div><DetailGrid><DetailRow label="Cart"><CopyValue value={receipt.cartId} /></DetailRow><DetailRow label="Point"><CopyValue value={receipt.pointId} /></DetailRow><DetailRow label="Challenge"><CopyValue value={receipt.challengeId} /></DetailRow><DetailRow label="Received by">{receipt.receivedByOperatorId}</DetailRow><DetailRow label="Received">{dateTime(receipt.receivedAt)}</DetailRow></DetailGrid><EvidenceList refs={[receipt.photoCaptureRef]} /></article> : <EmptyState title="Receipt pending" icon={<Camera size={22} />} />}
    {collection ? <article className="custody-event"><div><PackageCheck size={17} /><strong>Buyer Collection</strong><StatusBadge status="confirmed" /></div><DetailGrid><DetailRow label="Challenge"><CopyValue value={collection.challengeId} /></DetailRow><DetailRow label="Receiver">{collection.collectedByParticipantId ?? collection.designatedReceiverName ?? "—"}</DetailRow><DetailRow label="Confirmed by">{collection.confirmedByOperatorId}</DetailRow><DetailRow label="Collected">{dateTime(collection.collectedAt)}</DetailRow></DetailGrid><EvidenceList refs={[collection.photoCaptureRef]} /></article> : receipt && <StatusBadge status="pending" label="Collection pending" />}
    <section className="detail-section"><div className="detail-section-heading"><h3>Measurements</h3><StatusBadge status={detail.measurementStatus ?? (measurements.length > 0 ? "recorded" : "measurement-pending")} /></div>
      {receipt && measurements.length === 0 && <div className="safeguard-note"><Scale size={17} /><p>Measurement pending. Settlement and the confirmed receipt remain unchanged.</p></div>}
      {measurements.map((measurement) => <article className="measurement-record" key={measurement.id}><div><strong>{measurement.totalActualWeightKg} kg</strong><span>{measurement.packages.length} packages · {dateTime(measurement.measuredAt)}</span></div><DetailGrid><DetailRow label="Scale"><CopyValue value={measurement.scaleId} /></DetailRow><DetailRow label="Operator">{measurement.measuredByOperatorId}</DetailRow></DetailGrid><div className="table-scroll"><table className="data-table"><thead><tr><th>Package</th><th>Actual kg</th><th>Dimensions</th></tr></thead><tbody>{measurement.packages.map((entry) => <tr key={entry.packageId}><td>{entry.packageId}</td><td>{entry.actualWeightKg}</td><td>{entry.dimensions ? `${entry.dimensions.lengthCm} × ${entry.dimensions.widthCm} × ${entry.dimensions.heightCm} cm` : "—"}</td></tr>)}</tbody></table></div><EvidenceList refs={measurement.scaleDisplayCaptureRefs} />{measurement.notes && <p className="record-memo">{measurement.notes}</p>}</article>)}
      {receipt && canManage && <button className="secondary-button full-width" type="button" onClick={() => setMeasuring(true)}><Scale size={15} />Record measurement</button>}
    </section>
    {isAdmin && (!receipt || !collection) && <button className="danger-button full-width" type="button" onClick={() => setException(true)}>Record custody exception</button>}
    {measuring && receipt && <MeasurementDialog runId={run.id} scales={scales.data?.items ?? []} loading={scales.loading} error={scales.error} onClose={() => setMeasuring(false)} onSaved={() => { setMeasuring(false); setNotice("Measurement recorded."); onChanged(); }} />}
    {exception && <CustodyExceptionDialog runId={run.id} pointId={pointId} hasReceipt={Boolean(receipt)} onClose={() => setException(false)} onSaved={() => { setException(false); setNotice("Custody exception recorded."); onChanged(); }} />}
    {auditing && <GovernanceAuditDialog entityType="muster-point" entityId={pointId} onClose={() => setAuditing(false)} />}
  </section>;
}

function ActionMessage({ message }: { message: string }) {
  return message ? <p className="action-notice" role="status">{message}</p> : null;
}

function MeasurementDialog({ runId, scales, loading, error, onClose, onSaved }: { runId: string; scales: CalibratedScale[]; loading: boolean; error: string; onClose: () => void; onSaved: () => void }) {
  const [measurementId] = useState(() => `measurement:${runId}:${crypto.randomUUID()}`);
  const [now] = useState(Date.now);
  const [packages, setPackages] = useState<PackageMeasurement[]>([{ packageId: "package-1", actualWeightKg: 0 }]);
  const [scaleId, setScaleId] = useState("");
  const [evidence, setEvidence] = useState("");
  const [notes, setNotes] = useState("");
  const total = packages.reduce((sum, entry) => sum + (Number.isFinite(entry.actualWeightKg) ? entry.actualWeightKg : 0), 0);
  const update = (index: number, next: Partial<PackageMeasurement>) => setPackages((current) => current.map((entry, position) => position === index ? { ...entry, ...next } : entry));
  const validScales = scales.filter((scale) => scale.active && scale.calibrationDueAt > now);
  return <ConfirmDialog title="Record Muster measurement" confirmLabel="Record measurement" onClose={onClose} onConfirm={async () => { if (!scaleId) throw new Error("Choose a calibrated scale."); if (packages.some((entry) => !entry.packageId.trim() || !(entry.actualWeightKg > 0))) throw new Error("Every package needs an ID and actual weight above zero."); if (packages.some((entry) => entry.dimensions && (!(entry.dimensions.lengthCm > 0) || !(entry.dimensions.widthCm > 0) || !(entry.dimensions.heightCm > 0)))) throw new Error("Package dimensions must be complete positive measurements."); const refs = lines(evidence); if (refs.length === 0) throw new Error("Fresh scale-display evidence is required."); const input: MeasurementInput = { measurementId, packages: packages.map((entry) => ({ ...entry, packageId: entry.packageId.trim(), ...(entry.notes?.trim() ? { notes: entry.notes.trim() } : {}) })), totalActualWeightKg: total, scaleId, scaleDisplayCaptureRefs: refs, ...(notes.trim() ? { notes: notes.trim() } : {}) }; await recordMeasurement(runId, input); onSaved(); }}><div className="form-stack">{loading && <LoadingState />}{error && <ErrorState error={error} />}{!loading && !error && validScales.length === 0 && <p className="form-error" role="alert">No active calibrated scale is available at this point.</p>}<label>Calibrated scale<select required value={scaleId} onChange={(event) => setScaleId(event.target.value)}><option value="">Choose a scale</option>{validScales.map((scale) => <option key={scale.id} value={scale.id}>{scale.assetTag} · valid {dateTime(scale.calibrationDueAt)}</option>)}</select></label>{packages.map((entry, index) => <fieldset className="package-fields" key={`${index}-${entry.packageId}`}><legend>Package {index + 1}</legend><div className="form-grid two"><label>Package ID<input required value={entry.packageId} onChange={(event) => update(index, { packageId: event.target.value })} /></label><label>Actual weight (kg)<input type="number" required min="0.000001" step="0.001" value={entry.actualWeightKg || ""} onChange={(event) => update(index, { actualWeightKg: Number(event.target.value) })} /></label><label>Length (cm)<input type="number" min="0.000001" step="0.1" value={entry.dimensions?.lengthCm ?? ""} onChange={(event) => update(index, { dimensions: { lengthCm: Number(event.target.value), widthCm: entry.dimensions?.widthCm ?? 0, heightCm: entry.dimensions?.heightCm ?? 0 } })} /></label><label>Width (cm)<input type="number" min="0.000001" step="0.1" value={entry.dimensions?.widthCm ?? ""} onChange={(event) => update(index, { dimensions: { lengthCm: entry.dimensions?.lengthCm ?? 0, widthCm: Number(event.target.value), heightCm: entry.dimensions?.heightCm ?? 0 } })} /></label><label>Height (cm)<input type="number" min="0.000001" step="0.1" value={entry.dimensions?.heightCm ?? ""} onChange={(event) => update(index, { dimensions: { lengthCm: entry.dimensions?.lengthCm ?? 0, widthCm: entry.dimensions?.widthCm ?? 0, heightCm: Number(event.target.value) } })} /></label></div><label>Package notes<textarea rows={2} value={entry.notes ?? ""} onChange={(event) => update(index, { notes: event.target.value })} /></label>{packages.length > 1 && <button className="icon-button danger-icon" type="button" aria-label={`Remove package ${index + 1}`} onClick={() => setPackages((current) => current.filter((_, position) => position !== index))}><Trash2 size={15} /></button>}</fieldset>)}<button className="secondary-button" type="button" onClick={() => setPackages((current) => [...current, { packageId: `package-${current.length + 1}`, actualWeightKg: 0 }])}><Plus size={15} />Add package</button><DetailGrid><DetailRow label="Total actual weight">{total.toFixed(3)} kg</DetailRow></DetailGrid><label>Scale-display evidence<textarea required rows={3} value={evidence} onChange={(event) => setEvidence(event.target.value)} /></label><label>Measurement notes<textarea rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} /></label></div></ConfirmDialog>;
}

function CustodyExceptionDialog({ runId, pointId, hasReceipt, onClose, onSaved }: { runId: string; pointId: string; hasReceipt: boolean; onClose: () => void; onSaved: () => void }) {
  const [event, setCustodyEvent] = useState<"receipt" | "collection">(hasReceipt ? "collection" : "receipt");
  const [challengeId, setChallengeId] = useState("");
  const [challenge, setChallenge] = useState("");
  const [photoCaptureRef, setPhoto] = useState("");
  const [reason, setReason] = useState("");
  const [participantId, setParticipantId] = useState("");
  const [receiver, setReceiver] = useState("");
  return <ConfirmDialog destructive title="Record custody exception" confirmLabel="Record exception" onClose={onClose} onConfirm={async () => { if (!challengeId.trim() || challenge.trim().length < 6 || !photoCaptureRef.trim() || !reason.trim()) throw new Error("Challenge, fresh photo, and reason are required."); if (event === "collection" && !participantId.trim() && !receiver.trim()) throw new Error("Identify the buyer or designated receiver."); await recordCustodyException(runId, { event, pointId, challengeId: challengeId.trim(), challenge: challenge.trim(), photoCaptureRef: photoCaptureRef.trim(), reason: reason.trim(), ...(participantId.trim() ? { collectedByParticipantId: participantId.trim() } : {}), ...(receiver.trim() ? { designatedReceiverName: receiver.trim() } : {}) }); onSaved(); }}><div className="form-stack"><label>Custody event<select value={event} onChange={(changeEvent) => setCustodyEvent(changeEvent.target.value as "receipt" | "collection")}>{!hasReceipt && <option value="receipt">Muster Point Receipt</option>}{hasReceipt && <option value="collection">Buyer Collection</option>}</select></label><DetailGrid><DetailRow label="Run">{runId}</DetailRow><DetailRow label="Point">{pointId}</DetailRow></DetailGrid><label>Challenge ID<input autoFocus required value={challengeId} onChange={(event) => setChallengeId(event.target.value)} /></label><label>Challenge<input required minLength={6} value={challenge} onChange={(event) => setChallenge(event.target.value)} /></label><label>Fresh photo reference<input required value={photoCaptureRef} onChange={(event) => setPhoto(event.target.value)} /></label>{event === "collection" && <><label>Buyer participant ID<input value={participantId} onChange={(event) => setParticipantId(event.target.value)} /></label><label>Designated receiver<input value={receiver} onChange={(event) => setReceiver(event.target.value)} /></label></>}<label>Exception reason<textarea required rows={4} value={reason} onChange={(event) => setReason(event.target.value)} /></label></div></ConfirmDialog>;
}
