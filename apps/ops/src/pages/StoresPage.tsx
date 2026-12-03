import { useState } from "react";
import { PackagePlus, Pencil, Plus, Store, Trash2 } from "lucide-react";
import ConfirmDialog from "../components/ConfirmDialog";
import { ActionNotice, CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, LoadingState, PageHeader, RefreshButton, SearchField, SelectField, StatusBadge } from "../components/ops";
import StoreRevisionPanel from "../components/StoreRevisionPanel";
import ReservedGoodsPanel from "../components/ReservedGoodsPanel";
import SellerSuspensionControl from "../components/SellerSuspensionControl";
import { addQuery, includesQuery } from "../lib/format";
import { createShopItem, createStore, deleteShopItem, deleteStore, updateShopItem, updateStore, type CreateStoreInput } from "../lib/ops-api";
import { useOpsUser } from "../lib/ops-context";
import { useResource } from "../hooks/use-resource";
import type { OpsMarket, OpsStore, ShopItem } from "../lib/types";

export default function StoresPage() {
  const user = useOpsUser();
  const [market, setMarket] = useState("");
  const [query, setQuery] = useState("");
  const [selectedIdState, setSelectedId] = useState("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [addingItem, setAddingItem] = useState(false);
  const [deletingItem, setDeletingItem] = useState<ShopItem | null>(null);
  const [notice, setNotice] = useState("");
  const markets = useResource<{ markets: OpsMarket[] }>("/ops/api/markets");
  const resource = useResource<{ items: OpsStore[] }>(addQuery("/ops/api/stores", { market: market || undefined }));
  const items = (resource.data?.items ?? []).filter((store) => includesQuery([store.id, store.name, store.sellerParticipantId, store.exchangePoint, ...store.shopItems.map((item) => item.name)], query));
  const selectedId = items.some((store) => store.id === selectedIdState) ? selectedIdState : items[0]?.id ?? "";
  const selected = items.find((store) => store.id === selectedId) ?? null;
  const canManage = user.role !== "viewer";
  const saved = (message: string) => { setCreating(false); setEditing(false); setDeleting(false); setAddingItem(false); setDeletingItem(null); setNotice(message); resource.refresh(); };

  return <div className="page-stack">
    <PageHeader title="Stores" actions={<>{canManage && <button className="primary-button" type="button" onClick={() => setCreating(true)}><Plus size={16} />Create store</button>}<RefreshButton loading={resource.loading} onClick={resource.refresh} /></>} />
    <ActionNotice message={notice} />
    <section className="filter-bar"><SearchField value={query} onChange={setQuery} placeholder="Store, seller, exchange point, or item" /><SelectField label="Market" value={market} onChange={setMarket}><option value="">All markets</option>{markets.data?.markets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</SelectField></section>
    <div className="master-detail-layout">
      <section className="record-panel master-panel"><div className="panel-heading"><div><h2>Store registry</h2><span>{resource.data?.items.length ?? 0} manageable storefronts</span></div></div>{resource.loading && <LoadingState label="Loading stores and catalogs…" />}{resource.error && <ErrorState error={resource.error} onRetry={resource.refresh} />}{!resource.loading && !resource.error && items.length === 0 && <EmptyState title="No stores found" icon={<Store size={24} />} />}{items.length > 0 && <div className="table-scroll"><table className="data-table"><thead><tr><th>Store</th><th>Market</th><th>Seller</th><th>Exchange point</th><th>Catalog</th></tr></thead><tbody>{items.map((store) => <tr key={store.id} className={selectedId === store.id ? "selected" : ""}><td><button className="record-link" type="button" onClick={() => setSelectedId(store.id)}>{store.name}</button><span className="cell-subtitle">{store.id}</span></td><td>{store.marketId}</td><td>{store.sellerParticipantId}</td><td>{store.exchangePoint || "—"}</td><td><StatusBadge status="items" label={`${store.shopItems.filter((item) => item.active).length} active items`} /></td></tr>)}</tbody></table></div>}</section>
      <aside className="record-panel detail-panel"><div className="panel-heading"><div><h2>Store inspector</h2></div>{canManage && selected && <div className="inline-actions"><button className="icon-button" type="button" aria-label="Edit store" onClick={() => setEditing(true)}><Pencil size={15} /></button><button className="icon-button danger-icon" type="button" aria-label="Deactivate store" onClick={() => setDeleting(true)}><Trash2 size={15} /></button></div>}</div>{!selected && <EmptyState title="Select a store" />}{selected && <div className="detail-stack"><div className="detail-title-row"><div><span className="subtle-label">{selected.marketId}</span><h3 className="detail-market-name">{selected.name}</h3><CopyValue value={selected.id} /></div></div><DetailGrid><DetailRow label="Seller"><CopyValue value={selected.sellerParticipantId} /></DetailRow><DetailRow label="Pickup Location">{selected.pickupLocation?.address ?? selected.exchangePoint ?? "—"}</DetailRow><DetailRow label="Coordinates">{selected.pickupLocation ? `${selected.pickupLocation.location.latitude}, ${selected.pickupLocation.location.longitude}` : "—"}</DetailRow></DetailGrid>{user.role === "admin" && <SellerSuspensionControl participantId={selected.sellerParticipantId} onChanged={resource.refresh} />}<StoreRevisionPanel store={selected} canManage={canManage} /><section className="detail-section"><div className="detail-section-heading"><div><h3>Shop items</h3></div>{canManage && <button className="secondary-button compact-button" type="button" onClick={() => setAddingItem(true)}><PackagePlus size={15} />Add item</button>}</div>{selected.shopItems.length === 0 && <EmptyState title="Catalog is empty" />}<div className="catalog-list">{selected.shopItems.map((item) => <article key={item.id} className={!item.active ? "inactive" : ""}><div><StatusBadge status={item.active} /><strong>{item.name}</strong><code>{item.id}</code></div>{item.normalizedName && <span className="cell-subtitle">Canonical · {item.normalizedName}</span>}{canManage && <div className="catalog-actions"><button className="secondary-button compact-button" type="button" onClick={async () => { try { await updateShopItem(selected.id, item.id, { active: !item.active }); saved(`${item.name} is now ${item.active ? "inactive" : "active"}.`); } catch (reason) { setNotice(reason instanceof Error ? reason.message : "Could not update the item."); } }}>{item.active ? "Deactivate" : "Activate"}</button><button className="icon-button danger-icon" type="button" aria-label={`Deactivate ${item.name}`} onClick={() => setDeletingItem(item)}><Trash2 size={15} /></button></div>}</article>)}</div></section></div>}</aside>
    </div>
    <ReservedGoodsPanel canManage={canManage} isAdmin={user.role === "admin"} />
    {creating && <StoreFormDialog markets={markets.data?.markets ?? []} onClose={() => setCreating(false)} onSaved={(name) => saved(`${name} was created and synchronized.`)} />}
    {editing && selected && <StoreFormDialog markets={markets.data?.markets ?? []} store={selected} onClose={() => setEditing(false)} onSaved={(name) => saved(`${name} revision was submitted for the 120-hour review period.`)} />}
    {deleting && selected && <ConfirmDialog destructive title={`Deactivate ${selected.name}?`} description="Deactivate every active Shop Item in this Store’s catalog. Store and Run history remain retained." confirmLabel="Deactivate store" onClose={() => setDeleting(false)} onConfirm={async () => { await deleteStore(selected.id); setSelectedId(""); saved(`${selected.name} catalog was deactivated.`); }} />}
    {addingItem && selected && <AddItemDialog store={selected} onClose={() => setAddingItem(false)} onSaved={(name) => saved(`${name} was added to ${selected.name}.`)} />}
    {deletingItem && selected && <ConfirmDialog destructive title={`Deactivate ${deletingItem.name}?`} description={`Deactivate this Shop Item in ${selected.name} and resynchronize its Market matching registry. Store history remains retained.`} confirmLabel="Deactivate item" onClose={() => setDeletingItem(null)} onConfirm={async () => { await deleteShopItem(selected.id, deletingItem.id); saved(`${deletingItem.name} was deactivated.`); }} />}
  </div>;
}

function StoreFormDialog({ markets, store, onClose, onSaved }: { markets: OpsMarket[]; store?: OpsStore; onClose: () => void; onSaved: (name: string) => void }) {
  const initialMarket = markets.find((market) => market.id === (store?.marketId ?? markets[0]?.id));
  const initialLocation = store?.pickupLocation?.location ?? initialMarket?.config?.geo?.center ?? { latitude: initialMarket?.centerLatitude ?? 6.4541, longitude: initialMarket?.centerLongitude ?? 3.3947 };
  const [form, setForm] = useState<CreateStoreInput>({ marketId: store?.marketId ?? markets[0]?.id ?? "", sellerId: store?.sellerParticipantId ?? "", name: store?.name ?? "", exchangePoint: store?.pickupLocation?.address ?? store?.exchangePoint ?? "", pickupLocation: { address: store?.pickupLocation?.address ?? store?.exchangePoint ?? "", location: initialLocation, instructions: store?.pickupLocation?.instructions ?? "" } });
  const [location, setLocation] = useState(initialLocation);
  const [instructions, setInstructions] = useState(store?.pickupLocation?.instructions ?? "");
  const update = (key: "marketId" | "sellerId" | "name" | "exchangePoint", value: string) => setForm((current) => ({ ...current, [key]: value }));
  return <ConfirmDialog title={store ? `Revise ${store.name}` : "Create a seller store"} confirmLabel={store ? "Submit revision" : "Create store"} onClose={onClose} onConfirm={async () => { if (!form.marketId || !form.sellerId.trim() || !form.name.trim() || !form.exchangePoint.trim()) throw new Error("Market, seller ID, store name, and Pickup Location are required."); const input: CreateStoreInput = { marketId: form.marketId, sellerId: form.sellerId.trim(), name: form.name.trim(), exchangePoint: form.exchangePoint.trim(), pickupLocation: { address: form.exchangePoint.trim(), location, ...(instructions.trim() ? { instructions: instructions.trim() } : {}) } }; if (store) await updateStore(store.id, input); else await createStore(input); onSaved(form.name.trim()); }}><div className="form-stack"><label>Market<select required disabled={Boolean(store)} value={form.marketId} onChange={(event) => update("marketId", event.target.value)}><option value="">Choose a market</option>{markets.map((market) => <option key={market.id} value={market.id}>{market.name}</option>)}</select></label><label>Seller participant ID<input required readOnly={Boolean(store)} value={form.sellerId} onChange={(event) => update("sellerId", event.target.value)} placeholder="Enter seller participant ID" /></label><label>Store name<input required maxLength={120} value={form.name} onChange={(event) => update("name", event.target.value)} /></label><label>Pickup address<input required maxLength={500} value={form.exchangePoint} onChange={(event) => update("exchangePoint", event.target.value)} /></label><div className="form-grid two"><label>Latitude<input type="number" required min={-90} max={90} step="0.000001" value={location.latitude} onChange={(event) => setLocation((current) => ({ ...current, latitude: Number(event.target.value) }))} /></label><label>Longitude<input type="number" required min={-180} max={180} step="0.000001" value={location.longitude} onChange={(event) => setLocation((current) => ({ ...current, longitude: Number(event.target.value) }))} /></label></div><label>Collection instructions<textarea rows={3} maxLength={1000} value={instructions} onChange={(event) => setInstructions(event.target.value)} /></label></div></ConfirmDialog>;
}

function AddItemDialog({ store, onClose, onSaved }: { store: OpsStore; onClose: () => void; onSaved: (name: string) => void }) {
  const [name, setName] = useState("");
  return <ConfirmDialog title={`Add an item to ${store.name}`} confirmLabel="Add Shop Item" onClose={onClose} onConfirm={async () => { if (!name.trim()) throw new Error("Enter an item name."); await createShopItem(store.id, { name: name.trim(), active: true }); onSaved(name.trim()); }}><label className="dialog-field">Canonical item name<input autoFocus required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Wireless earbuds" /></label></ConfirmDialog>;
}
