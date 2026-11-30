import { useState } from "react";
import { History, KeyRound, MapPin, Pencil, Plus, Scale, Trash2, UserMinus, UserPlus } from "lucide-react";
import ConfirmDialog from "./ConfirmDialog";
import GovernanceAuditDialog from "./GovernanceAuditDialog";
import MarketLocationMap from "./MarketLocationMap";
import { ActionNotice, CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, EvidenceList, LoadingState, RefreshButton, SelectField, StatusBadge } from "./ops";
import { dateTime, relativeTime, titleCase } from "../lib/format";
import { lines, localInput, timestamp } from "../lib/form";
import { createCalibratedScale, createMusterPoint, deactivateMusterPoint, revalidateScale, setMusterPointStaff, setScaleActive, updateMusterPoint, updateMusterPolicy, type MusterPointInput } from "../lib/ops-api";
import { useResource } from "../hooks/use-resource";
import type { CalibratedScale, MarketMusterPolicy, MusterPoint, MusterPointStaffScope, OpsMarket } from "../lib/types";

export default function MusterPointsPanel({ market, canManage, isAdmin }: { market: OpsMarket; canManage: boolean; isAdmin: boolean }) {
  const points = useResource<{ items: MusterPoint[] }>(`/ops/api/admin/muster/points?marketId=${encodeURIComponent(market.id)}`);
  const policy = useResource<{ policy: MarketMusterPolicy }>(`/ops/api/admin/muster/markets/${encodeURIComponent(market.id)}/policy`);
  const [selectedState, setSelectedId] = useState("");
  const [editing, setEditing] = useState<MusterPoint | null>(null);
  const [creating, setCreating] = useState(false);
  const [deactivating, setDeactivating] = useState(false);
  const [addingStaff, setAddingStaff] = useState(false);
  const [removingStaff, setRemovingStaff] = useState<MusterPointStaffScope | null>(null);
  const [addingScale, setAddingScale] = useState(false);
  const [calibrating, setCalibrating] = useState<CalibratedScale | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [policyBusy, setPolicyBusy] = useState(false);
  const [now] = useState(Date.now);
  const items = points.data?.items ?? [];
  const selectedId = items.some((point) => point.id === selectedState) ? selectedState : items[0]?.id ?? "";
  const selected = items.find((point) => point.id === selectedId) ?? null;
  const staff = useResource<{ items: MusterPointStaffScope[] }>(selected ? `/ops/api/admin/muster/points/${encodeURIComponent(selected.id)}/staff` : null);
  const scales = useResource<{ items: CalibratedScale[] }>(selected ? `/ops/api/admin/muster/points/${encodeURIComponent(selected.id)}/scales` : null);

  const saved = (message: string) => {
    setCreating(false);
    setEditing(null);
    setDeactivating(false);
    setAddingStaff(false);
    setRemovingStaff(null);
    setAddingScale(false);
    setCalibrating(null);
    setNotice(message);
    setError("");
    points.refresh();
    staff.refresh();
    scales.refresh();
  };
  const changePolicy = async (input: Pick<MarketMusterPolicy, "defaultChargePolicy" | "gigRunnersEligible">) => {
    setPolicyBusy(true);
    setError("");
    try {
      await updateMusterPolicy(market.id, input);
      setNotice("Muster policy updated.");
      policy.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Muster policy could not be updated.");
    } finally {
      setPolicyBusy(false);
    }
  };

  return <section className="record-panel governance-panel">
    <div className="panel-heading"><div><h2>Muster Points</h2><span>{items.length} points</span></div><div className="inline-actions">{canManage && <button className="primary-button compact-button" type="button" onClick={() => setCreating(true)}><Plus size={15} />Add point</button>}<RefreshButton loading={points.loading || policy.loading} onClick={() => { points.refresh(); policy.refresh(); staff.refresh(); scales.refresh(); }} /></div></div>
    <ActionNotice message={notice} /><ActionNotice message={error} error />{policy.error && <ErrorState title="Muster policy unavailable" error={policy.error} onRetry={policy.refresh} />}
    <div className="muster-policy">
      <DetailGrid><DetailRow label="Delivery charge">{titleCase(policy.data?.policy.defaultChargePolicy ?? "buyer")} pays</DetailRow><DetailRow label="Gig Muster"><StatusBadge status={policy.data?.policy.gigRunnersEligible ?? false} label={policy.data?.policy.gigRunnersEligible ? "Eligible" : "Off"} /></DetailRow><DetailRow label="Updated">{dateTime(policy.data?.policy.updatedAt)}</DetailRow></DetailGrid>
      {isAdmin && policy.data && <div className="form-grid two"><SelectField label="Charge default" value={policy.data.policy.defaultChargePolicy} onChange={(defaultChargePolicy) => void changePolicy({ defaultChargePolicy: defaultChargePolicy as "buyer" | "platform", gigRunnersEligible: policy.data!.policy.gigRunnersEligible })}><option value="buyer">Buyer</option><option value="platform">Platform</option></SelectField><label className="checkbox-field"><input type="checkbox" checked={policy.data.policy.gigRunnersEligible} disabled={policyBusy} onChange={(event) => void changePolicy({ defaultChargePolicy: policy.data!.policy.defaultChargePolicy, gigRunnersEligible: event.target.checked })} /><span><strong>Gig Muster eligible</strong></span></label></div>}
    </div>
    {points.loading && <LoadingState label="Loading Muster Points…" />}
    {points.error && <ErrorState error={points.error} onRetry={points.refresh} />}
    {!points.loading && !points.error && items.length === 0 && <EmptyState title="No Muster Points" icon={<MapPin size={24} />} />}
    {items.length > 0 && <div className="governance-columns"><div className="governance-list">{items.map((point) => <button type="button" key={point.id} className={selectedId === point.id ? "selected" : ""} onClick={() => setSelectedId(point.id)}><MapPin size={17} /><div><strong>{point.name}</strong><span>{point.partnerName}</span></div><StatusBadge status={point.active} /></button>)}</div>
      <div className="governance-detail">{selected && <div className="detail-stack"><div className="detail-title-row"><div><h3 className="detail-market-name">{selected.name}</h3><CopyValue value={selected.id} /></div><div className="inline-actions"><button className="icon-button" type="button" aria-label="Audit Muster Point" onClick={() => setAuditing(true)}><History size={15} /></button>{canManage && <>
        <button className="icon-button" type="button" aria-label="Edit Muster Point" onClick={() => setEditing(selected)}><Pencil size={15} /></button>
        {selected.active ? (
          <button className="icon-button danger-icon" type="button" aria-label="Deactivate Muster Point" onClick={() => setDeactivating(true)}><Trash2 size={15} /></button>
        ) : (
          <button className="secondary-button compact-button" type="button" onClick={async () => { try { await updateMusterPoint(selected.id, { active: true }); saved("Muster Point activated."); } catch (reason) { setError(reason instanceof Error ? reason.message : "Muster Point could not be activated."); } }}>Activate</button>
        )}
      </>}</div></div>
        <DetailGrid><DetailRow label="Partner">{selected.partnerName}</DetailRow><DetailRow label="Contact">{selected.partnerContactName} · {selected.partnerContactPhone}</DetailRow><DetailRow label="Email">{selected.partnerContactEmail ?? "—"}</DetailRow><DetailRow label="Charge override">{titleCase(selected.chargePolicyOverride ?? "Market default")}</DetailRow><DetailRow label="Coordinates" wide>{selected.location.latitude.toFixed(6)}, {selected.location.longitude.toFixed(6)}</DetailRow></DetailGrid><p className="record-memo">{selected.collectionInstructions}</p>
        <section className="detail-section"><div className="detail-section-heading"><h3>Point staff</h3>{isAdmin && <button className="secondary-button compact-button" type="button" onClick={() => setAddingStaff(true)}><UserPlus size={14} />Add staff</button>}</div>{staff.loading && <LoadingState />}{staff.error && <ErrorState error={staff.error} onRetry={staff.refresh} />}{staff.data && staff.data.items.filter((scope) => scope.active).length === 0 && <EmptyState title="No active staff" />}<div className="member-list">{staff.data?.items.filter((scope) => scope.active).map((scope) => <div key={scope.id}><KeyRound size={16} /><div><CopyValue value={scope.operatorId} display={scope.operatorId} /><span>Scoped {dateTime(scope.createdAt)}</span></div>{isAdmin && <button className="icon-button danger-icon" type="button" aria-label={`Revoke ${scope.operatorId}`} onClick={() => setRemovingStaff(scope)}><UserMinus size={15} /></button>}</div>)}</div></section>
        <section className="detail-section"><div className="detail-section-heading"><h3>Calibrated scales</h3>{canManage && <button className="secondary-button compact-button" type="button" onClick={() => setAddingScale(true)}><Plus size={14} />Add scale</button>}</div>{scales.loading && <LoadingState />}{scales.error && <ErrorState error={scales.error} onRetry={scales.refresh} />}{scales.data && scales.data.items.length === 0 && <EmptyState title="No scales" icon={<Scale size={22} />} />}<div className="record-cards">{scales.data?.items.map((scale) => { const overdue = scale.calibrationDueAt <= now; return <article key={scale.id}><div><strong>{scale.assetTag}</strong><StatusBadge status={overdue ? "overdue" : scale.active} /></div><CopyValue value={scale.id} /><DetailGrid><DetailRow label="Valid until">{dateTime(scale.calibrationDueAt)}</DetailRow><DetailRow label="Revalidation">{relativeTime(scale.calibrationDueAt)}</DetailRow></DetailGrid>{canManage && <div className="inline-actions"><button className="secondary-button compact-button" type="button" onClick={() => setCalibrating(scale)}>Revalidate</button><button className="secondary-button compact-button" type="button" onClick={async () => { try { await setScaleActive(scale.id, !scale.active); saved(`${scale.assetTag} ${scale.active ? "deactivated" : "activated"}.`); } catch (reason) { setError(reason instanceof Error ? reason.message : "Scale could not be updated."); } }}>{scale.active ? "Deactivate" : "Activate"}</button></div>}</article>; })}</div></section>
      </div>}</div></div>}
    {creating && <PointDialog market={market} onClose={() => setCreating(false)} onSaved={() => saved("Muster Point created.")} />}
    {editing && <PointDialog market={market} point={editing} onClose={() => setEditing(null)} onSaved={() => saved("Muster Point updated.")} />}
    {deactivating && selected && <ConfirmDialog destructive title={`Deactivate ${selected.name}?`} confirmLabel="Deactivate point" onClose={() => setDeactivating(false)} onConfirm={async () => { await deactivateMusterPoint(selected.id); saved("Muster Point deactivated."); }} />}
    {addingStaff && selected && <StaffDialog point={selected} onClose={() => setAddingStaff(false)} onSaved={() => saved("Point staff added.")} />}
    {removingStaff && selected && <ConfirmDialog destructive title={`Revoke ${removingStaff.operatorId}?`} confirmLabel="Revoke staff" onClose={() => setRemovingStaff(null)} onConfirm={async () => { await setMusterPointStaff(selected.id, removingStaff.operatorId, false); saved("Point staff revoked."); }} />}
    {addingScale && selected && <ScaleDialog pointId={selected.id} onClose={() => setAddingScale(false)} onSaved={() => saved("Calibrated scale added.")} />}
    {calibrating && <ScaleDialog scale={calibrating} onClose={() => setCalibrating(null)} onSaved={() => saved("Scale calibration recorded.")} />}
    {auditing && selected && <GovernanceAuditDialog entityType="muster-point" entityId={selected.id} onClose={() => setAuditing(false)} />}
  </section>;
}

