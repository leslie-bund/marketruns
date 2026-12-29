import { useState, type FormEvent } from "react";
import { ClipboardList, Play, ShieldCheck } from "lucide-react";
import { CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, LoadingState, StatusBadge } from "../ops";
import { dateTime, money, titleCase } from "../../lib/format";
import {
  getRehearsalProvisioningChecklist,
  type RehearsalMarketPathPlan,
  type RehearsalProvisioningChecklist,
  type RehearsalProvisioningQuery,
} from "../../lib/logistics-api";
import "./rehearsal.css";

function pathKind(plan: RehearsalMarketPathPlan): string {
  if (plan.status === "no-path") return "No feasible path";
  if (plan.routeVersions.length > 1) return "Transfer path";
  if (plan.routeVersions.length === 1) return "Direct path";
  return "No Second-Mile Route";
}

function CartPathPlan({ plan }: { plan: RehearsalMarketPathPlan }) {
  return <article className={`rehearsal-path-card ${plan.status}`}>
    <header><div><h3>{plan.marketId} rehearsal Cart</h3><p>{pathKind(plan)} · {plan.routeVersions.length} Second-Mile Route version{plan.routeVersions.length === 1 ? "" : "s"}</p></div><StatusBadge status={plan.status === "planned"} label={plan.status === "planned" ? "Path ready" : "No path"} /></header>
    <DetailGrid>
      <DetailRow label="Local Sortation Point"><CopyValue value={plan.sortationPointId} display={plan.sortationPointId} /></DetailRow>
      <DetailRow label="Consolidation Point">{plan.consolidationPointId ? <CopyValue value={plan.consolidationPointId} display={plan.consolidationPointId} /> : "No data"}</DetailRow>
      <DetailRow label="Estimated path cost">{money(plan.totalEstimatedCostKobo)}</DetailRow>
      <DetailRow label="Readiness">{pathKind(plan)}</DetailRow>
    </DetailGrid>
    <div className="rehearsal-path-detail"><h4>Returned Point path</h4>{plan.pointIds.length === 0 ? <p>No Point path was returned.</p> : <code>{plan.pointIds.join(" → ")}</code>}</div>
    <div className="rehearsal-path-detail"><h4>Returned directed edge ids</h4>{plan.edgeIds.length === 0 ? <p>No directed edges were returned.</p> : <ol>{plan.edgeIds.map((edgeId) => <li key={edgeId}><code>{edgeId}</code></li>)}</ol>}</div>
    <div className="rehearsal-path-detail"><h4>Selected Second-Mile Routes</h4>{plan.routeVersions.length === 0 ? <p>No Second-Mile Route versions were selected.</p> : <ul>{plan.routeVersions.map((route) => <li key={`${route.routeId}:${route.version}`}><code>{route.routeId}</code><span>v{route.version}</span></li>)}</ul>}</div>
    {plan.reasons.length > 0 && <div className="rehearsal-path-reasons"><h4>Planning reasons</h4><ul>{plan.reasons.map((reason, index) => <li key={`${reason.code}:${reason.pointId ?? ""}:${reason.edgeId ?? ""}:${index}`}><code>{reason.code}</code>{reason.pointId && <span>Point: {reason.pointId}</span>}{reason.edgeId && <span>Edge: {reason.edgeId}</span>}</li>)}</ul></div>}
  </article>;
}

export function RehearsalProvisioningResult({ result }: { result: RehearsalProvisioningChecklist }) {
  return <div className="rehearsal-result">
    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Read-only gate result</h2><span>Checked {dateTime(result.checkedAt)}</span></div><StatusBadge status={result.ready} label={result.ready ? "Ready" : "Not ready"} /></div>
      <div className="detail-stack"><DetailGrid>
        <DetailRow label="Ordered Market ids" wide>{result.marketIds[0]} → {result.marketIds[1]}</DetailRow>
        <DetailRow label="Market A Sortation Point"><CopyValue value={result.sortationPointIds[0]} display={result.sortationPointIds[0]} /></DetailRow>
        <DetailRow label="Market B Sortation Point"><CopyValue value={result.sortationPointIds[1]} display={result.sortationPointIds[1]} /></DetailRow>
        {result.expectedSharedSortationPointId && <DetailRow label="Legacy shared Sortation Point" wide><CopyValue value={result.expectedSharedSortationPointId} display={result.expectedSharedSortationPointId} /></DetailRow>}
      </DetailGrid></div>
    </section>

    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Every provisioning check</h2><span>{result.checks.filter((check) => check.status === "pass").length} of {result.checks.length} passing</span></div><ClipboardList size={18} /></div>
      {result.checks.length === 0 ? <EmptyState title="The edge returned no provisioning checks" /> : <ol className="rehearsal-check-list">{result.checks.map((check) => <li key={check.code} className={check.status}><div><strong>{titleCase(check.code)}</strong><p>{check.message}</p>{check.failureCode && <code>{check.failureCode}</code>}</div><StatusBadge status={check.status === "pass"} label={check.status === "pass" ? "Pass" : "Fail"} /></li>)}</ol>}
    </section>

    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Cart Path readiness</h2><span>Returned direct and transfer paths for each Market’s rehearsal Cart</span></div></div>
      {result.pathPlans.length === 0 ? <EmptyState title="The edge returned no Cart Path plans" /> : <div className="rehearsal-path-list">{result.pathPlans.map((plan) => <CartPathPlan key={plan.marketId} plan={plan} />)}</div>}
    </section>

    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Failure codes</h2><span>Explicit blockers returned by the edge</span></div></div>
      {result.failureCodes.length === 0 ? <div className="rehearsal-empty-inline"><StatusBadge status label="No failure codes" /></div> : <ul className="rehearsal-failure-list">{result.failureCodes.map((code) => <li key={code}><code>{code}</code></li>)}</ul>}
    </section>

    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Eligible Consolidation Points</h2><span>Operational, mapped to both Markets, with positive capacity</span></div></div>
      {result.consolidationPointIds.length === 0 ? <EmptyState title="No eligible Consolidation Points" /> : <ul className="rehearsal-id-list">{result.consolidationPointIds.map((pointId) => <li key={pointId}><CopyValue value={pointId} display={pointId} /></li>)}</ul>}
    </section>

    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Second-Mile Route versions</h2><span>Generated route versions returned by derived Cart Paths</span></div></div>
      {result.routeVersions.length === 0 ? <EmptyState title="No generated Second-Mile route versions" /> : <div className="table-scroll"><table className="data-table rehearsal-route-table"><thead><tr><th>Route</th><th>Version</th><th>Consolidation Point</th></tr></thead><tbody>{result.routeVersions.map((route) => <tr key={`${route.routeId}:${route.version}:${route.consolidationPointId}`}><td><CopyValue value={route.routeId} display={route.routeId} /></td><td>v{route.version}</td><td><CopyValue value={route.consolidationPointId} display={route.consolidationPointId} /></td></tr>)}</tbody></table></div>}
    </section>
  </div>;
}

