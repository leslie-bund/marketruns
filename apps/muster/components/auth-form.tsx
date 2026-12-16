"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { participantAuthClient } from "../src/lib/auth-client";

export function AuthForm({ mode }: { mode: "sign-in" | "sign-up" }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const callbackURL = searchParams.get("callbackURL") ?? "/dashboard";
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function passwordSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending("password"); setError(""); setMessage("");
    try {
      if (mode === "sign-up") await participantAuthClient.signUpEmail(String(form.get("name")), email, String(form.get("password")), callbackURL);
      else await participantAuthClient.signInEmail(email, String(form.get("password")), callbackURL);
      router.replace(callbackURL); router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Authentication failed."); }
    finally { setPending(""); }
  }

  async function magicLink() {
    setPending("magic"); setError(""); setMessage("");
    try { await participantAuthClient.magicLink(email, callbackURL); setMessage("Check your email for a sign-in link. The link expires in ten minutes."); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Magic-link delivery is unavailable."); }
    finally { setPending(""); }
  }

  async function social(provider: "google" | "apple") {
    setPending(provider); setError("");
    try {
      const result = await participantAuthClient.social(provider, callbackURL) as { url?: string };
      if (result.url) window.location.assign(result.url);
      else { router.replace(callbackURL); router.refresh(); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : `${provider} sign-in is unavailable.`); setPending(""); }
  }

  return <div className="auth-card">
    <span className="eyebrow">{mode === "sign-up" ? "CREATE CREDENTIAL ACCESS" : "WELCOME BACK"}</span>
    <h1>{mode === "sign-up" ? "Start operating with Muster." : "Sign in to your workspace."}</h1>
    <p>{mode === "sign-up" ? "Create a credential account, then accept an operator business invitation." : "Use your email credential, a magic link, or a configured social provider."}</p>
    <form className="stack-form" onSubmit={passwordSubmit}>
      {mode === "sign-up" && <label>Your name<input name="name" autoComplete="name" required minLength={1} maxLength={120} /></label>}
      <label>Email address<input name="email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      <label>Password<input name="password" type="password" autoComplete={mode === "sign-up" ? "new-password" : "current-password"} required minLength={12} /><small>At least 12 characters.</small></label>
      <button className="button full" disabled={Boolean(pending)}>{pending === "password" ? "Please wait…" : mode === "sign-up" ? "Create account" : "Sign in with password"}</button>
    </form>
    <div className="auth-divider"><span>or</span></div>
    <button className="button secondary full" disabled={Boolean(pending) || !email} onClick={() => void magicLink()}>{pending === "magic" ? "Requesting link…" : "Email me a magic link"}</button>
    <div className="social-row"><button className="button secondary" disabled={Boolean(pending)} onClick={() => void social("google")}>Continue with Google</button><button className="button secondary" disabled={Boolean(pending)} onClick={() => void social("apple")}>Continue with Apple</button></div>
    {message && <p className="form-message success" role="status">{message}</p>}{error && <p className="form-message error" role="alert">{error}</p>}
    <p className="auth-switch">{mode === "sign-up" ? "Already have an account?" : "New to Muster?"} <Link href={mode === "sign-up" ? "/sign-in" : "/sign-up"}>{mode === "sign-up" ? "Sign in" : "Create an account"}</Link></p>
    <small className="auth-footnote">Credential access does not verify a legal identity or authorize an edge operation. Membership and point permissions still apply.</small>
  </div>;
}
