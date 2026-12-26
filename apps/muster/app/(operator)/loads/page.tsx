"use client";

import { useRef, useState, type ChangeEvent, type Dispatch, type FormEvent, type SetStateAction } from "react";
import { useOperator } from "../../../components/operator-context";
import { operatorCapture, operatorPost } from "../../../src/lib/operator-api";
import type { CustodyCapture } from "../../../src/lib/custody-workflow";
import {
  RoutesSchema,
  SecondMileCartsSchema,
  SecondMileSealSchema,
  SortationCartMeasurementSchema,
  type SecondMileSeal,
  type SortationCartMeasurement,
} from "../../../src/lib/logistics";
import { PageHeader, StatePanel, Status, formatDate } from "../../../components/ui";
import { ScopeRequired, useLiveResource } from "../../../components/use-live-resource";

export default function LoadsPage() {
  const { scope, can } = useOperator();
  const routes = useLiveResource("routes", scope, RoutesSchema);
  const secondMileCarts = useLiveResource("second-mile-carts", scope, SecondMileCartsSchema);
  const [selectedLoadId, setSelectedLoadId] = useState("");
  const [selectedCartId, setSelectedCartId] = useState("");
  const [sealCapture, setSealCapture] = useState<CustodyCapture | null>(null);
  const [measurementCapture, setMeasurementCapture] = useState<CustodyCapture | null>(null);
  const [sealPending, setSealPending] = useState(false);
  const [measurementPending, setMeasurementPending] = useState(false);
  const [sealError, setSealError] = useState("");
  const [measurementError, setMeasurementError] = useState("");
  const [sealResult, setSealResult] = useState<SecondMileSeal | null>(null);
  const [measurementResult, setMeasurementResult] = useState<SortationCartMeasurement | null>(null);
  const sealPhotoInput = useRef<HTMLInputElement>(null);
  const measurementPhotoInput = useRef<HTMLInputElement>(null);
  const allowed = can("inventory:manage");
  const loads = Array.from(new Map((routes.data?.routes ?? []).flatMap((route) => route.pallets).map((load) => [load.loadId, load])).values());
  const selected = loads.find((load) => load.loadId === selectedLoadId) ?? loads.find((load) => load.status === "building") ?? loads[0] ?? null;
  const carts = secondMileCarts.data?.carts ?? [];
  const unmeasuredCarts = carts.filter((cart) => cart.actualWeightKg === null);
  const selectedCart = unmeasuredCarts.find((cart) => cart.cartId === selectedCartId) ?? unmeasuredCarts[0] ?? null;

  function refresh() {
    routes.reload();
    secondMileCarts.reload();
  }

  function selectLoad(loadId: string) {
    setSelectedLoadId(loadId);
    setSealCapture(null);
    setSealResult(null);
    setSealError("");
    if (sealPhotoInput.current) sealPhotoInput.current.value = "";
  }

  function selectCart(cartId: string) {
    setSelectedCartId(cartId);
    setMeasurementCapture(null);
    setMeasurementResult(null);
    setMeasurementError("");
    if (measurementPhotoInput.current) measurementPhotoInput.current.value = "";
  }

  async function captureChanged(
    event: ChangeEvent<HTMLInputElement>,
    setCapture: Dispatch<SetStateAction<CustodyCapture | null>>,
    setError: Dispatch<SetStateAction<string>>,
  ) {
    const file = event.target.files?.[0];
    setError("");
    if (!file || !scope) { setCapture(null); return; }
    setCapture({ name: file.name, status: "uploading" });
    try {
      const uploaded = await operatorCapture(scope, file);
      setCapture({ name: file.name, status: "ready", ref: uploaded.ref, capturedAt: uploaded.capturedAt });
    } catch (cause) {
      setCapture({ name: file.name, status: "failed", error: cause instanceof Error ? cause.message : "Private evidence upload failed." });
    }
  }

  async function measure(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope || !selectedCart || measurementCapture?.status !== "ready") return;
    const form = event.currentTarget;
    const values = new FormData(form);
    setMeasurementPending(true);
    setMeasurementError("");
    setMeasurementResult(null);
    try {
      const measured = await operatorPost("sortation-cart-measurement", scope, {
        cartId: selectedCart.cartId,
        actualWeightKg: Number(values.get("actualWeightKg")),
        actualVolumeCm3: Number(values.get("actualVolumeCm3")),
        evidence: [{ ref: measurementCapture.ref, capturedAt: measurementCapture.capturedAt }],
      }, SortationCartMeasurementSchema);
      setMeasurementResult(measured);
      setSelectedCartId("");
      setMeasurementCapture(null);
      if (measurementPhotoInput.current) measurementPhotoInput.current.value = "";
      form.reset();
      refresh();
    } catch (cause) {
      setMeasurementError(cause instanceof Error ? cause.message : "Cart measurement failed.");
    } finally { setMeasurementPending(false); }
  }

  async function seal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope || !selected || sealCapture?.status !== "ready") return;
    setSealPending(true);
    setSealError("");
    setSealResult(null);
    try {
      const sealed = await operatorPost("second-mile-load-seal", scope, {
        loadId: selected.loadId,
        evidence: [{ ref: sealCapture.ref, capturedAt: sealCapture.capturedAt }],
        discrepancies: [],
      }, SecondMileSealSchema);
      setSealResult(sealed);
      routes.reload();
    } catch (cause) {
      setSealError(cause instanceof Error ? cause.message : "Second-Mile load sealing failed.");
    } finally { setSealPending(false); }
  }

  return <>
    <PageHeader eyebrow="SECOND-MILE LOAD PLANNING" title="Whole Carts, measured and sealed." description="Confirm Sortation receipt, measure each whole Cart with fresh evidence, then let the edge group compatible Carts by next Directed Route and available Second-Mile Runner weight capacity. Sealing totals those Cart measurements; it never reprices the buyer." action={<button className="button secondary" onClick={refresh}>Refresh planning</button>} />
    {!scope ? <ScopeRequired /> : <>
      <div className="inventory-grid">
        <section className="panel table-panel">
          <div className="panel-heading"><div><span className="eyebrow">RECEIVED WHOLE CARTS</span><h2>Measurement queue</h2></div><span className="record-count">{carts.length} Carts awaiting a load</span></div>
          <StatePanel loading={secondMileCarts.loading} error={secondMileCarts.error} empty={!secondMileCarts.loading && !secondMileCarts.error && carts.length === 0}>
            <div className="table-scroll"><table><thead><tr><th>Cart</th><th>Declared bags</th><th>Sortation receipt</th><th>Actual measurement</th></tr></thead><tbody>{carts.map((cart) => <tr key={cart.cartId}>
              <td><span className="mono">{cart.cartId}</span><small className="mono">{cart.marketId}</small></td>
              <td>{cart.declaredBagCount}</td>
              <td>{formatDate(cart.sortationReceivedAt)}</td>
              <td>{cart.actualWeightKg === null ? <Status value="measurement-required" /> : <>{cart.actualWeightKg} kg<small>{cart.actualVolumeCm3} cm³ · {formatDate(cart.measuredAt!)}</small></>}</td>
            </tr>)}</tbody></table></div>
          </StatePanel>
        </section>
        <aside className="panel discrepancy-submit"><span className="eyebrow">PER-CART MEASUREMENT</span><h2>Measure before Pallet assignment</h2>
          <form className="stack-form" onSubmit={measure}>
            <label>Received Cart<select aria-label="Received Cart" value={selectedCart?.cartId ?? ""} onChange={(event) => selectCart(event.target.value)} required disabled={!allowed || measurementPending || unmeasuredCarts.length === 0}>
              <option value="" disabled>{unmeasuredCarts.length === 0 ? "No unmeasured Carts" : "Select a Cart"}</option>
              {unmeasuredCarts.map((cart) => <option key={cart.cartId} value={cart.cartId}>{cart.cartId} · {cart.declaredBagCount} declared Bags</option>)}
            </select></label>
            <div className="field-row">
              <label>Actual weight (kg)<input name="actualWeightKg" type="number" min="0.001" step="any" required disabled={!allowed || measurementPending || !selectedCart} /></label>
              <label>Actual volume (cm³)<input name="actualVolumeCm3" type="number" min="1" step="any" required disabled={!allowed || measurementPending || !selectedCart} /></label>
            </div>
            <label className="file-capture"><span>Fresh measurement evidence photo</span><input ref={measurementPhotoInput} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" required disabled={!allowed || measurementPending || !selectedCart} onChange={(event) => { setMeasurementResult(null); void captureChanged(event, setMeasurementCapture, setMeasurementError); }} /><small>The edge verifies the capture is fresh, follows confirmed Sortation receipt, and stores the evidence privately.</small></label>
            {measurementCapture?.status === "uploading" ? <p className="form-message" role="status">Uploading {measurementCapture.name} to private edge storage…</p> : null}
            {measurementCapture?.status === "ready" ? <div className="form-result success" role="status"><strong>Fresh evidence ready</strong><p>{measurementCapture.name} · {formatDate(measurementCapture.capturedAt)}</p></div> : null}
            {measurementCapture?.status === "failed" ? <div className="form-result error" role="alert"><strong>Evidence upload failed</strong><p>{measurementCapture.error}</p></div> : null}
            {!allowed ? <p className="form-message error">A receiver, manager, or owner Point Role is required.</p> : null}
            {measurementError ? <div className="form-result error" role="alert">{measurementError}</div> : null}
            {measurementResult ? <div className="form-result success" role="status"><strong>Cart {measurementResult.cartId} measured</strong><p>{measurementResult.actualWeightKg} kg · {measurementResult.actualVolumeCm3} cm³</p><p>{measurementResult.plannedLoadIds.length > 0 ? `Pallet planning updated: ${measurementResult.plannedLoadIds.join(", ")}` : "Measurement saved. The Cart is waiting for a compatible Directed Route and Second-Mile Runner weight capacity."}</p></div> : null}
            <button className="button" disabled={!allowed || measurementPending || !selectedCart || measurementCapture?.status !== "ready"}>{measurementPending ? "Measuring Cart…" : "Save measurement and plan"}</button>
          </form>
        </aside>
      </div>
      <div className="inventory-grid">
        <section className="panel table-panel">
          <div className="panel-heading"><div><span className="eyebrow">LOGICAL PALLETS</span><h2>Loads at this Point</h2></div><span className="record-count">{loads.length} loads returned</span></div>
          <StatePanel loading={routes.loading} error={routes.error} empty={!routes.loading && !routes.error && loads.length === 0}>
            <div className="table-scroll"><table><thead><tr><th>Load / Pallet</th><th>Whole Carts</th><th>Declared bags</th><th>Actual / weight limit</th><th>Status</th></tr></thead><tbody>{loads.map((load) => <tr key={load.loadId}>
              <td><span className="mono">{load.loadId}</span><small className="mono">{load.id}</small></td>
              <td>{load.cartIds.length}<small>{load.cartIds.join(", ")}</small></td>
              <td>{load.declaredBagCount}</td>
              <td>{load.actualWeightKg === null ? "Seal to derive" : `${load.actualWeightKg} kg / ${load.weightCapacityKg ?? "—"} kg`}<small>{load.actualVolumeCm3 === null ? "Awaiting seal evidence" : `${load.actualVolumeCm3} cm³ · ${formatDate(load.sealedAt!)}`}</small></td>
              <td><Status value={load.status} /></td>
            </tr>)}</tbody></table></div>
          </StatePanel>
        </section>
        <aside className="panel discrepancy-submit"><span className="eyebrow">AUTHORIZED SEAL COMMAND</span><h2>Seal a measured building load</h2>
          <form className="stack-form" onSubmit={seal}>
            <label>Second-Mile load<select aria-label="Second-Mile load" value={selected?.loadId ?? ""} onChange={(event) => selectLoad(event.target.value)} required><option value="" disabled>Select a load</option>{loads.map((load) => <option key={load.loadId} value={load.loadId}>{load.loadId} · {load.status}</option>)}</select></label>
            {selected ? <p className="form-message">{selected.cartIds.length} whole Carts · {selected.declaredBagCount} declared Bags · {selected.weightCapacityKg ?? "—"} kg Runner limit. The edge derives actual totals from the member Cart measurements.</p> : null}
            <label className="file-capture"><span>Fresh seal evidence photo</span><input ref={sealPhotoInput} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" required disabled={!allowed || sealPending || selected?.status !== "building"} onChange={(event) => { setSealResult(null); void captureChanged(event, setSealCapture, setSealError); }} /><small>The edge stores the image privately and supplies the capture timestamp used by the seal command.</small></label>
            {sealCapture?.status === "uploading" ? <p className="form-message" role="status">Uploading {sealCapture.name} to private edge storage…</p> : null}
            {sealCapture?.status === "ready" ? <div className="form-result success" role="status"><strong>Fresh evidence ready</strong><p>{sealCapture.name} · {formatDate(sealCapture.capturedAt)}</p><code className="mono">{sealCapture.ref}</code></div> : null}
            {sealCapture?.status === "failed" ? <div className="form-result error" role="alert"><strong>Evidence upload failed</strong><p>{sealCapture.error}</p></div> : null}
            {!allowed ? <p className="form-message error">A receiver, manager, or owner Point Role is required.</p> : null}
            {sealError ? <div className="form-result error" role="alert">{sealError}</div> : null}
            {sealResult ? <div className="form-result success" role="status"><strong>Load {sealResult.loadId} sealed by the edge</strong><p>{sealResult.actualWeightKg} kg · {sealResult.actualVolumeCm3} cm³ · sealed by {sealResult.measuredBy}</p><p>After confirmed delivery, Ops → Logistics → Manual finance reviews the actual weight, distance, and Runner Contract weekly. No automatic Dispatch or buyer reprice is created.</p></div> : null}
            <button className="button" disabled={!allowed || sealPending || selected?.status !== "building" || sealCapture?.status !== "ready"}>{sealPending ? "Sealing load…" : "Seal Second-Mile load"}</button>
          </form>
        </aside>
      </div>
    </>}
  </>;
}
