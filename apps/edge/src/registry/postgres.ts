import postgres from "postgres";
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
  ScaleCalibrationRecordSchema,
  SellerReferralAttributionSchema,
  SellerListingSnapshotSchema,
  ShopItemDictionaryEntrySchema,
  ShopItemRecordSchema,
  StoreRevisionSchema,
  TransportVerificationPolicySchema,
  normalizeShopItemName} from "@market-runs/proto";
import type {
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
  SellerReferralAttribution,
  SellerListingSnapshot,
  ShopItemDictionaryEntry,
  ShopItemRecord,
  Store,
  StoreRevision,
  TransportVerificationPolicy} from "@market-runs/proto";
import { newRunnerReferralCode, type CoreRegistry, type MarketRecord, type PresenceRecord } from "./types.js";

type Sql = ReturnType<typeof postgres>;
type QuerySql = Sql | postgres.TransactionSql;
const millis = (value: unknown) => value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
const date = (value: number | undefined | null) => value === undefined || value === null ? null : new Date(value);
const optional = <T>(value: T | null): T | undefined => value === null ? undefined : value;
type Row = Record<string, any>;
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

const capabilityFromRow = (row: Row) => ParticipantCapabilitySchema.parse({
  id: undefined,
  participantId: row.participant_id,
  capability: row.capability,
  admission: row.admission,
  runnerKind: row.runner_kind,
  suspendedAt: row.suspended_at ? millis(row.suspended_at) : null,
  suspendedBy: row.suspended_by,
  suspensionReason: row.suspension_reason,
  createdAt: millis(row.created_at),
  updatedAt: millis(row.updated_at)});
const capabilityHistoryFromRow = (row: Row) => ParticipantCapabilityHistorySchema.parse({
  id: row.id, participantId: row.participant_id, capability: row.capability, action: row.action,
  actorId: row.actor_id, ...(row.reason ? { reason: row.reason } : {}), occurredAt: millis(row.occurred_at)});
const associationFromRow = (row: Row) => RiderAssociationSchema.parse({
  id: row.id, legalName: row.legal_name, contractRef: row.contract_ref, status: row.status,
  contactName: row.contact_name, contactPhone: row.contact_phone, contactEmail: optional(row.contact_email),
  createdAt: millis(row.created_at), updatedAt: millis(row.updated_at)});
const applicationFromRow = (row: Row) => InternalRunnerApplicationSchema.parse({
  id: row.id, participantId: row.participant_id, riderAssociationId: row.rider_association_id,
  marketId: row.market_id, status: row.status, evidenceRefs: row.evidence_refs,
  submittedAt: millis(row.submitted_at), reviewedBy: row.reviewed_by,
  reviewedAt: row.reviewed_at ? millis(row.reviewed_at) : null, reviewNote: row.review_note});
const transportPolicyFromRow = (row: Row) => TransportVerificationPolicySchema.parse({
  marketId: row.market_id, transportMode: row.transport_mode,
  requiresMobilityVerification: row.requires_mobility_verification,
  updatedBy: row.updated_by, updatedAt: millis(row.updated_at)});
const mobilityFromRow = (row: Row) => MobilityVerificationSchema.parse({
  participantId: row.participant_id, transportMode: row.transport_mode, status: row.status,
  evidenceRefs: row.evidence_refs, submittedAt: row.submitted_at ? millis(row.submitted_at) : null,
  reviewedBy: row.reviewed_by, reviewedAt: row.reviewed_at ? millis(row.reviewed_at) : null,
  revalidationDueAt: row.revalidation_due_at ? millis(row.revalidation_due_at) : null,
  updatedAt: millis(row.updated_at)});
const referralCodeFromRow = (row: Row) => RunnerReferralCodeSchema.parse({
  code: row.code, runnerId: row.runner_id, issuedAt: millis(row.issued_at)});
const referralFromRow = (row: Row) => SellerReferralAttributionSchema.parse({
  sellerParticipantId: row.seller_participant_id, referrerRunnerId: row.referrer_runner_id,
  referralCode: row.referral_code, attributedAt: millis(row.attributed_at)});
const poolFromRow = (row: Row) => InternalRunnerPoolSchema.parse({
  id: row.id, marketId: row.market_id, riderAssociationId: row.rider_association_id,
  name: row.name, active: row.active, approvedBy: row.approved_by,
  approvedAt: row.approved_at ? millis(row.approved_at) : null,
  createdAt: millis(row.created_at), updatedAt: millis(row.updated_at)});
const membershipFromRow = (row: Row) => RunnerPoolMembershipSchema.parse({
  poolId: row.pool_id, marketId: row.market_id, runnerId: row.runner_id, active: row.active,
  joinedAt: millis(row.joined_at), endedAt: row.ended_at ? millis(row.ended_at) : null});
const poolAccountFromRow = (row: Row) => PoolSettlementAccountSchema.parse({
  id: row.id, poolId: row.pool_id, bankCode: row.bank_code, accountNumber: row.account_number,
  accountName: row.account_name, resolvedAt: millis(row.resolved_at), createdBy: row.created_by,
  createdAt: millis(row.created_at), revokedAt: row.revoked_at ? millis(row.revoked_at) : null});
const revisionFromRow = (row: Row) => StoreRevisionSchema.parse({
  id: row.id, storeId: row.store_id, name: row.name,
  pickupLocation: {
    address: row.pickup_address,
    location: { latitude: Number(row.pickup_latitude), longitude: Number(row.pickup_longitude) },
    instructions: optional(row.pickup_instructions)},
  status: row.status, submittedAt: millis(row.submitted_at), eligibleAt: millis(row.eligible_at),
  reviewedBy: row.reviewed_by, reviewedAt: row.reviewed_at ? millis(row.reviewed_at) : null,
  reviewNote: row.review_note});
const shopItemFromRow = (row: Row) => ShopItemRecordSchema.parse({
  id: row.id, storeId: row.store_id, dictionaryId: optional(row.dictionary_id), name: row.name, normalizedName: row.normalized_name,
  active: row.active, createdAt: millis(row.created_at), updatedAt: millis(row.updated_at)});
const shopItemDictionaryEntryFromRow = (row: Row) => ShopItemDictionaryEntrySchema.parse({
  id: row.id,
  name: row.name,
  normalizedName: row.normalized_name,
  active: row.active,
  mergedIntoId: row.merged_into_id,
  createdBy: row.created_by,
  createdAt: millis(row.created_at),
  updatedAt: millis(row.updated_at),
  reviewedBy: row.reviewed_by,
  reviewedAt: row.reviewed_at ? millis(row.reviewed_at) : null});
