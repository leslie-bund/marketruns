import { useState } from "react";
import { Ban, CheckCircle2, ShieldCheck } from "lucide-react";
import ConfirmDialog from "./ConfirmDialog";
import { ActionNotice, CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, EvidenceList, LoadingState, RefreshButton, StatusBadge } from "./ops";
import { dateTime, relativeTime, titleCase } from "../lib/format";
import { lines, localInput, revalidationThreshold, timestamp } from "../lib/form";
import { reviewCapabilityAdmission, reviewMobility, setCapabilitySuspension, setSellerSuspension } from "../lib/ops-api";
import { useResource } from "../hooks/use-resource";
import type { MobilityVerification, ParticipantCapability, ParticipantGovernance } from "../lib/types";

export default function ParticipantGovernancePanel({ participantId, markets, canManage, isAdmin }: { participantId: string; markets: string[]; canManage: boolean; isAdmin: boolean }) {
  const resource = useResource<ParticipantGovernance>(`/ops/api/participant-capabilities/${encodeURIComponent(participantId)}`);
  const [suspending, setSuspending] = useState<ParticipantCapability | null>(null);
  const [restoring, setRestoring] = useState<ParticipantCapability | null>(null);
  const [reviewingAdmission, setReviewingAdmission] = useState<ParticipantCapability | null>(null);
  const [reviewingMobility, setReviewingMobility] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const done = (message: string) => {
    setSuspending(null);
    setRestoring(null);
    setReviewingAdmission(null);
    setReviewingMobility(false);
    setNotice(message);
    setError("");
    resource.refresh();
  };
  const canSuspend = (capability: ParticipantCapability) => capability.capability === "seller" ? isAdmin : canManage;

  return <section className="record-panel governance-panel"><div className="panel-heading"><div><h2>Capabilities</h2><span>{resource.data?.capabilities.length ?? 0} admissions</span></div><RefreshButton loading={resource.loading} onClick={resource.refresh} /></div><ActionNotice message={notice} /><ActionNotice message={error} error />
    {resource.loading && <LoadingState label="Loading capability history…" />}{resource.error && <ErrorState error={resource.error} onRetry={resource.refresh} />}
    {resource.data && <div className="detail-stack"><div className="capability-grid">{resource.data.capabilities.map((capability) => <article key={capability.capability}><div><strong>{titleCase(capability.capability)}</strong><StatusBadge status={capability.suspendedAt ? "suspended" : capability.admission} /></div><DetailGrid><DetailRow label="Admission">{titleCase(capability.admission)}</DetailRow><DetailRow label="Runner kind">{titleCase(capability.runnerKind)}</DetailRow><DetailRow label="Updated">{dateTime(capability.updatedAt)}</DetailRow>{capability.suspendedAt && <DetailRow label="Suspended by">{capability.suspendedBy ?? "—"}</DetailRow>}</DetailGrid>{capability.suspensionReason && <p className="record-memo">{capability.suspensionReason}</p>}{canManage && (capability.admission === "pending" || capability.admission === "rejected") && <button className="secondary-button full-width" type="button" onClick={() => setReviewingAdmission(capability)}><ShieldCheck size={15} />Review admission</button>}{canSuspend(capability) && (capability.suspendedAt ? <button className="secondary-button full-width" type="button" onClick={() => setRestoring(capability)}><CheckCircle2 size={15} />Restore {titleCase(capability.capability)}</button> : <button className="danger-button full-width" type="button" onClick={() => setSuspending(capability)}><Ban size={15} />Suspend {titleCase(capability.capability)}</button>)}</article>)}</div>
      {resource.data.capabilities.length === 0 && <EmptyState title="No admitted capabilities" />}
      <section className="detail-section"><div className="detail-section-heading"><h3>Mobility Verification</h3>{canManage && <button className="secondary-button compact-button" type="button" onClick={() => setReviewingMobility(true)}><ShieldCheck size={14} />Review</button>}</div>{resource.data.mobility ? <MobilityDetail mobility={resource.data.mobility} /> : <EmptyState title="No Mobility Verification" />}</section>
      {resource.data.referral && <section className="detail-section"><h3>Seller referral</h3><DetailGrid><DetailRow label="Seller"><CopyValue value={resource.data.referral.sellerParticipantId} /></DetailRow><DetailRow label="Internal Runner"><CopyValue value={resource.data.referral.referrerRunnerId} /></DetailRow><DetailRow label="Referral code">{resource.data.referral.referralCode}</DetailRow><DetailRow label="Attributed">{dateTime(resource.data.referral.attributedAt)}</DetailRow></DetailGrid></section>}
      <section className="detail-section"><h3>Capability history</h3>{resource.data.history.length === 0 ? <EmptyState title="No capability history" /> : <div className="table-scroll"><table className="data-table"><thead><tr><th>Capability</th><th>Action</th><th>Actor</th><th>Occurred</th><th>Reason</th></tr></thead><tbody>{resource.data.history.map((entry) => <tr key={entry.id}><td>{titleCase(entry.capability)}</td><td><StatusBadge status={entry.action} /></td><td>{entry.actorId}</td><td>{dateTime(entry.occurredAt)}</td><td>{entry.reason ?? "—"}</td></tr>)}</tbody></table></div>}</section>
    </div>}
    {suspending && <SuspensionDialog participantId={participantId} capability={suspending} sellerPath={suspending.capability === "seller"} onClose={() => setSuspending(null)} onSaved={() => done(`${titleCase(suspending.capability)} suspended.`)} />}
    {restoring && <ConfirmDialog title={`Restore ${titleCase(restoring.capability)}?`} confirmLabel="Restore capability" onClose={() => setRestoring(null)} onConfirm={async () => { if (restoring.capability === "seller") await setSellerSuspension(participantId); else await setCapabilitySuspension(participantId, restoring.capability); done(`${titleCase(restoring.capability)} restored.`); }} />}
    {reviewingAdmission && <AdmissionDialog participantId={participantId} capability={reviewingAdmission} markets={markets} onClose={() => setReviewingAdmission(null)} onSaved={() => done(`${titleCase(reviewingAdmission.capability)} admission updated.`)} />}
    {reviewingMobility && <MobilityDialog participantId={participantId} mobility={resource.data?.mobility ?? null} onClose={() => setReviewingMobility(false)} onSaved={() => done("Mobility Verification updated.")} />}
  </section>;
}

