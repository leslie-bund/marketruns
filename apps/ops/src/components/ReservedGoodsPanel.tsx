import { useState } from "react";
import { Check, History, Pencil, Plus, ShieldAlert, Trash2, X } from "lucide-react";
import ConfirmDialog from "./ConfirmDialog";
import GovernanceAuditDialog from "./GovernanceAuditDialog";
import { ActionNotice, CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, EvidenceList, LoadingState, RefreshButton, StatusBadge, TabList } from "./ops";
import { dateTime, relativeTime } from "../lib/format";
import { lines, localInput, revalidationThreshold, timestamp } from "../lib/form";
import { createReservedGoods, createReservedGoodsMapping, deleteReservedGoodsMapping, revalidateReservedGoodsClearance, reviewReservedGoodsClearance, revokeReservedGoodsClearance, updateReservedGoods, updateReservedGoodsMapping, type ReservedGoodsInput } from "../lib/ops-api";
import { useResource } from "../hooks/use-resource";
import type { ReservedGoods, ReservedGoodsClearance, ReservedGoodsMapping, ShopItemDictionaryEntry } from "../lib/types";

type Tab = "classes" | "mappings" | "clearances";
type Audit = { entityType: string; entityId: string };

export default function ReservedGoodsPanel({ canManage, isAdmin }: { canManage: boolean; isAdmin: boolean }) {
  const [tab, setTab] = useState<Tab>("classes");
  const goods = useResource<{ items: ReservedGoods[] }>("/ops/api/admin/reserved-goods");
  const dictionary = useResource<{ items: ShopItemDictionaryEntry[] }>("/ops/api/admin/shop-item-dictionary");
  const mappings = useResource<{ items: ReservedGoodsMapping[] }>("/ops/api/admin/reserved-goods-mappings");
  const clearances = useResource<{ items: ReservedGoodsClearance[] }>("/ops/api/admin/reserved-goods-clearances");
  const [editingGoods, setEditingGoods] = useState<ReservedGoods | null>(null);
  const [creatingGoods, setCreatingGoods] = useState(false);
  const [editingMapping, setEditingMapping] = useState<ReservedGoodsMapping | null>(null);
  const [creatingMapping, setCreatingMapping] = useState(false);
  const [deletingMapping, setDeletingMapping] = useState<ReservedGoodsMapping | null>(null);
  const [reviewing, setReviewing] = useState<ReservedGoodsClearance | null>(null);
  const [revalidating, setRevalidating] = useState<ReservedGoodsClearance | null>(null);
  const [revoking, setRevoking] = useState<ReservedGoodsClearance | null>(null);
  const [audit, setAudit] = useState<Audit | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const refresh = () => { goods.refresh(); dictionary.refresh(); mappings.refresh(); clearances.refresh(); };
  const done = (message: string) => {
    setCreatingGoods(false); setEditingGoods(null); setCreatingMapping(false); setEditingMapping(null); setDeletingMapping(null);
    setReviewing(null); setRevalidating(null); setRevoking(null); setNotice(message); setError(""); refresh();
  };
  const fail = (reason: unknown) => setError(reason instanceof Error ? reason.message : "Governance action failed.");
  const goodsById = new Map((goods.data?.items ?? []).map((entry) => [entry.id, entry]));

  return <section className="record-panel governance-panel"><div className="panel-heading"><div><h2>Reserved Goods</h2><span>{goods.data?.items.length ?? 0} classes · {clearances.data?.items.length ?? 0} clearances</span></div><RefreshButton loading={goods.loading || dictionary.loading || mappings.loading || clearances.loading} onClick={refresh} /></div><div className="detail-stack"><TabList label="Reserved Goods workflows" value={tab} onChange={(value) => setTab(value as Tab)} tabs={[{ id: "classes", label: "Classes", count: goods.data?.items.length }, { id: "mappings", label: "Mappings", count: mappings.data?.items.length }, { id: "clearances", label: "Clearances", count: clearances.data?.items.length }]} /><ActionNotice message={notice} /><ActionNotice message={error} error />
    {tab === "classes" && <section><div className="detail-section-heading"><h3>Governance classes</h3>{canManage && <button className="primary-button compact-button" type="button" onClick={() => setCreatingGoods(true)}><Plus size={14} />Add class</button>}</div>{goods.loading && <LoadingState />}{goods.error && <ErrorState error={goods.error} onRetry={goods.refresh} />}{goods.data?.items.length === 0 && <EmptyState title="No Reserved Goods classes" />}<div className="record-cards">{goods.data?.items.map((entry) => <article key={entry.id}><div><strong>{entry.name}</strong><StatusBadge status={entry.active} /></div><p className="record-memo">{entry.description}</p><DetailGrid><DetailRow label="Evidence required" wide>{entry.evidenceRequirements.length ? entry.evidenceRequirements.join(" · ") : "—"}</DetailRow></DetailGrid><div className="inline-actions">{canManage && <><button className="secondary-button compact-button" type="button" onClick={() => setEditingGoods(entry)}><Pencil size={14} />Edit</button><button className="secondary-button compact-button" type="button" onClick={async () => { try { await updateReservedGoods(entry.id, { active: !entry.active }); done(`${entry.name} ${entry.active ? "deactivated" : "activated"}.`); } catch (reason) { fail(reason); } }}>{entry.active ? "Deactivate" : "Activate"}</button></>}<button className="icon-button" type="button" aria-label={`Audit ${entry.name}`} onClick={() => setAudit({ entityType: "reserved-goods", entityId: entry.id })}><History size={15} /></button></div></article>)}</div></section>}
    {tab === "mappings" && <section><div className="detail-section-heading"><h3>Names and aliases</h3>{canManage && <button className="primary-button compact-button" type="button" onClick={() => setCreatingMapping(true)}><Plus size={14} />Add mapping</button>}</div>{mappings.loading && <LoadingState />}{mappings.error && <ErrorState error={mappings.error} onRetry={mappings.refresh} />}{dictionary.error && <ErrorState title="Shop Item dictionary unavailable" error={dictionary.error} onRetry={dictionary.refresh} />}{mappings.data?.items.length === 0 && <EmptyState title="No Reserved Goods mappings" />}<div className="record-cards">{mappings.data?.items.map((mapping) => <article key={mapping.id}><div><strong>{mapping.normalizedName}</strong><StatusBadge status={goodsById.get(mapping.reservedGoodsId)?.active ?? false} label={goodsById.get(mapping.reservedGoodsId)?.name ?? mapping.reservedGoodsId} /></div><CopyValue value={mapping.id} /><DetailGrid><DetailRow label="Created by">{mapping.createdBy}</DetailRow><DetailRow label="Created">{dateTime(mapping.createdAt)}</DetailRow></DetailGrid><div className="inline-actions">{canManage && <><button className="secondary-button compact-button" type="button" onClick={() => setEditingMapping(mapping)}><Pencil size={14} />Edit</button><button className="icon-button danger-icon" type="button" aria-label={`Delete ${mapping.normalizedName} mapping`} onClick={() => setDeletingMapping(mapping)}><Trash2 size={15} /></button></>}<button className="icon-button" type="button" aria-label={`Audit ${mapping.normalizedName} mapping`} onClick={() => setAudit({ entityType: "reserved-goods-mapping", entityId: mapping.id })}><History size={15} /></button></div></article>)}</div></section>}
    {tab === "clearances" && <section><div className="detail-section-heading"><h3>Seller clearances</h3></div>{clearances.loading && <LoadingState />}{clearances.error && <ErrorState error={clearances.error} onRetry={clearances.refresh} />}{clearances.data?.items.length === 0 && <EmptyState title="No Reserved Goods clearances" />}<div className="record-cards">{clearances.data?.items.map((clearance) => <ClearanceCard key={clearance.id} clearance={clearance} goods={goodsById.get(clearance.reservedGoodsId)} canManage={canManage} isAdmin={isAdmin} onReview={() => setReviewing(clearance)} onRevalidate={() => setRevalidating(clearance)} onRevoke={() => setRevoking(clearance)} onAudit={() => setAudit({ entityType: "reserved-goods-clearance", entityId: clearance.id })} />)}</div></section>}
  </div>
  {creatingGoods && <GoodsDialog onClose={() => setCreatingGoods(false)} onSaved={() => done("Reserved Goods class created.")} />}{editingGoods && <GoodsDialog goods={editingGoods} onClose={() => setEditingGoods(null)} onSaved={() => done("Reserved Goods class updated.")} />}
  {creatingMapping && <MappingDialog goods={goods.data?.items ?? []} entries={dictionary.data?.items ?? []} onClose={() => setCreatingMapping(false)} onSaved={() => done("Reserved Goods mapping created.")} />}{editingMapping && <MappingDialog goods={goods.data?.items ?? []} entries={dictionary.data?.items ?? []} mapping={editingMapping} onClose={() => setEditingMapping(null)} onSaved={() => done("Reserved Goods mapping updated.")} />}
  {deletingMapping && <ConfirmDialog destructive title={`Delete ${deletingMapping.normalizedName} mapping?`} confirmLabel="Delete mapping" onClose={() => setDeletingMapping(null)} onConfirm={async () => { await deleteReservedGoodsMapping(deletingMapping.id); done("Reserved Goods mapping deleted."); }} />}
  {reviewing && <ClearanceReviewDialog clearance={reviewing} onClose={() => setReviewing(null)} onSaved={() => done("Clearance review recorded.")} />}{revalidating && <RevalidationDialog clearance={revalidating} onClose={() => setRevalidating(null)} onSaved={() => done("Clearance revalidated.")} />}
  {revoking && <RevocationDialog clearance={revoking} onClose={() => setRevoking(null)} onSaved={() => done("Clearance revoked.")} />}{audit && <GovernanceAuditDialog entityType={audit.entityType} entityId={audit.entityId} onClose={() => setAudit(null)} />}
  </section>;
}

