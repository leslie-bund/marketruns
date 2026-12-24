import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { MapPinned } from "lucide-react";
import {
  LogisticsNetworkMap,
  ManualPayoutWorksheet,
  PackagingDiscrepancyPanel,
  RoutePlanPanel,
  RunnerDispatchPolicyControl,
  type ManualPayoutSubmission,
  type RouteRunnerPreferenceChange,
  type RunnerLegDispatchPolicy,
} from "../components/logistics";
import MusterOrganizationInvitationPanel from "../components/logistics/MusterOrganizationInvitationPanel";
import LogisticsPerformanceDashboard from "../components/logistics/LogisticsPerformanceDashboard";
import PropertyVerificationPanel from "../components/logistics/PropertyVerificationPanel";
import RehearsalProvisioningPanel from "../components/logistics/RehearsalProvisioningPanel";
import OperationalConfigurationPanel from "../components/logistics/OperationalConfigurationPanel";
import { ActionNotice, EmptyState, ErrorState, PageHeader, RefreshButton, SelectField, TabList } from "../components/ops";
import {
  getLogisticsDiscrepancies,
  getLogisticsNetwork,
  getLogisticsPayoutWorksheets,
  getLogisticsRoutes,
  submitLogisticsPayoutWorksheet,
  updateLogisticsDispatchPolicy,
  updateRouteRunnerPreference,
} from "../lib/logistics-api";
import { getLogisticsPerformance } from "../lib/logistics-performance-api";
import {
  getBagCategoryConfigurations,
  getRunnerContractConfigurations,
  getSellerPenaltyRecords,
  reviewSellerPenalty,
  saveBagCategoryConfiguration,
  saveDirectedRouteConfiguration,
  saveLogisticsPointConfiguration,
  saveRunnerContractConfiguration,
} from "../lib/logistics-configuration-api";
import { useOpsUser } from "../lib/ops-context";
import { titleCase } from "../lib/format";
import "./LogisticsPage.css";

type Tab = "network" | "configuration" | "performance" | "discrepancies" | "finance" | "verification" | "rehearsal" | "operators";
const validTabs: readonly Tab[] = ["network", "configuration", "performance", "discrepancies", "finance", "verification", "rehearsal", "operators"];
const isTab = (value: string | null): value is Tab => value !== null && validTabs.includes(value as Tab);

function useLogisticsResource<T>(loader: () => Promise<T>) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ revision: number; data: T | null; error: string }>({ revision: -1, data: null, error: "" });
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    let cancelled = false;
    void loader()
      .then((data) => { if (!cancelled) setState({ revision, data, error: "" }); })
      .catch((reason: unknown) => {
        if (!cancelled) setState({ revision, data: null, error: reason instanceof Error ? reason.message : "Could not load logistics records." });
      });
    return () => { cancelled = true; };
  }, [loader, revision]);
  const loading = state.revision !== revision;
  return { data: loading ? null : state.data, loading, error: loading ? "" : state.error, refresh };
}

