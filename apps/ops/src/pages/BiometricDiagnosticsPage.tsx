import { useEffect, useState, type FormEvent } from "react";
import { ScanFace, ShieldAlert, Trash2 } from "lucide-react";
import ConfirmDialog from "../components/ConfirmDialog";
import { ActionNotice, CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, LoadingState, PageHeader, RefreshButton, StatusBadge } from "../components/ops";
import { dateTime, relativeTime } from "../lib/format";
import {
  biometricDiagnosticArtifactUrl, createBiometricDiagnostic, deleteBiometricDiagnosticImages,
  type BiometricDiagnosticScore, type BiometricDiagnosticSession,
} from "../lib/ops-api";
import { useResource } from "../hooks/use-resource";

function ScoreDetails({ label, score }: { label: string; score: BiometricDiagnosticScore | null }) {
  if (!score) return <DetailRow label={label}>—</DetailRow>;
  return <DetailRow label={label}><div className="diagnostic-score"><strong>{score.score.toFixed(4)}</strong><span>Threshold {score.threshold.toFixed(4)} · margin {score.scoreMinusThreshold >= 0 ? "+" : ""}{score.scoreMinusThreshold.toFixed(4)}</span><StatusBadge status={score.outcome} /></div></DetailRow>;
}
function DiagnosticImage({ session, artifact, label, input = false }: { session: BiometricDiagnosticSession; artifact: Parameters<typeof biometricDiagnosticArtifactUrl>[1]; label: string; input?: boolean }) {
  return <figure className={input ? "diagnostic-image model-input" : "diagnostic-image"}><img src={biometricDiagnosticArtifactUrl(session.id, artifact)} alt={label} loading="lazy" /><figcaption>{label}</figcaption></figure>;
}

