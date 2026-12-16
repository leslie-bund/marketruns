import Link from "next/link";
import type { ReactNode } from "react";

export function AuthLayout({ children }: { children: ReactNode }) {
  return <main className="auth-layout"><section className="auth-brand-panel"><Link className="operator-brand" href="/"><span className="brand-mark">m</span><span>muster<small>by market·runs</small></span></Link><div><span className="eyebrow">THE POINT WHERE MARKET RUNS COME TOGETHER</span><h2>Less chasing.<br />More certainty.</h2><p>One composed workspace for sortation, consolidation, verified custody, and Runner coordination.</p></div><div className="auth-principles"><span>Fresh evidence at handoff</span><span>Edge-authoritative operations</span><span>Purpose-built team roles</span></div></section><section className="auth-form-panel">{children}</section></main>;
}
