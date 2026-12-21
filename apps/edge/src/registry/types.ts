import type {
  BuyerCollection,
  CalibratedScale,
  ConsumerPolicyAcceptance,
  GovernanceAuditRecord,
  InternalRunnerApplication,
  InternalRunnerPool,
  LocationFix,
  MarketMusterPolicy,
  MarketRegistryUpsert,
  MobilityVerification,
  MusterEvidenceRecord,
  MusterPoint,
  MusterPointMeasurement,
  MusterPointReceipt,
  MusterPointStaffScope,
  MusterAssignment,
  Participant,
  ParticipantCapability,
  ParticipantCapabilityHistory,
  PlatformDeliveryPayable,
  PlatformDeliveryPayableResolution,
  PlatformDeliveryPayableView,
  PoolSettlementAccount,
  ReservedGoods,
  ReservedGoodsClearance,
  ReservedGoodsMapping,
  RevalidationAlert,
  RiderAssociation,
  RunStarted,
  RunnerPoolMembership,
  RunnerReferralCode,
  ScaleCalibrationRecord,
  SellerReferralAttribution,
  SellerListingSnapshot,
  ShopItemDictionaryEntry,
  ShopItemRecord,
  Store,
  StoreRevision,
  TransportVerificationPolicy,
  TripAuctionOffer,
  TripAuctionSelection,
} from "@market-runs/proto";

export interface MarketRecord extends MarketRegistryUpsert {}

const REFERRAL_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function newRunnerReferralCode(): string {
  const random = crypto.getRandomValues(new Uint8Array(20));
  return `MR-${Array.from(random, (value) => REFERRAL_CODE_ALPHABET[value % REFERRAL_CODE_ALPHABET.length]).join("")}`;
}

export type MusterCustodyException = {
  adminId: string;
  reason: string;
  occurredAt: number;
} & (
  | { event: "receipt"; receipt: MusterPointReceipt }
  | { event: "collection"; collection: BuyerCollection }
);

export interface PresenceRecord {
  marketId: string;
  participantId: string;
  storeId: string;
  lastSeenAt: number;
  location: LocationFix;
}

/** Durable core registry; presence is a deduped, expiring read model. */
export interface CoreRegistry {
  listMarkets(now?: number): Promise<Array<MarketRecord & { onlineSellers: number }>>;
  upsertMarket(market: MarketRegistryUpsert): Promise<void>;
  participant(participantId: string): Promise<Participant | null>;
  saveParticipant(participant: Participant): Promise<void>;
  acceptConsumerPolicy(participantId: string, policyVersion: string): Promise<ConsumerPolicyAcceptance | null>;
  store(storeId: string): Promise<Store | null>;
  storeForSeller(marketId: string, participantId: string): Promise<Store | null>;
  listStores(marketId?: string): Promise<Store[]>;
  saveStore(store: Store): Promise<void>;
  saveSellerListing(listing: SellerListingSnapshot): Promise<void>;
  sellerListing(listingId: string): Promise<SellerListingSnapshot | null>;
  listSellerListings(filter?: { sellerId?: string; storeId?: string; marketId?: string }): Promise<SellerListingSnapshot[]>;
  acquireSellerListing(input: { listingId: string; productId: string; marketId: string; sellerId: string; storeId: string }, now: number): Promise<SellerListingSnapshot | null>;
  releaseSellerListing(listingId: string, productId: string, now: number): Promise<void>;
  completeSellerListing(listingId: string, productId: string, now: number): Promise<void>;
  reactivateSellerListing(listingId: string, sellerId: string, now: number): Promise<SellerListingSnapshot | null>;
  isInternalRunner(marketId: string, participantId: string): Promise<boolean>;
  /** Legacy dev admission only. New Internal Runners use application + pool approval records. */
  joinInternalRunner(marketId: string, participantId: string): Promise<void>;
  heartbeat(presence: PresenceRecord): Promise<void>;
  removePresence(marketId: string, participantId: string, storeId: string): Promise<void>;

  saveParticipantCapability(capability: ParticipantCapability): Promise<void>;
  participantCapabilities(participantId: string): Promise<ParticipantCapability[]>;
  appendParticipantCapabilityHistory(history: ParticipantCapabilityHistory): Promise<void>;
  participantCapabilityHistory(participantId: string): Promise<ParticipantCapabilityHistory[]>;

  saveRiderAssociation(association: RiderAssociation): Promise<void>;
  riderAssociation(id: string): Promise<RiderAssociation | null>;
  listRiderAssociations(): Promise<RiderAssociation[]>;
  saveInternalRunnerApplication(application: InternalRunnerApplication): Promise<void>;
  internalRunnerApplication(id: string): Promise<InternalRunnerApplication | null>;
  listInternalRunnerApplications(marketId?: string): Promise<InternalRunnerApplication[]>;
  saveTransportVerificationPolicy(policy: TransportVerificationPolicy): Promise<void>;
  transportVerificationPolicies(marketId: string): Promise<TransportVerificationPolicy[]>;
  saveMobilityVerification(verification: MobilityVerification): Promise<void>;
  mobilityVerification(participantId: string): Promise<MobilityVerification | null>;
  issueRunnerReferralCode(runnerId: string, issuedAt: number): Promise<RunnerReferralCode>;
  runnerReferralCode(code: string): Promise<RunnerReferralCode | null>;
  runnerReferralCodeForRunner(runnerId: string): Promise<RunnerReferralCode | null>;
  attributeSellerReferral(referral: SellerReferralAttribution): Promise<SellerReferralAttribution>;
  sellerReferral(sellerParticipantId: string): Promise<SellerReferralAttribution | null>;

