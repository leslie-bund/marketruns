import type { LogisticsFacility, LogisticsMarket, PackagingDiscrepancy } from "./types";
import type { BagCategoryConfiguration, DirectedRouteConfiguration, PointConfiguration, RunnerContractConfiguration, SellerPenaltyReviewInput } from "./configuration-types";
import { ErrorState } from "../ops";
import { useResource } from "../../hooks/use-resource";
import type { OpsStore, RunnerPool } from "../../lib/types";
import BagCategoryConfigurationForm from "./BagCategoryConfigurationForm";
import RunnerContractConfigurationForm from "./RunnerContractConfigurationForm";
import PointConfigurationForm from "./PointConfigurationForm";
import DirectedRouteConfigurationForm from "./DirectedRouteConfigurationForm";
import SellerPenaltyReviewForm from "./SellerPenaltyReviewForm";

export default function OperationalConfigurationPanel({
  markets, facilities, discrepancies, canManage, canFinance, busy, categoryCount, contractCount, penaltyCount,
  onSaveBagCategory, onSaveRunnerContract, onSavePoint, onSaveRoute, onReviewSellerPenalty,
}: {
  markets: readonly LogisticsMarket[];
  facilities: readonly LogisticsFacility[];
  discrepancies: readonly PackagingDiscrepancy[];
  canManage: boolean;
  canFinance: boolean;
  busy: boolean;
  categoryCount: number;
  contractCount: number;
  penaltyCount: number;
  onSaveBagCategory: (value: BagCategoryConfiguration) => Promise<void>;
  onSaveRunnerContract: (value: RunnerContractConfiguration) => Promise<void>;
  onSavePoint: (value: PointConfiguration) => Promise<void>;
  onSaveRoute: (value: DirectedRouteConfiguration) => Promise<void>;
  onReviewSellerPenalty: (value: SellerPenaltyReviewInput) => Promise<void>;
}) {
  const stores = useResource<{ items: OpsStore[] }>("/ops/api/stores");
  const pools = useResource<{ items: RunnerPool[] }>("/ops/api/runner-pools");
  const sellers = [...new Map((stores.data?.items ?? []).map((store) => [store.sellerParticipantId, { id: store.sellerParticipantId, storeId: store.id, storeName: store.name, marketId: store.marketId }])).values()];
  const runners = (pools.data?.items ?? []).filter((pool) => pool.active).flatMap((pool) => pool.members.filter((member) => member.active).map((member) => ({ id: member.runnerId, poolId: pool.id, poolName: pool.name, marketId: pool.marketId })));
  return <div className="page-stack">
    <div className="metric-grid three compact-metrics">
      <section className="metric-card"><span>Bag Category versions</span><strong>{categoryCount}</strong></section>
      <section className="metric-card"><span>Runner Contracts</span><strong>{contractCount}</strong></section>
      <section className="metric-card"><span>Seller Penalty entries</span><strong>{penaltyCount}</strong></section>
    </div>
    <section className="record-panel"><div className="panel-heading"><div><h2>Bag Categories</h2><span>Dimensions, maximum/reference weights, and seller-facing SVG reference</span></div></div><BagCategoryConfigurationForm disabled={!canManage || busy} onSubmit={onSaveBagCategory} /></section>
    <section className="record-panel"><div className="panel-heading"><div><h2>Runner Contracts</h2><span>Leg-specific fixed, normalized, and Floor Rate commercial terms</span></div></div>{pools.error && <ErrorState title="Runner options unavailable" error={pools.error} onRetry={pools.refresh} />}<RunnerContractConfigurationForm runners={runners} disabled={!canManage || busy} onSubmit={onSaveRunnerContract} /></section>
    <section className="record-panel"><div className="panel-heading"><div><h2>Network Points</h2><span>Location, capacity, Market mappings, and Consolidation storage inputs</span></div></div><PointConfigurationForm markets={markets} disabled={!canManage || busy} onSubmit={onSavePoint} /></section>
    <section className="record-panel"><div className="panel-heading"><div><h2>Directed Routes</h2><span>OSRM-backed Second-Mile paths between explicitly mapped Points</span></div></div><DirectedRouteConfigurationForm facilities={facilities} disabled={!canManage || busy} onSubmit={onSaveRoute} /></section>
    <section className="record-panel"><div className="panel-heading"><div><h2>Seller Penalty review</h2><span>Separate finance/admin ledger with required evidence</span></div></div>{stores.error && <ErrorState title="Seller options unavailable" error={stores.error} onRetry={stores.refresh} />}<SellerPenaltyReviewForm sellers={sellers} markets={markets} discrepancies={discrepancies} disabled={!canFinance || busy} onSubmit={onReviewSellerPenalty} /></section>
  </div>;
}
