"use client";

import { useEffect, useState } from "react";
import { formatDate } from "./ui";
import { operatorGet, operatorPost, type OperatorScope } from "../src/lib/operator-api";
import type { CustodyCapture } from "../src/lib/custody-workflow";
import {
  LinkedCaptureSchema,
  type LinkedCapture,
} from "../src/lib/logistics";

export default function LinkedCaptureField({
  scope,
  subjectKind,
  subjectId,
  label,
  disabled,
  value,
  onChange,
  onError,
}: {
  scope: OperatorScope;
  subjectKind: LinkedCapture["subjectKind"];
  subjectId: string;
  label: string;
  disabled: boolean;
  value: CustodyCapture | null;
  onChange: (capture: CustodyCapture | null) => void;
  onError: (message: string) => void;
}) {
  const [session, setSession] = useState<LinkedCapture | null>(null);
  const [creating, setCreating] = useState(false);
  const [copying, setCopying] = useState(false);
  const current = session?.subjectKind === subjectKind && session.subjectId === subjectId ? session : null;

  useEffect(() => {
    if (!current || current.status !== "pending" || current.expiresAt <= Date.now()) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const next = await operatorGet(`linked-capture-status?captureId=${encodeURIComponent(current.captureId)}`, scope, LinkedCaptureSchema);
        if (!active) return;
        setSession(next);
        if (next.status === "captured" && next.captureRef && next.capturedAt !== null) {
          onChange({ name: "Linked mobile photo", status: "ready", ref: next.captureRef, capturedAt: next.capturedAt });
        }
      } catch (cause) {
        if (active) onError(cause instanceof Error ? cause.message : "Linked capture status could not be refreshed.");
      }
    }, 1000);
    return () => { active = false; clearTimeout(timer); };
  }, [current, onChange, onError, scope]);

  async function create() {
    setCreating(true);
    onError("");
    onChange(null);
    try {
      const created = await operatorPost("linked-capture-create", scope, { subjectKind, subjectId }, LinkedCaptureSchema);
      setSession(created);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "The mobile capture link could not be created.");
    } finally { setCreating(false); }
  }

  async function copyLink() {
    if (!current?.captureUrl) return;
    setCopying(true);
    onError("");
    try {
      await navigator.clipboard.writeText(current.captureUrl);
    } catch {
      onError("Copy the link from a browser with clipboard permission, or use Share link.");
    } finally { setCopying(false); }
  }

  async function shareLink() {
    if (!current?.captureUrl) return;
    onError("");
    try {
      await navigator.share({ title: label, text: "Open this one-time link in Market Runs to capture fresh evidence.", url: current.captureUrl });
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      onError(cause instanceof Error ? cause.message : "The capture link could not be shared.");
    }
  }

  return <div className="linked-capture-field">
    <span>{label}</span>
    <small>Uses a fresh camera photo from the operator’s linked Market Runs mobile session. Desktop uploads are not accepted.</small>
    {!current && !value ? <button className="button secondary" type="button" disabled={disabled || creating} onClick={() => void create()}>{creating ? "Creating one-time link…" : "Create mobile capture link"}</button> : null}
    {current?.status === "pending" && current.expiresAt > Date.now() ? <div className="form-result pending-result" role="status">
      <strong>Waiting for the linked phone</strong>
      <p>Open the one-time Market Runs app link and take the photo by {formatDate(current.expiresAt)}.</p>
      <div className="inline-actions"><button className="button secondary" type="button" disabled={copying} onClick={() => void copyLink()}>{copying ? "Copying…" : "Copy mobile capture link"}</button>{typeof navigator !== "undefined" && typeof navigator.share === "function" ? <button className="button secondary" type="button" onClick={() => void shareLink()}>Share link</button> : null}</div>
    </div> : null}
    {value?.status === "ready" ? <div className="form-result success" role="status"><strong>Linked mobile evidence ready</strong><p>Captured by the linked Participant · {formatDate(value.capturedAt)}</p></div> : null}
    {current && current.expiresAt <= Date.now() && value?.status !== "ready" ? <p className="form-message error">This capture link expired. Create a fresh link.</p> : null}
  </div>;
}
