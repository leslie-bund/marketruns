import {
  BuyerCollectionSchema,
  CalibratedScaleSchema,
  GovernanceAuditRecordSchema,
  InternalRunnerApplicationSchema,
  InternalRunnerPoolSchema,
  MarketMusterPolicySchema,
  MobilityVerificationSchema,
  MusterAssignmentSchema,
  MusterEvidenceRecordSchema,
  MusterPointMeasurementSchema,
  MusterPointReceiptSchema,
  MusterPointSchema,
  MusterPointStaffScopeSchema,
  ParticipantCapabilityHistorySchema,
  ParticipantCapabilitySchema,
  PlatformDeliveryPayableResolutionSchema,
  PlatformDeliveryPayableSchema,
  PoolSettlementAccountSchema,
  PRESENCE_TTL_MS,
  ReservedGoodsClearanceSchema,
  ReservedGoodsMappingSchema,
  ReservedGoodsSchema,
  RevalidationAlertSchema,
  RiderAssociationSchema,
  RunnerPoolMembershipSchema,
  RunnerReferralCodeSchema,
  ScaleCalibrationRecordSchema,
  SellerReferralAttributionSchema,
  SellerListingSnapshotSchema,
  ShopItemDictionaryEntrySchema,
  ShopItemRecordSchema,
  StoreRevisionSchema,
  TransportVerificationPolicySchema,
  TripAuctionOfferSchema,
  TripAuctionSelectionSchema,
  musterEvidenceDeleteAfter,
  normalizeShopItemName,
  tripAuctionOfferExpiry,
} from "@market-runs/proto";
import type {
  BuyerCollection,
  CalibratedScale,
  ConsumerPolicyAcceptance,
  GovernanceAuditRecord,
  InternalRunnerApplication,
  InternalRunnerPool,
  MarketMusterPolicy,
  MobilityVerification,
  MusterAssignment,
  MusterEvidenceRecord,
  MusterPoint,
  MusterPointMeasurement,
  MusterPointReceipt,
  MusterPointStaffScope,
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
import { newRunnerReferralCode, type CoreRegistry, type MarketRecord, type MusterCustodyException, type PresenceRecord } from "./types.js";

const SEEDS: MarketRecord[] = [
  { id: "Balogun", name: "Balogun", opensAt: "08:00", closesAt: "18:00", geofence: { center: { latitude: 6.4541, longitude: 3.3947 }, radiusMeters: 750 } },
  { id: "Computer Village", name: "Computer Village", opensAt: "08:00", closesAt: "19:00", geofence: { center: { latitude: 6.5186, longitude: 3.375 }, radiusMeters: 750 } },
];

interface MemoryState {
  markets: Map<string, MarketRecord>;
  participants: Map<string, Participant>;
  consumerPolicyAcceptances: Map<string, ConsumerPolicyAcceptance>;
  stores: Map<string, Store>;
  sellerListings: Map<string, SellerListingSnapshot>;
  runners: Set<string>;
  presence: Map<string, PresenceRecord>;
  capabilities: Map<string, ParticipantCapability>;
  capabilityHistory: Map<string, ParticipantCapabilityHistory>;
  riderAssociations: Map<string, RiderAssociation>;
  internalApplications: Map<string, InternalRunnerApplication>;
  transportPolicies: Map<string, TransportVerificationPolicy>;
  mobilityVerifications: Map<string, MobilityVerification>;
  referralCodes: Map<string, RunnerReferralCode>;
  referrals: Map<string, SellerReferralAttribution>;
  pools: Map<string, InternalRunnerPool>;
  memberships: Map<string, RunnerPoolMembership>;
  poolAccounts: Map<string, PoolSettlementAccount>;
  storeRevisions: Map<string, StoreRevision>;
  shopItemDictionary: Map<string, ShopItemDictionaryEntry>;
  shopItems: Map<string, ShopItemRecord>;
  reservedGoods: Map<string, ReservedGoods>;
  reservedGoodsMappings: Map<string, ReservedGoodsMapping>;
  clearances: Map<string, ReservedGoodsClearance>;
  governanceAudit: Map<string, GovernanceAuditRecord>;
  revalidationAlerts: Map<string, RevalidationAlert>;
  musterPolicies: Map<string, MarketMusterPolicy>;
  musterPoints: Map<string, MusterPoint>;
  musterStaff: Map<string, MusterPointStaffScope>;
  musterReceipts: Map<string, MusterPointReceipt>;
  buyerCollections: Map<string, BuyerCollection>;
  scales: Map<string, CalibratedScale>;
  scaleCalibrations: Map<string, ScaleCalibrationRecord>;
  measurements: Map<string, MusterPointMeasurement>;
  musterEvidence: Map<string, MusterEvidenceRecord>;
  auctionOffers: Map<string, TripAuctionOffer>;
  auctionSelections: Map<string, TripAuctionSelection>;
  musterAssignments: Map<string, MusterAssignment>;
  payables: Map<string, PlatformDeliveryPayable>;
  payableResolutions: Map<string, PlatformDeliveryPayableResolution>;
}

const key = Symbol.for("market-runs.core-registry.memory.v1");
const globalRegistry = globalThis as typeof globalThis & { [key]?: MemoryState };
const state: MemoryState = globalRegistry[key] ??= {
  markets: new Map(SEEDS.map((market) => [market.id, market])),
  participants: new Map(),
  consumerPolicyAcceptances: new Map(),
  stores: new Map(),
  sellerListings: new Map(),
  runners: new Set(),
  presence: new Map(),
  capabilities: new Map(),
  capabilityHistory: new Map(),
  riderAssociations: new Map(),
  internalApplications: new Map(),
  transportPolicies: new Map(),
  mobilityVerifications: new Map(),
  referralCodes: new Map(),
  referrals: new Map(),
  pools: new Map(),
  memberships: new Map(),
  poolAccounts: new Map(),
  storeRevisions: new Map(),
  shopItemDictionary: new Map(),
  shopItems: new Map(),
  reservedGoods: new Map(),
  reservedGoodsMappings: new Map(),
  clearances: new Map(),
  governanceAudit: new Map(),
  revalidationAlerts: new Map(),
  musterPolicies: new Map(),
  musterPoints: new Map(),
  musterStaff: new Map(),
  musterReceipts: new Map(),
  buyerCollections: new Map(),
  scales: new Map(),
  scaleCalibrations: new Map(),
  measurements: new Map(),
  musterEvidence: new Map(),
  auctionOffers: new Map(),
  auctionSelections: new Map(),
  musterAssignments: new Map(),
  payables: new Map(),
  payableResolutions: new Map(),
};

// Existing hot-reload global state predates the ADR-0033–0037 maps.
state.sellerListings ??= new Map();
state.capabilities ??= new Map();
state.capabilityHistory ??= new Map();
state.riderAssociations ??= new Map();
state.internalApplications ??= new Map();
state.transportPolicies ??= new Map();
state.mobilityVerifications ??= new Map();
state.referralCodes ??= new Map();
state.referrals ??= new Map();
state.pools ??= new Map();
state.memberships ??= new Map();
state.poolAccounts ??= new Map();
state.storeRevisions ??= new Map();
state.shopItemDictionary ??= new Map();
state.shopItems ??= new Map();
state.reservedGoods ??= new Map();
state.reservedGoodsMappings ??= new Map();
state.clearances ??= new Map();
state.governanceAudit ??= new Map();
state.revalidationAlerts ??= new Map();
state.musterPolicies ??= new Map();
state.musterPoints ??= new Map();
state.musterStaff ??= new Map();
state.musterReceipts ??= new Map();
state.buyerCollections ??= new Map();
state.scales ??= new Map();
state.scaleCalibrations ??= new Map();
state.measurements ??= new Map();
state.musterEvidence ??= new Map();
state.auctionOffers ??= new Map();
state.auctionSelections ??= new Map();
state.musterAssignments ??= new Map();
state.payables ??= new Map();
state.payableResolutions ??= new Map();

const runnerKey = (marketId: string, participantId: string) => `${marketId}\u0000${participantId}`;
const presenceKey = (marketId: string, participantId: string) => `${marketId}\u0000${participantId}`;
const acceptanceKey = (participantId: string, policyVersion: string) => `${participantId}\u0000${policyVersion}`;
const capabilityKey = (participantId: string, capability: string) => `${participantId}\u0000${capability}`;
const membershipKey = (poolId: string, runnerId: string) => `${poolId}\u0000${runnerId}`;
const transportKey = (marketId: string, mode: string) => `${marketId}\u0000${mode}`;
const clearanceKey = (sellerId: string, goodsId: string) => `${sellerId}\u0000${goodsId}`;
const clone = <T>(value: T): T => structuredClone(value);
const byCreated = <T extends { createdAt: number }>(left: T, right: T) => left.createdAt - right.createdAt;
const comparable = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(comparable);
  if (value !== null && typeof value === "object") return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== null && entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, comparable(entry)]),
  );
  return value;
};
const sameJson = (left: unknown, right: unknown) => JSON.stringify(comparable(left)) === JSON.stringify(comparable(right));
const distanceMeters = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) => {
  const radians = (value: number) => value * Math.PI / 180;
  const dLat = radians(b.latitude - a.latitude);
  const dLon = radians(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};
const samePayableDecision = (left: PlatformDeliveryPayable, right: PlatformDeliveryPayable) =>
  left.id === right.id && left.settlementRecordId === right.settlementRecordId && left.runId === right.runId &&
  left.runnerId === right.runnerId && left.runnerKind === right.runnerKind && left.poolId === right.poolId &&
  left.amountKobo === right.amountKobo && left.createdAt === right.createdAt && sameJson(left.recipient, right.recipient);

function hydrateStore(store: Store): Store {
  const records = [...state.shopItems.values()].filter((item) => item.storeId === store.id).sort(byCreated).map(clone);
  const pendingRevision = [...state.storeRevisions.values()]
    .filter((revision) => revision.storeId === store.id && revision.status === "pending")
    .sort((left, right) => right.submittedAt - left.submittedAt)[0];
  return clone({
    ...store,
    shopItems: records.filter((item) => item.active).map((item) => item.name),
    shopItemRecords: records,
    ...(pendingRevision ? { pendingRevision: clone(pendingRevision) } : {}),
  });
}

function syncStoreProjection(storeId: string): void {
  const store = state.stores.get(storeId);
  if (!store) return;
  store.shopItems = [...state.shopItems.values()].filter((item) => item.storeId === storeId && item.active).map((item) => item.name).sort();
}

function payableView(payable: PlatformDeliveryPayable): PlatformDeliveryPayableView {
  return clone({ ...payable, resolution: state.payableResolutions.get(payable.id) ?? null });
}

/** Explicit dev/test adapter. It is never selected in the deployed default posture. */
export class MemoryCoreRegistry implements CoreRegistry {
  async listMarkets(now = Date.now()) {
    return [...state.markets.values()].map((market) => ({
      ...market,
      onlineSellers: new Set(
        [...state.presence.values()]
          .filter((entry) => entry.marketId === market.id && now - entry.lastSeenAt <= PRESENCE_TTL_MS && now - entry.location.observedAt <= 60_000)
          .map((entry) => entry.participantId),
      ).size,
    }));
  }

  async upsertMarket(market: MarketRecord) { state.markets.set(market.id, clone(market)); }
  async participant(participantId: string) {
    const value = state.participants.get(participantId);
    if (!value) return null;
    const capabilities = await this.participantCapabilities(participantId);
    return clone({ ...value, ...(capabilities.length > 0 ? { capabilities } : {}) });
  }

  async saveParticipant(participant: Participant) {
    const existing = state.participants.get(participant.id);
    const verifiedLegalName = existing?.verifiedLegalName ?? participant.verifiedLegalName;
    const { capabilities: _capabilities, ...profile } = participant;
    state.participants.set(participant.id, clone(verifiedLegalName === undefined ? profile : { ...profile, verifiedLegalName }));
    for (const capability of capabilitiesArray(participant)) await this.saveParticipantCapability(capability);
  }

  async acceptConsumerPolicy(participantId: string, policyVersion: string) {
    const participant = state.participants.get(participantId);
    if (!participant) return null;
    const key = acceptanceKey(participantId, policyVersion);
    const acceptance = state.consumerPolicyAcceptances.get(key) ?? { participantId, policyVersion, acceptedAt: Date.now() };
    state.consumerPolicyAcceptances.set(key, acceptance);
    participant.consumerPolicyAcceptedAt = acceptance.acceptedAt;
    participant.consumerPolicyVersion = acceptance.policyVersion;
    return clone(acceptance);
  }

  async store(storeId: string) {
    const value = state.stores.get(storeId);
    return value ? hydrateStore(value) : null;
  }

  async storeForSeller(marketId: string, participantId: string) {
    const value = [...state.stores.values()].find((store) => store.market.toLowerCase() === marketId.toLowerCase() && store.sellerParticipantId === participantId);
    return value ? hydrateStore(value) : null;
  }

  async listStores(marketId?: string) {
    return [...state.stores.values()]
      .filter((store) => !marketId || store.market.toLowerCase() === marketId.toLowerCase())
      .map(hydrateStore);
  }

  async saveStore(store: Store) {
    if ([...state.stores.values()].some((existing) => existing.id !== store.id && existing.sellerParticipantId === store.sellerParticipantId && existing.market.toLowerCase() === store.market.toLowerCase())) throw new Error("Seller already has a Store in this Market");
    const { shopItemRecords, pendingRevision: _pendingRevision, ...profile } = store;
    state.stores.set(store.id, clone({ ...profile, shopItems: [], shopItemRecords: [] }));
    const desired = new Map(shopItemRecords.map((item) => [item.id, ShopItemRecordSchema.parse(item)]));
    for (const existing of [...state.shopItems.values()].filter((item) => item.storeId === store.id)) {
      if (!desired.has(existing.id)) await this.saveShopItem({ ...existing, active: false });
    }
    for (const item of desired.values()) await this.saveShopItem(item);
    syncStoreProjection(store.id);
  }

  async saveSellerListing(listing: SellerListingSnapshot) {
    const value = SellerListingSnapshotSchema.parse(listing);
    const existing = state.sellerListings.get(value.id);
    state.sellerListings.set(value.id, clone({
      ...value,
      activeProductId: existing?.activeProductId ?? value.activeProductId ?? null,
    }));
  }
  async sellerListing(listingId: string) {
    const value = state.sellerListings.get(listingId);
    return value ? clone(value) : null;
  }
  async listSellerListings(filter: { sellerId?: string; storeId?: string; marketId?: string } = {}) {
    return [...state.sellerListings.values()]
      .filter((value) => (!filter.sellerId || value.sellerId === filter.sellerId) &&
        (!filter.storeId || value.storeId === filter.storeId) && (!filter.marketId || value.marketId === filter.marketId))
      .sort(byCreated).map(clone);
  }
  async acquireSellerListing(input: { listingId: string; productId: string; marketId: string; sellerId: string; storeId: string }, now: number) {
    const value = state.sellerListings.get(input.listingId);
    if (!value || value.marketId !== input.marketId || value.sellerId !== input.sellerId || value.storeId !== input.storeId) return null;
    if (value.activeProductId === input.productId) return clone(value);
    if (value.activeProductId || (value.state !== "active" && value.state !== "restock")) return null;
    const acquired = { ...value, activeProductId: input.productId, state: "active" as const, updatedAt: now };
    state.sellerListings.set(value.id, acquired);
    return clone(acquired);
  }
  async releaseSellerListing(listingId: string, productId: string, now: number) {
    const value = state.sellerListings.get(listingId);
    if (value?.activeProductId !== productId) return;
    state.sellerListings.set(listingId, { ...value, activeProductId: null, state: "restock", updatedAt: now });
  }
  async completeSellerListing(listingId: string, productId: string, now: number) {
    const value = state.sellerListings.get(listingId);
    if (value?.activeProductId !== productId) return;
    state.sellerListings.set(listingId, { ...value, activeProductId: null, state: "inactive", updatedAt: now });
  }
  async reactivateSellerListing(listingId: string, sellerId: string, now: number) {
    const value = state.sellerListings.get(listingId);
    if (!value || value.sellerId !== sellerId || value.activeProductId || value.state !== "inactive") return null;
    const reactivated = { ...value, state: "restock" as const, updatedAt: now };
    state.sellerListings.set(listingId, reactivated);
    return clone(reactivated);
  }

  async isInternalRunner(marketId: string, participantId: string) {
    return state.runners.has(runnerKey(marketId, participantId)) || (await this.activeRunnerPool(marketId, participantId)) !== null;
  }
  async joinInternalRunner(marketId: string, participantId: string) { state.runners.add(runnerKey(marketId, participantId)); }
  async heartbeat(presence: PresenceRecord) { state.presence.set(presenceKey(presence.marketId, presence.participantId), clone(presence)); }
  async removePresence(marketId: string, participantId: string, storeId: string) {
    const key = presenceKey(marketId, participantId);
    if (state.presence.get(key)?.storeId === storeId) state.presence.delete(key);
  }

  async saveParticipantCapability(capability: ParticipantCapability) {
    const value = ParticipantCapabilitySchema.parse(capability);
    if (!state.participants.has(value.participantId)) throw new Error("participant capability requires a Participant");
    state.capabilities.set(capabilityKey(value.participantId, value.capability), clone(value));
  }
  async participantCapabilities(participantId: string) {
    return [...state.capabilities.values()].filter((value) => value.participantId === participantId).sort(byCreated).map(clone);
  }
  async appendParticipantCapabilityHistory(history: ParticipantCapabilityHistory) {
    const value = ParticipantCapabilityHistorySchema.parse(history);
    if (state.capabilityHistory.has(value.id)) {
      if (!sameJson(state.capabilityHistory.get(value.id), value)) throw new Error("capability history is append-only");
      return;
    }
    state.capabilityHistory.set(value.id, clone(value));
  }
  async participantCapabilityHistory(participantId: string) {
    return [...state.capabilityHistory.values()].filter((value) => value.participantId === participantId).sort((a, b) => a.occurredAt - b.occurredAt).map(clone);
  }

  async saveRiderAssociation(association: RiderAssociation) { const value = RiderAssociationSchema.parse(association); state.riderAssociations.set(value.id, clone(value)); }
  async riderAssociation(id: string) { const value = state.riderAssociations.get(id); return value ? clone(value) : null; }
  async listRiderAssociations() { return [...state.riderAssociations.values()].sort(byCreated).map(clone); }
  async saveInternalRunnerApplication(application: InternalRunnerApplication) {
    const value = InternalRunnerApplicationSchema.parse(application);
    if (!state.participants.has(value.participantId) || !state.riderAssociations.has(value.riderAssociationId) || !state.markets.has(value.marketId)) throw new Error("Internal Runner Application references are required");
    state.internalApplications.set(value.id, clone(value));
  }
  async internalRunnerApplication(id: string) { const value = state.internalApplications.get(id); return value ? clone(value) : null; }
  async listInternalRunnerApplications(marketId?: string) { return [...state.internalApplications.values()].filter((value) => !marketId || value.marketId === marketId).sort((a, b) => a.submittedAt - b.submittedAt).map(clone); }
  async saveTransportVerificationPolicy(policy: TransportVerificationPolicy) { const value = TransportVerificationPolicySchema.parse(policy); state.transportPolicies.set(transportKey(value.marketId, value.transportMode), clone(value)); }
  async transportVerificationPolicies(marketId: string) { return [...state.transportPolicies.values()].filter((value) => value.marketId === marketId).map(clone); }
  async saveMobilityVerification(verification: MobilityVerification) {
    const value = MobilityVerificationSchema.parse(verification);
    if (!state.participants.has(value.participantId)) throw new Error("Mobility Verification requires a Participant");
    state.mobilityVerifications.set(value.participantId, clone(value));
  }
  async mobilityVerification(participantId: string) { const value = state.mobilityVerifications.get(participantId); return value ? clone(value) : null; }
  async issueRunnerReferralCode(runnerId: string, issuedAt: number) {
    if (!state.participants.has(runnerId)) throw new Error("Runner Referral Code requires a Participant");
    const existing = await this.runnerReferralCodeForRunner(runnerId);
    if (existing) return existing;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const value = RunnerReferralCodeSchema.parse({ code: newRunnerReferralCode(), runnerId, issuedAt });
      if (state.referralCodes.has(value.code)) continue;
      state.referralCodes.set(value.code, clone(value));
      return clone(value);
    }
    throw new Error("could not issue a unique Runner Referral Code");
  }
  async runnerReferralCode(code: string) { const value = state.referralCodes.get(code); return value ? clone(value) : null; }
  async runnerReferralCodeForRunner(runnerId: string) {
    const value = [...state.referralCodes.values()].find((entry) => entry.runnerId === runnerId);
    return value ? clone(value) : null;
  }
  async attributeSellerReferral(referral: SellerReferralAttribution) {
    const value = SellerReferralAttributionSchema.parse(referral);
    if (!state.participants.has(value.sellerParticipantId) || !state.participants.has(value.referrerRunnerId)) throw new Error("referral participants are required");
    const existing = state.referrals.get(value.sellerParticipantId);
    if (!existing && state.referralCodes.get(value.referralCode)?.runnerId !== value.referrerRunnerId) throw new Error("Runner Referral Code does not belong to the referring Runner");
    if (existing) {
      if (!sameJson(existing, value)) throw new Error("Seller referral attribution is write-once");
      return clone(existing);
    }
    state.referrals.set(value.sellerParticipantId, clone(value));
    return clone(value);
  }
  async sellerReferral(sellerParticipantId: string) { const value = state.referrals.get(sellerParticipantId); return value ? clone(value) : null; }

  async saveInternalRunnerPool(pool: InternalRunnerPool) {
    const value = InternalRunnerPoolSchema.parse(pool);
    if (value.active && [...state.pools.values()].some((existing) => existing.id !== value.id && existing.marketId === value.marketId && existing.active)) throw new Error("only one active Internal Runner Pool is allowed per Market");
    state.pools.set(value.id, clone(value));
  }
  async internalRunnerPool(id: string) { const value = state.pools.get(id); return value ? clone(value) : null; }
  async listInternalRunnerPools(marketId?: string) { return [...state.pools.values()].filter((value) => !marketId || value.marketId === marketId).sort((left, right) => byCreated(left, right) || left.id.localeCompare(right.id)).map(clone); }
  async saveRunnerPoolMembership(membership: RunnerPoolMembership) {
    const value = RunnerPoolMembershipSchema.parse(membership);
    const pool = state.pools.get(value.poolId);
    if (!pool || pool.marketId !== value.marketId) throw new Error("membership Market must match its pool");
    if (value.active && [...state.memberships.values()].some((existing) => existing.runnerId === value.runnerId && existing.marketId === value.marketId && existing.poolId !== value.poolId && existing.active)) throw new Error("Runner already has an active pool in this Market");
    state.memberships.set(membershipKey(value.poolId, value.runnerId), clone(value));
  }
  async runnerPoolMembership(poolId: string, runnerId: string) { const value = state.memberships.get(membershipKey(poolId, runnerId)); return value ? clone(value) : null; }
  async activeRunnerPool(marketId: string, runnerId: string) {
    const membership = [...state.memberships.values()]
      .filter((value) => value.marketId === marketId && value.runnerId === runnerId && value.active && state.pools.get(value.poolId)?.active)
      .sort((left, right) => left.joinedAt - right.joinedAt || left.poolId.localeCompare(right.poolId))[0];
    const pool = membership ? state.pools.get(membership.poolId) : undefined;
    return pool?.active ? clone(pool) : null;
  }
  async savePoolSettlementAccount(account: PoolSettlementAccount) {
    const value = PoolSettlementAccountSchema.parse(account);
    if (!state.pools.has(value.poolId)) throw new Error("Pool Settlement Account requires a pool");
    if (value.revokedAt == null && [...state.poolAccounts.values()].some((existing) => existing.id !== value.id && existing.poolId === value.poolId && existing.revokedAt == null)) throw new Error("pool already has a current settlement account");
    state.poolAccounts.set(value.id, clone(value));
  }
  async currentPoolSettlementAccount(poolId: string) { const value = [...state.poolAccounts.values()].find((account) => account.poolId === poolId && account.revokedAt == null); return value ? clone(value) : null; }

  async saveStoreRevision(revision: StoreRevision) {
    const value = StoreRevisionSchema.parse(revision);
    if (!state.stores.has(value.storeId)) throw new Error("Store Revision requires a Store");
    if (value.status === "pending" && [...state.storeRevisions.values()].some((existing) => existing.id !== value.id && existing.storeId === value.storeId && existing.status === "pending")) throw new Error("revise the existing pending Store Revision instead");
    state.storeRevisions.set(value.id, clone(value));
  }
  async storeRevision(id: string) { const value = state.storeRevisions.get(id); return value ? clone(value) : null; }
  async listStoreRevisions(storeId?: string) { return [...state.storeRevisions.values()].filter((value) => !storeId || value.storeId === storeId).sort((a, b) => a.submittedAt - b.submittedAt).map(clone); }
  async saveShopItem(item: ShopItemRecord) {
    const value = ShopItemRecordSchema.parse(item);
    if (value.normalizedName !== normalizeShopItemName(value.name)) throw new Error("Shop Item normalizedName does not match its name");
    if (!state.stores.has(value.storeId)) throw new Error("Shop Item requires a Store");
    if (!state.shopItemDictionary.has(value.dictionaryId)) throw new Error("Shop Item requires a global dictionary entry");
    if ([...state.shopItems.values()].some((existing) => existing.id !== value.id && existing.storeId === value.storeId && existing.dictionaryId === value.dictionaryId)) throw new Error("Shop Item dictionary entry already exists in Store");
    state.shopItems.set(value.id, clone(value));
    syncStoreProjection(value.storeId);
  }
  async shopItem(id: string) { const value = state.shopItems.get(id); return value ? clone(value) : null; }
  async listShopItems(storeId: string, includeInactive = false) { return [...state.shopItems.values()].filter((value) => value.storeId === storeId && (includeInactive || value.active)).sort(byCreated).map(clone); }
  async listMarketShopItems(marketId?: string) {
    const storeIds = new Set([...state.stores.values()].filter((store) => !marketId || store.market.toLowerCase() === marketId.toLowerCase()).map((store) => store.id));
    return [...state.shopItems.values()].filter((item) => storeIds.has(item.storeId)).sort(byCreated).map(clone);
  }
  async saveShopItemDictionaryEntry(entry: ShopItemDictionaryEntry) {
    const value = ShopItemDictionaryEntrySchema.parse(entry);
    if (value.normalizedName !== normalizeShopItemName(value.name)) throw new Error("Dictionary normalizedName does not match its name");
    if ([...state.shopItemDictionary.values()].some((existing) => existing.id !== value.id && existing.normalizedName === value.normalizedName)) throw new Error("normalized Shop Item already exists in the global dictionary");
    state.shopItemDictionary.set(value.id, clone(value));
  }
  async shopItemDictionaryEntry(id: string) { const value = state.shopItemDictionary.get(id); return value ? clone(value) : null; }
  async shopItemDictionaryEntryByName(normalizedName: string) {
    const value = [...state.shopItemDictionary.values()].find((entry) => entry.normalizedName === normalizedName);
    return value ? clone(value) : null;
  }
  async listShopItemDictionary() { return [...state.shopItemDictionary.values()].sort(byCreated).map(clone); }
  async saveReservedGoods(goods: ReservedGoods) { const value = ReservedGoodsSchema.parse(goods); state.reservedGoods.set(value.id, clone(value)); }
  async reservedGoods(id: string) { const value = state.reservedGoods.get(id); return value ? clone(value) : null; }
  async listReservedGoods() { return [...state.reservedGoods.values()].sort(byCreated).map(clone); }
  async saveReservedGoodsMapping(mapping: ReservedGoodsMapping) {
    const value = ReservedGoodsMappingSchema.parse(mapping);
    if (value.normalizedName !== normalizeShopItemName(value.normalizedName)) throw new Error("Reserved Goods mapping name must be normalized");
    if (!state.reservedGoods.has(value.reservedGoodsId)) throw new Error("Reserved Goods mapping requires a class");
    state.reservedGoodsMappings.set(value.id, clone(value));
  }
  async listReservedGoodsMappings(normalizedName?: string) { return [...state.reservedGoodsMappings.values()].filter((value) => !normalizedName || value.normalizedName === normalizedName).sort(byCreated).map(clone); }
  async saveReservedGoodsClearance(clearance: ReservedGoodsClearance) {
    const value = ReservedGoodsClearanceSchema.parse(clearance);
    if (!state.participants.has(value.sellerParticipantId) || !state.reservedGoods.has(value.reservedGoodsId)) throw new Error("Reserved Goods Clearance references are required");
    state.clearances.set(clearanceKey(value.sellerParticipantId, value.reservedGoodsId), clone(value));
  }
  async reservedGoodsClearance(sellerParticipantId: string, reservedGoodsId: string) { const value = state.clearances.get(clearanceKey(sellerParticipantId, reservedGoodsId)); return value ? clone(value) : null; }
  async listReservedGoodsClearances(sellerParticipantId?: string) { return [...state.clearances.values()].filter((value) => !sellerParticipantId || value.sellerParticipantId === sellerParticipantId).map(clone); }
  async appendGovernanceAudit(record: GovernanceAuditRecord) {
    const value = GovernanceAuditRecordSchema.parse(record);
    if (state.governanceAudit.has(value.id)) {
      if (!sameJson(state.governanceAudit.get(value.id), value)) throw new Error("governance audit is append-only");
      return;
    }
    state.governanceAudit.set(value.id, clone(value));
  }
  async listGovernanceAudit(entityType: string, entityId: string) { return [...state.governanceAudit.values()].filter((value) => value.entityType === entityType && value.entityId === entityId).sort((a, b) => a.occurredAt - b.occurredAt).map(clone); }
  async saveRevalidationAlert(alert: RevalidationAlert) { const value = RevalidationAlertSchema.parse(alert); state.revalidationAlerts.set(value.id, clone(value)); }
  async listRevalidationAlerts(subjectId: string) { return [...state.revalidationAlerts.values()].filter((value) => value.subjectId === subjectId).sort((a, b) => a.occurredAt - b.occurredAt).map(clone); }

  async saveMarketMusterPolicy(policy: MarketMusterPolicy) {
    const value = MarketMusterPolicySchema.parse(policy);
    if (!state.markets.has(value.marketId)) throw new Error("Muster policy requires a Market");
    state.musterPolicies.set(value.marketId, clone(value));
  }
  async marketMusterPolicy(marketId: string) { const value = state.musterPolicies.get(marketId); return value ? clone(value) : null; }
  async saveMusterPoint(point: MusterPoint) {
    const value = MusterPointSchema.parse(point);
    const market = state.markets.get(value.marketId);
    if (!market?.geofence) throw new Error("Muster Point requires a configured Market geofence");
    if (distanceMeters(market.geofence.center, value.location) > market.geofence.radiusMeters) throw new Error("Muster Point must be inside its Market geofence");
    state.musterPoints.set(value.id, clone(value));
  }
  async musterPoint(id: string) { const value = state.musterPoints.get(id); return value ? clone(value) : null; }
  async listMusterPoints(marketId?: string) { return [...state.musterPoints.values()].filter((value) => !marketId || value.marketId === marketId).sort(byCreated).map(clone); }
  async saveMusterPointStaffScope(scope: MusterPointStaffScope) { const value = MusterPointStaffScopeSchema.parse(scope); if (!state.musterPoints.has(value.pointId)) throw new Error("staff scope requires a Muster Point"); state.musterStaff.set(value.id, clone(value)); }
  async listMusterPointStaff(pointId: string) { return [...state.musterStaff.values()].filter((value) => value.pointId === pointId).sort(byCreated).map(clone); }
  async saveMusterPointReceipt(receipt: MusterPointReceipt) {
    const value = MusterPointReceiptSchema.parse(receipt);
    if (![...state.musterStaff.values()].some((scope) => scope.pointId === value.pointId && scope.operatorId === value.receivedByOperatorId && scope.active)) throw new Error("receipt requires active point-scoped staff");
    const existing = state.musterReceipts.get(value.runId);
    if (existing && !sameJson(existing, value)) throw new Error("Muster Point Receipt is write-once");
    state.musterReceipts.set(value.runId, clone(value));
  }
  async musterPointReceipt(runId: string) { const value = state.musterReceipts.get(runId); return value ? clone(value) : null; }
  async saveBuyerCollection(collection: BuyerCollection) {
    const value = BuyerCollectionSchema.parse(collection);
    const receipt = state.musterReceipts.get(value.runId);
    if (!receipt || receipt.pointId !== value.pointId || value.collectedAt < receipt.receivedAt) throw new Error("Buyer Collection requires the Run's prior Muster Point Receipt");
    if (![...state.musterStaff.values()].some((scope) => scope.pointId === value.pointId && scope.operatorId === value.confirmedByOperatorId && scope.active)) throw new Error("collection requires active point-scoped staff");
    const existing = state.buyerCollections.get(value.runId);
    if (existing && !sameJson(existing, value)) throw new Error("Buyer Collection is write-once");
    state.buyerCollections.set(value.runId, clone(value));
  }
  async buyerCollection(runId: string) { const value = state.buyerCollections.get(runId); return value ? clone(value) : null; }

  async saveMusterCustodyException(input: MusterCustodyException) {
    if (!input.adminId || input.reason.trim().length === 0 || input.reason.length > 2000 || input.reason !== input.reason.trim()) {
      throw new Error("Muster custody exception requires an admin and a trimmed reason");
    }
    const receipt = input.event === "receipt" ? MusterPointReceiptSchema.parse(input.receipt) : null;
    const collection = input.event === "collection" ? BuyerCollectionSchema.parse(input.collection) : null;
    const record = receipt ?? collection!;
    const operatorId = receipt?.receivedByOperatorId ?? collection?.confirmedByOperatorId;
    const occurredAt = receipt?.receivedAt ?? collection?.collectedAt;
    if (operatorId !== input.adminId || occurredAt !== input.occurredAt) {
      throw new Error("Muster custody exception admin and time must match its custody record");
    }
    if (!state.musterPoints.has(record.pointId)) throw new Error("Muster custody exception requires its durable Muster Point");
    if (collection) {
      const prior = state.musterReceipts.get(collection.runId);
      if (!prior || prior.pointId !== collection.pointId || collection.collectedAt < prior.receivedAt) {
        throw new Error("Buyer Collection exception requires the Run's prior Muster Point Receipt");
      }
    }
    const evidence = MusterEvidenceRecordSchema.parse({
      id: `muster-${input.event}:${record.runId}`,
      runId: record.runId,
      kind: input.event,
      captureRef: record.photoCaptureRef,
      capturedAt: input.occurredAt,
      receiptAt: receipt?.receivedAt ?? state.musterReceipts.get(record.runId)!.receivedAt,
      deleteAfter: musterEvidenceDeleteAfter(receipt?.receivedAt ?? state.musterReceipts.get(record.runId)!.receivedAt),
      status: "retained",
    });
    const audit = GovernanceAuditRecordSchema.parse({
      id: `muster-custody-exception:${input.event}:${record.runId}`,
      actorId: input.adminId,
      entityType: "muster-point",
      entityId: record.pointId,
      action: "muster-custody-exception",
      evidenceRefs: [record.photoCaptureRef],
      metadata: { runId: record.runId, event: input.event, reason: input.reason },
      occurredAt: input.occurredAt,
    });
    const existing = receipt ? state.musterReceipts.get(record.runId) : state.buyerCollections.get(record.runId);
    const existingEvidence = state.musterEvidence.get(evidence.id);
    const existingAudit = state.governanceAudit.get(audit.id);
    if (existing || existingEvidence || existingAudit) {
      if (existing && sameJson(existing, record) && existingEvidence && sameJson(existingEvidence, evidence) && existingAudit && sameJson(existingAudit, audit)) return;
      throw new Error(`${receipt ? "Muster Point Receipt" : "Buyer Collection"} custody exception is write-once`);
    }
    const siblings = receipt ? [...state.musterReceipts.values()] : [...state.buyerCollections.values()];
    if (siblings.some((entry) => entry.challengeId === record.challengeId || entry.photoCaptureRef === record.photoCaptureRef) ||
        [...state.musterEvidence.values()].some((entry) => entry.captureRef === evidence.captureRef)) {
      throw new Error("Muster custody exception challenge and evidence are write-once");
    }
    if (receipt) state.musterReceipts.set(receipt.runId, clone(receipt));
    else state.buyerCollections.set(collection!.runId, clone(collection!));
    state.musterEvidence.set(evidence.id, clone(evidence));
    state.governanceAudit.set(audit.id, clone(audit));
  }

  async saveCalibratedScale(scale: CalibratedScale) { const value = CalibratedScaleSchema.parse(scale); if (!state.musterPoints.has(value.pointId)) throw new Error("scale requires a Muster Point"); state.scales.set(value.id, clone(value)); }
  async calibratedScale(id: string) { const value = state.scales.get(id); return value ? clone(value) : null; }
  async appendScaleCalibration(record: ScaleCalibrationRecord) {
    const value = ScaleCalibrationRecordSchema.parse(record);
    if (!state.scales.has(value.scaleId)) throw new Error("calibration requires a scale");
    if (state.scaleCalibrations.has(value.id) && !sameJson(state.scaleCalibrations.get(value.id), value)) throw new Error("scale calibration is append-only");
    state.scaleCalibrations.set(value.id, clone(value));
  }
  async listScaleCalibrations(scaleId: string) { return [...state.scaleCalibrations.values()].filter((value) => value.scaleId === scaleId).sort((a, b) => a.calibratedAt - b.calibratedAt).map(clone); }
  async saveMusterPointMeasurement(measurement: MusterPointMeasurement) {
    const value = MusterPointMeasurementSchema.parse(measurement);
    const receipt = state.musterReceipts.get(value.runId);
    const scale = state.scales.get(value.scaleId);
    if (!receipt || receipt.pointId !== value.pointId || value.measuredAt < receipt.receivedAt) throw new Error("measurement requires the Run's prior receipt");
    if (!scale || !scale.active || scale.pointId !== value.pointId || value.measuredAt > scale.calibrationDueAt) throw new Error("measurement requires a currently calibrated point scale");
    state.measurements.set(value.id, clone(value));
  }
  async listMusterPointMeasurements(runId: string) { return [...state.measurements.values()].filter((value) => value.runId === runId).sort((a, b) => a.measuredAt - b.measuredAt).map(clone); }
  async saveMusterEvidence(evidence: MusterEvidenceRecord) {
    const value = MusterEvidenceRecordSchema.parse(evidence);
    const receipt = state.musterReceipts.get(value.runId);
    if (!receipt || receipt.receivedAt !== value.receiptAt) throw new Error("Muster evidence must bind to the Run's receipt retention clock");
    const existing = state.musterEvidence.get(value.id);
    if (existing && (existing.runId !== value.runId || existing.kind !== value.kind || existing.captureRef !== value.captureRef || existing.capturedAt !== value.capturedAt || existing.receiptAt !== value.receiptAt || existing.deleteAfter !== value.deleteAfter)) throw new Error("Muster evidence identity and retention are write-once");
    state.musterEvidence.set(value.id, clone(value));
  }
  async listMusterEvidence(runId: string) { return [...state.musterEvidence.values()].filter((value) => value.runId === runId).sort((a, b) => a.capturedAt - b.capturedAt).map(clone); }

  async saveTripAuctionOffer(offer: TripAuctionOffer, runAuctionExpiresAt: number) {
    const value = TripAuctionOfferSchema.parse(offer);
    if (value.status !== "open") throw new Error("new auction offers must be open");
    if (value.expiresAt !== tripAuctionOfferExpiry(value.createdAt, runAuctionExpiresAt)) throw new Error("offer expiry must be two minutes after creation capped at Run auction expiry");
    const open = [...state.auctionOffers.values()].find((existing) => existing.runId === value.runId && existing.runnerId === value.runnerId && existing.status === "open" && existing.id !== value.id);
    if (open) throw new Error("Runner already has a binding open offer for this Run");
    const existing = state.auctionOffers.get(value.id);
    if (existing && !sameJson(existing, value)) throw new Error("auction offers are not replaceable");
    state.auctionOffers.set(value.id, clone(value));
  }
  async tripAuctionOffer(id: string) { const value = state.auctionOffers.get(id); return value ? clone(value) : null; }
  async listTripAuctionOffers(runId: string) { return [...state.auctionOffers.values()].filter((value) => value.runId === runId).sort(byCreated).map(clone); }
  async saveTripAuctionSelection(selection: TripAuctionSelection) {
    const value = TripAuctionSelectionSchema.parse(selection);
    const offer = state.auctionOffers.get(value.offerId);
    if (!offer || offer.runId !== value.runId || offer.runnerId !== value.runnerId || offer.deliveryPriceKobo !== value.deliveryPriceKobo || offer.status !== "open") throw new Error("selection requires the matching open offer");
    if (value.selectedAt > offer.expiresAt) throw new Error("expired offers cannot be selected");
    if (value.funding.requiredTopUpKobo > 0) throw new Error("higher-priced selection requires top-up before assignment");
    if (state.auctionSelections.has(value.runId)) throw new Error("Run already has an auction selection");
    state.auctionSelections.set(value.runId, clone(value));
    state.auctionOffers.set(offer.id, { ...offer, status: "selected", selectedAt: value.selectedAt });
  }
  async tripAuctionSelection(runId: string) { const value = state.auctionSelections.get(runId); return value ? clone(value) : null; }
  async saveMusterAssignment(assignment: MusterAssignment) {
    const value = MusterAssignmentSchema.parse(assignment);
    const existing = state.musterAssignments.get(value.runId);
    if (existing) {
      if (!sameJson(existing, value)) throw new Error("Muster assignment is first valid acceptance and write-once");
      return;
    }
    if (value.runnerKind === "internal") {
      const pool = value.poolId ? state.pools.get(value.poolId) : undefined;
      const membership = value.poolId ? state.memberships.get(membershipKey(value.poolId, value.runnerId)) : undefined;
      if (!pool?.active || !membership?.active || pool.id !== membership.poolId || pool.marketId !== value.marketId || membership.marketId !== value.marketId) throw new Error("Internal Muster assignment requires active pool membership");
      if (value.recipient.kind !== "pool" || value.recipient.poolId !== value.poolId || !(await this.currentPoolSettlementAccount(value.poolId!))) throw new Error("Internal Muster assignment requires a current Pool Settlement Account snapshot");
    } else {
      if (value.recipient.kind !== "participant" || value.poolId != null) throw new Error("Gig Muster assignment requires a personal recipient and no pool");
      if (state.musterPolicies.get(value.marketId)?.gigRunnersEligible !== true) throw new Error("Gig Muster Point eligibility is disabled for this Market");
    }
    state.musterAssignments.set(value.runId, clone(value));
  }
  async musterAssignment(runId: string) { const value = state.musterAssignments.get(runId); return value ? clone(value) : null; }

  async savePlatformDeliveryPayable(payable: PlatformDeliveryPayable) {
    const value = PlatformDeliveryPayableSchema.parse(payable);
    if (value.status !== "unpaid") throw new Error("new Platform Delivery Payables must be unpaid");
    const existing = state.payables.get(value.id);
    if (existing && (!samePayableDecision(existing, value) || (existing.status === "resolved" && !state.payableResolutions.has(existing.id)))) throw new Error("Platform Delivery Payable is write-once");
    if (!existing) state.payables.set(value.id, clone(value));
  }
  async platformDeliveryPayable(id: string) { const value = state.payables.get(id); return value ? payableView(value) : null; }
  async listPlatformDeliveryPayables(runId?: string) { return [...state.payables.values()].filter((value) => !runId || value.runId === runId).sort(byCreated).map(payableView); }
  async resolvePlatformDeliveryPayable(resolution: PlatformDeliveryPayableResolution) {
    const value = PlatformDeliveryPayableResolutionSchema.parse(resolution);
    const payable = state.payables.get(value.payableId);
    if (!payable) throw new Error("Platform Delivery Payable not found");
    const existing = state.payableResolutions.get(value.payableId);
    if (existing) {
      if (!sameJson(existing, value)) throw new Error("Platform Delivery Payable resolution is write-once");
      return payableView(payable);
    }
    if ([...state.payableResolutions.values()].some((entry) => entry.externalReference === value.externalReference)) throw new Error("external payment reference already resolved another payable");
    state.payableResolutions.set(value.payableId, clone(value));
    state.payables.set(payable.id, { ...payable, status: "resolved", updatedAt: value.resolvedAt });
    return payableView(state.payables.get(payable.id)!);
  }
  async platformDeliveryPayableResolution(payableId: string) { const value = state.payableResolutions.get(payableId); return value ? clone(value) : null; }
}

function capabilitiesArray(participant: Participant): ParticipantCapability[] {
  return participant.capabilities ?? [];
}
