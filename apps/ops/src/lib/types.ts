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

export type RunStatus = "unassigned" | "assigned" | "collecting" | "delivering" | "delivered" | "closed" | "aborted" | "expired";

export interface RunDeliveryPricing {
  runnerDeliveryBasisKobo: number;
  buyerDeliveryChargeKobo: number;
  platformDeliveryFundingKobo: number;
  deliveryMarginKobo: number;
  netRunnerPayableKobo: number;
}

export interface MusterPointSnapshot {
  pointId: string;
  marketId: string;
  name: string;
  location: GeoPoint;
  chargePolicy: "buyer" | "platform";
  collectionInstructions: string;
}

export interface LiveRun {
  kind: "live";
  runId: string;
  market: string;
  status: RunStatus;
  runKind?: "buyer-location" | "muster-point";
  runnerId: string | null;
  runnerKind?: "internal" | "gig";
  runnerPoolId?: string;
  deliveryPricing?: RunDeliveryPricing;
  musterPoint?: MusterPointSnapshot;
  auctionExpiresAt?: number;
  buyerId: string;
  startedAt: number;
  retiredAt: number | null;
  stopCount: number;
  storeIds: string[];
}

export interface ArchivedRun {
  kind: "archived";
  runId: string;
  cartId: string;
  market: string;
  buyerId: string;
  runnerId: string;
  status: RunStatus;
  runKind?: "buyer-location" | "muster-point";
  runnerKind?: "internal" | "gig";
  runnerPoolId?: string;
  deliveryPricing?: RunDeliveryPricing;
  musterPoint?: MusterPointSnapshot;
  floorRateKobo: number;
  startedAt: number | null;
  finalDeliveryAt: number | null;
  closedAt: number;
}

export type AdminRun = LiveRun | ArchivedRun;

export interface RunStop {
  sellerName: string;
  storeId?: string;
  sellerParticipantId?: string;
  exchangePoint: string;
  shopItems: string[];
  status: "next" | "upcoming" | "completed";
  legDistanceMeters?: number;
  legDurationSeconds?: number;
  location?: GeoPoint;
}

export interface RunHandoff {
  id: string;
  type: "pickup" | "delivery";
  exchangePoint: string;
  counterparty: string;
  status: "pending" | "confirmed";
  requestedAt: number;
  photoCaptureRef?: string;
  photoCapturedAt?: number;
  scannedAt?: number;
  confirmedAt?: number;
  confirmedBy?: string;
  autoConfirmed?: boolean;
  awaitingPhoto?: boolean;
  codeExpiresAt?: number;
}

export interface OpsRun {
  id: string;
  market: string;
  status: RunStatus;
  kind?: "buyer-location" | "muster-point";
  floorRateKobo: number;
  deliveryPricing?: RunDeliveryPricing;
  delivery: { kind: "plus-code"; plusCode: string } | { kind: "muster-point"; name: string; musterPointId?: string };
  receiver?: { kind: "buyer" } | { kind: "designated"; name: string };
  stops: RunStop[];
  handoffs: RunHandoff[];
  buyerId?: string;
  runnerId?: string;
  runnerKind?: "internal" | "gig";
  runnerPoolId?: string;
  musterPoint?: MusterPointSnapshot;
  auctionExpiresAt?: number;
  sellerParticipantIds?: string[];
  disputed?: boolean;
  finalDeliveryAt?: number | null;
  route?: {
    distanceMeters: number;
    durationSeconds: number;
    destination?: GeoPoint;
    geometry?: GeoPoint[];
  };
}

export interface OpsRunDispute {
  reason: string;
  raisedByParticipantId: string | null;
  evidenceRefs: string[];
}

export interface RunRecipientSnapshot {
  kind: "pool" | "participant";
  runnerKind: "internal" | "gig";
  runnerId: string;
  poolId?: string;
  poolSettlementAccount?: PoolSettlementAccount;
  payoutAccount?: { bankCode: string; accountNumber: string; accountName: string; verifiedAt: number };
}

export interface RunnerRiskAlert {
  id: string;
  runId: string;
  runnerId: string;
  kind: "presence-lost" | "battery-below-50";
  observedAt: number;
}

export interface MusterPointReceipt {
  runId: string;
  cartId: string;
  pointId: string;
  challengeId: string;
  photoCaptureRef: string;
  receivedByOperatorId: string;
  receivedAt: number;
}

export interface BuyerCollection {
  runId: string;
  pointId: string;
  challengeId: string;
  photoCaptureRef: string;
  collectedByParticipantId?: string | null;
  designatedReceiverName?: string | null;
  confirmedByOperatorId: string;
  collectedAt: number;
}

export interface PackageMeasurement {
  packageId: string;
  actualWeightKg: number;
  dimensions?: { lengthCm: number; widthCm: number; heightCm: number };
  notes?: string;
}

export interface MusterPointMeasurement {
  id: string;
  runId: string;
  pointId: string;
  packages: PackageMeasurement[];
  totalActualWeightKg: number;
  scaleId: string;
  scaleDisplayCaptureRefs: string[];
  measuredByOperatorId: string;
  measuredAt: number;
  notes?: string;
}

export interface OpsRunDetail {
  run: OpsRun | null;
  dispute?: OpsRunDispute | null;
  recipient?: RunRecipientSnapshot;
  musterReceipt?: MusterPointReceipt;
  buyerCollection?: BuyerCollection;
  measurements?: MusterPointMeasurement[];
  measurementStatus?: "recorded" | "measurement-pending";
  riskAlerts?: RunnerRiskAlert[];
}

