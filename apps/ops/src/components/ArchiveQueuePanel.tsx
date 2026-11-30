import { useState } from "react";
import { CopyValue, EmptyState, ErrorState, LoadingState, Pager, RefreshButton, SelectField, StatusBadge } from "./ops";
import { useResource } from "../hooks/use-resource";
import { addQuery, dateTime, relativeTime } from "../lib/format";
import type { ArchiveQueueResponse, ArchiveQueueStatus } from "../lib/types";

export default function ArchiveQueuePanel() {
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const pageSize = 50;
  const resource = useResource<ArchiveQueueResponse>(addQuery("/ops/api/admin/archive-queue", { status: status || undefined, limit: pageSize, offset: page * pageSize }));
  const summary = resource.data?.summary;

  return <section className="content-section">
    <div className="section-heading inline"><div><h2>Archive consumer receipts</h2></div><RefreshButton loading={resource.loading} onClick={resource.refresh} /></div>
    <div className="metric-grid four">
      <div className="metric-card"><div><span>Persisted</span><StatusBadge status="persisted" /></div><strong>{summary?.persisted ?? "—"}</strong></div>
      <div className="metric-card attention"><div><span>Retrying</span><StatusBadge status="retrying" /></div><strong>{summary?.retrying ?? "—"}</strong></div>
      <div className="metric-card"><div><span>Received</span><StatusBadge status="received" /></div><strong>{summary?.received ?? "—"}</strong></div>
      <div className="metric-card"><div><span>Rejected</span><StatusBadge status="rejected" /></div><strong>{summary?.rejected ?? "—"}</strong></div>
    </div>
    <section className="filter-bar"><SelectField label="Receipt status" value={status} onChange={setStatus}><option value="">All receipts</option>{(["received", "persisted", "retrying", "rejected"] as ArchiveQueueStatus[]).map((value) => <option key={value} value={value}>{value}</option>)}</SelectField></section>
    {resource.loading && <LoadingState label="Loading archive queue receipts…" />}
    {resource.error && <ErrorState title="Queue activity unavailable" error={resource.error} onRetry={resource.refresh} />}
    {!resource.loading && !resource.error && resource.data?.items.length === 0 && <EmptyState title="No queue receipts found" />}
    {resource.data && resource.data.items.length > 0 && <div className="table-scroll"><table className="data-table"><thead><tr><th>Message</th><th>Status</th><th>Attempts</th><th>Last update</th><th>Completed</th><th>Error</th></tr></thead><tbody>{resource.data.items.map((message) => <tr key={message.id}><td><CopyValue value={message.id} /><span className="cell-subtitle">{message.eventType}{message.requestId ? ` · ${message.requestId}` : ""}</span></td><td><StatusBadge status={message.status} /></td><td>{message.attempts}</td><td title={dateTime(message.updatedAt)}>{relativeTime(message.updatedAt)}</td><td>{dateTime(message.completedAt)}</td><td className="memo-cell">{message.error ?? "—"}</td></tr>)}</tbody></table></div>}
    <Pager data={resource.data} page={page} setPage={setPage} pageSize={pageSize} />
  </section>;
}