function ClearanceCard({ clearance, goods, canManage, isAdmin, onReview, onRevalidate, onRevoke, onAudit }: { clearance: ReservedGoodsClearance; goods?: ReservedGoods; canManage: boolean; isAdmin: boolean; onReview: () => void; onRevalidate: () => void; onRevoke: () => void; onAudit: () => void }) {
  const [now] = useState(Date.now);
  const threshold = clearance.revalidationDueAt ? revalidationThreshold(clearance.revalidationDueAt, now) : null;
  const alert = clearance.status === "approved" && threshold !== null;
  return <article><div><strong>{goods?.name ?? clearance.reservedGoodsId}</strong><StatusBadge status={clearance.status} /></div><DetailGrid><DetailRow label="Seller"><CopyValue value={clearance.sellerParticipantId} /></DetailRow><DetailRow label="Clearance"><CopyValue value={clearance.id} /></DetailRow><DetailRow label="Submitted">{dateTime(clearance.submittedAt)}</DetailRow><DetailRow label="Reviewed by">{clearance.reviewedBy ?? "—"}</DetailRow><DetailRow label="Revalidation">{dateTime(clearance.revalidationDueAt)}</DetailRow><DetailRow label="Deadline">{clearance.revalidationDueAt ? relativeTime(clearance.revalidationDueAt) : "—"}</DetailRow></DetailGrid>{alert && <div className={threshold === "overdue" ? "failure-box" : "safeguard-note"} role="alert"><ShieldAlert size={16} /><p>{threshold === "overdue" ? "Clearance revalidation overdue" : `${threshold} clearance alert`} · {dateTime(clearance.revalidationDueAt)}</p></div>}<EvidenceList refs={clearance.evidenceRefs} /><div className="inline-actions">{canManage && !["revoked", "expired"].includes(clearance.status) && <button className="primary-button compact-button" type="button" onClick={onReview}><Check size={14} />Review</button>}{canManage && clearance.status === "approved" && <button className="secondary-button compact-button" type="button" onClick={onRevalidate}>Revalidate</button>}{isAdmin && clearance.status !== "revoked" && <button className="danger-button compact-button" type="button" onClick={onRevoke}><X size={14} />Revoke</button>}<button className="icon-button" type="button" aria-label="Audit clearance" onClick={onAudit}><History size={15} /></button></div></article>;
}