function PointDialog({ market, point, onClose, onSaved }: { market: OpsMarket; point?: MusterPoint; onClose: () => void; onSaved: () => void }) {
  const center = market.config?.geo?.center ?? { latitude: market.centerLatitude ?? 6.4541, longitude: market.centerLongitude ?? 3.3947 };
  const [form, setForm] = useState<MusterPointInput>({ marketId: market.id, name: point?.name ?? "", location: point?.location ?? center, partnerName: point?.partnerName ?? "", partnerContactName: point?.partnerContactName ?? "", partnerContactPhone: point?.partnerContactPhone ?? "", partnerContactEmail: point?.partnerContactEmail ?? "", collectionInstructions: point?.collectionInstructions ?? "", chargePolicyOverride: point?.chargePolicyOverride ?? null });
  const set = <K extends keyof MusterPointInput>(key: K, value: MusterPointInput[K]) => setForm((current) => ({ ...current, [key]: value }));
  return <ConfirmDialog title={point ? `Edit ${point.name}` : "Add Muster Point"} confirmLabel={point ? "Save point" : "Add point"} onClose={onClose} onConfirm={async () => { if (!form.name.trim() || !form.partnerName.trim() || !form.partnerContactName.trim() || !form.partnerContactPhone.trim() || !form.collectionInstructions.trim()) throw new Error("Complete all required point fields."); const payload = { ...form, partnerContactEmail: form.partnerContactEmail?.trim() || undefined }; if (point) { const changes: Partial<MusterPointInput> = { ...payload }; delete changes.marketId; await updateMusterPoint(point.id, changes); } else await createMusterPoint(payload); onSaved(); }}><div className="form-stack"><MarketLocationMap latitude={center.latitude} longitude={center.longitude} radiusMeters={market.config?.geo?.radiusMeters ?? market.geofenceRadiusMeters ?? 750} marker={form.location} label="Muster Point location map" onLocationChange={(latitude, longitude) => set("location", { latitude, longitude })} /><div className="form-grid two"><label>Name<input autoFocus required value={form.name} onChange={(event) => set("name", event.target.value)} /></label><label>Partner<input required value={form.partnerName} onChange={(event) => set("partnerName", event.target.value)} /></label><label>Contact name<input required value={form.partnerContactName} onChange={(event) => set("partnerContactName", event.target.value)} /></label><label>Contact phone<input required value={form.partnerContactPhone} onChange={(event) => set("partnerContactPhone", event.target.value)} /></label><label>Contact email<input type="email" value={form.partnerContactEmail} onChange={(event) => set("partnerContactEmail", event.target.value)} /></label><label>Charge override<select value={form.chargePolicyOverride ?? ""} onChange={(event) => set("chargePolicyOverride", (event.target.value || null) as "buyer" | "platform" | null)}><option value="">Market default</option><option value="buyer">Buyer</option><option value="platform">Platform</option></select></label><label>Latitude<input type="number" required min={-90} max={90} step="0.000001" value={form.location.latitude} onChange={(event) => set("location", { ...form.location, latitude: Number(event.target.value) })} /></label><label>Longitude<input type="number" required min={-180} max={180} step="0.000001" value={form.location.longitude} onChange={(event) => set("location", { ...form.location, longitude: Number(event.target.value) })} /></label></div><label>Collection instructions<textarea required rows={4} value={form.collectionInstructions} onChange={(event) => set("collectionInstructions", event.target.value)} /></label></div></ConfirmDialog>;
}