export default function LogisticsPage() {
  const user = useOpsUser();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const tab: Tab = isTab(requestedTab) ? requestedTab : "network";
  const setTab = (value: string) => {
    if (!isTab(value)) return;
    const next = new URLSearchParams(searchParams);
    if (value === "network") next.delete("tab");
    else next.set("tab", value);
    setSearchParams(next, { replace: true });
  };
  const canManage = user.role === "operator" || user.role === "admin";
  const canFinance = user.role === "finance" || user.role === "admin";
  const network = useLogisticsResource(getLogisticsNetwork);
  const routes = useLogisticsResource(getLogisticsRoutes);
  const discrepancies = useLogisticsResource(getLogisticsDiscrepancies);
  const worksheets = useLogisticsResource(getLogisticsPayoutWorksheets);
  const performance = useLogisticsResource(getLogisticsPerformance);
  const categories = useLogisticsResource(getBagCategoryConfigurations);
  const contracts = useLogisticsResource(getRunnerContractConfigurations);
  const penalties = useLogisticsResource(getSellerPenaltyRecords);
  const [selectedRouteState, setSelectedRouteId] = useState("");
  const [selectedWorksheetState, setSelectedWorksheetId] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [mutationError, setMutationError] = useState("");
  const [now, setNow] = useState(Date.now);

  const routeItems = routes.data ?? [];
  const selectedRouteId = routeItems.some((route) => route.id === selectedRouteState) ? selectedRouteState : routeItems[0]?.id ?? "";
  const selectedRoute = routeItems.find((route) => route.id === selectedRouteId) ?? null;
  const worksheetItems = worksheets.data ?? [];
  const selectedWorksheetId = worksheetItems.some((worksheet) => worksheet.id === selectedWorksheetState) ? selectedWorksheetState : worksheetItems[0]?.id ?? "";
  const selectedWorksheet = worksheetItems.find((worksheet) => worksheet.id === selectedWorksheetId) ?? null;
  const loading = network.loading || routes.loading || discrepancies.loading || worksheets.loading || performance.loading || categories.loading || contracts.loading || penalties.loading;

  const refreshRoutes = () => {
    setNow(Date.now());
    routes.refresh();
  };
  const refreshAll = () => {
    setNow(Date.now());
    network.refresh();
    routes.refresh();
    discrepancies.refresh();
    worksheets.refresh();
    performance.refresh();
    categories.refresh();
    contracts.refresh();
    penalties.refresh();
  };
  const perform = async (key: string, action: () => Promise<void>, success: string, refresh: () => void) => {
    setBusy(key);
    setNotice("");
    setMutationError("");
    try {
      await action();
      setNotice(success);
      refresh();
    } catch (reason) {
      setMutationError(reason instanceof Error ? reason.message : "The logistics update could not be completed.");
    } finally {
      setBusy("");
    }
  };

  const changeRunnerPreference = (change: RouteRunnerPreferenceChange) => {
    if (!canManage || busy) return;
    void perform(
      `route:${change.routeId}:${change.legId}`,
      () => updateRouteRunnerPreference(change),
      `Runner preference saved for ${change.legId}.`,
      refreshRoutes,
    );
  };
  const changeDispatchPolicy = (policy: RunnerLegDispatchPolicy) => {
    if (!canManage || busy) return;
    void perform(
      `policy:${policy.marketId}:${policy.legKind}`,
      () => updateLogisticsDispatchPolicy(policy),
      `${titleCase(policy.legKind)} assignment policy saved for ${policy.marketId}.`,
      network.refresh,
    );
  };
  const submitWorksheet = async (submission: ManualPayoutSubmission) => {
    if (!canFinance || busy) throw new Error("Finance/admin authorization is required and no other update may be in flight.");
    await perform(
      `worksheet:${submission.worksheetId}`,
      () => submitLogisticsPayoutWorksheet(submission),
      `${submission.worksheetId} was submitted for manual review.`,
      worksheets.refresh,
    );
  };

  return <div className="page-stack logistics-page">
    <PageHeader title="Logistics" actions={<RefreshButton loading={loading} onClick={refreshAll} />} />
    <div className="logistics-page-intro"><MapPinned size={18} /><p>Operational network, complete route geometry, sortation discrepancies, and separated manual finance. {canManage || canFinance ? "Changes are submitted to the edge for authorization." : "Viewer access is read-only."}</p></div>
    <ActionNotice message={notice} /><ActionNotice message={mutationError} error />
    <TabList
      label="Logistics control surface"
      value={tab}
      onChange={(value) => setTab(value as Tab)}
      tabs={[
        { id: "network", label: "Network & routes", count: routeItems.length },
        { id: "configuration", label: "Configuration" },
        { id: "performance", label: "Performance", count: performance.data?.points.length },
        { id: "discrepancies", label: "Packaging", count: discrepancies.data?.length ?? 0 },
        { id: "finance", label: "Manual finance", count: worksheetItems.length },
        { id: "verification", label: "Property verification" },
        { id: "rehearsal", label: "Rehearsal" },
        { id: "operators", label: "Operators & invitations" },
      ]}
    />

    {tab === "network" && <>
      <section className="filter-bar logistics-selection-bar">
        <SelectField label="Selected planned route" value={selectedRouteId} onChange={setSelectedRouteId}>
          {routeItems.length === 0 ? <option value="">No planned routes</option> : routeItems.map((route) => <option key={route.id} value={route.id}>{route.name ?? route.id} · {route.marketId}</option>)}
        </SelectField>
      </section>
      <LogisticsNetworkMap
        markets={network.data?.markets ?? []}
        facilities={network.data?.facilities ?? []}
        routes={routeItems}
        loading={network.loading || routes.loading}
        error={network.error || routes.error || null}
        onRetry={refreshAll}
        selectedRouteId={selectedRouteId || null}
        onRouteSelect={setSelectedRouteId}
      />
      {routes.error ? <section className="record-panel"><ErrorState title="Route plans unavailable" error={routes.error} onRetry={refreshRoutes} /></section> : <RoutePlanPanel
        plan={selectedRoute}
        loading={routes.loading}
        now={now}
        readOnly={!canManage || Boolean(busy)}
        onRunnerChannelPreferenceChange={canManage && !busy ? changeRunnerPreference : undefined}
      />}
      {network.error ? <section className="record-panel"><ErrorState title="Runner assignment policies unavailable" error={network.error} onRetry={network.refresh} /></section> : <RunnerDispatchPolicyControl
        markets={network.data?.dispatchPolicies ?? []}
        loading={network.loading}
        disabled={!canManage || Boolean(busy)}
        onChange={canManage && !busy ? changeDispatchPolicy : undefined}
      />}
    </>}

    {tab === "configuration" && <>
      {categories.error || contracts.error || penalties.error ? <section className="record-panel"><ErrorState title="Configuration records unavailable" error={categories.error || contracts.error || penalties.error} onRetry={refreshAll} /></section> : null}
      <OperationalConfigurationPanel
        markets={network.data?.markets ?? []}
        facilities={network.data?.facilities ?? []}
        discrepancies={discrepancies.data ?? []}
        canManage={user.role === "admin"}
        canFinance={canFinance}
        busy={Boolean(busy)}
        categoryCount={categories.data?.length ?? 0}
        contractCount={contracts.data?.length ?? 0}
        penaltyCount={penalties.data?.length ?? 0}
        onSaveBagCategory={(value) => perform("bag-category", async () => { await saveBagCategoryConfiguration(value); }, `Bag Category ${value.id} v${value.version} saved.`, categories.refresh)}
        onSaveRunnerContract={(value) => perform("runner-contract", async () => { await saveRunnerContractConfiguration(value); }, `Runner Contract ${value.id} saved.`, contracts.refresh)}
        onSavePoint={(value) => perform("point", async () => { await saveLogisticsPointConfiguration(value); }, `Point ${value.id} saved with pending verification.`, network.refresh)}
        onSaveRoute={(value) => perform("route", async () => { await saveDirectedRouteConfiguration(value); }, `Directed Route ${value.id} v${value.version} saved.`, refreshRoutes)}
        onReviewSellerPenalty={(value) => perform("seller-penalty", async () => { await reviewSellerPenalty(value); }, `Seller Penalty ${value.id} recorded.`, penalties.refresh)}
      />
    </>}

    {tab === "performance" && <LogisticsPerformanceDashboard
      data={performance.data}
      loading={performance.loading}
      error={performance.error}
      onRetry={performance.refresh}
    />}

    {tab === "discrepancies" && (discrepancies.error
      ? <section className="record-panel"><ErrorState title="Packaging discrepancies unavailable" error={discrepancies.error} onRetry={discrepancies.refresh} /></section>
      : <PackagingDiscrepancyPanel discrepancies={discrepancies.data ?? []} loading={discrepancies.loading} />)}

    {tab === "finance" && <>
      <section className="filter-bar logistics-selection-bar">
        <SelectField label="Selected manual worksheet" value={selectedWorksheetId} onChange={setSelectedWorksheetId}>
          {worksheetItems.length === 0 ? <option value="">No manual worksheets</option> : worksheetItems.map((worksheet) => <option key={worksheet.id} value={worksheet.id}>{titleCase(worksheet.category)} · {worksheet.id}</option>)}
        </SelectField>
      </section>
      {worksheets.error ? <section className="record-panel"><ErrorState title="Manual payout worksheets unavailable" error={worksheets.error} onRetry={worksheets.refresh} /></section> : selectedWorksheet || worksheets.loading
        ? <ManualPayoutWorksheet worksheet={selectedWorksheet} loading={worksheets.loading} onSubmit={canFinance && !busy ? submitWorksheet : undefined} />
        : <section className="record-panel"><EmptyState title="No second-mile or consolidation worksheets" /></section>}
    </>}

    {tab === "verification" && <PropertyVerificationPanel isAdmin={user.role === "admin"} />}
    {tab === "rehearsal" && <RehearsalProvisioningPanel />}
    {tab === "operators" && <MusterOrganizationInvitationPanel isAdmin={user.role === "admin"} facilities={network.data?.facilities ?? []} />}
  </div>;
}