const sellerListingFromRow = (row: Row) => SellerListingSnapshotSchema.parse({
  id: row.id,
  sellerId: row.seller_id,
  storeId: row.store_id,
  marketId: row.market_id,
  name: row.name,
  fulfillment: row.fulfillment,
  bagCategoryId: row.bag_category_id,
  bagCategoryVersion: Number(row.bag_category_version),
  state: row.state,
  activeProductId: row.active_product_id,
  ...(row.content !== null && row.content !== undefined ? { content: row.content } : {}),
  ...(row.media !== null && row.media !== undefined ? { media: row.media } : {}),
  ...(row.product_template !== null && row.product_template !== undefined ? { productTemplate: row.product_template } : {}),
  createdAt: millis(row.created_at),
  updatedAt: millis(row.updated_at)});
const reservedGoodsFromRow = (row: Row) => ReservedGoodsSchema.parse({
  id: row.id, name: row.name, description: row.description,
  evidenceRequirements: row.evidence_requirements, active: row.active,
  createdAt: millis(row.created_at), updatedAt: millis(row.updated_at)});
const reservedMappingFromRow = (row: Row) => ReservedGoodsMappingSchema.parse({
  id: row.id, reservedGoodsId: row.reserved_goods_id, normalizedName: row.normalized_name,
  createdBy: row.created_by, createdAt: millis(row.created_at)});
const clearanceFromRow = (row: Row) => ReservedGoodsClearanceSchema.parse({
  id: row.id, sellerParticipantId: row.seller_participant_id, reservedGoodsId: row.reserved_goods_id,
  status: row.status, evidenceRefs: row.evidence_refs, submittedAt: millis(row.submitted_at),
  reviewedBy: row.reviewed_by, reviewedAt: row.reviewed_at ? millis(row.reviewed_at) : null,
  revalidationDueAt: row.revalidation_due_at ? millis(row.revalidation_due_at) : null,
  updatedAt: millis(row.updated_at)});
const auditFromRow = (row: Row) => GovernanceAuditRecordSchema.parse({
  id: row.id, actorId: row.actor_id, entityType: row.entity_type, entityId: row.entity_id,
  action: row.action, evidenceRefs: row.evidence_refs, metadata: row.metadata,
  occurredAt: millis(row.occurred_at)});
const alertFromRow = (row: Row) => RevalidationAlertSchema.parse({
  id: row.id, subjectType: row.subject_type, subjectId: row.subject_id,
  threshold: row.threshold, recipientId: row.recipient_id, occurredAt: millis(row.occurred_at)});
/** Neon/Hyperdrive adapter. Raw SQL keeps the worker's registry contract small and explicit. */
export class PostgresCoreRegistry implements CoreRegistry {
  constructor(private readonly connectionString: string) {}

  /** Postgres.js I/O belongs to one Worker request; never share a client across requests. */
  private async withSql<T>(operation: (sql: Sql) => Promise<T>): Promise<T> {
    const sql = postgres(this.connectionString, { max: 1, prepare: false });
    try {
      return await operation(sql);
    } finally {
      await sql.end();
    }
  }

  async listMarkets(now = Date.now()) {
    return this.withSql(async (sql) => {
      const rows = await sql`
        SELECT m.id, m.name, m.opens_at::text AS "opensAt", m.closes_at::text AS "closesAt",
          m.center_latitude AS "centerLatitude", m.center_longitude AS "centerLongitude",
          m.geofence_radius_meters AS "radiusMeters",
          COUNT(DISTINCT p.participant_id)::int AS "onlineSellers"
        FROM markets m
        LEFT JOIN seller_presence p ON p.market_id = m.id
          AND p.last_seen_at > ${new Date(now - PRESENCE_TTL_MS)}
          AND p.location_observed_at > ${new Date(now - 60_000)}
        GROUP BY m.id, m.name, m.opens_at, m.closes_at, m.center_latitude, m.center_longitude, m.geofence_radius_meters
        ORDER BY m.name`;
      return rows.map((row) => ({
        id: String(row.id), name: String(row.name), opensAt: String(row.opensAt), closesAt: String(row.closesAt),
        onlineSellers: Number(row.onlineSellers),
        ...(row.centerLatitude !== null && row.centerLongitude !== null ? {
          geofence: { center: { latitude: Number(row.centerLatitude), longitude: Number(row.centerLongitude) }, radiusMeters: Number(row.radiusMeters) }} : {})}));
    });
  }