function AdmissionDialog({ participantId, capability, markets, onClose, onSaved }: { participantId: string; capability: ParticipantCapability; markets: string[]; onClose: () => void; onSaved: () => void }) {
  const [admission, setAdmission] = useState<"admitted" | "rejected">("admitted");
  const [marketId, setMarketId] = useState(markets[0] ?? "");
  const [reason, setReason] = useState("");
  const internalAdmission = capability.capability === "runner" && capability.runnerKind === "internal" && admission === "admitted";
  return <ConfirmDialog title={`Review ${titleCase(capability.capability)} admission`} confirmLabel="Save admission" onClose={onClose} onConfirm={async () => {
    if (internalAdmission && !marketId) throw new Error("Internal Runner admission requires a Market with an approved active pool membership.");
    await reviewCapabilityAdmission(participantId, capability.capability, {
      admission, ...(internalAdmission ? { marketId } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}),
    });
    onSaved();
  }}><div className="form-stack"><label>Decision<select autoFocus value={admission} onChange={(event) => setAdmission(event.target.value as typeof admission)}><option value="admitted">Admit</option><option value="rejected">Reject</option></select></label>{internalAdmission && <label>Market<select required value={marketId} onChange={(event) => setMarketId(event.target.value)}><option value="">Choose a Market</option>{markets.map((market) => <option key={market} value={market}>{market}</option>)}</select></label>}<label>Reason<textarea rows={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label></div></ConfirmDialog>;
}