function GoodsDialog({ goods, onClose, onSaved }: { goods?: ReservedGoods; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<ReservedGoodsInput>({ name: goods?.name ?? "", description: goods?.description ?? "", evidenceRequirements: goods?.evidenceRequirements ?? [] });
  const [requirements, setRequirements] = useState(form.evidenceRequirements.join("\n"));
  return <ConfirmDialog title={goods ? `Edit ${goods.name}` : "Add Reserved Goods class"} confirmLabel={goods ? "Save class" : "Add class"} onClose={onClose} onConfirm={async () => { const input = { name: form.name.trim(), description: form.description.trim(), evidenceRequirements: lines(requirements) }; if (!input.name || !input.description) throw new Error("Name and description are required."); if (goods) await updateReservedGoods(goods.id, input); else await createReservedGoods(input); onSaved(); }}><div className="form-stack"><label>Name<input autoFocus required value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} /></label><label>Description<textarea required rows={3} value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} /></label><label>Evidence requirements<textarea rows={4} value={requirements} onChange={(event) => setRequirements(event.target.value)} /></label></div></ConfirmDialog>;
}

function MappingDialog({ goods, entries, mapping, onClose, onSaved }: { goods: ReservedGoods[]; entries: ShopItemDictionaryEntry[]; mapping?: ReservedGoodsMapping; onClose: () => void; onSaved: () => void }) {
  const [reservedGoodsId, setReservedGoodsId] = useState(mapping?.reservedGoodsId ?? goods.find((entry) => entry.active)?.id ?? "");
  const [selectedDictionaryId, setSelectedDictionaryId] = useState("");
  const currentEntry = entries.find((entry) => entry.active && entry.normalizedName === mapping?.normalizedName);
  const dictionaryId = selectedDictionaryId || currentEntry?.id || "";
  const options = entries.filter((entry) => entry.active);
  return <ConfirmDialog title={mapping ? "Edit Reserved Goods mapping" : "Add Reserved Goods mapping"} confirmLabel={mapping ? "Save mapping" : "Add mapping"} onClose={onClose} onConfirm={async () => {
    if (!reservedGoodsId || !dictionaryId) throw new Error("Choose a Reserved Goods class and global Shop Item.");
    if (mapping) await updateReservedGoodsMapping(mapping.id, { reservedGoodsId, dictionaryId });
    else await createReservedGoodsMapping({ reservedGoodsId, dictionaryId });
    onSaved();
  }}><div className="form-stack"><label>Reserved Goods class<select required value={reservedGoodsId} onChange={(event) => setReservedGoodsId(event.target.value)}><option value="">Choose a class</option>{goods.filter((entry) => entry.active || entry.id === mapping?.reservedGoodsId).map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label><label>Global Shop Item<select autoFocus required value={dictionaryId} onChange={(event) => setSelectedDictionaryId(event.target.value)}><option value="">Choose a dictionary entry</option>{options.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}{entry.active ? "" : " (inactive)"}</option>)}</select></label>{options.length === 0 && <p className="form-error" role="alert">Add or activate a global Shop Item before creating a mapping.</p>}</div></ConfirmDialog>;
}

