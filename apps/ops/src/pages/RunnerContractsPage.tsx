import { useState } from "react";
import { Link } from "react-router";
import { ClipboardList, CopyPlus, Pencil, Plus, Trash2 } from "lucide-react";
import ConfirmDialog from "../components/ConfirmDialog";
import RunnerContractConfigurationForm from "../components/logistics/RunnerContractConfigurationForm";
import type { RunnerContractConfiguration, RunnerContractRecord, RunnerOption } from "../components/logistics/configuration-types";
import { ActionNotice, CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, LoadingState, PageHeader, RefreshButton, SearchField, SelectField, StatusBadge } from "../components/ops";
import { useAsyncResource } from "../hooks/use-async-resource";
import { useResource } from "../hooks/use-resource";
import { dateTime, includesQuery, money, titleCase } from "../lib/format";
import {
  getRunnerContractConfigurations,
  retireRunnerContractConfiguration,
  saveRunnerContractConfiguration,
  updateRunnerContractConfiguration,
} from "../lib/logistics-configuration-api";
import { useOpsUser } from "../lib/ops-context";
import { normalizedSecondMileRate, runnerContractStatus } from "../lib/runner-contracts";
import type { RunnerPool } from "../lib/types";

function commercialTerms(contract: RunnerContractRecord): string {
  if (contract.leg === "first-mile") return `${money(contract.fixedConsignmentFeeKobo)} / consignment`;
  if (contract.leg === "second-mile") return `${money(normalizedSecondMileRate(contract))} / kg-km`;
  return `${money(contract.floorRate?.baseKobo)} + ${money(contract.floorRate?.perKilometerKobo)}/km + ${money(contract.floorRate?.perMinuteKobo)}/min`;
}

function configurationFor(contract: RunnerContractRecord): RunnerContractConfiguration {
  if (contract.effectiveFrom === undefined) throw new Error(`${contract.id} has no effective-from value and cannot be edited safely.`);
  return { ...contract, active: contract.enabled ?? contract.active, effectiveFrom: contract.effectiveFrom };
}

type EditorState = { contract: RunnerContractConfiguration | null; duplicate: boolean; key: string };
const contractKey = (contract: RunnerContractRecord): string => `${contract.id}:${contract.version ?? 1}`;