  async upsertMarket(market: MarketRecord) {
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO markets (id, name, opens_at, closes_at, center_latitude, center_longitude, geofence_radius_meters)
        VALUES (${market.id}, ${market.name}, ${market.opensAt}, ${market.closesAt},
          ${market.geofence?.center.latitude ?? null}, ${market.geofence?.center.longitude ?? null}, ${market.geofence?.radiusMeters ?? 750})
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, opens_at = EXCLUDED.opens_at,
          closes_at = EXCLUDED.closes_at, center_latitude = EXCLUDED.center_latitude,
          center_longitude = EXCLUDED.center_longitude, geofence_radius_meters = EXCLUDED.geofence_radius_meters,
          updated_at = now()`;
    });
  }

  async participant(participantId: string): Promise<Participant | null> {
    return this.withSql(async (sql) => {
      const rows = await sql`
        SELECT profile.*, acceptance.policy_version AS consumer_policy_version,
          acceptance.accepted_at AS consumer_policy_accepted_at
        FROM participant_profiles profile
        LEFT JOIN LATERAL (
          SELECT policy_version, accepted_at FROM consumer_policy_acceptances
          WHERE participant_id = ${participantId}
          ORDER BY accepted_at DESC LIMIT 1
        ) acceptance ON true
        WHERE profile.participant_id = ${participantId} LIMIT 1`;
      const row = rows[0];
      if (!row) return null;
      const capabilityRows = await sql`SELECT * FROM participant_capabilities WHERE participant_id = ${participantId} ORDER BY created_at`;
      const capabilities = capabilityRows.map(capabilityFromRow);
      return {
        id: row.participant_id,
        role: row.role,
        displayName: row.display_name,
        ...(row.email ? { email: row.email } : {}),
        ...(row.verified_legal_name ? { verifiedLegalName: row.verified_legal_name } : {}),
        kycStatus: row.kyc_status,
        idDocumentType: row.id_document_type,
        idDocumentHash: row.id_document_hash,
        ...(row.consent_at ? { consentAt: millis(row.consent_at) } : {}),
        ...(row.consent_version ? { consentVersion: row.consent_version } : {}),
        ...(row.consumer_policy_accepted_at ? { consumerPolicyAcceptedAt: millis(row.consumer_policy_accepted_at) } : {}),
        ...(row.consumer_policy_version ? { consumerPolicyVersion: row.consumer_policy_version } : {}),
        ...(row.facial_capture_ref ? { facialCaptureRef: row.facial_capture_ref } : {}),
        markets: row.markets,
        ...(capabilities.length > 0 ? { capabilities } : {}),
        createdAt: millis(row.created_at)} as Participant;
    });
  }

  async acceptConsumerPolicy(participantId: string, policyVersion: string) {
    return this.withSql(async (sql) => {
      const id = `consumer-policy-acceptance:${participantId}:${policyVersion}`;
      await sql`
        INSERT INTO consumer_policy_acceptances (id, participant_id, policy_version)
        SELECT ${id}, ${participantId}, ${policyVersion}
        WHERE EXISTS (SELECT 1 FROM participant_profiles WHERE participant_id = ${participantId})
        ON CONFLICT (participant_id, policy_version) DO NOTHING`;
      const rows = await sql`
        SELECT participant_id, policy_version, accepted_at FROM consumer_policy_acceptances
        WHERE participant_id = ${participantId} AND policy_version = ${policyVersion} LIMIT 1`;
      const row = rows[0];
      return row ? {
        participantId: String(row.participant_id),
        policyVersion: String(row.policy_version),
        acceptedAt: millis(row.accepted_at)} : null;
    });
  }

  async saveParticipant(participant: Participant) {
    return this.withSql(async (sql) => sql.begin(async (tx) => {
      await tx`
        INSERT INTO participant_profiles (
          participant_id, role, email, display_name, verified_legal_name, kyc_status,
          id_document_type, id_document_hash, facial_capture_ref, consent_at, consent_version, markets
        ) VALUES (
          ${participant.id}, ${participant.role}, ${participant.email ?? null}, ${participant.displayName},
          ${participant.verifiedLegalName ?? null}, ${participant.kycStatus}, ${participant.idDocumentType},
          ${participant.idDocumentHash}, ${participant.facialCaptureRef ?? null}, ${date(participant.consentAt)},
          ${participant.consentVersion ?? null}, ${tx.json(participant.markets)}
        )
        ON CONFLICT (participant_id) DO UPDATE SET
          role = EXCLUDED.role, email = EXCLUDED.email, display_name = EXCLUDED.display_name,
          verified_legal_name = COALESCE(participant_profiles.verified_legal_name, EXCLUDED.verified_legal_name), kyc_status = EXCLUDED.kyc_status,
          id_document_type = EXCLUDED.id_document_type, id_document_hash = EXCLUDED.id_document_hash,
          facial_capture_ref = EXCLUDED.facial_capture_ref, consent_at = EXCLUDED.consent_at,
          consent_version = EXCLUDED.consent_version, markets = EXCLUDED.markets, updated_at = now()`;
      for (const capability of participant.capabilities ?? []) await this.writeParticipantCapability(tx, capability);
    }));
  }

  private async readStore(sql: QuerySql, row: Row): Promise<Store> {
    const itemRows = await sql`SELECT * FROM shop_items WHERE store_id = ${row.id} ORDER BY created_at, id`;
    const revisionRows = await sql`SELECT * FROM store_revisions WHERE store_id = ${row.id} AND status = 'pending' ORDER BY submitted_at DESC LIMIT 1`;
    const items = itemRows.map(shopItemFromRow);
    const pickupLocation = row.pickup_address !== null && row.pickup_latitude !== null && row.pickup_longitude !== null ? {
      address: row.pickup_address,
      location: { latitude: Number(row.pickup_latitude), longitude: Number(row.pickup_longitude) },
      ...(row.pickup_instructions ? { instructions: row.pickup_instructions } : {})} : undefined;
    return {
      id: row.id,
      market: row.market_id,
      name: row.name,
      sellerParticipantId: row.seller_id,
      exchangePoint: row.exchange_point,
      ...(pickupLocation ? { pickupLocation } : {}),
      shopItems: items.filter((item) => item.active).map((item) => item.name),
      shopItemRecords: items,
      ...(revisionRows[0] ? { pendingRevision: revisionFromRow(revisionRows[0]) } : {}),
      joinedAt: millis(row.joined_at)} as Store;
  }

  async store(storeId: string): Promise<Store | null> {
    return this.withSql(async (sql) => {
      const rows = await sql`SELECT * FROM stores WHERE id = ${storeId} LIMIT 1`;
      return rows[0] ? this.readStore(sql, rows[0]) : null;
    });
  }

  async storeForSeller(marketId: string, participantId: string): Promise<Store | null> {
    return this.withSql(async (sql) => {
      const rows = await sql`SELECT * FROM stores WHERE market_id = ${marketId} AND seller_id = ${participantId} ORDER BY joined_at DESC LIMIT 1`;
      return rows[0] ? this.readStore(sql, rows[0]) : null;
    });
  }

  async listStores(marketId?: string): Promise<Store[]> {
    return this.withSql(async (sql) => {
      const rows = await sql`SELECT * FROM stores ${marketId ? sql`WHERE market_id = ${marketId}` : sql``} ORDER BY joined_at, id`;
      const result: Store[] = [];
      for (const row of rows) result.push(await this.readStore(sql, row));
      return result;
    });
  }

  private async writeShopItem(sql: QuerySql, item: ShopItemRecord): Promise<void> {
    const value = ShopItemRecordSchema.parse(item);
    if (value.normalizedName !== normalizeShopItemName(value.name)) throw new Error("Shop Item normalizedName does not match its name");
    const dictionary = await sql`SELECT id FROM shop_item_dictionary WHERE id = ${value.dictionaryId}`;
    if (dictionary.length === 0) throw new Error("Shop Item requires a global dictionary entry");
    await sql`
      INSERT INTO shop_items (id, store_id, dictionary_id, name, normalized_name, active, created_at, updated_at)
      VALUES (${value.id}, ${value.storeId}, ${value.dictionaryId ?? null}, ${value.name}, ${value.normalizedName}, ${value.active}, ${date(value.createdAt)}, ${date(value.updatedAt)})
      ON CONFLICT (id) DO UPDATE SET dictionary_id = EXCLUDED.dictionary_id, name = EXCLUDED.name, normalized_name = EXCLUDED.normalized_name,
        active = EXCLUDED.active, updated_at = EXCLUDED.updated_at`;
    await sql`UPDATE stores SET updated_at = now() WHERE id = ${value.storeId}`;
  }

  async saveStore(store: Store) {
    if (!store.sellerParticipantId) throw new Error("store sellerParticipantId is required");
    return this.withSql(async (sql) => sql.begin(async (tx) => {
      await tx`
        INSERT INTO stores (id, seller_id, market_id, name, exchange_point, pickup_address, pickup_latitude, pickup_longitude, pickup_instructions, joined_at)
        VALUES (${store.id}, ${store.sellerParticipantId}, ${store.market}, ${store.name}, ${store.exchangePoint},
          ${store.pickupLocation?.address ?? null}, ${store.pickupLocation?.location.latitude ?? null},
          ${store.pickupLocation?.location.longitude ?? null}, ${store.pickupLocation?.instructions ?? null},
          ${new Date(store.joinedAt)})
        ON CONFLICT (id) DO UPDATE SET seller_id = EXCLUDED.seller_id,
          market_id = EXCLUDED.market_id, name = EXCLUDED.name, exchange_point = EXCLUDED.exchange_point,
          pickup_address = EXCLUDED.pickup_address, pickup_latitude = EXCLUDED.pickup_latitude,
          pickup_longitude = EXCLUDED.pickup_longitude, pickup_instructions = EXCLUDED.pickup_instructions,
          updated_at = now()`;
      const desired = new Map(store.shopItemRecords.map((item) => [item.id, item]));
      const existingRows = await tx`SELECT * FROM shop_items WHERE store_id = ${store.id}`;
      for (const row of existingRows) {
        if (!desired.has(String(row.id))) await this.writeShopItem(tx, { ...shopItemFromRow(row), active: false });
      }
      for (const item of desired.values()) await this.writeShopItem(tx, item);
    }));
  }

  async saveSellerListing(listing: SellerListingSnapshot) {
    const value = SellerListingSnapshotSchema.parse(listing);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO seller_listings (
          id, seller_id, store_id, market_id, name, fulfillment, bag_category_id, bag_category_version,
          state, content, media, product_template, active_product_id, created_at, updated_at
        ) VALUES (
          ${value.id}, ${value.sellerId}, ${value.storeId}, ${value.marketId}, ${value.name}, ${value.fulfillment},
          ${value.bagCategoryId}, ${value.bagCategoryVersion}, ${value.state}, ${sql.json((value.content ?? {}) as never)},
          ${sql.json((value.media ?? []) as never)}, ${sql.json((value.productTemplate ?? {}) as never)}, ${value.activeProductId ?? null},
          ${date(value.createdAt)}, ${date(value.updatedAt)}
        )
        ON CONFLICT (id) DO UPDATE SET seller_id = EXCLUDED.seller_id, store_id = EXCLUDED.store_id,
          market_id = EXCLUDED.market_id, name = EXCLUDED.name, fulfillment = EXCLUDED.fulfillment,
          bag_category_id = EXCLUDED.bag_category_id, bag_category_version = EXCLUDED.bag_category_version,
          state = EXCLUDED.state, content = EXCLUDED.content, media = EXCLUDED.media,
          product_template = EXCLUDED.product_template,
          active_product_id = COALESCE(seller_listings.active_product_id, EXCLUDED.active_product_id),
          updated_at = EXCLUDED.updated_at`;
    });
  }
  async sellerListing(listingId: string) {
    return this.withSql(async (sql) => {
      const rows = await sql`SELECT * FROM seller_listings WHERE id = ${listingId} LIMIT 1`;
      return rows[0] ? sellerListingFromRow(rows[0]) : null;
    });
  }
  async listSellerListings(filter: { sellerId?: string; storeId?: string; marketId?: string } = {}) {
    return this.withSql(async (sql) => (await sql`
      SELECT * FROM seller_listings WHERE true
      ${filter.sellerId ? sql`AND seller_id = ${filter.sellerId}` : sql``}
      ${filter.storeId ? sql`AND store_id = ${filter.storeId}` : sql``}
      ${filter.marketId ? sql`AND market_id = ${filter.marketId}` : sql``}
      ORDER BY created_at, id`).map(sellerListingFromRow));
  }
  async acquireSellerListing(input: { listingId: string; productId: string; marketId: string; sellerId: string; storeId: string }, now: number) {
    return this.withSql(async (sql) => sql.begin(async (tx) => {
      const rows = await tx`SELECT * FROM seller_listings WHERE id = ${input.listingId} FOR UPDATE`;
      const value = rows[0] ? sellerListingFromRow(rows[0]) : null;
      if (!value || value.marketId !== input.marketId || value.sellerId !== input.sellerId || value.storeId !== input.storeId) return null;
      if (value.activeProductId === input.productId) return value;
      if (value.activeProductId || (value.state !== "active" && value.state !== "restock")) return null;
      const acquired = await tx`
        UPDATE seller_listings SET active_product_id = ${input.productId}, state = 'active', updated_at = ${date(now)}
        WHERE id = ${input.listingId} RETURNING *`;
      return sellerListingFromRow(acquired[0]!);
    }));
  }
  async releaseSellerListing(listingId: string, productId: string, now: number) {
    return this.withSql(async (sql) => {
      await sql`
        UPDATE seller_listings SET active_product_id = NULL, state = 'restock', updated_at = ${date(now)}
        WHERE id = ${listingId} AND active_product_id = ${productId}`;
    });
  }
  async completeSellerListing(listingId: string, productId: string, now: number) {
    return this.withSql(async (sql) => {
      await sql`
        UPDATE seller_listings SET active_product_id = NULL, state = 'inactive', updated_at = ${date(now)}
        WHERE id = ${listingId} AND active_product_id = ${productId}`;
    });
  }
  async reactivateSellerListing(listingId: string, sellerId: string, now: number) {
    return this.withSql(async (sql) => {
      const rows = await sql`
        UPDATE seller_listings SET state = 'restock', updated_at = ${date(now)}
        WHERE id = ${listingId} AND seller_id = ${sellerId} AND state = 'inactive' AND active_product_id IS NULL
        RETURNING *`;
      return rows[0] ? sellerListingFromRow(rows[0]) : null;
    });
  }

  async isInternalRunner(marketId: string, participantId: string) {
    return this.withSql(async (sql) => {
      const rows = await sql`
        SELECT 1 FROM runner_pool_memberships membership
        JOIN runner_pools pool ON pool.id = membership.pool_id
        WHERE pool.market_id = ${marketId} AND membership.runner_id = ${participantId}
          AND pool.active = true AND membership.active = true
        LIMIT 1`;
      return rows.length > 0;
    });
  }

  async joinInternalRunner(marketId: string, participantId: string) {
    return this.withSql(async (sql) => {
      const poolId = `pool:${marketId}`;
      await sql`
        INSERT INTO runner_pools (id, market_id, name) VALUES (${poolId}, ${marketId}, ${`${marketId} Internal Runners`})
        ON CONFLICT (id) DO NOTHING`;
      await sql`
        INSERT INTO runner_pool_memberships (pool_id, runner_id) VALUES (${poolId}, ${participantId})
        ON CONFLICT (pool_id, runner_id) DO UPDATE SET active = true, updated_at = now()`;
    });
  }

  private async writeParticipantCapability(sql: QuerySql, capability: ParticipantCapability): Promise<void> {
    const value = ParticipantCapabilitySchema.parse(capability);
    await sql`
      INSERT INTO participant_capabilities (id, participant_id, capability, admission, runner_kind, suspended_at, suspended_by, suspension_reason, created_at, updated_at)
      VALUES (${`capability:${value.participantId}:${value.capability}`}, ${value.participantId}, ${value.capability}, ${value.admission}, ${value.runnerKind ?? null},
        ${date(value.suspendedAt)}, ${value.suspendedBy ?? null}, ${value.suspensionReason ?? null}, ${date(value.createdAt)}, ${date(value.updatedAt)})
      ON CONFLICT (participant_id, capability) DO UPDATE SET admission = EXCLUDED.admission, runner_kind = EXCLUDED.runner_kind,
        suspended_at = EXCLUDED.suspended_at, suspended_by = EXCLUDED.suspended_by, suspension_reason = EXCLUDED.suspension_reason,
        updated_at = EXCLUDED.updated_at`;
  }

  async saveParticipantCapability(capability: ParticipantCapability) {
    return this.withSql(async (sql) => this.writeParticipantCapability(sql, capability));
  }

  async participantCapabilities(participantId: string) {
    return this.withSql(async (sql) => (await sql`SELECT * FROM participant_capabilities WHERE participant_id = ${participantId} ORDER BY created_at`).map(capabilityFromRow));
  }

  async appendParticipantCapabilityHistory(history: ParticipantCapabilityHistory) {
    const value = ParticipantCapabilityHistorySchema.parse(history);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO participant_capability_history (id, participant_id, capability, action, actor_id, reason, occurred_at)
        VALUES (${value.id}, ${value.participantId}, ${value.capability}, ${value.action}, ${value.actorId}, ${value.reason ?? null}, ${date(value.occurredAt)})
        ON CONFLICT (id) DO NOTHING`;
      const rows = await sql`SELECT * FROM participant_capability_history WHERE id = ${value.id}`;
      if (!sameJson(capabilityHistoryFromRow(rows[0]!), value)) throw new Error("capability history is append-only");
    });
  }

  async participantCapabilityHistory(participantId: string) {
    return this.withSql(async (sql) => (await sql`SELECT * FROM participant_capability_history WHERE participant_id = ${participantId} ORDER BY occurred_at`).map(capabilityHistoryFromRow));
  }

  async saveRiderAssociation(association: RiderAssociation) {
    const value = RiderAssociationSchema.parse(association);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO rider_associations (id, legal_name, contract_ref, status, contact_name, contact_phone, contact_email, created_at, updated_at)
        VALUES (${value.id}, ${value.legalName}, ${value.contractRef}, ${value.status}, ${value.contactName}, ${value.contactPhone}, ${value.contactEmail ?? null}, ${date(value.createdAt)}, ${date(value.updatedAt)})
        ON CONFLICT (id) DO UPDATE SET legal_name = EXCLUDED.legal_name, contract_ref = EXCLUDED.contract_ref, status = EXCLUDED.status,
          contact_name = EXCLUDED.contact_name, contact_phone = EXCLUDED.contact_phone, contact_email = EXCLUDED.contact_email, updated_at = EXCLUDED.updated_at`;
    });
  }
  async riderAssociation(id: string) { return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM rider_associations WHERE id = ${id}`; return rows[0] ? associationFromRow(rows[0]) : null; }); }
  async listRiderAssociations() { return this.withSql(async (sql) => (await sql`SELECT * FROM rider_associations ORDER BY created_at`).map(associationFromRow)); }

  async saveInternalRunnerApplication(application: InternalRunnerApplication) {
    const value = InternalRunnerApplicationSchema.parse(application);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO internal_runner_applications (id, participant_id, rider_association_id, market_id, status, evidence_refs, submitted_at, reviewed_by, reviewed_at, review_note)
        VALUES (${value.id}, ${value.participantId}, ${value.riderAssociationId}, ${value.marketId}, ${value.status}, ${value.evidenceRefs},
          ${date(value.submittedAt)}, ${value.reviewedBy ?? null}, ${date(value.reviewedAt)}, ${value.reviewNote ?? null})
        ON CONFLICT (id) DO UPDATE SET rider_association_id = EXCLUDED.rider_association_id, status = EXCLUDED.status,
          evidence_refs = EXCLUDED.evidence_refs, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = EXCLUDED.reviewed_at, review_note = EXCLUDED.review_note`;
    });
  }
  async internalRunnerApplication(id: string) { return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM internal_runner_applications WHERE id = ${id}`; return rows[0] ? applicationFromRow(rows[0]) : null; }); }
  async listInternalRunnerApplications(marketId?: string) {
    return this.withSql(async (sql) => (await sql`SELECT * FROM internal_runner_applications ${marketId ? sql`WHERE market_id = ${marketId}` : sql``} ORDER BY submitted_at`).map(applicationFromRow));
  }

  async saveTransportVerificationPolicy(policy: TransportVerificationPolicy) {
    const value = TransportVerificationPolicySchema.parse(policy);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO transport_verification_policies (market_id, transport_mode, requires_mobility_verification, updated_by, updated_at)
        VALUES (${value.marketId}, ${value.transportMode}, ${value.requiresMobilityVerification}, ${value.updatedBy}, ${date(value.updatedAt)})
        ON CONFLICT (market_id, transport_mode) DO UPDATE SET requires_mobility_verification = EXCLUDED.requires_mobility_verification,
          updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`;
    });
  }
  async transportVerificationPolicies(marketId: string) { return this.withSql(async (sql) => (await sql`SELECT * FROM transport_verification_policies WHERE market_id = ${marketId} ORDER BY transport_mode`).map(transportPolicyFromRow)); }

  async saveMobilityVerification(verification: MobilityVerification) {
    const value = MobilityVerificationSchema.parse(verification);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO mobility_verifications (participant_id, transport_mode, status, evidence_refs, submitted_at, reviewed_by, reviewed_at, revalidation_due_at, updated_at)
        VALUES (${value.participantId}, ${value.transportMode}, ${value.status}, ${value.evidenceRefs}, ${date(value.submittedAt)},
          ${value.reviewedBy ?? null}, ${date(value.reviewedAt)}, ${date(value.revalidationDueAt)}, ${date(value.updatedAt)})
        ON CONFLICT (participant_id) DO UPDATE SET transport_mode = EXCLUDED.transport_mode, status = EXCLUDED.status,
          evidence_refs = EXCLUDED.evidence_refs, submitted_at = EXCLUDED.submitted_at, reviewed_by = EXCLUDED.reviewed_by,
          reviewed_at = EXCLUDED.reviewed_at, revalidation_due_at = EXCLUDED.revalidation_due_at, updated_at = EXCLUDED.updated_at`;
    });
  }
  async mobilityVerification(participantId: string) { return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM mobility_verifications WHERE participant_id = ${participantId}`; return rows[0] ? mobilityFromRow(rows[0]) : null; }); }

  async issueRunnerReferralCode(runnerId: string, issuedAt: number) {
    return this.withSql(async (sql) => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const value = RunnerReferralCodeSchema.parse({ code: newRunnerReferralCode(), runnerId, issuedAt });
        const inserted = await sql`
          INSERT INTO runner_referral_codes (code, runner_id, issued_at)
          VALUES (${value.code}, ${value.runnerId}, ${date(value.issuedAt)})
          ON CONFLICT DO NOTHING RETURNING *`;
        if (inserted[0]) return referralCodeFromRow(inserted[0]);
        const existing = await sql`SELECT * FROM runner_referral_codes WHERE runner_id = ${runnerId}`;
        if (existing[0]) return referralCodeFromRow(existing[0]);
      }
      throw new Error("could not issue a unique Runner Referral Code");
    });
  }
  async runnerReferralCode(code: string) { return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM runner_referral_codes WHERE code = ${code}`; return rows[0] ? referralCodeFromRow(rows[0]) : null; }); }
  async runnerReferralCodeForRunner(runnerId: string) { return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM runner_referral_codes WHERE runner_id = ${runnerId}`; return rows[0] ? referralCodeFromRow(rows[0]) : null; }); }

  async attributeSellerReferral(referral: SellerReferralAttribution) {
    const value = SellerReferralAttributionSchema.parse(referral);
    return this.withSql(async (sql) => sql.begin(async (tx) => {
      await tx`
        INSERT INTO seller_referral_attributions (seller_participant_id, referrer_runner_id, referral_code, attributed_at)
        SELECT ${value.sellerParticipantId}, ${value.referrerRunnerId}, ${value.referralCode}, ${date(value.attributedAt)}
        WHERE EXISTS (
          SELECT 1 FROM runner_referral_codes WHERE code = ${value.referralCode} AND runner_id = ${value.referrerRunnerId}
        )
        ON CONFLICT (seller_participant_id) DO NOTHING`;
      const rows = await tx`SELECT * FROM seller_referral_attributions WHERE seller_participant_id = ${value.sellerParticipantId}`;
      if (!rows[0]) throw new Error("Runner Referral Code does not belong to the referring Runner");
      const stored = referralFromRow(rows[0]);
      if (!sameJson(stored, value)) throw new Error("Seller referral attribution is write-once");
      return stored;
    }));
  }
  async sellerReferral(sellerParticipantId: string) { return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM seller_referral_attributions WHERE seller_participant_id = ${sellerParticipantId}`; return rows[0] ? referralFromRow(rows[0]!) : null; }); }

  async saveInternalRunnerPool(pool: InternalRunnerPool) {
    const value = InternalRunnerPoolSchema.parse(pool);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO runner_pools (id, market_id, rider_association_id, name, active, approved_by, approved_at, created_at, updated_at)
        VALUES (${value.id}, ${value.marketId}, ${value.riderAssociationId ?? null}, ${value.name}, ${value.active},
          ${value.approvedBy ?? null}, ${date(value.approvedAt)}, ${date(value.createdAt)}, ${date(value.updatedAt)})
        ON CONFLICT (id) DO UPDATE SET rider_association_id = EXCLUDED.rider_association_id, name = EXCLUDED.name,
          active = EXCLUDED.active, approved_by = EXCLUDED.approved_by, approved_at = EXCLUDED.approved_at, updated_at = EXCLUDED.updated_at`;
    });
  }
  async internalRunnerPool(id: string) { return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM runner_pools WHERE id = ${id}`; return rows[0] ? poolFromRow(rows[0]) : null; }); }
  async listInternalRunnerPools(marketId?: string) { return this.withSql(async (sql) => (await sql`SELECT * FROM runner_pools ${marketId ? sql`WHERE market_id = ${marketId}` : sql``} ORDER BY created_at, id`).map(poolFromRow)); }

  async saveRunnerPoolMembership(membership: RunnerPoolMembership) {
    const value = RunnerPoolMembershipSchema.parse(membership);
    return this.withSql(async (sql) => {
      try {
        await sql.begin(async (tx) => {
          const pools = await tx`SELECT market_id FROM runner_pools WHERE id = ${value.poolId} FOR SHARE`;
          if (!pools[0] || pools[0].market_id !== value.marketId) throw new Error("membership Market must match its pool");
          if (value.active) {
            const conflicts = await tx`
              SELECT pool_id FROM runner_pool_memberships
              WHERE runner_id = ${value.runnerId} AND market_id = ${value.marketId} AND active = true AND pool_id <> ${value.poolId}
              ORDER BY pool_id LIMIT 1 FOR UPDATE`;
            if (conflicts[0]) throw new Error("Runner already has an active pool in this Market");
          }
          await tx`
            INSERT INTO runner_pool_memberships (pool_id, runner_id, market_id, active, joined_at, ended_at, created_at, updated_at)
            VALUES (${value.poolId}, ${value.runnerId}, ${value.marketId}, ${value.active}, ${date(value.joinedAt)}, ${date(value.endedAt)}, ${date(value.joinedAt)}, ${date(value.joinedAt)})
            ON CONFLICT (pool_id, runner_id) DO UPDATE SET market_id = EXCLUDED.market_id, active = EXCLUDED.active,
              joined_at = EXCLUDED.joined_at, ended_at = EXCLUDED.ended_at, updated_at = now()`;
        });
      } catch (error) {
        if ((error as { constraint_name?: string }).constraint_name === "runner_pool_membership_one_active_market_unique") {
          throw new Error("Runner already has an active pool in this Market");
        }
        throw error;
      }
    });
  }
  async runnerPoolMembership(poolId: string, runnerId: string) { return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM runner_pool_memberships WHERE pool_id = ${poolId} AND runner_id = ${runnerId}`; return rows[0] ? membershipFromRow(rows[0]) : null; }); }
  async activeRunnerPool(marketId: string, runnerId: string) {
    return this.withSql(async (sql) => {
      const rows = await sql`
        SELECT pool.* FROM runner_pools pool JOIN runner_pool_memberships membership ON membership.pool_id = pool.id
        WHERE membership.runner_id = ${runnerId} AND membership.active = true AND pool.active = true
          AND COALESCE(membership.market_id, pool.market_id) = ${marketId} AND pool.market_id = ${marketId}
        ORDER BY membership.joined_at, membership.pool_id LIMIT 1`;
      return rows[0] ? poolFromRow(rows[0]) : null;
    });
  }

  async savePoolSettlementAccount(account: PoolSettlementAccount) {
    const value = PoolSettlementAccountSchema.parse(account);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO pool_settlement_accounts (id, pool_id, bank_code, account_number, account_name, resolved_at, created_by, created_at, revoked_at)
        VALUES (${value.id}, ${value.poolId}, ${value.bankCode}, ${value.accountNumber}, ${value.accountName},
          ${date(value.resolvedAt)}, ${value.createdBy}, ${date(value.createdAt)}, ${date(value.revokedAt)})
        ON CONFLICT (id) DO UPDATE SET bank_code = EXCLUDED.bank_code, account_number = EXCLUDED.account_number,
          account_name = EXCLUDED.account_name, resolved_at = EXCLUDED.resolved_at, revoked_at = EXCLUDED.revoked_at`;
    });
  }
  async currentPoolSettlementAccount(poolId: string) { return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM pool_settlement_accounts WHERE pool_id = ${poolId} AND revoked_at IS NULL LIMIT 1`; return rows[0] ? poolAccountFromRow(rows[0]) : null; }); }

  async saveStoreRevision(revision: StoreRevision) {
    const value = StoreRevisionSchema.parse(revision);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO store_revisions (id, store_id, name, pickup_address, pickup_latitude, pickup_longitude, pickup_instructions, status, submitted_at, eligible_at, reviewed_by, reviewed_at, review_note)
        VALUES (${value.id}, ${value.storeId}, ${value.name}, ${value.pickupLocation.address}, ${value.pickupLocation.location.latitude},
          ${value.pickupLocation.location.longitude}, ${value.pickupLocation.instructions ?? null}, ${value.status}, ${date(value.submittedAt)},
          ${date(value.eligibleAt)}, ${value.reviewedBy ?? null}, ${date(value.reviewedAt)}, ${value.reviewNote ?? null})
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, pickup_address = EXCLUDED.pickup_address,
          pickup_latitude = EXCLUDED.pickup_latitude, pickup_longitude = EXCLUDED.pickup_longitude,
          pickup_instructions = EXCLUDED.pickup_instructions, status = EXCLUDED.status, submitted_at = EXCLUDED.submitted_at,
          eligible_at = EXCLUDED.eligible_at, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = EXCLUDED.reviewed_at, review_note = EXCLUDED.review_note`;
    });
  }
  async storeRevision(id: string) { return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM store_revisions WHERE id = ${id}`; return rows[0] ? revisionFromRow(rows[0]) : null; }); }
  async listStoreRevisions(storeId?: string) { return this.withSql(async (sql) => (await sql`SELECT * FROM store_revisions ${storeId ? sql`WHERE store_id = ${storeId}` : sql``} ORDER BY submitted_at`).map(revisionFromRow)); }

  async saveShopItem(item: ShopItemRecord) { return this.withSql(async (sql) => this.writeShopItem(sql, item)); }
  async shopItem(id: string) { return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM shop_items WHERE id = ${id}`; return rows[0] ? shopItemFromRow(rows[0]) : null; }); }
  async listShopItems(storeId: string, includeInactive = false) {
    return this.withSql(async (sql) => (await sql`SELECT * FROM shop_items WHERE store_id = ${storeId} ${includeInactive ? sql`` : sql`AND active = true`} ORDER BY created_at, id`).map(shopItemFromRow));
  }
  async listMarketShopItems(marketId?: string) {
    return this.withSql(async (sql) => (await sql`
      SELECT item.* FROM shop_items item JOIN stores store ON store.id = item.store_id
      ${marketId ? sql`WHERE store.market_id = ${marketId}` : sql``}
      ORDER BY item.created_at, item.id
    `).map(shopItemFromRow));
  }
  async saveShopItemDictionaryEntry(entry: ShopItemDictionaryEntry) {
    const value = ShopItemDictionaryEntrySchema.parse(entry);
    if (value.normalizedName !== normalizeShopItemName(value.name)) throw new Error("Dictionary normalizedName does not match its name");
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO shop_item_dictionary (
          id, name, normalized_name, active, merged_into_id, created_by, created_at, updated_at, reviewed_by, reviewed_at
        ) VALUES (
          ${value.id}, ${value.name}, ${value.normalizedName}, ${value.active}, ${value.mergedIntoId ?? null},
          ${value.createdBy}, ${date(value.createdAt)}, ${date(value.updatedAt)}, ${value.reviewedBy ?? null}, ${date(value.reviewedAt)}
        )
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, normalized_name = EXCLUDED.normalized_name, active = EXCLUDED.active,
          merged_into_id = EXCLUDED.merged_into_id, updated_at = EXCLUDED.updated_at,
          reviewed_by = EXCLUDED.reviewed_by, reviewed_at = EXCLUDED.reviewed_at`;
    });
  }
  async shopItemDictionaryEntry(id: string) {
    return this.withSql(async (sql) => {
      const rows = await sql`SELECT * FROM shop_item_dictionary WHERE id = ${id}`;
      return rows[0] ? shopItemDictionaryEntryFromRow(rows[0]) : null;
    });
  }
  async shopItemDictionaryEntryByName(normalizedName: string) {
    return this.withSql(async (sql) => {
      const rows = await sql`SELECT * FROM shop_item_dictionary WHERE normalized_name = ${normalizedName}`;
      return rows[0] ? shopItemDictionaryEntryFromRow(rows[0]) : null;
    });
  }
  async listShopItemDictionary() {
    return this.withSql(async (sql) => (await sql`SELECT * FROM shop_item_dictionary ORDER BY created_at, id`).map(shopItemDictionaryEntryFromRow));
  }

  async saveReservedGoods(goods: ReservedGoods) {
    const value = ReservedGoodsSchema.parse(goods);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO reserved_goods (id, name, description, evidence_requirements, active, created_at, updated_at)
        VALUES (${value.id}, ${value.name}, ${value.description}, ${sql.json(value.evidenceRequirements)}, ${value.active}, ${date(value.createdAt)}, ${date(value.updatedAt)})
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description,
          evidence_requirements = EXCLUDED.evidence_requirements, active = EXCLUDED.active, updated_at = EXCLUDED.updated_at`;
    });
  }
  async reservedGoods(id: string) { return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM reserved_goods WHERE id = ${id}`; return rows[0] ? reservedGoodsFromRow(rows[0]) : null; }); }
  async listReservedGoods() { return this.withSql(async (sql) => (await sql`SELECT * FROM reserved_goods ORDER BY created_at`).map(reservedGoodsFromRow)); }

  async saveReservedGoodsMapping(mapping: ReservedGoodsMapping) {
    const value = ReservedGoodsMappingSchema.parse(mapping);
    if (value.normalizedName !== normalizeShopItemName(value.normalizedName)) throw new Error("Reserved Goods mapping name must be normalized");
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO reserved_goods_mappings (id, reserved_goods_id, normalized_name, created_by, created_at)
        VALUES (${value.id}, ${value.reservedGoodsId}, ${value.normalizedName}, ${value.createdBy}, ${date(value.createdAt)})
        ON CONFLICT (id) DO UPDATE SET reserved_goods_id = EXCLUDED.reserved_goods_id, normalized_name = EXCLUDED.normalized_name`;
    });
  }
  async listReservedGoodsMappings(normalizedName?: string) { return this.withSql(async (sql) => (await sql`SELECT * FROM reserved_goods_mappings ${normalizedName ? sql`WHERE normalized_name = ${normalizedName}` : sql``} ORDER BY created_at`).map(reservedMappingFromRow)); }

  async saveReservedGoodsClearance(clearance: ReservedGoodsClearance) {
    const value = ReservedGoodsClearanceSchema.parse(clearance);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO reserved_goods_clearances (id, seller_participant_id, reserved_goods_id, status, evidence_refs, submitted_at, reviewed_by, reviewed_at, revalidation_due_at, updated_at)
        VALUES (${value.id}, ${value.sellerParticipantId}, ${value.reservedGoodsId}, ${value.status}, ${value.evidenceRefs},
          ${date(value.submittedAt)}, ${value.reviewedBy ?? null}, ${date(value.reviewedAt)}, ${date(value.revalidationDueAt)}, ${date(value.updatedAt)})
        ON CONFLICT (seller_participant_id, reserved_goods_id) DO UPDATE SET status = EXCLUDED.status,
          evidence_refs = EXCLUDED.evidence_refs, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = EXCLUDED.reviewed_at,
          revalidation_due_at = EXCLUDED.revalidation_due_at, updated_at = EXCLUDED.updated_at`;
    });
  }
  async reservedGoodsClearance(sellerParticipantId: string, reservedGoodsId: string) {
    return this.withSql(async (sql) => { const rows = await sql`SELECT * FROM reserved_goods_clearances WHERE seller_participant_id = ${sellerParticipantId} AND reserved_goods_id = ${reservedGoodsId}`; return rows[0] ? clearanceFromRow(rows[0]) : null; });
  }
  async listReservedGoodsClearances(sellerParticipantId?: string) { return this.withSql(async (sql) => (await sql`SELECT * FROM reserved_goods_clearances ${sellerParticipantId ? sql`WHERE seller_participant_id = ${sellerParticipantId}` : sql``} ORDER BY submitted_at`).map(clearanceFromRow)); }

  async appendGovernanceAudit(record: GovernanceAuditRecord) {
    const value = GovernanceAuditRecordSchema.parse(record);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO governance_audit (id, actor_id, entity_type, entity_id, action, evidence_refs, metadata, occurred_at)
        VALUES (${value.id}, ${value.actorId}, ${value.entityType}, ${value.entityId}, ${value.action}, ${value.evidenceRefs}, ${sql.json(value.metadata as never)}, ${date(value.occurredAt)})
        ON CONFLICT (id) DO NOTHING`;
      const rows = await sql`SELECT * FROM governance_audit WHERE id = ${value.id}`;
      if (!sameJson(auditFromRow(rows[0]!), value)) throw new Error("governance audit is append-only");
    });
  }
  async listGovernanceAudit(entityType: string, entityId: string) { return this.withSql(async (sql) => (await sql`SELECT * FROM governance_audit WHERE entity_type = ${entityType} AND entity_id = ${entityId} ORDER BY occurred_at`).map(auditFromRow)); }

  async saveRevalidationAlert(alert: RevalidationAlert) {
    const value = RevalidationAlertSchema.parse(alert);
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO revalidation_alerts (id, subject_type, subject_id, threshold, recipient_id, occurred_at)
        VALUES (${value.id}, ${value.subjectType}, ${value.subjectId}, ${value.threshold}, ${value.recipientId}, ${date(value.occurredAt)})
        ON CONFLICT (subject_type, subject_id, threshold, recipient_id) DO NOTHING`;
    });
  }
  async listRevalidationAlerts(subjectId: string) { return this.withSql(async (sql) => (await sql`SELECT * FROM revalidation_alerts WHERE subject_id = ${subjectId} ORDER BY occurred_at`).map(alertFromRow)); }

  async heartbeat(presence: PresenceRecord) {
    return this.withSql(async (sql) => {
      await sql`
        INSERT INTO seller_presence (market_id, participant_id, store_id, last_seen_at, latitude, longitude, accuracy_meters, location_observed_at)
        VALUES (${presence.marketId}, ${presence.participantId}, ${presence.storeId}, ${new Date(presence.lastSeenAt)},
          ${presence.location.latitude}, ${presence.location.longitude}, ${presence.location.accuracyMeters}, ${new Date(presence.location.observedAt)})
        ON CONFLICT (market_id, participant_id) DO UPDATE SET store_id = EXCLUDED.store_id, last_seen_at = EXCLUDED.last_seen_at,
          latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude, accuracy_meters = EXCLUDED.accuracy_meters,
          location_observed_at = EXCLUDED.location_observed_at`;
    });
  }

  async removePresence(marketId: string, participantId: string, storeId: string) {
    return this.withSql(async (sql) => {
      await sql`DELETE FROM seller_presence WHERE market_id = ${marketId} AND participant_id = ${participantId} AND store_id = ${storeId}`;
    });
  }
}