export default function RehearsalProvisioningPanel() {
  const [firstMarketId, setFirstMarketId] = useState("");
  const [secondMarketId, setSecondMarketId] = useState("");
  const [mode, setMode] = useState<"separate" | "shared">("separate");
  const [firstSortationPointId, setFirstSortationPointId] = useState("");
  const [secondSortationPointId, setSecondSortationPointId] = useState("");
  const [sharedSortationPointId, setSharedSortationPointId] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<RehearsalProvisioningChecklist | null>(null);
  const [lastRun, setLastRun] = useState<RehearsalProvisioningQuery | null>(null);

  const run = async (input: RehearsalProvisioningQuery) => {
    setLoading(true);
    setError("");
    setResult(null);
    setLastRun(input);
    try {
      setResult(await getRehearsalProvisioningChecklist(input));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The rehearsal provisioning gate could not be read.");
    } finally {
      setLoading(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const marketIds = [firstMarketId.trim(), secondMarketId.trim()] as const;
    void run(mode === "separate"
      ? { marketIds, sortationPointIds: [firstSortationPointId.trim(), secondSortationPointId.trim()] }
      : { marketIds, sharedSortationPointId: sharedSortationPointId.trim() });
  };

  return <div className="page-stack rehearsal-panel">
    <section className="record-panel logistics-panel">
      <div className="panel-heading"><div><h2>Two-Market rehearsal provisioning</h2><span>Read-only operational gate</span></div><StatusBadge status="read-only" label="Read-only" /></div>
      <div className="logistics-panel-note"><ShieldCheck size={17} /><p>This panel only reads the edge checklist and never creates Points. There is <strong>no default geographic fallback</strong> and <strong>no startup auto-provisioning</strong>; an admin must provision and explicitly map every selected Sortation Point before rehearsal.</p></div>
      <div className="detail-stack"><form className="form-stack rehearsal-gate-form" onSubmit={submit}>
        <div className="form-grid two"><label>First Market ID<input required maxLength={200} value={firstMarketId} onChange={(event) => setFirstMarketId(event.target.value)} /></label><label>Second Market ID<input required maxLength={200} value={secondMarketId} onChange={(event) => setSecondMarketId(event.target.value)} /></label></div>
        <fieldset className="rehearsal-topology-field"><legend>Sortation topology</legend><label><input type="radio" name="sortation-topology" value="separate" checked={mode === "separate"} onChange={() => setMode("separate")} />Separate local Sortation Points</label><label><input type="radio" name="sortation-topology" value="shared" checked={mode === "shared"} onChange={() => setMode("shared")} />One shared Sortation Point where explicitly allowed</label></fieldset>
        {mode === "separate" ? <div className="form-grid two"><label>Market A local Sortation Point ID<input required maxLength={200} value={firstSortationPointId} onChange={(event) => setFirstSortationPointId(event.target.value)} /></label><label>Market B local Sortation Point ID<input required maxLength={200} value={secondSortationPointId} onChange={(event) => setSecondSortationPointId(event.target.value)} /></label></div> : <label>Admin-provisioned shared Sortation Point ID<input required maxLength={200} value={sharedSortationPointId} onChange={(event) => setSharedSortationPointId(event.target.value)} /></label>}
        <p className="muted-copy">Market and Sortation Point order is preserved. Market ids must be distinct; every Point must already exist and be explicitly mapped to its ordered Market. Shared mode uses the backwards-compatible shared-point check.</p>
        <button className="primary-button rehearsal-run-button" type="submit" disabled={loading}><Play size={15} />{loading ? "Running read-only gate…" : "Run read-only gate"}</button>
      </form></div>
    </section>

    {loading && <section className="record-panel"><LoadingState label="Checking two-Market rehearsal provisioning…" /></section>}
    {error && <section className="record-panel"><ErrorState title="Rehearsal provisioning gate unavailable" error={error} onRetry={lastRun ? () => void run(lastRun) : undefined} /></section>}
    {!loading && !error && !result && <section className="record-panel"><EmptyState title="Enter two Markets and a Sortation Point selection to run the checklist" /></section>}
    {result && <RehearsalProvisioningResult result={result} />}
  </div>;
}
