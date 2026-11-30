import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import ConfirmDialog from "./ConfirmDialog";
import { ActionNotice, EmptyState, ErrorState, LoadingState, RefreshButton, StatusBadge } from "./ops";
import { dateTime, titleCase } from "../lib/format";
import { updateTransportVerificationPolicy } from "../lib/ops-api";
import { useResource } from "../hooks/use-resource";
import type { OpsMarket, TransportMode, TransportVerificationPolicy } from "../lib/types";

const transportModes: TransportMode[] = ["walking", "bicycle", "motorcycle", "car"];

export default function TransportPolicyPanel({ market, canManage }: { market: OpsMarket; canManage: boolean }) {
  const resource = useResource<{ items: TransportVerificationPolicy[] }>(`/ops/api/transport-verification-policies?marketId=${encodeURIComponent(market.id)}`);
  const [changing, setChanging] = useState<{ transportMode: TransportMode; requiresMobilityVerification: boolean } | null>(null);
  const [notice, setNotice] = useState("");

  return <section className="detail-section transport-policy"><div className="detail-section-heading"><h3>Mobility Verification policy</h3><RefreshButton loading={resource.loading} onClick={resource.refresh} /></div><ActionNotice message={notice} />
    {resource.loading && <LoadingState label="Loading transport policy…" />}
    {resource.error && <ErrorState title="Transport policy unavailable" error={resource.error} onRetry={resource.refresh} />}
    {resource.data && <div className="policy-list">{transportModes.map((transportMode) => {
      const policy = resource.data?.items.find((item) => item.transportMode === transportMode);
      const required = policy?.requiresMobilityVerification ?? false;
      return <div key={transportMode}><div><strong>{titleCase(transportMode)}</strong><span>{policy ? `${policy.updatedBy} · ${dateTime(policy.updatedAt)}` : "No verification requirement"}</span></div><StatusBadge status={required ? "required" : "not-required"} />{canManage && <button className="secondary-button compact-button" type="button" onClick={() => setChanging({ transportMode, requiresMobilityVerification: !required })}><ShieldCheck size={14} />{required ? "Remove requirement" : "Require verification"}</button>}</div>;
    })}</div>}
    {!resource.loading && !resource.error && !resource.data && <EmptyState title="Transport policy unavailable" />}
    {changing && <ConfirmDialog title={`${changing.requiresMobilityVerification ? "Require" : "Remove"} ${titleCase(changing.transportMode)} verification?`} confirmLabel="Save policy" onClose={() => setChanging(null)} onConfirm={async () => { await updateTransportVerificationPolicy(market.id, changing.transportMode, changing.requiresMobilityVerification); setNotice(`${titleCase(changing.transportMode)} policy updated.`); setChanging(null); resource.refresh(); }} />}
  </section>;
}