  saveInternalRunnerPool(pool: InternalRunnerPool): Promise<void>;
  internalRunnerPool(id: string): Promise<InternalRunnerPool | null>;
  listInternalRunnerPools(marketId?: string): Promise<InternalRunnerPool[]>;
  saveRunnerPoolMembership(membership: RunnerPoolMembership): Promise<void>;
  runnerPoolMembership(poolId: string, runnerId: string): Promise<RunnerPoolMembership | null>;
  activeRunnerPool(marketId: string, runnerId: string): Promise<InternalRunnerPool | null>;
  savePoolSettlementAccount(account: PoolSettlementAccount): Promise<void>;
  currentPoolSettlementAccount(poolId: string): Promise<PoolSettlementAccount | null>;

  saveStoreRevision(revision: StoreRevision): Promise<void>;
  storeRevision(id: string): Promise<StoreRevision | null>;
  listStoreRevisions(storeId?: string): Promise<StoreRevision[]>;
  saveShopItem(item: ShopItemRecord): Promise<void>;
  shopItem(id: string): Promise<ShopItemRecord | null>;
  listShopItems(storeId: string, includeInactive?: boolean): Promise<ShopItemRecord[]>;
  listMarketShopItems(marketId?: string): Promise<ShopItemRecord[]>;
  saveShopItemDictionaryEntry(entry: ShopItemDictionaryEntry): Promise<void>;
  shopItemDictionaryEntry(id: string): Promise<ShopItemDictionaryEntry | null>;
  shopItemDictionaryEntryByName(normalizedName: string): Promise<ShopItemDictionaryEntry | null>;
  listShopItemDictionary(): Promise<ShopItemDictionaryEntry[]>;
  saveReservedGoods(goods: ReservedGoods): Promise<void>;
  reservedGoods(id: string): Promise<ReservedGoods | null>;
  listReservedGoods(): Promise<ReservedGoods[]>;
  saveReservedGoodsMapping(mapping: ReservedGoodsMapping): Promise<void>;
  listReservedGoodsMappings(normalizedName?: string): Promise<ReservedGoodsMapping[]>;
  saveReservedGoodsClearance(clearance: ReservedGoodsClearance): Promise<void>;
  reservedGoodsClearance(sellerParticipantId: string, reservedGoodsId: string): Promise<ReservedGoodsClearance | null>;
  listReservedGoodsClearances(sellerParticipantId?: string): Promise<ReservedGoodsClearance[]>;
  appendGovernanceAudit(record: GovernanceAuditRecord): Promise<void>;
  listGovernanceAudit(entityType: string, entityId: string): Promise<GovernanceAuditRecord[]>;
  saveRevalidationAlert(alert: RevalidationAlert): Promise<void>;
  listRevalidationAlerts(subjectId: string): Promise<RevalidationAlert[]>;

  saveMarketMusterPolicy(policy: MarketMusterPolicy): Promise<void>;
  marketMusterPolicy(marketId: string): Promise<MarketMusterPolicy | null>;
  saveMusterPoint(point: MusterPoint): Promise<void>;
  musterPoint(id: string): Promise<MusterPoint | null>;
  listMusterPoints(marketId?: string): Promise<MusterPoint[]>;
  saveMusterPointStaffScope(scope: MusterPointStaffScope): Promise<void>;
  listMusterPointStaff(pointId: string): Promise<MusterPointStaffScope[]>;
  saveMusterPointReceipt(receipt: MusterPointReceipt): Promise<void>;
  musterPointReceipt(runId: string): Promise<MusterPointReceipt | null>;
  saveBuyerCollection(collection: BuyerCollection): Promise<void>;
  buyerCollection(runId: string): Promise<BuyerCollection | null>;
  /** Global-admin route only; ordinary custody writes above remain point-staff scoped. */
  saveMusterCustodyException(exception: MusterCustodyException): Promise<void>;
  saveCalibratedScale(scale: CalibratedScale): Promise<void>;
  calibratedScale(id: string): Promise<CalibratedScale | null>;
  appendScaleCalibration(record: ScaleCalibrationRecord): Promise<void>;
  listScaleCalibrations(scaleId: string): Promise<ScaleCalibrationRecord[]>;
  saveMusterPointMeasurement(measurement: MusterPointMeasurement): Promise<void>;
  listMusterPointMeasurements(runId: string): Promise<MusterPointMeasurement[]>;
  saveMusterEvidence(evidence: MusterEvidenceRecord): Promise<void>;
  listMusterEvidence(runId: string): Promise<MusterEvidenceRecord[]>;

  saveTripAuctionOffer(offer: TripAuctionOffer, runAuctionExpiresAt: number, initialRun?: RunStarted): Promise<void>;
  tripAuctionOffer(id: string): Promise<TripAuctionOffer | null>;
  listTripAuctionOffers(runId: string): Promise<TripAuctionOffer[]>;
  saveTripAuctionSelection(selection: TripAuctionSelection, initialRun?: RunStarted): Promise<void>;
  tripAuctionSelection(runId: string): Promise<TripAuctionSelection | null>;
  saveMusterAssignment(assignment: MusterAssignment, initialRun?: RunStarted): Promise<void>;
  musterAssignment(runId: string): Promise<MusterAssignment | null>;

  savePlatformDeliveryPayable(payable: PlatformDeliveryPayable): Promise<void>;
  platformDeliveryPayable(id: string): Promise<PlatformDeliveryPayableView | null>;
  listPlatformDeliveryPayables(runId?: string): Promise<PlatformDeliveryPayableView[]>;
  resolvePlatformDeliveryPayable(resolution: PlatformDeliveryPayableResolution): Promise<PlatformDeliveryPayableView>;
  platformDeliveryPayableResolution(payableId: string): Promise<PlatformDeliveryPayableResolution | null>;
}