function StaffDialog({ point, onClose, onSaved }: { point: MusterPoint; onClose: () => void; onSaved: () => void }) {
  const [operatorId, setOperatorId] = useState("");
  return <ConfirmDialog title={`Add staff to ${point.name}`} confirmLabel="Add staff" onClose={onClose} onConfirm={async () => { if (!operatorId.trim()) throw new Error("Operator ID is required."); await setMusterPointStaff(point.id, operatorId.trim(), true); onSaved(); }}><label className="dialog-field">Operator ID<input autoFocus required value={operatorId} onChange={(event) => setOperatorId(event.target.value)} /></label></ConfirmDialog>;
}

function ScaleDialog({ pointId, scale, onClose, onSaved }: { pointId?: string; scale?: CalibratedScale; onClose: () => void; onSaved: () => void }) {
  const [assetTag, setAssetTag] = useState(scale?.assetTag ?? "");
  const [evidence, setEvidence] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [minimum] = useState(() => localInput(Date.now()));
  return <ConfirmDialog title={scale ? `Revalidate ${scale.assetTag}` : "Add calibrated scale"} confirmLabel={scale ? "Record calibration" : "Add scale"} onClose={onClose} onConfirm={async () => { const input = { evidenceRefs: lines(evidence), validUntil: timestamp(validUntil, "Calibration validity") }; if (input.evidenceRefs.length === 0) throw new Error("Calibration evidence is required."); if (scale) await revalidateScale(scale.id, input); else await createCalibratedScale(pointId!, { ...input, assetTag: assetTag.trim() }); onSaved(); }}><div className="form-stack">{!scale && <label>Asset tag<input autoFocus required value={assetTag} onChange={(event) => setAssetTag(event.target.value)} /></label>}<label>Evidence references<textarea required rows={3} value={evidence} onChange={(event) => setEvidence(event.target.value)} /></label><label>Valid until<input type="datetime-local" required value={validUntil} min={minimum} onChange={(event) => setValidUntil(event.target.value)} /></label></div></ConfirmDialog>;
}

export function CalibrationHistory({ scaleId }: { scaleId: string }) {
  const resource = useResource<{ scale: CalibratedScale; calibrations: Array<{ id: string; evidenceRefs: string[]; calibratedBy: string; calibratedAt: number; validUntil: number }> }>(`/ops/api/admin/muster/scales/${encodeURIComponent(scaleId)}`);
  return <div>{resource.loading && <LoadingState />}{resource.error && <ErrorState error={resource.error} onRetry={resource.refresh} />}{resource.data?.calibrations.map((calibration) => <article key={calibration.id}><DetailGrid><DetailRow label="Calibrated">{dateTime(calibration.calibratedAt)}</DetailRow><DetailRow label="Valid until">{dateTime(calibration.validUntil)}</DetailRow><DetailRow label="Operator">{calibration.calibratedBy}</DetailRow></DetailGrid><EvidenceList refs={calibration.evidenceRefs} /></article>)}</div>;
}
