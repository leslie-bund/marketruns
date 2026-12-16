import { Suspense } from "react";
import { AuthForm } from "../../components/auth-form";
import { AuthLayout } from "../../components/auth-layout";

export default function SignInPage() {
  return <AuthLayout><Suspense fallback={<div className="auth-card">Loading sign in…</div>}><AuthForm mode="sign-in" /></Suspense></AuthLayout>;
}
