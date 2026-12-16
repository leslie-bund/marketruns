"use client";

import { useState, type FormEvent } from "react";
import { useOperator } from "../../../components/operator-context";
import { operatorPost } from "../../../src/lib/operator-api";
import { DiscrepanciesSchema, PackagingDiscrepancySchema, type PackagingDiscrepancy } from "../../../src/lib/logistics";
import { PageHeader, StatePanel, Status, formatDate } from "../../../components/ui";
import { ScopeRequired, useLiveResource } from "../../../components/use-live-resource";

function optionalNumber(value: FormDataEntryValue | null): number | undefined {
  const text = String(value ?? "").trim();
  return text ? Number(text) : undefined;
}

export default function DiscrepanciesPage() {
  const { scope, can } = useOperator();
  const { data, loading, error, reload } = useLiveResource("discrepancies", scope, DiscrepanciesSchema);
  const [pending, setPending] = useState(false);
  const [mutationError, setMutationError] = useState("");
  const [result, setResult] = useState<PackagingDiscrepancy | null>(null);
  const allowed = can("inventory:manage");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    setPending(true); setMutationError(""); setResult(null);
    try {
      const discrepancy = await operatorPost("discrepancy-record", scope, {
        ...(values.get("id") ? { id: values.get("id") } : {}),
        productId: values.get("productId"), cartId: values.get("cartId"),
        observed: {
          bagCount: Number(values.get("bagCount")),
          ...(optionalNumber(values.get("verifiedWeightKg")) !== undefined ? { verifiedWeightKg: optionalNumber(values.get("verifiedWeightKg")) } : {}),
          ...(optionalNumber(values.get("lengthCm")) !== undefined ? { lengthCm: optionalNumber(values.get("lengthCm")) } : {}),
          ...(optionalNumber(values.get("widthCm")) !== undefined ? { widthCm: optionalNumber(values.get("widthCm")) } : {}),
          ...(optionalNumber(values.get("heightCm")) !== undefined ? { heightCm: optionalNumber(values.get("heightCm")) } : {}),
        },
        evidenceRefs: String(values.get("evidenceRefs") ?? "").split(/[\n,]/).map((value) => value.trim()).filter(Boolean),
      }, PackagingDiscrepancySchema);
      setResult(discrepancy); form.reset(); reload();
    } catch (cause) { setMutationError(cause instanceof Error ? cause.message : "Packaging discrepancy submission failed."); }
    finally { setPending(false); }
  }

  return <>
    <PageHeader eyebrow="PACKAGING EXCEPTIONS" title="Observed, never repriced." description="Record actual packaging observations with existing authorized evidence references. Paid Cart charges remain unchanged." action={<button className="button secondary" onClick={reload}>Refresh discrepancies</button>} />
    {!scope ? <ScopeRequired /> : <div className="discrepancies-grid">
      <section className="panel table-panel"><div className="panel-heading"><div><span className="eyebrow">DISCREPANCY REGISTER</span><h2>Edge-returned observations</h2></div></div><StatePanel loading={loading} error={error} empty={!loading && !error && !data?.discrepancies.length}><div className="table-scroll"><table><thead><tr><th>Discrepancy</th><th>Product / Cart</th><th>Expected bags</th><th>Observed</th><th>Evidence</th><th>Recorded</th><th>Status</th></tr></thead><tbody>{data?.discrepancies.map((item) => <tr key={item.id}><td className="mono">{item.id}</td><td><span className="mono">{item.productId}</span><small className="mono">{item.cartId}</small></td><td>{item.expected.bagCount ?? "—"}</td><td>{item.observed.bagCount} bags<small>{item.observed.verifiedWeightKg === undefined ? "Weight not observed" : `${item.observed.verifiedWeightKg} kg verified`}</small></td><td>{item.evidenceRefs.length} references</td><td>{formatDate(item.recordedAt)}<small className="mono">{item.recordedBy}</small></td><td><Status value={item.status} /></td></tr>)}</tbody></table></div></StatePanel></section>
      <aside className="panel discrepancy-submit"><span className="eyebrow">NEW OBSERVATION</span><h2>Record a discrepancy</h2><p>Evidence references must come from an authorized upload. Muster does not create references or upload files on this screen.</p><form className="stack-form" onSubmit={submit}><label>Discrepancy ID (optional)<input name="id" className="mono" maxLength={200} placeholder="Reuse only to retry the same observation" /></label><label>Product ID<input name="productId" required className="mono" maxLength={200} /></label><label>Cart ID<input name="cartId" required className="mono" maxLength={200} /></label><label>Observed bag count<input name="bagCount" type="number" min="1" step="1" required /></label><label>Verified weight (kg)<input name="verifiedWeightKg" type="number" min="0.001" step="any" /></label><div className="field-row"><label>Length (cm)<input name="lengthCm" type="number" min="0.001" step="any" /></label><label>Width (cm)<input name="widthCm" type="number" min="0.001" step="any" /></label></div><label>Height (cm)<input name="heightCm" type="number" min="0.001" step="any" /></label><label>Evidence references<textarea name="evidenceRefs" required rows={4} placeholder="One authorized reference per line" /></label>{!allowed && <p className="form-message error">A receiver, manager, or owner Point Role is required.</p>}{mutationError && <div className="form-result error" role="alert">{mutationError}</div>}{result && <div className="form-result success" role="status"><strong>Discrepancy {result.id}: {result.status}</strong><p>{result.exposureBasis}</p></div>}<button className="button" disabled={pending || !allowed}>{pending ? "Recording observation…" : "Record discrepancy"}</button></form></aside>
    </div>}
  </>;
}
