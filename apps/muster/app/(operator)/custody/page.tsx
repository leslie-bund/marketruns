"use client";

import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useOperator } from "../../../components/operator-context";
import { operatorCapture, operatorPost } from "../../../src/lib/operator-api";
import { canConfirmCustody, type CustodyCapture } from "../../../src/lib/custody-workflow";
import {
  CustodyEventSchema,
  CustodyVerificationSchema,
  IssuedCustodyChallengeSchema,
  type CustodyEvent,
  type CustodyProof,
  type CustodyVerification,
  type IssuedCustodyChallenge,
} from "../../../src/lib/logistics";
import { PageHeader, Status, formatDate } from "../../../components/ui";
import { ScopeRequired } from "../../../components/use-live-resource";

const actions = ["pickup", "sortation-receipt", "load", "consolidation-receipt", "delivery", "collection"] as const;

function ids(values: FormData, field: string): string[] {
  return String(values.get(field) ?? "").split(/[\n,]/).map((value) => value.trim()).filter(Boolean);
}

export default function CustodyPage() {
  const { scope, can } = useOperator();
  const [pending, setPending] = useState<"challenge" | "verify" | "confirm" | "">("");
  const [error, setError] = useState("");
  const [challenge, setChallenge] = useState<IssuedCustodyChallenge | null>(null);
  const [verification, setVerification] = useState<CustodyVerification | null>(null);
  const [confirmation, setConfirmation] = useState<CustodyEvent | null>(null);
  const [proofKind, setProofKind] = useState<CustodyProof["kind"]>("qr");
  const [qrPayload, setQrPayload] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [shortCode, setShortCode] = useState("");
  const [capture, setCapture] = useState<CustodyCapture | null>(null);
  const [connectivity, setConnectivity] = useState<"online" | "offline">("online");
  const confirmationKey = useRef<string | null>(null);
  const captureVersion = useRef(0);
  const photoInput = useRef<HTMLInputElement>(null);
  const allowed = can("custody:confirm");

  function currentProof(): CustodyProof {
    return proofKind === "qr"
      ? { kind: "qr", payload: qrPayload.trim() }
      : { kind: "short-code", challengeId: challengeId.trim(), code: shortCode.trim() };
  }

  function proofChanged() {
    setVerification(null); setConfirmation(null); setError("");
  }

  function clearCapture() {
    captureVersion.current += 1;
    setCapture(null); confirmationKey.current = null;
    if (photoInput.current) photoInput.current.value = "";
  }

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope) return;
    const values = new FormData(event.currentTarget);
    const productIds = ids(values, "productIds");
    const cartIds = ids(values, "cartIds");
    const palletIds = ids(values, "palletIds");
    setPending("challenge"); setError(""); setChallenge(null); setVerification(null); setConfirmation(null); clearCapture();
    try {
      const result = await operatorPost("custody-challenge", scope, {
        action: values.get("action"),
        subjects: {
          ...(productIds.length ? { productIds } : {}),
          ...(cartIds.length ? { cartIds } : {}),
          ...(palletIds.length ? { palletIds } : {}),
        },
        ...(values.get("tripId") ? { tripId: values.get("tripId") } : {}),
      }, IssuedCustodyChallengeSchema);
      setChallenge(result); setQrPayload(result.qrPayload); setChallengeId(result.challengeId); setShortCode(result.code); setProofKind("qr");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Custody challenge issuance failed."); }
    finally { setPending(""); }
  }

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope) return;
    setPending("verify"); setError(""); setConfirmation(null);
    try {
      const result = await operatorPost("custody-verify", scope, { proof: currentProof() }, CustodyVerificationSchema);
      setVerification(result);
    } catch (cause) { setVerification(null); setError(cause instanceof Error ? cause.message : "Custody proof verification failed."); }
    finally { setPending(""); }
  }

  async function captureChanged(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const version = ++captureVersion.current;
    confirmationKey.current = null;
    setConfirmation(null); setError("");
    if (!file || !scope) {
      setCapture(null);
      return;
    }
    setCapture({ name: file.name, status: "uploading" });
    try {
      const uploaded = await operatorCapture(scope, file);
      if (captureVersion.current !== version) return;
      setCapture({ name: file.name, status: "ready", ref: uploaded.ref, capturedAt: uploaded.capturedAt });
      confirmationKey.current = crypto.randomUUID();
    } catch (cause) {
      if (captureVersion.current !== version) return;
      setCapture({
        name: file.name,
        status: "failed",
        error: cause instanceof Error ? cause.message : "Private evidence upload failed.",
      });
    }
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope || !verification || capture?.status !== "ready") return;
    setPending("confirm"); setError("");
    const key = confirmationKey.current ?? crypto.randomUUID();
    confirmationKey.current = key;
    try {
      const result = await operatorPost(connectivity === "offline" ? "custody-pending" : "custody-confirm", scope, {
        proof: currentProof(),
        photos: [{ ref: capture.ref, capturedAt: capture.capturedAt }],
        connectivity,
      }, CustodyEventSchema, key);
      setConfirmation(result); confirmationKey.current = null;
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Custody confirmation failed. No local confirmation was recorded."); }
    finally { setPending(""); }
  }

  return <>
    <PageHeader eyebrow="VERIFIED CUSTODY" title="Evidence at every exchange." description="Issue an action-specific challenge, verify its QR payload or one-time code, then submit fresh photo evidence. Verification alone never confirms custody." />
    {!scope ? <ScopeRequired /> : <div className="custody-layout">
      <div className="custody-workflow">
        <section className="panel"><span className="eyebrow">01 · ISSUE CHALLENGE</span><h2>Bind action and subjects</h2><form className="stack-form" onSubmit={issue}><label>Custody action<select name="action" required defaultValue="sortation-receipt">{actions.map((action) => <option key={action} value={action}>{action}</option>)}</select></label><label>Cart IDs<textarea name="cartIds" rows={2} placeholder="One Cart ID per line" /></label><div className="field-row"><label>Product IDs<textarea name="productIds" rows={2} placeholder="Optional" /></label><label>Pallet IDs<textarea name="palletIds" rows={2} placeholder="Optional" /></label></div><label>Trip ID (optional)<input name="tripId" className="mono" maxLength={200} /></label><button className="button" disabled={pending !== "" || !allowed}>{pending === "challenge" ? "Issuing…" : "Issue custody challenge"}</button></form>{challenge && <div className="challenge-result" role="status"><span>One-time short code</span><strong className="short-code">{challenge.code}</strong><span>QR payload</span><code>{challenge.qrPayload}</code><small>Challenge {challenge.challengeId} · expires {formatDate(challenge.expiresAt)}</small></div>}</section>
        <section className="panel"><span className="eyebrow">02 · VERIFY PROOF</span><h2>Check without consuming</h2><form className="stack-form" onSubmit={verify}><label>Proof type<select value={proofKind} onChange={(event) => { setProofKind(event.target.value as CustodyProof["kind"]); proofChanged(); }}><option value="qr">QR payload</option><option value="short-code">8-character short code</option></select></label>{proofKind === "qr" ? <label>Scanned QR payload<textarea value={qrPayload} onChange={(event) => { setQrPayload(event.target.value); proofChanged(); }} required maxLength={4096} rows={3} /></label> : <><label>Challenge ID<input value={challengeId} onChange={(event) => { setChallengeId(event.target.value); proofChanged(); }} required className="mono" maxLength={200} /></label><label>One-time short code<input value={shortCode} onChange={(event) => { setShortCode(event.target.value.toUpperCase()); proofChanged(); }} required className="mono" minLength={8} maxLength={8} /></label></>}<button className="button secondary" disabled={pending !== "" || !allowed}>{pending === "verify" ? "Verifying…" : "Verify proof"}</button></form>{verification && <div className="form-result success" role="status"><strong>Proof valid; custody is not confirmed</strong><p>{verification.action} · expires {formatDate(verification.expiresAt)}</p></div>}</section>
        <section className="panel">
          <span className="eyebrow">03 · PHOTO-BACKED CONFIRMATION</span><h2>Confirm or record pending</h2>
          <form className="stack-form" onSubmit={confirm}>
            <label className="file-capture"><span>Fresh handoff photo</span><input ref={photoInput} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" required disabled={!allowed || pending === "confirm"} onChange={(event) => void captureChanged(event)} /><small>The selected image is uploaded to private edge storage. Only the edge-issued reference and server timestamp are used for custody.</small></label>
            {capture?.status === "uploading" && <p className="form-message" role="status">Uploading {capture.name} to private edge storage… Confirmation is disabled.</p>}
            {capture?.status === "ready" && <div className="form-result success" role="status"><strong>Private evidence upload complete</strong><p>{capture.name} · server captured {formatDate(capture.capturedAt)}</p><code className="mono">{capture.ref}</code></div>}
            {capture?.status === "failed" && <div className="form-result error" role="alert"><strong>Evidence upload failed; confirmation is disabled</strong><p>{capture.error}</p><p>Select the image again to retry. No custody event was recorded.</p></div>}
            <label>Connectivity<select value={connectivity} onChange={(event) => { setConnectivity(event.target.value as "online" | "offline"); setConfirmation(null); }}><option value="online">Online — confirm custody</option><option value="offline">Offline — pending sync only</option></select></label>
            <p className="form-message">Offline submission uses the pending endpoint and never displays confirmed custody. Photo upload and pending submission both require a reachable BFF; no local queue is created.</p>
            <button className="button" disabled={!canConfirmCustody({ allowed, verified: Boolean(verification), capture, pending: pending !== "", confirmed: confirmation?.state === "confirmed" })}>{pending === "confirm" ? "Submitting evidence…" : capture?.status === "uploading" ? "Uploading photo…" : connectivity === "offline" ? "Record pending custody" : "Confirm custody with photo"}</button>
          </form>
          {confirmation && <div className={`form-result ${confirmation.state === "confirmed" ? "success" : "pending-result"}`} role="status"><strong>{confirmation.state === "confirmed" ? "Edge confirmation accepted" : "Pending sync only — not confirmed"}</strong><p className="mono">{confirmation.eventId}</p><p><Status value={confirmation.state} /> · {confirmation.action} · {formatDate(confirmation.recordedAt)}</p></div>}
        </section>
      </div>
      <aside className="panel custody-rules"><span className="eyebrow">NON-NEGOTIABLE</span><h2>A challenge alone is not a handoff.</h2><ol><li><span>01</span><div><strong>Bind the exchange</strong><p>The edge authorizes the action, subjects, Trip, and Point Role.</p></div></li><li><span>02</span><div><strong>Verify, then capture</strong><p>A valid QR or code only unlocks the evidence step. Capture a new photo after challenge issuance.</p></div></li><li><span>03</span><div><strong>Let the edge decide</strong><p>Only a returned confirmed event is a handoff. Offline responses remain pending.</p></div></li></ol>{!allowed && <p className="form-message error">A receiver, manager, or owner Point Role is required.</p>}{error && <div className="form-result error" role="alert"><strong>No local custody state was changed</strong><p>{error}</p></div>}</aside>
    </div>}
  </>;
}
