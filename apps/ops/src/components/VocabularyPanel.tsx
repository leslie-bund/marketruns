import { useState } from "react";
import { Check, Merge, Pencil, Plus, Tags, Trash2 } from "lucide-react";
import ConfirmDialog from "./ConfirmDialog";
import PagedOptionField from "./PagedOptionField";
import { EmptyState, ErrorState, LoadingState, Pager, RefreshButton, SearchField, StatusBadge } from "./ops";
import { createShopItemDictionaryEntry, mergeShopItemDictionaryEntries, updateShopItemDictionaryEntry } from "../lib/ops-api";
import type { ShopItemDictionaryEntry } from "../lib/types";
import { includesQuery } from "../lib/format";
import { useResource } from "../hooks/use-resource";

const PAGE_SIZE = 12;

interface VocabularyData {
  items: ShopItemDictionaryEntry[];
  alerts: ShopItemDictionaryEntry[];
}

export default function VocabularyPanel({ canManage }: { canManage: boolean }) {
  const resource = useResource<VocabularyData>("/ops/api/admin/shop-item-dictionary");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [rename, setRename] = useState<ShopItemDictionaryEntry | null>(null);
  const [merge, setMerge] = useState<ShopItemDictionaryEntry | null>(null);
  const [remove, setRemove] = useState<ShopItemDictionaryEntry | null>(null);
  const [to, setTo] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [requestedPage, setRequestedPage] = useState(0);
  const filteredItems = (resource.data?.items ?? []).filter((entry) => includesQuery([entry.id, entry.name, entry.normalizedName], query));
  const page = Math.min(requestedPage, Math.max(0, Math.ceil(filteredItems.length / PAGE_SIZE) - 1));
  const items = filteredItems.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const done = (message: string) => {
    setCreating(false);
    setRename(null);
    setMerge(null);
    setRemove(null);
    setName("");
    setTo("");
    setNotice(message);
    resource.refresh();
  };

  return <section className="record-panel governance-panel">
    <div className="panel-heading"><div><h2>Global Shop Item dictionary</h2><span>{resource.data?.alerts.length ?? 0} new seller entries awaiting review</span></div><div className="inline-actions">{canManage && <button className="primary-button compact-button" type="button" onClick={() => setCreating(true)}><Plus size={14} />Seed entry</button>}<RefreshButton loading={resource.loading} onClick={resource.refresh} /></div></div>
    {notice && <p className="action-notice" role="status">{notice}</p>}
    {resource.loading && <LoadingState label="Loading global Shop Item dictionary…" />}
    {resource.error && <ErrorState title="Dictionary unavailable" error={resource.error} onRetry={resource.refresh} />}
    {resource.data && resource.data.alerts.length > 0 && <section className="detail-section"><div className="detail-section-heading"><h3>New seller entries</h3></div><div className="record-cards">{resource.data.alerts.map((entry) => <article key={entry.id}><div><strong>{entry.name}</strong><StatusBadge status="pending" label="Review alert" /></div><p className="record-memo">Created by {entry.createdBy}. Ordinary entries remain active during curation; Reserved Goods restrictions still apply.</p>{canManage && <button className="secondary-button compact-button" type="button" onClick={async () => { await updateShopItemDictionaryEntry(entry.id, { reviewed: true }); done(`Reviewed ${entry.name}.`); }}><Check size={14} />Mark reviewed</button>}</article>)}</div></section>}
    {resource.data && <div className="filter-bar"><SearchField label="Search Shop Item dictionary" value={query} onChange={(value) => { setQuery(value); setRequestedPage(0); }} placeholder="Search item name or dictionary ID" /></div>}
    {resource.data && filteredItems.length === 0 && <EmptyState title={query ? "No dictionary entries match your search" : "No dictionary entries"} icon={<Tags size={24} />} />}
    {items.length > 0 && <div className="record-cards">{items.map((entry) => <article key={entry.id} className={!entry.active ? "inactive" : ""}><div><Tags size={15} /><strong>{entry.name}</strong><StatusBadge status={entry.active} /></div><code>{entry.id}</code><p className="record-memo">{entry.mergedIntoId ? `Merged into ${entry.mergedIntoId}` : entry.normalizedName}</p>{canManage && <div className="catalog-actions"><button className="icon-button" type="button" aria-label={`Rename ${entry.name}`} disabled={!entry.active} onClick={() => { setRename(entry); setTo(entry.name); }}><Pencil size={15} /></button><button className="icon-button" type="button" aria-label={`Merge ${entry.name}`} disabled={!entry.active} onClick={() => { setMerge(entry); setTo(""); }}><Merge size={15} /></button><button className="icon-button danger-icon" type="button" aria-label={`${entry.active ? "Deactivate" : "Reactivate"} ${entry.name}`} onClick={() => entry.active ? setRemove(entry) : void updateShopItemDictionaryEntry(entry.id, { active: true }).then(() => done(`Reactivated ${entry.name}.`))}><Trash2 size={15} /></button></div>}</article>)}</div>}
    <Pager data={resource.data ? { items, total: filteredItems.length } : null} page={page} setPage={setRequestedPage} pageSize={PAGE_SIZE} />
    {creating && <ConfirmDialog title="Seed a global Shop Item" confirmLabel="Create dictionary entry" onClose={() => setCreating(false)} onConfirm={async () => { if (!name.trim()) throw new Error("Enter a Shop Item name."); await createShopItemDictionaryEntry(name.trim()); done(`Created ${name.trim()}.`); }}><label className="dialog-field">Shop Item name<input autoFocus maxLength={200} value={name} onChange={(event) => setName(event.target.value)} /></label></ConfirmDialog>}
    {rename && <ConfirmDialog title={`Rename “${rename.name}”?`} description="Update the global display and normalized names without changing the dictionary ID or Reserved Goods restrictions." confirmLabel="Rename globally" onClose={() => setRename(null)} onConfirm={async () => { if (!to.trim()) throw new Error("Enter a replacement name."); await updateShopItemDictionaryEntry(rename.id, { name: to.trim() }); done(`Renamed ${rename.name} to ${to.trim()}.`); }}><label className="dialog-field">Global display name<input autoFocus maxLength={200} value={to} onChange={(event) => setTo(event.target.value)} /></label></ConfirmDialog>}
    {merge && <ConfirmDialog title={`Merge “${merge.name}”?`} description="Move Store links to another global entry and preserve matching for existing Intents and Reserved Goods mappings." confirmLabel="Merge entries" onClose={() => setMerge(null)} onConfirm={async () => { if (!to) throw new Error("Choose a target entry."); await mergeShopItemDictionaryEntries(merge.id, to); done(`Merged ${merge.name}.`); }}><PagedOptionField label="Target dictionary entry" options={(resource.data?.items ?? []).filter((entry) => entry.active && entry.id !== merge.id).map((entry) => ({ value: entry.id, label: entry.name, description: entry.normalizedName }))} value={to} onChange={setTo} emptyLabel="No other active dictionary entries are available." /></ConfirmDialog>}
    {remove && <ConfirmDialog destructive title={`Deactivate “${remove.name}”?`} description="Block new Store links and Buyer selection. Existing records remain retained." confirmLabel="Deactivate entry" onClose={() => setRemove(null)} onConfirm={async () => { await updateShopItemDictionaryEntry(remove.id, { active: false }); done(`Deactivated ${remove.name}.`); }} />}
  </section>;
}
