import type { LogisticsFacility, LogisticsMarket, PackagingDiscrepancy } from "./types";
import type {
  BagCategoryConfiguration,
  MarketPalletPolicyConfiguration,
  PointConfiguration,
  RouteRestrictionConfiguration,
  RouteRestrictionRecord,
  SellerPenaltyReviewInput,
} from "./configuration-types";
import { ErrorState, StatusBadge } from "../ops";
import { useResource } from "../../hooks/use-resource";
import type { OpsStore } from "../../lib/types";
import BagCategoryConfigurationForm from "./BagCategoryConfigurationForm";
import PointConfigurationForm from "./PointConfigurationForm";
import RouteRestrictionConfigurationForm from "./RouteRestrictionConfigurationForm";
import MarketPalletPolicyForm from "./MarketPalletPolicyForm";
import SellerPenaltyReviewForm from "./SellerPenaltyReviewForm";

export default function OperationalConfigurationPanel({
  markets, facilities, discrepancies, restrictions, palletPolicies, canManage, canFinance, busy, categoryCount, penaltyCount,
  onSaveBagCategory, onSavePoint, onSaveRestriction, onRetireRestriction, onSavePalletPolicy, onReviewSellerPenalty,
}: {
  markets: readonly LogisticsMarket[];
  facilities: readonly LogisticsFacility[];
  discrepancies: readonly PackagingDiscrepancy[];
  restrictions: readonly RouteRestrictionRecord[];
  palletPolicies: readonly MarketPalletPolicyConfiguration[];
  canManage: boolean;
  canFinance: boolean;
  busy: boolean;
  categoryCount: number;
  penaltyCount: number;
  onSaveBagCategory: (value: BagCategoryConfiguration) => Promise<void>;
  onSavePoint: (value: PointConfiguration) => Promise<void>;
  onSaveRestriction: (value: RouteRestrictionConfiguration) => Promise<void>;
  onRetireRestriction: (id: string) => Promise<void>;
  onSavePalletPolicy: (value: MarketPalletPolicyConfiguration) => Promise<void>;
  onReviewSellerPenalty: (value: SellerPenaltyReviewInput) => Promise<void>;
}) {
  const stores = useResource<{ items: OpsStore[] }>("/ops/api/stores");
  const sellers = [...new Map((stores.data?.items ?? []).map((store) => [store.sellerParticipantId, { id: store.sellerParticipantId, storeId: store.id, storeName: store.name, marketId: store.marketId }])).values()];
  return <div className="page-stack">
    <div className="metric-grid two compact-metrics">
      <section className="metric-card"><span>Bag Category versions</span><strong>{categoryCount}</strong></section>
      <section className="metric-card"><span>Seller Penalty entries</span><strong>{penaltyCount}</strong></section>
    </div>
    <section className="record-panel"><div className="panel-heading"><div><h2>Bag Categories</h2><span>Dimensions, maximum/reference weights, and seller-facing SVG reference</span></div></div><BagCategoryConfigurationForm disabled={!canManage || busy} onSubmit={onSaveBagCategory} /></section>
    <section className="record-panel"><div className="panel-heading"><div><h2>Network Points</h2><span>Location, capacity, Market mappings, and Consolidation storage inputs</span></div></div><PointConfigurationForm markets={markets} disabled={!canManage || busy} onSubmit={onSavePoint} /></section>
    <section className="record-panel"><div className="panel-heading"><div><h2>Route Restrictions</h2><span>Only restricted point pairs are configured; other eligible movements are derived</span></div><StatusBadge status={restrictions.length > 0} label={`${restrictions.length} recorded`} /></div><RouteRestrictionConfigurationForm facilities={facilities} disabled={!canManage || busy} onSubmit={onSaveRestriction} />
      {restrictions.length > 0 && <ul>{restrictions.map((restriction) => <li key={restriction.id}><code>{restriction.originPointId} → {restriction.destinationPointId}</code><span>{restriction.reason}</span><StatusBadge status={restriction.active} />{restriction.active && <button className="text-button" disabled={!canManage || busy} onClick={() => void onRetireRestriction(restriction.id)}>Retire restriction</button>}</li>)}</ul>}
    </section>
    <section className="record-panel"><div className="panel-heading"><div><h2>Market Pallet limits</h2><span>Weight, volume, and optional whole-Cart/Bag readiness thresholds</span></div></div><MarketPalletPolicyForm markets={markets} disabled={!canManage || busy} onSubmit={onSavePalletPolicy} />
      {palletPolicies.length > 0 && <ul>{palletPolicies.map((policy) => <li key={policy.marketId}><strong>{policy.marketId}</strong><span>{policy.maxWeightKg} kg · {policy.maxVolumeCm3} cm³{policy.maxCartCount ? ` · ${policy.maxCartCount} Carts` : ""}{policy.maxBagCount ? ` · ${policy.maxBagCount} Bags` : ""}</span></li>)}</ul>}
    </section>
    <section className="record-panel"><div className="panel-heading"><div><h2>Seller Penalty review</h2><span>Separate finance/admin ledger with required evidence</span></div></div>{stores.error && <ErrorState title="Seller options unavailable" error={stores.error} onRetry={stores.refresh} />}<SellerPenaltyReviewForm sellers={sellers} markets={markets} discrepancies={discrepancies} disabled={!canFinance || busy} onSubmit={onReviewSellerPenalty} /></section>
  </div>;
}
