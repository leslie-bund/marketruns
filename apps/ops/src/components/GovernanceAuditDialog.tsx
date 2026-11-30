import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, EvidenceList, JsonBlock, LoadingState, StatusBadge } from "./ops";
import { dateTime, titleCase } from "../lib/format";
import { useResource } from "../hooks/use-resource";
import type { GovernanceAuditRecord } from "../lib/types";

export default function GovernanceAuditDialog({ entityType, entityId, onClose }: { entityType: string; entityId: string; onClose: () => void }) {
  const resource = useResource<{ items: GovernanceAuditRecord[] }>(`/ops/api/admin/governance-audit/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}><DialogContent className="settlement-dialog"><DialogHeader><DialogTitle>{titleCase(entityType)} audit</DialogTitle></DialogHeader>{resource.loading && <LoadingState label="Loading governance audit…" />}{resource.error && <ErrorState error={resource.error} onRetry={resource.refresh} />}{resource.data?.items.length === 0 && <EmptyState title="No audit records" />}<div className="audit-list">{resource.data?.items.map((record) => <article className="record-panel detail-stack" key={record.id}><div className="detail-title-row"><CopyValue value={record.id} /><StatusBadge status={record.action} /></div><DetailGrid><DetailRow label="Action">{titleCase(record.action)}</DetailRow><DetailRow label="Actor">{record.actorId}</DetailRow><DetailRow label="Occurred">{dateTime(record.occurredAt)}</DetailRow><DetailRow label="Entity">{record.entityId}</DetailRow></DetailGrid><EvidenceList refs={record.evidenceRefs} />{Object.keys(record.metadata).length > 0 && <JsonBlock value={record.metadata} />}</article>)}</div></DialogContent></Dialog>;
}
