import { Suspense } from "react";
import { AuthForm } from "../../components/auth-form";
import { AuthLayout } from "../../components/auth-layout";

export default function SignUpPage() {
  return <AuthLayout><Suspense fallback={<div className="auth-card">Loading sign up…</div>}><AuthForm mode="sign-up" /></Suspense></AuthLayout>;
}
