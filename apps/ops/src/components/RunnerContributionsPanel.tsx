import { useState } from "react";
import { EmptyState, ErrorState, LoadingState, RefreshButton, SelectField, StatusBadge } from "./ops";
import { addQuery, dateTime, money } from "../lib/format";
import { useResource } from "../hooks/use-resource";
import type { RunnerContribution, RunnerPool } from "../lib/types";

export default function RunnerContributionsPanel({ pool }: { pool: RunnerPool }) {
  const [choice, setChoice] = useState({ poolId: "", runnerId: "" });
  const runnerId = choice.poolId === pool.id && pool.members.some((member) => member.runnerId === choice.runnerId) ? choice.runnerId : pool.members[0]?.runnerId ?? "";
  const resource = useResource<{ items: RunnerContribution[]; total: number }>(runnerId ? addQuery("/ops/api/runner-contributions", { runnerId, poolId: pool.id }) : null);

  return <section className="detail-section"><div className="detail-section-heading"><h3>Runner Contributions</h3>{runnerId && <RefreshButton loading={resource.loading} onClick={resource.refresh} />}</div>
    {pool.members.length === 0 ? <EmptyState title="No Runner Contributions without a pool member" /> : <>
      <SelectField label="Runner" value={runnerId} onChange={(value) => setChoice({ poolId: pool.id, runnerId: value })}>{pool.members.map((member) => <option key={member.runnerId} value={member.runnerId}>{member.runnerId}</option>)}</SelectField>
      {resource.loading && <LoadingState label="Loading Runner Contributions…" />}
      {resource.error && <ErrorState title="Runner Contributions unavailable" error={resource.error} onRetry={resource.refresh} />}
      {resource.data?.items.length === 0 && <EmptyState title="No Runner Contributions recorded" />}
      {(resource.data?.items.length ?? 0) > 0 && <div className="table-scroll"><table className="data-table contribution-table"><thead><tr><th>Run</th><th>Amount</th><th>Dispatch</th><th>Manual payable</th><th>Closed</th></tr></thead><tbody>{resource.data?.items.map((contribution) => <tr key={`${contribution.settlementRecordId}-${contribution.runId}`}><td><strong>{contribution.runId}</strong><span className="cell-subtitle">{contribution.settlementRecordId}</span></td><td className="money-cell">{money(contribution.amountKobo)}</td><td>{contribution.dispatchStatus ? <StatusBadge status={contribution.dispatchStatus} /> : "—"}</td><td>{contribution.platformDeliveryPayableStatus ? <StatusBadge status={contribution.platformDeliveryPayableStatus} label={`${contribution.platformDeliveryPayableId ?? "Payable"} · ${contribution.platformDeliveryPayableStatus}`} /> : "—"}</td><td>{dateTime(contribution.closedAt)}</td></tr>)}</tbody></table></div>}
    </>}
  </section>;
}
