export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface ListEnvelope<T> {
  items: T[];
  total: number;
  limit?: number;
  offset?: number;
}

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export interface NamedGeoPoint extends GeoPoint {
  name: string;
}

export interface MarketConfig {
  closeAt: number;
  opsConfigured?: boolean;
  estTripMs: number;
  bufferMs: number;
  floorRate: {
    distanceMeters: number;
    estimatedDurationMs: number;
    baseKobo: number;
    perKilometerKobo: number;
    perMinuteKobo: number;
  };
  settlement: {
    goodsCommissionBps: number;
    deliveryMarginKobo: number;
  };
  geo?: {
    center: GeoPoint;
    radiusMeters: number;
    exchangePoints: NamedGeoPoint[];
    musterPoints: NamedGeoPoint[];
  };
}

export interface OpsMarket {
  id: string;
  name: string;
  opensAt: string;
  closesAt: string;
  active: boolean;
  config: MarketConfig | null;
  centerLatitude?: number | null;
  centerLongitude?: number | null;
  geofenceRadiusMeters?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface RunRecipientSnapshot {
  kind: "pool" | "participant";
  runnerKind: "internal" | "gig";
  runnerId: string;
  poolId?: string;
  poolSettlementAccount?: PoolSettlementAccount;
  payoutAccount?: { bankCode: string; accountNumber: string; accountName: string; verifiedAt: number };
}

export interface PaymentDispatch {
  id: string;
  idempotencyKey: string;
  settlementRecordId: string;
  runId: string;
  market: string;
  account: string;
  partyId: string;
  amountKobo: number;
  memo: string;
  status: "pending" | "sent" | "queued" | "failed" | "completed";
  providerRef: string | null;
  failureReason: string | null;
  attempts: number;
  createdAt: number;
  updatedAt: number;
}

export interface PaymentHold {
  id: string;
  txRef: string;
  providerTxId: string;
  cartId: string;
  runId: string | null;
  buyerId: string;
  amountKobo: number;
  paymentMethod: string;
  status: "held" | "released" | "partially-refunded" | "refunded" | "failed";
  createdAt: number;
  updatedAt: number;
}

export interface RefundResolution {
  action: "accept-provider" | "complete-manual" | "allow-retry";
  status: "processing" | "completed" | "failed";
  providerRef: string | null;
  evidenceRef: string;
  note: string;
  resolvedBy: string;
  resolvedAt: number;
}

export interface PaymentRefund {
  id: string;
  holdId: string;
  settlementRecordId: string;
  amountKobo: number;
  status: "pending" | "processing" | "completed" | "failed" | "refund-review" | "refund-manual";
  providerRef: string | null;
  failureReason: string | null;
  attempts: number;
  createdAt: number;
  updatedAt: number;
  resolution: RefundResolution | null;
}

export interface RecoveryIssue {
  kind: "dispatch" | "refund" | "hold" | "missing";
  id: string;
  status: string;
  amountKobo: number | null;
  updatedAt: number;
}

export interface RecoveryAction {
  type: "replay-dispatch" | "sync-dispatch" | "resolve-refund" | "redrive-settlement";
  targetId: string;
}

export interface RecoveryItem {
  settlementRecordId: string;
  runId: string;
  market: string;
  buyerId: string;
  runnerId: string;
  issues: RecoveryIssue[];
  actions: RecoveryAction[];
}

export interface ShopItemDictionaryEntry {
  id: string;
  name: string;
  normalizedName: string;
  active: boolean;
  mergedIntoId?: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  reviewedBy?: string | null;
  reviewedAt?: number | null;
}

export interface ShopItem {
  id: string;
  storeId: string;
  dictionaryId: string;
  name: string;
  normalizedName?: string;
  attributes?: Record<string, unknown>;
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface OpsStore {
  id: string;
  sellerParticipantId: string;
  marketId: string;
  name: string;
  exchangePoint: string;
  pickupLocation?: PickupLocation | null;
  pendingRevision?: StoreRevision | null;
  joinedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  shopItems: ShopItem[];
}

export interface RunnerPoolMember {
  poolId: string;
  runnerId: string;
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface RunnerPool {
  id: string;
  marketId: string;
  name: string;
  riderAssociationId?: string | null;
  active: boolean;
  approvedBy?: string | null;
  approvedAt?: number | null;
  createdAt?: string;
  updatedAt?: string;
  members: RunnerPoolMember[];
}

export interface AuditEvent {
  id: string;
  operatorId: string;
  operatorEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  requestId: string | null;
  outcome: "applied" | "rejected" | string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface TelemetryItem {
  objectName: string;
  instanceId: string;
  objectClass: "MarketDO" | "ProductDO" | "CartDO" | "ParticipantDO";
  market: string | null;
  connectionCount: number;
  connections: unknown[];
  lastActivityAt: string;
  alarmAt: string | null;
  reportedAt: string;
  live: boolean;
}

export interface DeviceReset {
  id: string;
  participantId: string;
  status: "pending" | "approved" | "rejected";
  reason: string;
  resolvedBy: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export interface ParticipantProfile {
  participantId?: string;
  displayName?: string;
  role?: string;
  kycStatus?: string;
  markets?: string[];
  [key: string]: unknown;
}

export interface ParticipantInvolvement {
  participant: { participant?: ParticipantProfile } | ParticipantProfile | null;
  involvements: null | {
    stores: OpsStore[];
    pools: Array<{ pool: RunnerPool; membership: RunnerPoolMember }>;
    markets: string[];
    runs: { live: unknown[]; historical: unknown[] };
    rooms: unknown[];
  };
}


export type ArchiveQueueStatus = "received" | "persisted" | "retrying" | "rejected";

export interface ArchiveQueueMessage {
  id: string;
  eventType: string;
  status: ArchiveQueueStatus;
  attempts: number;
  requestId: string | null;
  error: string | null;
  firstReceivedAt: number;
  updatedAt: number;
  completedAt: number | null;
}

export interface ArchiveQueueResponse extends ListEnvelope<ArchiveQueueMessage> {
  limit: number;
  offset: number;
  summary: Record<ArchiveQueueStatus, number> & { oldestUnresolvedAt: number | null };
}

export type CapabilityKind = "buyer" | "seller" | "runner";

export interface ParticipantCapability {
  participantId: string;
  capability: CapabilityKind;
  admission: "not-requested" | "pending" | "admitted" | "rejected";
  suspendedAt?: number | null;
  suspendedBy?: string | null;
  suspensionReason?: string | null;
  runnerKind?: "internal" | "gig" | null;
  createdAt: number;
  updatedAt: number;
}

export interface ParticipantCapabilityHistory {
  id: string;
  participantId: string;
  capability: CapabilityKind;
  action: "admission-requested" | "admitted" | "rejected" | "suspended" | "restored" | "runner-kind-changed";
  actorId: string;
  reason?: string;
  occurredAt: number;
}

export interface MobilityVerification {
  participantId: string;
  transportMode: "walking" | "bicycle" | "motorcycle" | "car";
  status: "not-required" | "pending" | "approved" | "rejected" | "expired" | "revoked";
  evidenceRefs: string[];
  submittedAt?: number | null;
  reviewedBy?: string | null;
  reviewedAt?: number | null;
  revalidationDueAt?: number | null;
  updatedAt: number;
}

export interface SellerReferralAttribution {
  sellerParticipantId: string;
  referrerRunnerId: string;
  referralCode: string;
  attributedAt: number;
}

export interface ParticipantGovernance {
  capabilities: ParticipantCapability[];
  history: ParticipantCapabilityHistory[];
  mobility: MobilityVerification | null;
  referral: SellerReferralAttribution | null;
}

export interface RiderAssociation {
  id: string;
  legalName: string;
  contractRef: string;
  status: "contracted" | "suspended" | "ended";
  contactName: string;
  contactPhone: string;
  contactEmail?: string;
  createdAt: number;
  updatedAt: number;
}

export interface InternalRunnerApplication {
  id: string;
  participantId: string;
  riderAssociationId: string;
  marketId: string;
  status: "pending" | "approved" | "rejected";
  evidenceRefs: string[];
  submittedAt: number;
  reviewedBy?: string | null;
  reviewedAt?: number | null;
  reviewNote?: string | null;
}

export type TransportMode = "walking" | "bicycle" | "motorcycle" | "car";

export interface TransportVerificationPolicy {
  marketId: string;
  transportMode: TransportMode;
  requiresMobilityVerification: boolean;
  updatedBy: string;
  updatedAt: number;
}

export interface RunnerContribution {
  tripId: string;
  poolId: string;
  runnerId: string;
  amountKobo: number;
  settlementRecordId: string;
  dispatchStatus: string | null;
  completedAt: number;
}

export interface PickupLocation {
  address: string;
  location: GeoPoint;
  instructions?: string;
}

export interface StoreRevision {
  id: string;
  storeId: string;
  name: string;
  pickupLocation: PickupLocation;
  status: "pending" | "approved" | "rejected";
  submittedAt: number;
  eligibleAt: number;
  reviewedBy?: string | null;
  reviewedAt?: number | null;
  reviewNote?: string | null;
}

export interface ReservedGoods {
  id: string;
  name: string;
  description: string;
  evidenceRequirements: string[];
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ReservedGoodsMapping {
  id: string;
  reservedGoodsId: string;
  normalizedName: string;
  createdBy: string;
  createdAt: number;
}

export interface ReservedGoodsClearance {
  id: string;
  sellerParticipantId: string;
  reservedGoodsId: string;
  status: "pending" | "approved" | "rejected" | "expired" | "revoked";
  evidenceRefs: string[];
  submittedAt: number;
  reviewedBy?: string | null;
  reviewedAt?: number | null;
  revalidationDueAt?: number | null;
  updatedAt: number;
}

export interface GovernanceAuditRecord {
  id: string;
  actorId: string;
  entityType: string;
  entityId: string;
  action: string;
  evidenceRefs: string[];
  metadata: Record<string, unknown>;
  occurredAt: number;
}

export interface PoolAccountResolution {
  bankCode: string;
  accountNumber: string;
  accountName: string;
}

export interface PoolSettlementAccount {
  id: string;
  poolId: string;
  bankCode: string;
  accountNumber: string;
  accountName: string;
  resolvedAt: number;
  createdBy: string;
  createdAt: number;
  revokedAt?: number | null;
}

export interface FinalOrderDispute {
  id: string;
  cartId: string;
  deliveryGroupId: string;
  marketId: string;
  buyerId: string;
  openedBy: string;
  reason: string;
  evidenceRefs: string[];
  status: "open" | "resolved";
  openedAt: number;
  resolution: { mode: string; reason: string } | null;
  resolvedBy: string | null;
  resolvedAt: number | null;
  resolutionEvidenceRefs: string[] | null;
  settlementId: string | null;
}

export interface FinalOrderSettlement {
  id: string;
  cartId: string;
  deliveryGroupId: string;
  marketId: string;
  buyerId: string;
  tripId: string | null;
  disputeId: string | null;
  buyerHoldKobo: number;
  goodsKobo: number;
  deliveryKobo: number;
  outcome: {
    sellers: Array<{ sellerId: string; amountKobo: number }>;
    runnerKobo: number;
    platformKobo: number;
    buyerRefundKobo: number;
    platformLossKobo: number;
  };
  createdAt: number;
}

export interface FinalOrderLedgerEntry {
  id: string;
  settlementRecordId: string;
  marketId: string;
  cartId: string | null;
  tripId: string | null;
  account: string;
  partyId: string | null;
  debitKobo: number;
  creditKobo: number;
  memo: string;
  createdAt: number;
}