export default function BiometricDiagnosticsPage() {
  const resource = useResource<{ sessions: BiometricDiagnosticSession[] }>("/ops/api/admin/biometric-diagnostics");
  const sessions = resource.data?.sessions ?? [];
  const [participantId, setParticipantId] = useState("");
  const [consent, setConsent] = useState(false);
  const [selectedIdState, setSelectedId] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [deleting, setDeleting] = useState(false);
  const selectedId = sessions.some((session) => session.id === selectedIdState) ? selectedIdState : sessions[0]?.id ?? "";
  const selected = sessions.find((session) => session.id === selectedId) ?? null;
  const active = selected?.status === "awaiting" || selected?.status === "processing";

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(resource.refresh, 2000);
    return () => window.clearInterval(timer);
  }, [active, resource.refresh]);

  const start = async (event: FormEvent) => {
    event.preventDefault(); if (!participantId.trim() || !consent) return;
    setBusy(true); setNotice("");
    try {
      const session = await createBiometricDiagnostic(participantId.trim());
      setSelectedId(session.id); setConsent(false); setNotice("Session started. Make one sign-in or recovery attempt within five minutes."); resource.refresh();
    } catch (reason) { setNotice(reason instanceof Error ? reason.message : "Could not start diagnostics."); }
    finally { setBusy(false); }
  };

  return <div className="page-stack">
    <PageHeader title="Biometric diagnostics" actions={<RefreshButton loading={resource.loading} onClick={resource.refresh} />} />
    <div className="safeguard-note page-note"><ShieldAlert size={18} /><p>Admin-only staging diagnostics. Source images and model inputs disappear after ten minutes; numeric results remain for seven days. No images enter application logs.</p></div>
    <ActionNotice message={notice} />
    <form className="record-panel diagnostic-start" onSubmit={start}>
      <label><span>Participant ID</span><input value={participantId} onChange={(event) => setParticipantId(event.target.value)} placeholder="participant-…" required /></label>
      <label className="diagnostic-consent"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /><span>I confirm that this participant explicitly agreed to temporary retention and authenticated Ops display of their next sign-in or recovery image alongside their enrollment image. They were told that images expire after ten minutes, numeric results remain for seven days, and this facility is staging/development only.</span></label>
      <button className="primary-button" type="submit" disabled={!participantId.trim() || !consent || busy}><ScanFace size={16} />{busy ? "Starting…" : "Start one-attempt diagnostic"}</button>
    </form>
    {resource.loading && <LoadingState label="Loading diagnostic sessions…" />}
    {resource.error && <ErrorState title="Biometric diagnostics unavailable" error={resource.error} onRetry={resource.refresh} />}
    {!resource.loading && !resource.error && <div className="master-detail-layout">
      <section className="record-panel master-panel"><div className="panel-heading"><div><h2>Recent sessions</h2><span>{sessions.length} retained result{sessions.length === 1 ? "" : "s"}</span></div></div>{sessions.length === 0 ? <EmptyState title="No diagnostic sessions" icon={<ScanFace size={24} />} /> : <div className="table-scroll"><table className="data-table"><thead><tr><th>Participant</th><th>Operation</th><th>Status</th><th>Outcome</th><th>Started</th></tr></thead><tbody>{sessions.map((session) => <tr key={session.id} className={selectedId === session.id ? "selected" : ""}><td><button className="record-link" type="button" onClick={() => setSelectedId(session.id)}>{session.participantId}</button><span className="cell-subtitle">{session.id}</span></td><td>{session.operation ?? "—"}</td><td><StatusBadge status={session.status} /></td><td>{session.outcome ?? "—"}</td><td title={dateTime(session.createdAt)}>{relativeTime(session.createdAt)}</td></tr>)}</tbody></table></div>}</section>
      <aside className="record-panel detail-panel diagnostic-detail"><div className="panel-heading"><div><h2>Comparison inspector</h2></div>{selected && <StatusBadge status={selected.status} />}</div>{!selected && <EmptyState title="Select a session" />}{selected && <div className="detail-stack">
        <div className="detail-title-row"><div><span className="subtle-label">Participant</span><CopyValue value={selected.participantId} /></div></div>
        <DetailGrid><DetailRow label="Session"><CopyValue value={selected.id} /></DetailRow><DetailRow label="Requested by">{selected.requestedBy}</DetailRow><DetailRow label="Operation">{selected.operation ?? "Waiting for capture"}</DetailRow><DetailRow label="Outcome">{selected.outcome ?? "—"}</DetailRow><DetailRow label="Model">{selected.modelVersion ?? "—"}</DetailRow><DetailRow label="Request"><CopyValue value={selected.requestId ?? "—"} /></DetailRow><DetailRow label="Started">{dateTime(selected.createdAt)}</DetailRow><DetailRow label="Capture deadline">{active ? relativeTime(selected.expiresAt) : dateTime(selected.expiresAt)}</DetailRow><DetailRow label="Metadata retained until">{dateTime(selected.metadataExpiresAt)}</DetailRow></DetailGrid>
        {active && <div className="safeguard-note"><ScanFace size={18} /><p>Keep this page open and make one {selected.operation ?? "sign-in or recovery"} attempt on the participant’s device. This page refreshes automatically.</p></div>}
        <ScoreDetails label="Liveness" score={selected.liveness} />
        {selected.liveness?.reason && <p className="record-memo">Liveness reason: {selected.liveness.reason}</p>}
        <ScoreDetails label="Face similarity" score={selected.faceMatch} />
        {selected.faceMatch && <p className="record-memo">Similarity band: {selected.faceMatch.similarityBucket}</p>}
        {selected.error && <div className="failure-box">{selected.error}</div>}
        {selected.imagesAvailable ? <><div className="inline-actions"><button className="danger-button compact-button" type="button" onClick={() => setDeleting(true)}><Trash2 size={15} />Delete images now</button><span className="cell-subtitle">Automatic deletion {relativeTime(selected.imagesExpireAt!)}</span></div><section className="detail-section"><h3>Source captures</h3><div className="diagnostic-image-grid"><DiagnosticImage session={selected} artifact="enrollment-source" label="Enrollment source" /><DiagnosticImage session={selected} artifact="authentication-source" label={`${selected.operation ?? "Authentication"} source`} /></div></section><section className="detail-section"><h3>Exact model inputs</h3><div className="diagnostic-image-grid inputs"><DiagnosticImage session={selected} artifact="enrollment-arcface" label="Enrollment · ArcFace 112×112" input /><DiagnosticImage session={selected} artifact="authentication-arcface" label="Authentication · ArcFace 112×112" input /><DiagnosticImage session={selected} artifact="authentication-liveness" label="Authentication · MiniFASNet 80×80" input /></div></section></> : selected.completedAt && <EmptyState title="Diagnostic images expired or were deleted" />}
      </div>}</aside>
    </div>}
    {deleting && selected && <ConfirmDialog destructive title="Delete diagnostic images now?" description="This removes the temporary diagnostic source and model-input images. Numeric results remain available until metadata expiry. The retained enrollment object is not deleted." confirmLabel="Delete images" onClose={() => setDeleting(false)} onConfirm={async () => { await deleteBiometricDiagnosticImages(selected.id); setDeleting(false); setNotice("Diagnostic images deleted. Numeric results remain available."); resource.refresh(); }} />}
  </div>;
}