export default function RunnerContractsPage() {
  const user = useOpsUser();
  const contracts = useAsyncResource(getRunnerContractConfigurations);
  const pools = useResource<{ items: RunnerPool[] }>("/ops/api/runner-pools");
  const [query, setQuery] = useState("");
  const [leg, setLeg] = useState("");
  const [channel, setChannel] = useState("");
  const [market, setMarket] = useState("");
  const [status, setStatus] = useState("");
  const [selectedIdState, setSelectedId] = useState("");
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [retiring, setRetiring] = useState<RunnerContractRecord | null>(null);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [now, setNow] = useState(Date.now);
  const canManage = user.role === "admin";
  const poolItems = pools.data?.items ?? [];

  const runnerOptions: RunnerOption[] = [...new Map(poolItems.filter((pool) => pool.active).flatMap((pool) =>
    pool.members.filter((member) => member.active).map((member) => [member.runnerId, {
      id: member.runnerId,
      poolId: pool.id,
      poolName: pool.name,
      marketId: pool.marketId,
    }]),
  )).values()];
  const runnerMarkets = (runnerId: string): string[] => [...new Set(poolItems.filter((pool) =>
    pool.members.some((member) => member.runnerId === runnerId)).map((pool) => pool.marketId))].sort();
  const runnerPools = (runnerId: string): string[] => poolItems.filter((pool) =>
    pool.members.some((member) => member.runnerId === runnerId)).map((pool) => pool.name);
  const markets = [...new Set(poolItems.map((pool) => pool.marketId))].sort();

  const items = contracts.data ?? [];
  const filtered = items.filter((contract) => {
    const marketsForRunner = runnerMarkets(contract.runnerId);
    return (!leg || contract.leg === leg) &&
      (!channel || contract.channel === channel) &&
      (!market || marketsForRunner.includes(market)) &&
      (!status || runnerContractStatus(contract, now) === status) &&
      includesQuery([
        contract.id,
        contract.runnerId,
        contract.leg,
        contract.channel,
        ...marketsForRunner,
        ...runnerPools(contract.runnerId),
      ], query);
  });
  const selectedId = filtered.some((contract) => contractKey(contract) === selectedIdState) ? selectedIdState : filtered[0] ? contractKey(filtered[0]) : "";
  const selected = filtered.find((contract) => contractKey(contract) === selectedId) ?? null;
  const activeCount = items.filter((contract) => runnerContractStatus(contract, now) === "active").length;

  const alignmentGroups = new Map<string, { label: string; terms: Set<string> }>();
  for (const contract of items) {
    if (contract.leg === "second-mile" || runnerContractStatus(contract, now) !== "active") continue;
    const terms = contract.leg === "first-mile" ? String(contract.fixedConsignmentFeeKobo) : JSON.stringify(contract.floorRate);
    for (const marketId of runnerMarkets(contract.runnerId)) {
      const key = `${marketId}:${contract.channel}:${contract.leg}`;
      const group = alignmentGroups.get(key) ?? { label: `${marketId} · ${titleCase(contract.channel)} · ${titleCase(contract.leg)}`, terms: new Set<string>() };
      group.terms.add(terms);
      alignmentGroups.set(key, group);
    }
  }
  const alignmentIssues = [...alignmentGroups.values()].filter((group) => group.terms.size > 1);

  const refreshAll = () => {
    setNow(Date.now());
    contracts.refresh();
    pools.refresh();
  };
  const openEditor = (contract: RunnerContractRecord | null, duplicate = false) => {
    setActionError("");
    setNotice("");
    try {
      setEditor({
        contract: contract ? configurationFor(contract) : null,
        duplicate,
        key: contract ? `${contractKey(contract)}:${duplicate ? "duplicate" : "edit"}` : "create",
      });
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "The contract editor could not be opened.");
    }
  };
  const saveContract = async (value: RunnerContractConfiguration) => {
    if (!editor) return;
    try {
      const updating = editor.contract !== null && !editor.duplicate;
      const saved = updating
        ? await updateRunnerContractConfiguration(value.id, value)
        : await saveRunnerContractConfiguration(value);
      setSelectedId(contractKey(saved));
      setEditor(null);
      setActionError("");
      setNotice(`${saved.id} ${updating ? "updated" : editor.duplicate ? "duplicated" : "created"}.`);
      setNow(Date.now());
      contracts.refresh();
    } catch (reason) {
      setNotice("");
      setActionError(reason instanceof Error ? reason.message : "The Runner Contract could not be saved.");
    }
  };
  const editorRunners = [...runnerOptions];
  if (editor?.contract && !editorRunners.some((runner) => runner.id === editor.contract?.runnerId)) {
    editorRunners.push({
      id: editor.contract.runnerId,
      poolId: "existing-contract",
      poolName: "Existing contract",
      marketId: runnerMarkets(editor.contract.runnerId).join(", ") || "No active pool mapping",
    });
  }

  return <div className="page-stack">
    <PageHeader title="Runner Contracts" actions={<>
      {canManage && <button className="primary-button" type="button" onClick={() => openEditor(null)}><Plus size={16} />Create contract</button>}
      <RefreshButton loading={contracts.loading} onClick={refreshAll} />
    </>} />
    <p className="muted-copy">Effective-dated First-Mile fees, normalized Second-Mile rates, and Last-Mile Floor Rates. Runner eligibility also depends on Market Dispatch Policy.</p>
    <ActionNotice message={notice} />
    <ActionNotice message={actionError} error />
    {pools.error && <ErrorState title="Runner Pool mappings unavailable" error={pools.error} onRetry={pools.refresh} />}

    <div className="metric-grid three compact-metrics">
      <section className="metric-card"><span>Contract records</span><strong>{items.length}</strong></section>
      <section className="metric-card"><span>Currently active</span><strong>{activeCount}</strong></section>
      <section className="metric-card"><span>Commercial alignment alerts</span><strong>{alignmentIssues.length}</strong></section>
    </div>

    {alignmentIssues.length > 0 && <section className="failure-box">
      <ClipboardList size={18} />
      <div><strong>Review differing active commercial terms</strong><p>{alignmentIssues.map((group) => group.label).join(" · ")}. First/Last-Mile pricing requires one consistent eligible configuration; Second-Mile rates are normalized and averaged.</p></div>
    </section>}

    <section className="filter-bar">
      <SearchField value={query} onChange={setQuery} placeholder="Contract, runner, pool, or Market" />
      <SelectField label="Delivery Leg" value={leg} onChange={setLeg}><option value="">All legs</option><option value="first-mile">First Mile</option><option value="second-mile">Second Mile</option><option value="last-mile">Last Mile</option></SelectField>
      <SelectField label="Channel" value={channel} onChange={setChannel}><option value="">All channels</option><option value="internal">Internal</option><option value="gig">Gig</option></SelectField>
      <SelectField label="Market" value={market} onChange={setMarket}><option value="">All Markets</option>{markets.map((item) => <option key={item} value={item}>{item}</option>)}</SelectField>
      <SelectField label="Status" value={status} onChange={setStatus}><option value="">All statuses</option><option value="active">Active</option><option value="scheduled">Scheduled</option><option value="expired">Expired</option><option value="inactive">Inactive</option></SelectField>
    </section>

    <div className="master-detail-layout">
      <section className="record-panel master-panel">
        <div className="panel-heading"><div><h2>Contract register</h2><span>{filtered.length} of {items.length} records</span></div></div>
        {contracts.loading && <LoadingState label="Loading Runner Contracts…" />}
        {contracts.error && <ErrorState title="Runner Contracts unavailable" error={contracts.error} onRetry={contracts.refresh} />}
        {!contracts.loading && !contracts.error && filtered.length === 0 && <EmptyState title="No Runner Contracts found" icon={<ClipboardList size={24} />} />}
        {filtered.length > 0 && <div className="table-scroll"><table className="data-table"><thead><tr><th>Runner</th><th>Leg</th><th>Channel</th><th>Market</th><th>Commercial terms</th><th>Effective</th><th>Status</th></tr></thead><tbody>
          {filtered.map((contract) => <tr key={contractKey(contract)} className={selectedId === contractKey(contract) ? "selected" : ""}>
            <td><button className="record-link" type="button" onClick={() => setSelectedId(contractKey(contract))}>{contract.runnerId}</button><span className="cell-subtitle">{contract.id} · v{contract.version ?? 1}</span></td>
            <td>{titleCase(contract.leg)}</td>
            <td>{titleCase(contract.channel)}</td>
            <td>{runnerMarkets(contract.runnerId).join(", ") || "—"}</td>
            <td>{commercialTerms(contract)}</td>
            <td>{dateTime(contract.effectiveFrom)}</td>
            <td><StatusBadge status={runnerContractStatus(contract, now)} /></td>
          </tr>)}
        </tbody></table></div>}
      </section>

      <aside className="record-panel detail-panel">
        <div className="panel-heading"><div><h2>Contract inspector</h2></div>{selected && <StatusBadge status={runnerContractStatus(selected, now)} />}</div>
        {!selected && <EmptyState title="Select a Runner Contract" />}
        {selected && <div className="detail-stack">
          <div className="detail-title-row"><div><span className="subtle-label">{titleCase(selected.leg)} · {titleCase(selected.channel)}</span><h3 className="detail-market-name">{selected.runnerId}</h3><CopyValue value={selected.id} /></div></div>
          <DetailGrid>
            <DetailRow label="Commercial terms" wide>{commercialTerms(selected)}</DetailRow>
            {selected.leg === "second-mile" && <DetailRow label="Normalized rate">{money(normalizedSecondMileRate(selected))} / kg-km</DetailRow>}
            {selected.leg === "second-mile" && <DetailRow label="Maximum actual load weight">{selected.weightCapacityKg ?? "—"} kg</DetailRow>}
            {selected.leg === "second-mile" && <DetailRow label="Maximum actual load volume">{selected.volumeCapacityCm3 ?? "—"} cm³</DetailRow>}
            <DetailRow label="Contract version">v{selected.version ?? 1}</DetailRow>
            <DetailRow label="Markets">{runnerMarkets(selected.runnerId).join(", ") || "—"}</DetailRow>
            <DetailRow label="Runner Pools">{runnerPools(selected.runnerId).join(", ") || "—"}</DetailRow>
            <DetailRow label="Effective from">{dateTime(selected.effectiveFrom)}</DetailRow>
            <DetailRow label="Effective to">{dateTime(selected.effectiveTo)}</DetailRow>
            <DetailRow label="Enabled">{selected.enabled === undefined ? "Not reported" : selected.enabled ? "Yes" : "No"}</DetailRow>
            {selected.leg === "last-mile" && <DetailRow label="Bag capacity">{selected.bagCapacity ?? "—"}</DetailRow>}
          </DetailGrid>
          <Link className="secondary-button full-width" to="/runner-pools">View Runner Pools</Link>
          {canManage && <div className="button-stack">
            <button className="secondary-button full-width" type="button" onClick={() => openEditor(selected)}><Pencil size={15} />Edit contract</button>
            <button className="secondary-button full-width" type="button" onClick={() => openEditor(selected, true)}><CopyPlus size={15} />Duplicate contract</button>
            {selected.enabled !== false && <button className="danger-button full-width" type="button" onClick={() => setRetiring(selected)}><Trash2 size={15} />Retire contract</button>}
          </div>}
        </div>}
      </aside>
    </div>

    {editor && <section className="record-panel">
      <div className="panel-heading"><div><h2>{editor.contract ? editor.duplicate ? "Duplicate Runner Contract" : "Edit Runner Contract" : "Create Runner Contract"}</h2><span>Commercial terms apply to new eligibility decisions; historical snapshots remain durable.</span></div><button className="secondary-button compact-button" type="button" onClick={() => setEditor(null)}>Close editor</button></div>
      <RunnerContractConfigurationForm
        key={editor.key}
        runners={editorRunners}
        disabled={!canManage}
        contract={editor.contract}
        duplicate={editor.duplicate}
        onSubmit={saveContract}
      />
    </section>}

    {retiring && <ConfirmDialog
      destructive
      title={`Retire ${retiring.id}?`}
      description="Retirement excludes this contract from future estimates and offers. Existing quotes, published offers, accepted trips, and historical snapshots retain their original terms."
      confirmLabel="Retire contract"
      onClose={() => setRetiring(null)}
      onConfirm={async () => {
        await retireRunnerContractConfiguration(retiring.id);
        setRetiring(null);
        setNotice(`${retiring.id} retired.`);
        setActionError("");
        setNow(Date.now());
        contracts.refresh();
      }}
    />}
  </div>;
}
