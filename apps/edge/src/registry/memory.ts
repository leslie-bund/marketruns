import {
  GovernanceAuditRecordSchema,
  InternalRunnerApplicationSchema,
  InternalRunnerPoolSchema,
  MobilityVerificationSchema,
  ParticipantCapabilityHistorySchema,
  ParticipantCapabilitySchema,
  PoolSettlementAccountSchema,
  PRESENCE_TTL_MS,
  ReservedGoodsClearanceSchema,
  ReservedGoodsMappingSchema,
  ReservedGoodsSchema,
  RevalidationAlertSchema,
  RiderAssociationSchema,
  RunnerPoolMembershipSchema,
  RunnerReferralCodeSchema,
  SellerReferralAttributionSchema,
  SellerListingSnapshotSchema,
  ShopItemDictionaryEntrySchema,
  ShopItemRecordSchema,
  StoreRevisionSchema,
  TransportVerificationPolicySchema,
  normalizeShopItemName} from "@market-runs/proto";
import type {
  CalibratedScale,
  ConsumerPolicyAcceptance,
  GovernanceAuditRecord,
  InternalRunnerApplication,
  InternalRunnerPool,
  MobilityVerification,
  Participant,
  ParticipantCapability,
  ParticipantCapabilityHistory,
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
  TransportVerificationPolicy} from "@market-runs/proto";
import { newRunnerReferralCode, type CoreRegistry, type MarketRecord, type PresenceRecord } from "./types.js";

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
function hydrateStore(store: Store): Store {
  const records = [...state.shopItems.values()].filter((item) => item.storeId === store.id).sort(byCreated).map(clone);
  const pendingRevision = [...state.storeRevisions.values()]
    .filter((revision) => revision.storeId === store.id && revision.status === "pending")
    .sort((left, right) => right.submittedAt - left.submittedAt)[0];
  return clone({
    ...store,
    shopItems: records.filter((item) => item.active).map((item) => item.name),
    shopItemRecords: records,
    ...(pendingRevision ? { pendingRevision: clone(pendingRevision) } : {})});
}

function syncStoreProjection(storeId: string): void {
  const store = state.stores.get(storeId);
  if (!store) return;
  store.shopItems = [...state.shopItems.values()].filter((item) => item.storeId === storeId && item.active).map((item) => item.name).sort();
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
      ).size}));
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
      activeProductId: existing?.activeProductId ?? value.activeProductId ?? null}));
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
}

function capabilitiesArray(participant: Participant): ParticipantCapability[] {
  return participant.capabilities ?? [];
}
