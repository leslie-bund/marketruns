"use client";

import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useOperator } from "../../../components/operator-context";
import { operatorCapture, operatorPost } from "../../../src/lib/operator-api";
import type { CustodyCapture } from "../../../src/lib/custody-workflow";
import {
  RoutesSchema,
  SecondMileSealSchema,
  type SecondMileSeal,
} from "../../../src/lib/logistics";
import { PageHeader, StatePanel, Status, formatDate } from "../../../components/ui";
import { ScopeRequired, useLiveResource } from "../../../components/use-live-resource";

export default function LoadsPage() {
  const { scope, can } = useOperator();
  const { data, loading, error, reload } = useLiveResource("routes", scope, RoutesSchema);
  const [selectedLoadId, setSelectedLoadId] = useState("");
  const [capture, setCapture] = useState<CustodyCapture | null>(null);
  const [pending, setPending] = useState(false);
  const [mutationError, setMutationError] = useState("");
  const [result, setResult] = useState<SecondMileSeal | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const allowed = can("inventory:manage");
  const loads = Array.from(new Map((data?.routes ?? []).flatMap((route) => route.pallets).map((load) => [load.loadId, load])).values());
  const selected = loads.find((load) => load.loadId === selectedLoadId) ?? loads.find((load) => load.status === "building") ?? loads[0] ?? null;

  function selectLoad(loadId: string) {
    setSelectedLoadId(loadId); setCapture(null); setResult(null); setMutationError("");
    if (photoInput.current) photoInput.current.value = "";
  }

  async function captureChanged(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setResult(null); setMutationError("");
    if (!file || !scope) { setCapture(null); return; }
    setCapture({ name: file.name, status: "uploading" });
    try {
      const uploaded = await operatorCapture(scope, file);
      setCapture({ name: file.name, status: "ready", ref: uploaded.ref, capturedAt: uploaded.capturedAt });
    } catch (cause) {
      setCapture({ name: file.name, status: "failed", error: cause instanceof Error ? cause.message : "Private evidence upload failed." });
    }
  }

  async function seal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope || !selected || capture?.status !== "ready") return;
    const values = new FormData(event.currentTarget);
    setPending(true); setMutationError(""); setResult(null);
    try {
      const sealed = await operatorPost("second-mile-load-seal", scope, {
        loadId: selected.loadId,
        actualWeightKg: Number(values.get("actualWeightKg")),
        actualVolumeCm3: Number(values.get("actualVolumeCm3")),
        evidence: [{ ref: capture.ref, capturedAt: capture.capturedAt }],
        discrepancies: [],
      }, SecondMileSealSchema);
      setResult(sealed); reload();
    } catch (cause) {
      setMutationError(cause instanceof Error ? cause.message : "Second-Mile load sealing failed.");
    } finally { setPending(false); }
  }

  return <>
    <PageHeader eyebrow="SECOND-MILE LOAD SEALING" title="Whole Carts, measured and sealed." description="Seal only received, paid whole-Cart loads with fresh private evidence. Actual measurements feed manual finance review and never reprice the buyer." action={<button className="button secondary" onClick={reload}>Refresh loads</button>} />
    {!scope ? <ScopeRequired /> : <div className="inventory-grid">
      <section className="panel table-panel"><div className="panel-heading"><div><span className="eyebrow">LOGICAL PALLETS</span><h2>Loads at this Point</h2></div><span className="record-count">{loads.length} loads returned</span></div><StatePanel loading={loading} error={error} empty={!loading && !error && loads.length === 0}><div className="table-scroll"><table><thead><tr><th>Load / Pallet</th><th>Whole Carts</th><th>Declared bags</th><th>Sealed</th><th>Status</th></tr></thead><tbody>{loads.map((load) => <tr key={load.loadId}><td><span className="mono">{load.loadId}</span><small className="mono">{load.id}</small></td><td>{load.cartIds.length}<small>{load.cartIds.join(", ")}</small></td><td>{load.declaredBagCount}</td><td>{load.sealedAt === null ? "—" : formatDate(load.sealedAt)}</td><td><Status value={load.status} /></td></tr>)}</tbody></table></div></StatePanel></section>
      <aside className="panel discrepancy-submit"><span className="eyebrow">AUTHORIZED SEAL COMMAND</span><h2>Measure a building load</h2><form className="stack-form" onSubmit={seal}>
        <label>Second-Mile load<select aria-label="Second-Mile load" value={selected?.loadId ?? ""} onChange={(event) => selectLoad(event.target.value)} required><option value="" disabled>Select a load</option>{loads.map((load) => <option key={load.loadId} value={load.loadId}>{load.loadId} · {load.status}</option>)}</select></label>
        {selected ? <p className="form-message">{selected.cartIds.length} whole Carts · {selected.declaredBagCount} declared Bags. Every Cart must already have confirmed Sortation receipt at this Point.</p> : null}
        <div className="field-row"><label>Actual weight (kg)<input name="actualWeightKg" type="number" min="0.001" step="any" required disabled={selected?.status !== "building"} /></label><label>Actual volume (cm³)<input name="actualVolumeCm3" type="number" min="1" step="any" required disabled={selected?.status !== "building"} /></label></div>
        <label className="file-capture"><span>Fresh seal evidence photo</span><input ref={photoInput} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" required disabled={!allowed || pending || selected?.status !== "building"} onChange={(event) => void captureChanged(event)} /><small>The edge stores the image privately and supplies the capture timestamp used by the seal command.</small></label>
        {capture?.status === "uploading" ? <p className="form-message" role="status">Uploading {capture.name} to private edge storage…</p> : null}
        {capture?.status === "ready" ? <div className="form-result success" role="status"><strong>Fresh evidence ready</strong><p>{capture.name} · {formatDate(capture.capturedAt)}</p><code className="mono">{capture.ref}</code></div> : null}
        {capture?.status === "failed" ? <div className="form-result error" role="alert"><strong>Evidence upload failed</strong><p>{capture.error}</p></div> : null}
        {!allowed ? <p className="form-message error">A receiver, manager, or owner Point Role is required.</p> : null}
        {mutationError ? <div className="form-result error" role="alert">{mutationError}</div> : null}
        {result ? <div className="form-result success" role="status"><strong>Load {result.loadId} sealed by the edge</strong><p>{result.actualWeightKg} kg · {result.actualVolumeCm3} cm³ · measured by {result.measuredBy}</p><p>After confirmed delivery, Ops → Logistics → Manual finance reviews the actual weight, distance, and Runner Contract weekly. No automatic Dispatch or buyer reprice is created.</p></div> : null}
        <button className="button" disabled={!allowed || pending || selected?.status !== "building" || capture?.status !== "ready"}>{pending ? "Sealing load…" : "Seal Second-Mile load"}</button>
      </form></aside>
    </div>}
  </>;
}