export interface Dispute {
  id: string;
  runId: string;
  market: string;
  settlementRecordId: string | null;
  raisedByParticipantId: string;
  reason: string;
  evidenceRefs: string[];
  ambiguous: boolean;
  absorbedLossKobo: number;
  status: "open" | "under_review" | "resolved";
  createdAt: number;
  resolvedAt: number | null;
}

export interface Settlement {
  id: string;
  runId: string;
  market: string;
  mode: "completed" | "aborted" | "disputed";
  goodsTotalKobo: number;
  runnerKobo: number;
  platformKobo: number;
  buyerRefundKobo: number;
  platformLossKobo: number;
  deliveryPricing?: RunDeliveryPricing;
  releasedAt: number;
}

export interface LedgerEntry {
  id: string;
  settlementRecordId: string;
  runId: string;
  market: string;
  account: string;
  partyId: string | null;
  debitKobo: number;
  creditKobo: number;
  memo: string;
  createdAt: number;
}

export interface OpsHealth {
  market: string;
  consecutiveQualifyingWeeks: number;
  completedRuns: number;
  disputeRateBps: number;
  zeroTouchRateBps: number;
  repeatBuyers: number;
  gate: {
    qualifyingWeeks: GateMetric;
    completedRuns: GateMetric;
    disputeRateBps: GateMetric;
    zeroTouchRateBps: GateMetric;
    repeatBuyers: GateMetric;
    pass: boolean;
  };
  computedAt: number;
}

export interface GateMetric {
  threshold: number;
  pass: boolean;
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
  objectClass: "MarketDO" | "ProductDO" | "CartDO" | "RunDO" | "ParticipantDO";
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

export interface Reputation {
  participantId?: string;
  completedRuns?: number;
  completedTrips?: number;
  abortedTrips?: number;
  disputedTrips?: number;
  strikes?: number;
  abortRateBps?: number;
  disputeRateBps?: number;
  standingBps?: number;
  [key: string]: unknown;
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

export interface RunnerOperationalStatus {
  runnerId: string;
  available: boolean;
  transportMode: TransportMode;
  mobilityVerification: MobilityVerification["status"];
  reputationBps: number;
  completedRunCount: number;
  currentWorkload: number;
}

export interface TripAuctionOffer {
  id: string;
  runId: string;
  runnerId: string;
  runnerKind: "internal" | "gig";
  deliveryPriceKobo: number;
  operationalStatus: RunnerOperationalStatus;
  status: "open" | "selected" | "expired";
  createdAt: number;
  expiresAt: number;
  selectedAt?: number | null;
}

export interface TripAuctionSelection {
  runId: string;
  offerId: string;
  buyerId: string;
  runnerId: string;
  runnerKind: "internal" | "gig";
  deliveryPriceKobo: number;
  funding: {
    selectedPriceKobo: number;
    heldDeliveryKobo: number;
    requiredTopUpKobo: number;
    overHoldKobo: number;
  };
  selectedAt: number;
}

export interface OpsRunAuction {
  runId: string;
  auctionExpiresAt: number | null;
  offers: TripAuctionOffer[];
  selection?: TripAuctionSelection;
}

export interface OpsRunOfferDetail {
  offer: TripAuctionOffer;
  operationalStatus: RunnerOperationalStatus;
}

export interface OpsRunnerOperationalStatus {
  runId: string;
  offerId: string;
  observedAt: number;
  operationalStatus: RunnerOperationalStatus;
}

export interface RunnerContribution {
  runId: string;
  poolId: string;
  runnerId: string;
  amountKobo: number;
  settlementRecordId: string;
  dispatchStatus: string | null;
  platformDeliveryPayableId: string | null;
  platformDeliveryPayableStatus: "unpaid" | "resolved" | null;
  closedAt: number;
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

export interface MarketMusterPolicy {
  marketId: string;
  defaultChargePolicy: "buyer" | "platform";
  gigRunnersEligible: boolean;
  updatedBy: string;
  updatedAt: number;
}

export interface MusterPoint {
  id: string;
  marketId: string;
  name: string;
  location: GeoPoint;
  partnerName: string;
  partnerContactName: string;
  partnerContactPhone: string;
  partnerContactEmail?: string;
  collectionInstructions: string;
  chargePolicyOverride?: "buyer" | "platform" | null;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface MusterPointStaffScope {
  id: string;
  pointId: string;
  operatorId: string;
  active: boolean;
  scopedBy: string;
  createdAt: number;
  revokedAt?: number | null;
}

export interface CalibratedScale {
  id: string;
  pointId: string;
  assetTag: string;
  active: boolean;
  calibrationDueAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface ScaleCalibrationRecord {
  id: string;
  scaleId: string;
  evidenceRefs: string[];
  calibratedBy: string;
  calibratedAt: number;
  validUntil: number;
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

export interface PlatformDeliveryPayable {
  id: string;
  settlementRecordId: string;
  runId: string;
  runnerId: string;
  runnerKind: "internal" | "gig";
  poolId?: string | null;
  recipient: RunRecipientSnapshot;
  amountKobo: number;
  status: "unpaid" | "resolved";
  createdAt: number;
  updatedAt: number;
  resolution: {
    payableId: string;
    externalReference: string;
    evidenceRef: string;
    note: string;
    resolvedBy: string;
    resolvedAt: number;
  } | null;
}
