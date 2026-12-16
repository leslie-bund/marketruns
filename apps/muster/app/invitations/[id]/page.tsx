"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";

export default function InvitationPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function accept() {
    setPending(true); setError("");
    try {
      const response = await fetch("/api/invitations", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ invitationId: params.id }) });
      const body = await response.json().catch(() => ({})) as { message?: string; error?: string };
      if (!response.ok) throw new Error(body.message ?? body.error ?? "Invitation could not be accepted.");
      router.replace("/members"); router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Invitation could not be accepted."); }
    finally { setPending(false); }
  }
  return <main className="invitation-page"><section className="auth-card"><span className="brand-mark">m</span><span className="eyebrow">OPERATOR INVITATION</span><h1>You’ve been invited to Muster.</h1><p>Sign in with the invited email address, then accept this invitation to join the operator business.</p><button className="button full" onClick={() => void accept()} disabled={pending}>{pending ? "Accepting…" : "Accept invitation"}</button>{error && <div className="form-result error" role="alert">{error}<p>If you are not signed in, use the invited email first.</p></div>}<Link className="button secondary full" href={`/sign-in?callbackURL=${encodeURIComponent(`/invitations/${params.id}`)}`}>Sign in with the invited email</Link></section></main>;
}
