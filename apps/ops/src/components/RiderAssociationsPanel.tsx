import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import ConfirmDialog from "./ConfirmDialog";
import { ActionNotice, CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, LoadingState, RefreshButton, SearchField, SelectField, StatusBadge } from "./ops";
import { addQuery, dateTime, includesQuery } from "../lib/format";
import { createRiderAssociation, endRiderAssociation, updateRiderAssociation, type RiderAssociationInput } from "../lib/ops-api";
import { useResource } from "../hooks/use-resource";
import type { RiderAssociation } from "../lib/types";

export default function RiderAssociationsPanel({ canManage }: { canManage: boolean }) {
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [selectedState, setSelectedState] = useState("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [ending, setEnding] = useState(false);
  const [notice, setNotice] = useState("");
  const resource = useResource<{ items: RiderAssociation[] }>(addQuery("/ops/api/rider-associations", { status: status || undefined }));
  const items = (resource.data?.items ?? []).filter((association) => includesQuery([
    association.id, association.legalName, association.contractRef, association.contactName, association.contactEmail,
  ], query));
  const selectedId = items.some((association) => association.id === selectedState) ? selectedState : items[0]?.id ?? "";
  const selected = items.find((association) => association.id === selectedId) ?? null;
  const saved = (message: string) => {
    setCreating(false);
    setEditing(false);
    setEnding(false);
    setNotice(message);
    resource.refresh();
  };

  return <section className="record-panel governance-panel">
    <div className="panel-heading"><div><h2>Rider Associations</h2><span>{resource.data?.items.length ?? 0} registry records</span></div><div className="inline-actions">{canManage && <button className="primary-button compact-button" type="button" onClick={() => setCreating(true)}><Plus size={15} />Create association</button>}<RefreshButton loading={resource.loading} onClick={resource.refresh} /></div></div>
    <ActionNotice message={notice} />
    <section className="filter-bar"><SearchField value={query} onChange={setQuery} placeholder="Association, contract, or contact" /><SelectField label="Status" value={status} onChange={setStatus}><option value="">All statuses</option><option value="contracted">Contracted</option><option value="suspended">Suspended</option><option value="ended">Ended</option></SelectField></section>
    {resource.loading && <LoadingState label="Loading Rider Associations…" />}
    {resource.error && <ErrorState title="Rider Associations unavailable" error={resource.error} onRetry={resource.refresh} />}
    {!resource.loading && !resource.error && <div className="master-detail-layout association-layout">
      <div className="governance-list">{items.length === 0 ? <EmptyState title="No Rider Associations found" /> : items.map((association) => <button type="button" key={association.id} className={selectedId === association.id ? "selected" : ""} onClick={() => setSelectedState(association.id)}><div><strong>{association.legalName}</strong><span>{association.id}</span></div><StatusBadge status={association.status} /></button>)}</div>
      <div className="governance-detail">{!selected ? <EmptyState title="Select a Rider Association" /> : <div className="detail-stack"><div className="detail-title-row"><div><h3 className="detail-market-name">{selected.legalName}</h3><CopyValue value={selected.id} /></div>{canManage && <div className="inline-actions"><button className="icon-button" type="button" aria-label="Edit association" onClick={() => setEditing(true)}><Pencil size={15} /></button>{selected.status !== "ended" && <button className="icon-button danger-icon" type="button" aria-label="End association" onClick={() => setEnding(true)}><Trash2 size={15} /></button>}</div>}</div><DetailGrid><DetailRow label="Status"><StatusBadge status={selected.status} /></DetailRow><DetailRow label="Contract reference">{selected.contractRef}</DetailRow><DetailRow label="Contact">{selected.contactName}</DetailRow><DetailRow label="Phone">{selected.contactPhone}</DetailRow><DetailRow label="Email">{selected.contactEmail ?? "—"}</DetailRow><DetailRow label="Updated">{dateTime(selected.updatedAt)}</DetailRow></DetailGrid></div>}</div>
    </div>}
    {creating && <AssociationFormDialog onClose={() => setCreating(false)} onSaved={(association) => saved(`${association.legalName} was created.`)} />}
    {editing && selected && <AssociationFormDialog association={selected} onClose={() => setEditing(false)} onSaved={(association) => saved(`${association.legalName} was updated.`)} />}
    {ending && selected && <ConfirmDialog destructive title={`End ${selected.legalName}?`} description="The association becomes ended. Its applications, pools, and operational history remain recorded." confirmLabel="End association" onClose={() => setEnding(false)} onConfirm={async () => { await endRiderAssociation(selected.id); saved(`${selected.legalName} was ended.`); }} />}
  </section>;
}

function AssociationFormDialog({ association, onClose, onSaved }: { association?: RiderAssociation; onClose: () => void; onSaved: (association: RiderAssociation) => void }) {
  const [legalName, setLegalName] = useState(association?.legalName ?? "");
  const [contractRef, setContractRef] = useState(association?.contractRef ?? "");
  const [contactName, setContactName] = useState(association?.contactName ?? "");
  const [contactPhone, setContactPhone] = useState(association?.contactPhone ?? "");
  const [contactEmail, setContactEmail] = useState(association?.contactEmail ?? "");
  const [status, setStatus] = useState<RiderAssociation["status"]>(association?.status ?? "contracted");

  return <ConfirmDialog title={association ? `Edit ${association.legalName}` : "Create a Rider Association"} confirmLabel={association ? "Save association" : "Create association"} onClose={onClose} onConfirm={async () => {
    const input: RiderAssociationInput = {
      legalName: legalName.trim(), contractRef: contractRef.trim(), contactName: contactName.trim(), contactPhone: contactPhone.trim(),
      ...(contactEmail.trim() ? { contactEmail: contactEmail.trim() } : {}), status,
    };
    if (!input.legalName || !input.contractRef || !input.contactName || !input.contactPhone) throw new Error("Legal name, contract reference, contact name, and phone are required.");
    const saved = association ? await updateRiderAssociation(association.id, input) : await createRiderAssociation(input);
    onSaved(saved);
  }}><div className="form-stack">
    <label>Legal name<input autoFocus required maxLength={200} value={legalName} onChange={(event) => setLegalName(event.target.value)} /></label>
    <label>Contract reference<input required maxLength={2048} value={contractRef} onChange={(event) => setContractRef(event.target.value)} /></label>
    <label>Contact name<input required maxLength={120} value={contactName} onChange={(event) => setContactName(event.target.value)} /></label>
    <label>Contact phone<input required maxLength={40} value={contactPhone} onChange={(event) => setContactPhone(event.target.value)} /></label>
    <label>Contact email<input type="email" value={contactEmail} onChange={(event) => setContactEmail(event.target.value)} /></label>
    <label>Status<select value={status} onChange={(event) => setStatus(event.target.value as RiderAssociation["status"])}><option value="contracted">Contracted</option><option value="suspended">Suspended</option><option value="ended">Ended</option></select></label>
  </div></ConfirmDialog>;
}