function MobilityDetail({ mobility }: { mobility: MobilityVerification }) {
  const [now] = useState(Date.now);
  const due = mobility.revalidationDueAt;
  const threshold = due ? revalidationThreshold(due, now) : null;
  return <><DetailGrid><DetailRow label="Transport">{titleCase(mobility.transportMode)}</DetailRow><DetailRow label="Status"><StatusBadge status={mobility.status} /></DetailRow><DetailRow label="Reviewed by">{mobility.reviewedBy ?? "—"}</DetailRow><DetailRow label="Reviewed">{dateTime(mobility.reviewedAt)}</DetailRow><DetailRow label="Revalidation">{dateTime(due)}</DetailRow><DetailRow label="Deadline">{due ? relativeTime(due) : "—"}</DetailRow></DetailGrid>{threshold && <div className="failure-box" role="alert"><ShieldCheck size={17} /><div><strong>{threshold === "overdue" ? "Revalidation overdue" : `${threshold} revalidation alert`}</strong><p>{dateTime(due)}</p></div></div>}<EvidenceList refs={mobility.evidenceRefs} /></>;
}

function SuspensionDialog({ participantId, capability, sellerPath, onClose, onSaved }: { participantId: string; capability: ParticipantCapability; sellerPath: boolean; onClose: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState("");
  return <ConfirmDialog destructive title={`Suspend ${titleCase(capability.capability)}?`} description={sellerPath ? "New Seller work stops across all Stores. Accepted Products and in-flight Runs remain for explicit handling." : "Only this capability is suspended."} confirmLabel="Suspend capability" onClose={onClose} onConfirm={async () => { if (!reason.trim()) throw new Error("Suspension reason is required."); if (sellerPath) await setSellerSuspension(participantId, reason.trim()); else await setCapabilitySuspension(participantId, capability.capability, reason.trim()); onSaved(); }}><label className="dialog-field">Reason<textarea autoFocus required rows={4} maxLength={sellerPath ? 2000 : 500} value={reason} onChange={(event) => setReason(event.target.value)} /></label></ConfirmDialog>;
}

function MobilityDialog({ participantId, mobility, onClose, onSaved }: { participantId: string; mobility: MobilityVerification | null; onClose: () => void; onSaved: () => void }) {
  const [transportMode, setTransportMode] = useState<MobilityVerification["transportMode"]>(mobility?.transportMode ?? "motorcycle");
  const [status, setStatus] = useState<"approved" | "rejected" | "revoked">("approved");
  const [evidence, setEvidence] = useState(mobility?.evidenceRefs.join("\n") ?? "");
  const [due, setDue] = useState(localInput(mobility?.revalidationDueAt));
  const [minimum] = useState(() => localInput(Date.now()));
  return <ConfirmDialog title="Review Mobility Verification" confirmLabel="Save review" onClose={onClose} onConfirm={async () => { const evidenceRefs = lines(evidence); await reviewMobility(participantId, { transportMode, status, evidenceRefs, ...(status === "approved" ? { revalidationDueAt: timestamp(due, "Revalidation deadline") } : {}) }); onSaved(); }}><div className="form-stack"><label>Transport mode<select value={transportMode} onChange={(event) => setTransportMode(event.target.value as MobilityVerification["transportMode"])}>{["walking", "bicycle", "motorcycle", "car"].map((mode) => <option key={mode}>{mode}</option>)}</select></label><label>Decision<select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="revoked">Revoked</option></select></label><label>Evidence references<textarea rows={4} value={evidence} onChange={(event) => setEvidence(event.target.value)} required={status === "approved"} /></label>{status === "approved" && <label>Revalidation deadline<input type="datetime-local" required min={minimum} value={due} onChange={(event) => setDue(event.target.value)} /></label>}</div></ConfirmDialog>;
}