function ClearanceReviewDialog({ clearance, onClose, onSaved }: { clearance: ReservedGoodsClearance; onClose: () => void; onSaved: () => void }) {
  const [status, setStatus] = useState<"approved" | "rejected">("approved");
  const [due, setDue] = useState(localInput(clearance.revalidationDueAt));
  const [note, setNote] = useState("");
  const [minimum] = useState(() => localInput(Date.now()));
  return <ConfirmDialog title="Review Reserved Goods Clearance" confirmLabel="Record review" onClose={onClose} onConfirm={async () => { await reviewReservedGoodsClearance(clearance.id, { status, ...(status === "approved" ? { revalidationDueAt: timestamp(due, "Revalidation deadline") } : {}), ...(note.trim() ? { note: note.trim() } : {}) }); onSaved(); }}><div className="form-stack"><label>Decision<select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}><option value="approved">Approved</option><option value="rejected">Rejected</option></select></label>{status === "approved" && <label>Revalidation deadline<input type="datetime-local" required min={minimum} value={due} onChange={(event) => setDue(event.target.value)} /></label>}<label>Review note<textarea rows={4} value={note} onChange={(event) => setNote(event.target.value)} /></label></div></ConfirmDialog>;
}

function RevalidationDialog({ clearance, onClose, onSaved }: { clearance: ReservedGoodsClearance; onClose: () => void; onSaved: () => void }) {
  const [due, setDue] = useState("");
  const [minimum] = useState(() => localInput(Date.now()));
  return <ConfirmDialog title="Revalidate Reserved Goods Clearance" confirmLabel="Record revalidation" onClose={onClose} onConfirm={async () => { await revalidateReservedGoodsClearance(clearance.id, timestamp(due, "Revalidation deadline")); onSaved(); }}><label className="dialog-field">Revalidation deadline<input autoFocus type="datetime-local" required min={minimum} value={due} onChange={(event) => setDue(event.target.value)} /></label></ConfirmDialog>;
}

function RevocationDialog({ clearance, onClose, onSaved }: { clearance: ReservedGoodsClearance; onClose: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState("");
  return <ConfirmDialog destructive title="Revoke Reserved Goods Clearance?" confirmLabel="Revoke clearance" onClose={onClose} onConfirm={async () => { if (!reason.trim()) throw new Error("Revocation reason is required."); await revokeReservedGoodsClearance(clearance.id, reason.trim()); onSaved(); }}><label className="dialog-field">Reason<textarea autoFocus required rows={4} value={reason} onChange={(event) => setReason(event.target.value)} /></label></ConfirmDialog>;
}
