import type { ReactNode } from "react";
import { OperatorProvider } from "../../components/operator-context";
import { OperatorShell } from "../../components/operator-shell";

export default function OperatorLayout({ children }: { children: ReactNode }) {
  return <OperatorProvider><OperatorShell>{children}</OperatorShell></OperatorProvider>;
}
