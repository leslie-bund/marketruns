import {
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export interface FulfillmentRouteGeometrySnapshot {
  type: "LineString";
  coordinates: Array<[number, number]>;
}

export interface FulfillmentPackagingSnapshot {
  bagCategoryId: string;
  bagCategoryVersion: number;
  bagCount: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  maxWeightKg: number;
  referenceWeightKg: number;
  svgRef: string;
}

export const RUNNER_LEGS = ["first-mile", "second-mile", "last-mile"] as const;
export const RUNNER_CHANNELS = ["internal", "gig"] as const;
export const FULFILLMENT_TRIP_STATUSES = ["proposed", "dispatching", "assigned", "in-progress", "completed", "cancelled"] as const;

export const bagCategories = pgTable("bag_categories", {
  id: text("id").notNull(),
  version: integer("version").notNull(),
  name: text("name").notNull(),
  lengthCm: doublePrecision("length_cm").notNull(),
  widthCm: doublePrecision("width_cm").notNull(),
  heightCm: doublePrecision("height_cm").notNull(),
  maxWeightKg: doublePrecision("max_weight_kg").notNull(),
  referenceWeightKg: doublePrecision("reference_weight_kg").notNull(),
  svgRef: text("svg_ref").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.id, table.version] }),
  uniqueIndex("bag_categories_one_active_version_unique").on(table.id).where(sql`${table.active} = true`),
  check("bag_categories_version_positive", sql`${table.version} > 0`),
  check("bag_categories_dimensions_positive", sql`${table.lengthCm} > 0 AND ${table.widthCm} > 0 AND ${table.heightCm} > 0`),
  check("bag_categories_weights_valid", sql`${table.maxWeightKg} > 0 AND ${table.referenceWeightKg} > 0 AND ${table.referenceWeightKg} <= ${table.maxWeightKg}`),
]);

/** Persistent reusable templates; marketplace Product instances retain their own packaging snapshot. */
export const sellerListings = pgTable("seller_listings", {
  id: text("id").primaryKey(),
  sellerId: text("seller_id").notNull(),
  storeId: text("store_id").notNull(),
  marketId: text("market_id").notNull(),
  name: text("name").notNull(),
  content: jsonb("content").notNull().default(sql`'{}'::jsonb`),
  media: jsonb("media").notNull().default(sql`'[]'::jsonb`),
  productTemplate: jsonb("product_template").notNull().default(sql`'{}'::jsonb`),
  fulfillment: text("fulfillment").notNull(),
  bagCategoryId: text("bag_category_id").notNull(),
  bagCategoryVersion: integer("bag_category_version").notNull(),
  activeProductId: text("active_product_id"),
  activeNegotiationId: text("active_negotiation_id"),
  state: text("state").notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("seller_listings_store_state_idx").on(table.storeId, table.state),
  index("seller_listings_seller_market_idx").on(table.sellerId, table.marketId),
  uniqueIndex("seller_listings_active_product_unique").on(table.activeProductId).where(sql`${table.activeProductId} IS NOT NULL`),
  uniqueIndex("seller_listings_active_negotiation_unique").on(table.activeNegotiationId).where(sql`${table.activeNegotiationId} IS NOT NULL`),
  check("seller_listings_fulfillment_valid", sql`${table.fulfillment} IN ('runner-pickup', 'seller-self-submit')`),
  check("seller_listings_state_valid", sql`${table.state} IN ('active', 'inactive', 'restock')`),
  check("seller_listings_bag_version_positive", sql`${table.bagCategoryVersion} > 0`),
  check("seller_listings_active_product_state_valid", sql`${table.activeProductId} IS NULL OR ${table.state} = 'active'`),
  check("seller_listings_active_negotiation_product_valid", sql`${table.activeNegotiationId} IS NULL OR ${table.activeProductId} IS NOT NULL`),
]);

export const logisticsNetworkPoints = pgTable("logistics_network_points", {
  id: text("id").primaryKey(),
  marketId: text("market_id").notNull(),
  organizationId: text("organization_id"),
  kind: text("kind").notNull(),
  name: text("name").notNull(),
  latitude: doublePrecision("latitude").notNull(),
  longitude: doublePrecision("longitude").notNull(),
  collectionInstructions: text("collection_instructions"),
  collectionHours: jsonb("collection_hours").notNull().default(sql`'{}'::jsonb`),
  operationalState: text("operational_state").notNull().default("active"),
  bagCapacity: integer("bag_capacity").notNull(),
  usableVolumeCm3: doublePrecision("usable_volume_cm3").notNull(),
  dailyRentKobo: bigint("daily_rent_kobo", { mode: "number" }).notNull().default(0),
  minimumStorageKobo: bigint("minimum_storage_kobo", { mode: "number" }).notNull().default(0),
  storageMarginSnapshot: jsonb("storage_margin_snapshot").notNull().default(sql`'{}'::jsonb`),
  verification: text("verification").notNull().default("pending"),
  verifiedBy: text("verified_by"),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  verificationDueAt: timestamp("verification_due_at", { withTimezone: true }),
  automationPausedAt: timestamp("automation_paused_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("logistics_network_points_market_kind_state_idx").on(table.marketId, table.kind, table.operationalState),
  index("logistics_network_points_organization_idx").on(table.organizationId, table.verification),
  check("logistics_network_points_kind_valid", sql`${table.kind} IN ('sortation', 'consolidation')`),
  check("logistics_network_points_state_valid", sql`${table.operationalState} IN ('active', 'paused', 'closed')`),
  check("logistics_network_points_verification_valid", sql`${table.verification} IN ('pending', 'verified', 'suspended')`),
  check("logistics_network_points_capacity_positive", sql`${table.bagCapacity} > 0 AND ${table.usableVolumeCm3} > 0`),
  check("logistics_network_points_storage_amounts_nonnegative", sql`${table.dailyRentKobo} >= 0 AND ${table.minimumStorageKobo} >= 0`),
  check("logistics_network_points_coordinates_valid", sql`${table.latitude} BETWEEN -90 AND 90 AND ${table.longitude} BETWEEN -180 AND 180`),
  check("logistics_network_points_verification_evidence", sql`(${table.verification} = 'verified') = (${table.verifiedBy} IS NOT NULL AND ${table.verifiedAt} IS NOT NULL AND ${table.verificationDueAt} IS NOT NULL)`),
  check("logistics_network_points_verification_due_valid", sql`${table.verificationDueAt} IS NULL OR ${table.verifiedAt} IS NULL OR ${table.verificationDueAt} > ${table.verifiedAt}`),
]);

export const logisticsRoutes = pgTable("logistics_routes", {
  id: text("id").notNull(),
  version: integer("version").notNull(),
  leg: text("leg").notNull(),
  originPointId: text("origin_point_id").notNull().references(() => logisticsNetworkPoints.id),
  destinationPointId: text("destination_point_id").references(() => logisticsNetworkPoints.id),
  geometry: jsonb("geometry").$type<FulfillmentRouteGeometrySnapshot>().notNull(),
  distanceMeters: doublePrecision("distance_meters").notNull(),
  durationMs: bigint("duration_ms", { mode: "number" }).notNull(),
  stops: jsonb("stops").$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.id, table.version] }),
  uniqueIndex("logistics_routes_one_active_version_unique").on(table.id, table.leg).where(sql`${table.active} = true`),
  index("logistics_routes_points_idx").on(table.originPointId, table.destinationPointId, table.leg),
  check("logistics_routes_version_positive", sql`${table.version} > 0`),
  check("logistics_routes_leg_valid", sql`${table.leg} IN ('first-mile', 'second-mile', 'last-mile')`),
  check("logistics_routes_measurements_nonnegative", sql`${table.distanceMeters} >= 0 AND ${table.durationMs} >= 0`),
]);

export const deliveryGroups = pgTable("delivery_groups", {
  id: text("id").primaryKey(),
  buyerId: text("buyer_id").notNull(),
  consolidationPointId: text("consolidation_point_id").notNull().references(() => logisticsNetworkPoints.id),
  mode: text("mode").notNull(),
  destination: jsonb("destination").notNull(),
  chargeSnapshot: jsonb("charge_snapshot"),
  buyerStatus: text("buyer_status").notNull().default("confirmed"),
  actionState: text("action_state").notNull().default("none"),
  collectionAvailableFrom: timestamp("collection_available_from", { withTimezone: true }),
  prepaidStorageEndsAt: timestamp("prepaid_storage_ends_at", { withTimezone: true }),
  outstandingDemurrageKobo: bigint("outstanding_demurrage_kobo", { mode: "number" }).notNull().default(0),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("delivery_groups_buyer_created_idx").on(table.buyerId, table.createdAt),
  index("delivery_groups_buyer_status_action_idx").on(table.buyerId, table.buyerStatus, table.actionState),
  index("delivery_groups_consolidation_lock_idx").on(table.consolidationPointId, table.lockedAt),
  check("delivery_groups_mode_valid", sql`${table.mode} IN ('collection', 'home')`),
  check("delivery_groups_buyer_status_valid", sql`${table.buyerStatus} IN ('confirmed', 'being-prepared', 'ready-for-collection', 'out-for-delivery', 'delayed', 'completed')`),
  check("delivery_groups_action_state_valid", sql`${table.actionState} IN ('none', 'awaiting-payment', 'awaiting-collection', 'awaiting-demurrage-payment')`),
  check("delivery_groups_demurrage_nonnegative", sql`${table.outstandingDemurrageKobo} >= 0`),
  check("delivery_groups_demurrage_action_valid", sql`${table.actionState} <> 'awaiting-demurrage-payment' OR ${table.outstandingDemurrageKobo} > 0`),
  check("delivery_groups_prepaid_storage_valid", sql`${table.prepaidStorageEndsAt} IS NULL OR ${table.collectionAvailableFrom} IS NULL OR ${table.prepaidStorageEndsAt} >= ${table.collectionAvailableFrom}`),
]);

/** One Cart belongs to at most one Delivery Group; market_id remains per Cart for cross-market groups. */
export const fulfillmentCarts = pgTable("fulfillment_carts", {
  cartId: text("cart_id").primaryKey(),
  deliveryGroupId: text("delivery_group_id").notNull().references(() => deliveryGroups.id),
  marketId: text("market_id").notNull(),
  buyerId: text("buyer_id").notNull(),
  paymentStatus: text("payment_status").notNull().default("pending"),
  preparationStatus: text("preparation_status").notNull().default("being-prepared"),
  bagCount: integer("bag_count").notNull(),
  declaredBagVolumeCm3: doublePrecision("declared_bag_volume_cm3").notNull(),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  readyAt: timestamp("ready_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("fulfillment_carts_group_readiness_idx").on(table.deliveryGroupId, table.paymentStatus, table.preparationStatus),
  index("fulfillment_carts_buyer_market_idx").on(table.buyerId, table.marketId),
  check("fulfillment_carts_payment_valid", sql`${table.paymentStatus} IN ('pending', 'paid')`),
  check("fulfillment_carts_preparation_valid", sql`${table.preparationStatus} IN ('being-prepared', 'ready-for-collection')`),
  check("fulfillment_carts_bag_values_positive", sql`${table.bagCount} > 0 AND ${table.declaredBagVolumeCm3} > 0`),
  check("fulfillment_carts_paid_timestamp_valid", sql`(${table.paymentStatus} = 'paid') = (${table.paidAt} IS NOT NULL)`),
  check("fulfillment_carts_ready_timestamp_valid", sql`(${table.preparationStatus} = 'ready-for-collection') = (${table.readyAt} IS NOT NULL)`),
]);

/** Accepted Products keep the Bag Category values accepted at checkout, not a live template reference. */
export const fulfillmentProductPackaging = pgTable("fulfillment_product_packaging", {
  productId: text("product_id").primaryKey(),
  cartId: text("cart_id").notNull().references(() => fulfillmentCarts.cartId),
  sellerListingId: text("seller_listing_id").references(() => sellerListings.id),
  bagCategoryId: text("bag_category_id").notNull(),
  bagCategoryVersion: integer("bag_category_version").notNull(),
  bagCount: integer("bag_count").notNull(),
  lengthCm: doublePrecision("length_cm").notNull(),
  widthCm: doublePrecision("width_cm").notNull(),
  heightCm: doublePrecision("height_cm").notNull(),
  maxWeightKg: doublePrecision("max_weight_kg").notNull(),
  referenceWeightKg: doublePrecision("reference_weight_kg").notNull(),
  svgRef: text("svg_ref").notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull(),
}, (table) => [
  index("fulfillment_product_packaging_cart_idx").on(table.cartId),
  index("fulfillment_product_packaging_listing_idx").on(table.sellerListingId),
  check("fulfillment_product_packaging_count_version_positive", sql`${table.bagCount} > 0 AND ${table.bagCategoryVersion} > 0`),
  check("fulfillment_product_packaging_dimensions_positive", sql`${table.lengthCm} > 0 AND ${table.widthCm} > 0 AND ${table.heightCm} > 0`),
  check("fulfillment_product_packaging_weights_positive", sql`${table.maxWeightKg} > 0 AND ${table.referenceWeightKg} > 0`),
]);

export const fulfillmentPlans = pgTable("fulfillment_plans", {
  id: text("id").primaryKey(),
  status: text("status").notNull().default("draft"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("fulfillment_plans_status_created_idx").on(table.status, table.createdAt),
  check("fulfillment_plans_status_valid", sql`${table.status} IN ('draft', 'locked', 'dispatching', 'in-progress', 'completed', 'cancelled')`),
]);

export const fulfillmentPlanGroups = pgTable("fulfillment_plan_groups", {
  planId: text("plan_id").notNull().references(() => fulfillmentPlans.id, { onDelete: "cascade" }),
  deliveryGroupId: text("delivery_group_id").notNull().references(() => deliveryGroups.id),
  sequence: integer("sequence").notNull(),
}, (table) => [
  primaryKey({ columns: [table.planId, table.deliveryGroupId] }),
  uniqueIndex("fulfillment_plan_groups_one_plan_per_group_unique").on(table.deliveryGroupId),
  uniqueIndex("fulfillment_plan_groups_sequence_unique").on(table.planId, table.sequence),
  check("fulfillment_plan_groups_sequence_positive", sql`${table.sequence} > 0`),
]);

/** A logical Pallet/load contains whole Carts only; no product-level load membership exists. */
export const secondMileLoads = pgTable("second_mile_loads", {
  id: text("id").primaryKey(),
  palletId: text("pallet_id").notNull(),
  sortationPointId: text("sortation_point_id").notNull().references(() => logisticsNetworkPoints.id),
  consolidationPointId: text("consolidation_point_id").notNull().references(() => logisticsNetworkPoints.id),
  marketId: text("market_id"),
  status: text("status").notNull().default("building"),
  weightCapacityKg: doublePrecision("weight_capacity_kg"),
  volumeCapacityCm3: doublePrecision("volume_capacity_cm3"),
  palletMaxWeightKg: doublePrecision("pallet_max_weight_kg"),
  palletMaxVolumeCm3: doublePrecision("pallet_max_volume_cm3"),
  palletMaxCartCount: integer("pallet_max_cart_count"),
  palletMaxBagCount: integer("pallet_max_bag_count"),
  readyAt: timestamp("ready_at", { withTimezone: true }),
  offerTrigger: text("offer_trigger").notNull().default("manual"),
  declaredBagCount: integer("declared_bag_count").notNull().default(0),
  actualWeightKg: doublePrecision("actual_weight_kg"),
  actualVolumeCm3: doublePrecision("actual_volume_cm3"),
  sortationEvidenceSnapshot: jsonb("sortation_evidence_snapshot"),
  sortationVerifiedBy: text("sortation_verified_by"),
  sortationVerifiedAt: timestamp("sortation_verified_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  sealedAt: timestamp("sealed_at", { withTimezone: true }),
  receivedAt: timestamp("received_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("second_mile_loads_pallet_unique").on(table.palletId),
  index("second_mile_loads_sortation_status_idx").on(table.sortationPointId, table.status),
  index("second_mile_loads_consolidation_status_idx").on(table.consolidationPointId, table.status),
  check("second_mile_loads_status_valid", sql`${table.status} IN ('building', 'sealed', 'in-transit', 'received')`),
  check("second_mile_loads_declared_bag_count_nonnegative", sql`${table.declaredBagCount} >= 0`),
  check("second_mile_loads_weight_capacity_positive", sql`${table.weightCapacityKg} IS NULL OR ${table.weightCapacityKg} > 0`),
  check("second_mile_loads_volume_capacity_positive", sql`${table.volumeCapacityCm3} IS NULL OR ${table.volumeCapacityCm3} > 0`),
  check("second_mile_loads_offer_trigger_valid", sql`${table.offerTrigger} IN ('manual', 'pallet-ready', 'market-close')`),
  check("second_mile_loads_actual_measurements_positive", sql`${table.actualWeightKg} IS NULL OR (${table.actualWeightKg} > 0 AND ${table.actualVolumeCm3} > 0)`),
  check("second_mile_loads_sortation_verification_shape", sql`(
    ${table.actualWeightKg} IS NOT NULL AND ${table.actualVolumeCm3} IS NOT NULL AND
    ${table.sortationEvidenceSnapshot} IS NOT NULL AND ${table.sortationVerifiedBy} IS NOT NULL AND ${table.sortationVerifiedAt} IS NOT NULL
  ) OR (
    ${table.actualWeightKg} IS NULL AND ${table.actualVolumeCm3} IS NULL AND
    ${table.sortationEvidenceSnapshot} IS NULL AND ${table.sortationVerifiedBy} IS NULL AND ${table.sortationVerifiedAt} IS NULL
  )`),
  check("second_mile_loads_sealed_requires_verification", sql`${table.status} = 'building' OR ${table.actualWeightKg} IS NOT NULL`),
  check("second_mile_loads_sealed_timestamp_valid", sql`(${table.status} = 'building') = (${table.sealedAt} IS NULL)`),
  check("second_mile_loads_received_timestamp_valid", sql`(${table.status} = 'received') = (${table.receivedAt} IS NOT NULL)`),
]);

export const secondMileLoadCarts = pgTable("second_mile_load_carts", {
  loadId: text("load_id").notNull().references(() => secondMileLoads.id, { onDelete: "cascade" }),
  cartId: text("cart_id").notNull().references(() => fulfillmentCarts.cartId),
  sequence: integer("sequence").notNull(),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.loadId, table.cartId] }),
  index("second_mile_load_carts_cart_idx").on(table.cartId),
  uniqueIndex("second_mile_load_carts_sequence_unique").on(table.loadId, table.sequence),
  check("second_mile_load_carts_sequence_positive", sql`${table.sequence} > 0`),
]);

export const sortationCartMeasurements = pgTable("sortation_cart_measurements", {
  cartId: text("cart_id").notNull().references(() => fulfillmentCarts.cartId),
  pointId: text("point_id").notNull().references(() => logisticsNetworkPoints.id),
  actualWeightKg: doublePrecision("actual_weight_kg").notNull(),
  actualVolumeCm3: doublePrecision("actual_volume_cm3").notNull(),
  evidenceSnapshot: jsonb("evidence_snapshot").notNull(),
  measuredBy: text("measured_by").notNull(),
  measuredAt: timestamp("measured_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.cartId, table.pointId] }),
  index("sortation_cart_measurements_point_idx").on(table.pointId),
  check("sortation_cart_measurements_actual_positive", sql`${table.actualWeightKg} > 0 AND ${table.actualVolumeCm3} > 0`),
]);

export const linkedCaptureSessions = pgTable("linked_capture_sessions", {
  id: text("id").primaryKey(),
  tokenDigest: text("token_digest").notNull(),
  organizationId: text("organization_id").notNull(),
  pointId: text("point_id").notNull().references(() => logisticsNetworkPoints.id),
  subjectKind: text("subject_kind").notNull(),
  subjectId: text("subject_id").notNull(),
  createdByUserId: text("created_by_user_id").notNull(),
  createdByParticipantId: text("created_by_participant_id").notNull(),
  status: text("status").notNull().default("pending"),
  captureRef: text("capture_ref"),
  capturedByParticipantId: text("captured_by_participant_id"),
  capturedAt: timestamp("captured_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("linked_capture_sessions_capture_ref_unique").on(table.captureRef),
  index("linked_capture_sessions_subject_idx").on(table.subjectKind, table.subjectId),
  index("linked_capture_sessions_point_status_idx").on(table.pointId, table.status),
  index("linked_capture_sessions_expiry_idx").on(table.expiresAt),
  check("linked_capture_sessions_subject_valid", sql`${table.subjectKind} IN ('cart', 'load', 'custody-challenge')`),
  check("linked_capture_sessions_status_valid", sql`${table.status} IN ('pending', 'captured')`),
  check("linked_capture_sessions_capture_valid", sql`(
    ${table.status} = 'pending' AND ${table.captureRef} IS NULL AND ${table.capturedByParticipantId} IS NULL AND ${table.capturedAt} IS NULL
  ) OR (
    ${table.status} = 'captured' AND ${table.captureRef} IS NOT NULL AND ${table.capturedByParticipantId} IS NOT NULL AND ${table.capturedAt} IS NOT NULL
  )`),
]);

export const runnerPresence = pgTable("runner_presence", {
  marketId: text("market_id").notNull(),
  runnerId: text("runner_id").notNull(),
  heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).notNull(),
  location: jsonb("location").notNull(),
  batteryLevel: integer("battery_level").notNull(),
  batteryObservedAt: timestamp("battery_observed_at", { withTimezone: true }).notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.marketId, table.runnerId] }),
  index("runner_presence_expiry_idx").on(table.expiresAt),
  check("runner_presence_battery_valid", sql`${table.batteryLevel} BETWEEN 0 AND 100`),
]);

export const fulfillmentTrips = pgTable("fulfillment_trips", {
  id: text("id").primaryKey(),
  planId: text("plan_id").notNull().references(() => fulfillmentPlans.id),
  leg: text("leg").notNull(),
  routeId: text("route_id").notNull(),
  routeVersion: integer("route_version").notNull(),
  proposedGeometry: jsonb("proposed_geometry").$type<FulfillmentRouteGeometrySnapshot>().notNull(),
  proposedDistanceMeters: doublePrecision("proposed_distance_meters").notNull(),
  proposedDurationMs: bigint("proposed_duration_ms", { mode: "number" }).notNull(),
  secondMileLoadId: text("second_mile_load_id").references(() => secondMileLoads.id),
  executionPlanId: text("execution_plan_id"),
  executionPlanVersion: integer("execution_plan_version"),
  offerTrigger: text("offer_trigger").notNull().default("manual"),
  preferredRunnerId: text("preferred_runner_id"),
  fixedRunnerPayableKobo: bigint("fixed_runner_payable_kobo", { mode: "number" }),
  payableSnapshot: jsonb("payable_snapshot"),
  status: text("status").notNull().default("proposed"),
  actualDistanceMeters: doublePrecision("actual_distance_meters"),
  actualDurationMs: bigint("actual_duration_ms", { mode: "number" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [
  index("fulfillment_trips_plan_leg_idx").on(table.planId, table.leg),
  index("fulfillment_trips_status_idx").on(table.status, table.createdAt),
  index("fulfillment_trips_second_mile_load_idx").on(table.secondMileLoadId).where(sql`${table.secondMileLoadId} IS NOT NULL`),
  check("fulfillment_trips_leg_valid", sql`${table.leg} IN ('first-mile', 'second-mile', 'last-mile')`),
  check("fulfillment_trips_status_valid", sql`${table.status} IN ('proposed', 'dispatching', 'assigned', 'in-progress', 'completed', 'cancelled')`),
  check("fulfillment_trips_route_version_positive", sql`${table.routeVersion} > 0`),
  check("fulfillment_trips_execution_version_positive", sql`${table.executionPlanVersion} IS NULL OR ${table.executionPlanVersion} > 0`),
  check("fulfillment_trips_offer_trigger_valid", sql`${table.offerTrigger} IN ('manual', 'pallet-ready', 'market-close')`),
  check("fulfillment_trips_fixed_payable_valid", sql`${table.fixedRunnerPayableKobo} IS NULL OR ${table.fixedRunnerPayableKobo} > 0`),
  check("fulfillment_trips_proposed_measurements_nonnegative", sql`${table.proposedDistanceMeters} >= 0 AND ${table.proposedDurationMs} >= 0`),
  check("fulfillment_trips_actual_measurements_nonnegative", sql`(${table.actualDistanceMeters} IS NULL OR ${table.actualDistanceMeters} >= 0) AND (${table.actualDurationMs} IS NULL OR ${table.actualDurationMs} >= 0)`),
  check("fulfillment_trips_second_mile_load_valid", sql`(${table.leg} = 'second-mile') = (${table.secondMileLoadId} IS NOT NULL)`),
  check("fulfillment_trips_completion_timestamp_valid", sql`(${table.status} = 'completed') = (${table.completedAt} IS NOT NULL)`),
]);

export const fulfillmentTripStops = pgTable("fulfillment_trip_stops", {
  id: text("id").primaryKey(),
  tripId: text("trip_id").notNull().references(() => fulfillmentTrips.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  kind: text("kind").notNull(),
  pointId: text("point_id"),
  deliveryGroupId: text("delivery_group_id").references(() => deliveryGroups.id),
  latitude: doublePrecision("latitude").notNull(),
  longitude: doublePrecision("longitude").notNull(),
  instructions: text("instructions"),
  manifest: jsonb("manifest"),
  arrivedAt: timestamp("arrived_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("fulfillment_trip_stops_sequence_unique").on(table.tripId, table.sequence),
  index("fulfillment_trip_stops_group_idx").on(table.deliveryGroupId),
  check("fulfillment_trip_stops_sequence_positive", sql`${table.sequence} > 0`),
  check("fulfillment_trip_stops_kind_valid", sql`${table.kind} IN ('pickup', 'sortation', 'consolidation', 'delivery', 'collection')`),
  check("fulfillment_trip_stops_coordinates_valid", sql`${table.latitude} BETWEEN -90 AND 90 AND ${table.longitude} BETWEEN -180 AND 180`),
]);

/** Leg-specific CHECKs prevent a contract from silently changing pricing model. */
export const runnerContracts = pgTable("runner_contracts", {
  id: text("id").primaryKey(),
  runnerId: text("runner_id").notNull(),
  leg: text("leg").notNull(),
  channel: text("channel").notNull(),
  version: integer("version").notNull().default(1),
  active: boolean("active").notNull().default(true),
  fixedConsignmentFeeKobo: bigint("fixed_consignment_fee_kobo", { mode: "number" }),
  rateAmountKobo: bigint("rate_amount_kobo", { mode: "number" }),
  rateWeightAmount: doublePrecision("rate_weight_amount"),
  rateWeightUnitKg: doublePrecision("rate_weight_unit_kg"),
  rateDistanceKm: doublePrecision("rate_distance_km"),
  weightCapacityKg: doublePrecision("weight_capacity_kg"),
  volumeCapacityCm3: doublePrecision("volume_capacity_cm3"),
  floorRate: jsonb("floor_rate"),
  effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
  effectiveTo: timestamp("effective_to", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("runner_contracts_eligibility_idx").on(table.leg, table.channel, table.active, table.effectiveFrom),
  index("runner_contracts_runner_idx").on(table.runnerId, table.active),
  check("runner_contracts_leg_valid", sql`${table.leg} IN ('first-mile', 'second-mile', 'last-mile')`),
  check("runner_contracts_channel_valid", sql`${table.channel} IN ('internal', 'gig')`),
  check("runner_contracts_weight_capacity_positive", sql`${table.weightCapacityKg} IS NULL OR ${table.weightCapacityKg} > 0`),
  check("runner_contracts_volume_capacity_positive", sql`${table.volumeCapacityCm3} IS NULL OR ${table.volumeCapacityCm3} > 0`),
  check("runner_contracts_effective_range_valid", sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} > ${table.effectiveFrom}`),
  check("runner_contracts_first_mile_shape", sql`${table.leg} <> 'first-mile' OR (${table.fixedConsignmentFeeKobo} >= 0 AND ${table.rateAmountKobo} IS NULL AND ${table.floorRate} IS NULL)`),
  check("runner_contracts_second_mile_shape", sql`${table.leg} <> 'second-mile' OR (${table.fixedConsignmentFeeKobo} IS NULL AND ${table.rateAmountKobo} >= 0 AND ${table.rateWeightAmount} > 0 AND ${table.rateWeightUnitKg} > 0 AND ${table.rateDistanceKm} > 0 AND ${table.weightCapacityKg} > 0 AND ${table.volumeCapacityCm3} > 0 AND ${table.floorRate} IS NULL)`),
  check("runner_contracts_last_mile_shape", sql`${table.leg} <> 'last-mile' OR (${table.fixedConsignmentFeeKobo} IS NULL AND ${table.rateAmountKobo} IS NULL AND ${table.floorRate} IS NOT NULL)`),
]);

export const dispatchPolicies = pgTable("dispatch_policies", {
  id: text("id").primaryKey(),
  marketId: text("market_id").notNull(),
  leg: text("leg").notNull(),
  preferredChannel: text("preferred_channel").notNull().default("internal"),
  gigEnabled: boolean("gig_enabled").notNull().default(false),
  preferredWindowMs: integer("preferred_window_ms").notNull().default(120_000),
  allRunnerWindowMs: integer("all_runner_window_ms").notNull().default(480_000),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("dispatch_policies_one_active_leg_unique").on(table.marketId, table.leg).where(sql`${table.active} = true`),
  check("dispatch_policies_leg_valid", sql`${table.leg} IN ('first-mile', 'second-mile', 'last-mile')`),
  check("dispatch_policies_channel_valid", sql`${table.preferredChannel} IN ('internal', 'gig')`),
  check("dispatch_policies_gig_preference_valid", sql`${table.preferredChannel} = 'internal' OR ${table.gigEnabled} = true`),
  check("dispatch_policies_windows_positive", sql`${table.preferredWindowMs} > 0 AND ${table.allRunnerWindowMs} > 0`),
]);

/** The complete proposed route snapshot is visible to the Runner before acceptance. */
export const dispatchOffers = pgTable("dispatch_offers", {
  id: text("id").primaryKey(),
  tripId: text("trip_id").notNull().references(() => fulfillmentTrips.id),
  runnerId: text("runner_id").notNull(),
  runnerChannel: text("runner_channel").notNull(),
  channelPreference: text("channel_preference").notNull().default("any"),
  routeSnapshot: jsonb("route_snapshot").notNull(),
  status: text("status").notNull().default("open"),
  offeredAt: timestamp("offered_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (table) => [
  uniqueIndex("dispatch_offers_one_open_runner_trip_unique").on(table.tripId, table.runnerId).where(sql`${table.status} = 'open'`),
  index("dispatch_offers_runner_status_idx").on(table.runnerId, table.status, table.expiresAt),
  index("dispatch_offers_trip_status_idx").on(table.tripId, table.status),
  check("dispatch_offers_channel_valid", sql`${table.runnerChannel} IN ('internal', 'gig')`),
  check("dispatch_offers_preference_valid", sql`${table.channelPreference} IN ('internal', 'gig', 'any')`),
  check("dispatch_offers_status_valid", sql`${table.status} IN ('open', 'accepted', 'expired', 'rejected', 'withdrawn')`),
  check("dispatch_offers_expiry_valid", sql`${table.expiresAt} > ${table.offeredAt}`),
]);

export const dispatchAssignments = pgTable("dispatch_assignments", {
  id: text("id").primaryKey(),
  tripId: text("trip_id").notNull().references(() => fulfillmentTrips.id),
  offerId: text("offer_id").notNull().references(() => dispatchOffers.id),
  contractId: text("contract_id").notNull().references(() => runnerContracts.id),
  runnerId: text("runner_id").notNull(),
  runnerChannel: text("runner_channel").notNull(),
  runnerPayableKobo: bigint("runner_payable_kobo", { mode: "number" }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("dispatch_assignments_one_per_trip_unique").on(table.tripId),
  uniqueIndex("dispatch_assignments_offer_unique").on(table.offerId),
  index("dispatch_assignments_runner_idx").on(table.runnerId, table.acceptedAt),
  check("dispatch_assignments_channel_valid", sql`${table.runnerChannel} IN ('internal', 'gig')`),
  check("dispatch_assignments_payable_nonnegative", sql`${table.runnerPayableKobo} >= 0`),
]);

/** Digest-only QR/short-code challenges. Consumers atomically claim with consumed_at IS NULL; plaintext codes are never stored. */
export const custodyChallenges = pgTable("custody_challenges", {
  id: text("id").primaryKey(),
  tripId: text("trip_id").references(() => fulfillmentTrips.id),
  kind: text("kind").notNull(),
  challengeDigest: text("challenge_digest").notNull(),
  subjects: jsonb("subjects").notNull(),
  issuedToActorId: text("issued_to_actor_id").notNull(),
  issuedByActorId: text("issued_by_actor_id").notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("custody_challenges_digest_unique").on(table.challengeDigest),
  index("custody_challenges_actor_expiry_idx").on(table.issuedToActorId, table.expiresAt),
  index("custody_challenges_trip_idx").on(table.tripId, table.issuedAt),
  check("custody_challenges_kind_valid", sql`${table.kind} IN ('qr', 'short-code')`),
  check("custody_challenges_expiry_valid", sql`${table.expiresAt} > ${table.issuedAt}`),
  check("custody_challenges_consumption_valid", sql`${table.consumedAt} IS NULL OR (${table.consumedAt} >= ${table.issuedAt} AND ${table.consumedAt} <= ${table.expiresAt})`),
]);

/** Append-only evidence. There is deliberately no update/delete API; offline rows remain pending. */
export const custodyEvents = pgTable("custody_events", {
  id: text("id").primaryKey(),
  tripId: text("trip_id").references(() => fulfillmentTrips.id),
  challengeId: text("challenge_id").notNull().references(() => custodyChallenges.id),
  actorId: text("actor_id").notNull(),
  action: text("action").notNull(),
  photoRefs: text("photo_refs").array().notNull(),
  connectivity: text("connectivity").notNull(),
  confirmationState: text("confirmation_state").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("custody_events_trip_occurred_idx").on(table.tripId, table.occurredAt),
  index("custody_events_state_recorded_idx").on(table.confirmationState, table.recordedAt),
  uniqueIndex("custody_events_one_confirmed_challenge_unique").on(table.challengeId).where(sql`${table.confirmationState} = 'confirmed'`),
  check("custody_events_action_valid", sql`${table.action} IN ('pickup', 'sortation-receipt', 'load', 'consolidation-receipt', 'delivery', 'collection')`),
  check("custody_events_connectivity_valid", sql`${table.connectivity} IN ('online', 'offline')`),
  check("custody_events_confirmation_valid", sql`${table.confirmationState} IN ('pending', 'confirmed') AND (${table.connectivity} = 'online' OR ${table.confirmationState} = 'pending')`),
  check("custody_events_photo_required", sql`array_length(${table.photoRefs}, 1) >= 1`),
]);

export const custodyEventSubjects = pgTable("custody_event_subjects", {
  eventId: text("event_id").notNull().references(() => custodyEvents.id, { onDelete: "cascade" }),
  subjectType: text("subject_type").notNull(),
  subjectId: text("subject_id").notNull(),
}, (table) => [
  primaryKey({ columns: [table.eventId, table.subjectType, table.subjectId] }),
  index("custody_event_subjects_subject_idx").on(table.subjectType, table.subjectId),
  check("custody_event_subjects_type_valid", sql`${table.subjectType} IN ('product', 'cart', 'pallet')`),
]);

export const fulfillmentOutbox = pgTable("fulfillment_outbox", {
  id: text("id").primaryKey(),
  aggregateType: text("aggregate_type").notNull(),
  aggregateId: text("aggregate_id").notNull(),
  eventType: text("event_type").notNull(),
  dedupeKey: text("dedupe_key").notNull(),
  payload: jsonb("payload").notNull(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("fulfillment_outbox_dedupe_unique").on(table.dedupeKey),
  index("fulfillment_outbox_delivery_idx").on(table.status, table.availableAt),
  index("fulfillment_outbox_aggregate_idx").on(table.aggregateType, table.aggregateId, table.createdAt),
  check("fulfillment_outbox_status_valid", sql`${table.status} IN ('pending', 'published', 'failed')`),
  check("fulfillment_outbox_attempts_nonnegative", sql`${table.attempts} >= 0`),
  check("fulfillment_outbox_publication_valid", sql`(${table.status} = 'published') = (${table.publishedAt} IS NOT NULL)`),
]);

export const packagingDiscrepancies = pgTable("packaging_discrepancies", {
  id: text("id").primaryKey(),
  productId: text("product_id").notNull().references(() => fulfillmentProductPackaging.productId),
  cartId: text("cart_id").notNull().references(() => fulfillmentCarts.cartId),
  expectedSnapshot: jsonb("expected_snapshot").$type<FulfillmentPackagingSnapshot>().notNull(),
  observedSnapshot: jsonb("observed_snapshot").notNull(),
  evidenceRefs: text("evidence_refs").array().notNull(),
  status: text("status").notNull().default("open"),
  recordedBy: text("recorded_by").notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  resolvedBy: text("resolved_by"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
}, (table) => [
  index("packaging_discrepancies_cart_status_idx").on(table.cartId, table.status),
  index("packaging_discrepancies_product_idx").on(table.productId, table.recordedAt),
  check("packaging_discrepancies_status_valid", sql`${table.status} IN ('open', 'accepted', 'resolved')`),
  check("packaging_discrepancies_evidence_required", sql`array_length(${table.evidenceRefs}, 1) >= 1`),
  check("packaging_discrepancies_resolution_valid", sql`(${table.status} = 'open') = (${table.resolvedBy} IS NULL AND ${table.resolvedAt} IS NULL)`),
]);

/** Manual finance covers Consolidation volume-days and Second-Mile discrepancy review. */
export const manualPayoutWorksheets = pgTable("manual_payout_worksheets", {
  id: text("id").primaryKey(),
  worksheetType: text("worksheet_type").notNull(),
  tripId: text("trip_id").references(() => fulfillmentTrips.id),
  runnerId: text("runner_id"),
  contractId: text("contract_id").references(() => runnerContracts.id),
  actualWeightKg: doublePrecision("actual_weight_kg"),
  actualDistanceKm: doublePrecision("actual_distance_km"),
  normalizedRate: jsonb("normalized_rate"),
  pointId: text("point_id").references(() => logisticsNetworkPoints.id),
  organizationId: text("organization_id"),
  actualVolumeDays: doublePrecision("actual_volume_days"),
  dailyRentKobo: bigint("daily_rent_kobo", { mode: "number" }),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
  calculationSnapshot: jsonb("calculation_snapshot").notNull(),
  calculatedAmountKobo: bigint("calculated_amount_kobo", { mode: "number" }).notNull(),
  proposedAmountKobo: bigint("proposed_amount_kobo", { mode: "number" }).notNull(),
  adjustmentReason: text("adjustment_reason"),
  adjustmentEvidenceRefs: text("adjustment_evidence_refs").array().notNull().default(sql`'{}'::text[]`),
  status: text("status").notNull().default("pending"),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("manual_payout_worksheets_second_mile_period_unique").on(table.tripId, table.periodStart, table.periodEnd).where(sql`${table.worksheetType} = 'second-mile'`),
  uniqueIndex("manual_payout_worksheets_consolidation_period_unique").on(table.pointId, table.organizationId, table.periodStart, table.periodEnd).where(sql`${table.worksheetType} = 'consolidation'`),
  index("manual_payout_worksheets_runner_status_idx").on(table.runnerId, table.status),
  index("manual_payout_worksheets_point_period_idx").on(table.pointId, table.periodStart, table.periodEnd),
  check("manual_payout_worksheets_type_valid", sql`${table.worksheetType} IN ('second-mile', 'consolidation')`),
  check("manual_payout_worksheets_status_valid", sql`${table.status} IN ('pending', 'approved', 'rejected', 'paid')`),
  check("manual_payout_worksheets_period_valid", sql`(${table.worksheetType} = 'second-mile' AND ${table.periodEnd} >= ${table.periodStart}) OR (${table.worksheetType} = 'consolidation' AND ${table.periodEnd} > ${table.periodStart})`),
  check("manual_payout_worksheets_amounts_nonnegative", sql`${table.calculatedAmountKobo} >= 0 AND ${table.proposedAmountKobo} >= 0`),
  check("manual_payout_worksheets_second_mile_shape", sql`${table.worksheetType} <> 'second-mile' OR (
    ${table.tripId} IS NOT NULL AND ${table.runnerId} IS NOT NULL AND ${table.contractId} IS NOT NULL AND
    ${table.actualWeightKg} IS NOT NULL AND ${table.actualWeightKg} > 0 AND
    (${table.actualDistanceKm} IS NULL OR ${table.actualDistanceKm} > 0) AND ${table.normalizedRate} IS NOT NULL AND
    ${table.pointId} IS NULL AND ${table.organizationId} IS NULL AND ${table.actualVolumeDays} IS NULL AND ${table.dailyRentKobo} IS NULL
  )`),
  check("manual_payout_worksheets_consolidation_shape", sql`${table.worksheetType} <> 'consolidation' OR (
    ${table.pointId} IS NOT NULL AND ${table.organizationId} IS NOT NULL AND
    ${table.actualVolumeDays} IS NOT NULL AND ${table.dailyRentKobo} IS NOT NULL AND
    ${table.actualVolumeDays} > 0 AND ${table.dailyRentKobo} >= 0 AND
    ${table.tripId} IS NULL AND ${table.runnerId} IS NULL AND ${table.contractId} IS NULL AND
    ${table.actualWeightKg} IS NULL AND ${table.actualDistanceKm} IS NULL AND ${table.normalizedRate} IS NULL
  )`),
  check("manual_payout_worksheets_adjustment_evidence_valid", sql`(
    ${table.proposedAmountKobo} = ${table.calculatedAmountKobo} AND
    ${table.adjustmentReason} IS NULL AND coalesce(array_length(${table.adjustmentEvidenceRefs}, 1), 0) = 0
  ) OR (
    ${table.proposedAmountKobo} <> ${table.calculatedAmountKobo} AND
    ${table.adjustmentReason} IS NOT NULL AND
    btrim(${table.adjustmentReason}) = ${table.adjustmentReason} AND char_length(${table.adjustmentReason}) BETWEEN 1 AND 2000 AND
    coalesce(array_length(${table.adjustmentEvidenceRefs}, 1), 0) >= 1
  )`),
]);

/** Decisions are immutable; approved external-payment fields are write-once and never alter worksheet amounts. */
export const manualPayoutApprovals = pgTable("manual_payout_approvals", {
  worksheetId: text("worksheet_id").primaryKey().references(() => manualPayoutWorksheets.id),
  decision: text("decision").notNull(),
  evidenceRef: text("evidence_ref").notNull(),
  note: text("note").notNull(),
  decidedBy: text("decided_by").notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }).notNull(),
  externalPaymentReference: text("external_payment_reference"),
  externalPaymentEvidenceRef: text("external_payment_evidence_ref"),
  paidAt: timestamp("paid_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("manual_payout_approvals_external_reference_unique").on(table.externalPaymentReference).where(sql`${table.externalPaymentReference} IS NOT NULL`),
  check("manual_payout_approvals_decision_valid", sql`${table.decision} IN ('approved', 'rejected')`),
  check("manual_payout_approvals_evidence_valid", sql`btrim(${table.evidenceRef}) = ${table.evidenceRef} AND char_length(${table.evidenceRef}) BETWEEN 1 AND 2048`),
  check("manual_payout_approvals_note_valid", sql`btrim(${table.note}) = ${table.note} AND char_length(${table.note}) BETWEEN 1 AND 2000`),
  check("manual_payout_approvals_payment_shape", sql`(
    ${table.externalPaymentReference} IS NULL AND ${table.externalPaymentEvidenceRef} IS NULL AND ${table.paidAt} IS NULL
  ) OR (
    ${table.externalPaymentReference} IS NOT NULL AND ${table.externalPaymentEvidenceRef} IS NOT NULL AND
    ${table.paidAt} IS NOT NULL AND ${table.paidAt} >= ${table.decidedAt}
  )`),
  check("manual_payout_approvals_rejected_not_paid", sql`${table.decision} = 'approved' OR ${table.externalPaymentReference} IS NULL`),
]);

/** Quotes precede durable groups/carts, so these ids intentionally remain textual until commit. */
export const fulfillmentCheckoutQuotes = pgTable("fulfillment_checkout_quotes", {
  quoteId: text("quote_id").primaryKey(),
  cartId: text("cart_id").notNull(),
  buyerId: text("buyer_id").notNull(),
  marketId: text("market_id").notNull(),
  deliveryGroupId: text("delivery_group_id").notNull(),
  planId: text("plan_id").notNull(),
  serviceDay: date("service_day").notNull(),
  destination: jsonb("destination").notNull(),
  goodsKobo: bigint("goods_kobo", { mode: "number" }).notNull(),
  deliveryKobo: bigint("delivery_kobo", { mode: "number" }).notNull(),
  totalKobo: bigint("total_kobo", { mode: "number" }).notNull(),
  status: text("status").notNull().default("quoted"),
  paymentRefs: jsonb("payment_refs").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  snapshot: jsonb("snapshot").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (table) => [
  uniqueIndex("fulfillment_checkout_quotes_cart_unique").on(table.cartId),
  index("fulfillment_checkout_quotes_status_expiry_idx").on(table.status, table.expiresAt),
  index("fulfillment_checkout_quotes_group_plan_idx").on(table.deliveryGroupId, table.planId),
  index("fulfillment_checkout_quotes_buyer_created_idx").on(table.buyerId, table.createdAt),
  check("fulfillment_checkout_quotes_status_valid", sql`${table.status} IN ('quoted', 'committed', 'finalized')`),
  check("fulfillment_checkout_quotes_amounts_valid", sql`${table.goodsKobo} >= 0 AND ${table.deliveryKobo} >= 0 AND ${table.totalKobo} = ${table.goodsKobo} + ${table.deliveryKobo}`),
  check("fulfillment_checkout_quotes_expiry_valid", sql`${table.expiresAt} > ${table.createdAt}`),
]);

export const fulfillmentCartPaths = pgTable("fulfillment_cart_paths", {
  cartId: text("cart_id").primaryKey().references(() => fulfillmentCarts.cartId),
  deliveryGroupId: text("delivery_group_id").notNull().references(() => deliveryGroups.id),
  originMarketId: text("origin_market_id").notNull(),
  firstSortationPointId: text("first_sortation_point_id").notNull().references(() => logisticsNetworkPoints.id),
  finalConsolidationPointId: text("final_consolidation_point_id").notNull().references(() => logisticsNetworkPoints.id),
  pointIds: text("point_ids").array().notNull(),
  edgeIds: text("edge_ids").array().notNull(),
  pathSnapshot: jsonb("path_snapshot").notNull(),
  totalEstimatedCostKobo: bigint("total_estimated_cost_kobo", { mode: "number" }).notNull(),
  totalEstimatedDurationMs: bigint("total_estimated_duration_ms", { mode: "number" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("fulfillment_cart_paths_group_idx").on(table.deliveryGroupId, table.createdAt),
  index("fulfillment_cart_paths_first_sortation_idx").on(table.firstSortationPointId, table.createdAt),
  index("fulfillment_cart_paths_final_consolidation_idx").on(table.finalConsolidationPointId, table.createdAt),
  check("fulfillment_cart_paths_measurements_nonnegative", sql`${table.totalEstimatedCostKobo} >= 0 AND ${table.totalEstimatedDurationMs} >= 0`),
]);

export const fulfillmentCheckoutHolds = pgTable("fulfillment_checkout_holds", {
  cartId: text("cart_id").notNull(),
  paymentRef: text("payment_ref").notNull(),
  amountKobo: bigint("amount_kobo", { mode: "number" }).notNull(),
  status: text("status").notNull().default("verified"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.cartId, table.paymentRef] }),
  uniqueIndex("fulfillment_checkout_holds_payment_ref_unique").on(table.paymentRef),
  index("fulfillment_checkout_holds_cart_status_idx").on(table.cartId, table.status),
  check("fulfillment_checkout_holds_status_valid", sql`${table.status} = 'verified'`),
  check("fulfillment_checkout_holds_amount_positive", sql`${table.amountKobo} > 0`),
]);

export const fulfillmentPayoutSchedules = pgTable("fulfillment_payout_schedules", {
  id: text("id").notNull(),
  version: integer("version").notNull(),
  marketId: text("market_id").notNull(),
  channel: text("channel").notNull(),
  timeZone: text("time_zone").notNull().default("Africa/Lagos"),
  cutoffWeekday: integer("cutoff_weekday").notNull().default(0),
  cutoffHour: integer("cutoff_hour").notNull().default(23),
  cutoffMinute: integer("cutoff_minute").notNull().default(59),
  processingWeekday: integer("processing_weekday").notNull().default(1),
  processingHour: integer("processing_hour").notNull().default(0),
  processingMinute: integer("processing_minute").notNull().default(0),
  effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.id, table.version] }),
  uniqueIndex("fulfillment_payout_schedules_market_channel_version_unique").on(table.marketId, table.channel, table.version),
  index("fulfillment_payout_schedules_effective_idx").on(table.marketId, table.channel, table.effectiveFrom),
  check("fulfillment_payout_schedules_channel_valid", sql`${table.channel} IN ('internal', 'gig')`),
  check("fulfillment_payout_schedules_version_positive", sql`${table.version} > 0`),
  check("fulfillment_payout_schedules_weekdays_valid", sql`${table.cutoffWeekday} BETWEEN 0 AND 6 AND ${table.processingWeekday} BETWEEN 0 AND 6`),
  check("fulfillment_payout_schedules_times_valid", sql`${table.cutoffHour} BETWEEN 0 AND 23 AND ${table.processingHour} BETWEEN 0 AND 23 AND ${table.cutoffMinute} BETWEEN 0 AND 59 AND ${table.processingMinute} BETWEEN 0 AND 59`),
  check("fulfillment_payout_schedules_processing_after_cutoff", sql`${table.processingWeekday} <> ${table.cutoffWeekday} OR (${table.processingHour} * 60 + ${table.processingMinute}) > (${table.cutoffHour} * 60 + ${table.cutoffMinute})`),
]);

export const fulfillmentLegSettlements = pgTable("fulfillment_leg_settlements", {
  id: text("id").primaryKey(),
  assignmentId: text("assignment_id").notNull().references(() => dispatchAssignments.id),
  tripId: text("trip_id").notNull().references(() => fulfillmentTrips.id),
  marketId: text("market_id").notNull(),
  leg: text("leg").notNull(),
  runnerId: text("runner_id").notNull(),
  runnerChannel: text("runner_channel").notNull(),
  recipientKind: text("recipient_kind").notNull(),
  recipientId: text("recipient_id").notNull(),
  recipientSnapshot: jsonb("recipient_snapshot").notNull(),
  acceptedRunnerPayableKobo: bigint("accepted_runner_payable_kobo", { mode: "number" }).notNull(),
  inputs: jsonb("inputs").notNull(),
  outcome: jsonb("outcome").notNull(),
  providerLeg: jsonb("provider_leg").notNull(),
  evidenceSnapshot: jsonb("evidence_snapshot").notNull(),
  completedAt: timestamp("completed_at", { withTimezone: true }).notNull(),
  lastExecutionStatus: text("last_execution_status").notNull().default("earned"),
  lastExecutionError: text("last_execution_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("fulfillment_leg_settlements_assignment_unique").on(table.assignmentId),
  index("fulfillment_leg_settlements_eligibility_idx").on(table.lastExecutionStatus, table.completedAt),
  index("fulfillment_leg_settlements_recipient_idx").on(table.marketId, table.runnerChannel, table.recipientKind, table.recipientId, table.completedAt),
  check("fulfillment_leg_settlements_leg_valid", sql`${table.leg} IN ('first-mile', 'second-mile', 'last-mile')`),
  check("fulfillment_leg_settlements_channel_valid", sql`${table.runnerChannel} IN ('internal', 'gig')`),
  check("fulfillment_leg_settlements_recipient_valid", sql`(${table.runnerChannel} = 'internal' AND ${table.recipientKind} = 'pool') OR (${table.runnerChannel} = 'gig' AND ${table.recipientKind} = 'participant' AND ${table.recipientId} = ${table.runnerId})`),
  check("fulfillment_leg_settlements_payable_positive", sql`${table.acceptedRunnerPayableKobo} > 0`),
  check("fulfillment_leg_settlements_execution_valid", sql`${table.lastExecutionStatus} IN ('earned', 'pending', 'sent', 'queued', 'completed', 'failed')`),
]);

export const fulfillmentLedgerEntries = pgTable("fulfillment_ledger_entries", {
  id: text("id").primaryKey(),
  settlementId: text("settlement_id").notNull().references(() => fulfillmentLegSettlements.id),
  account: text("account").notNull(),
  partyId: text("party_id"),
  debitKobo: bigint("debit_kobo", { mode: "number" }).notNull().default(0),
  creditKobo: bigint("credit_kobo", { mode: "number" }).notNull().default(0),
  memo: text("memo").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("fulfillment_ledger_entries_settlement_idx").on(table.settlementId),
  index("fulfillment_ledger_entries_account_party_idx").on(table.account, table.partyId),
  check("fulfillment_ledger_entries_account_valid", sql`${table.account} IN ('runner_payable', 'platform_delivery_expense', 'platform_delivery_funding')`),
  check("fulfillment_ledger_entries_single_sided", sql`(${table.debitKobo} > 0) <> (${table.creditKobo} > 0)`),
  check("fulfillment_ledger_entries_amounts_nonnegative", sql`${table.debitKobo} >= 0 AND ${table.creditKobo} >= 0`),
]);

export const fulfillmentPayoutCycles = pgTable("fulfillment_payout_cycles", {
  id: text("id").primaryKey(),
  marketId: text("market_id").notNull(),
  channel: text("channel").notNull(),
  recipientKind: text("recipient_kind").notNull(),
  recipientId: text("recipient_id").notNull(),
  scheduleId: text("schedule_id").notNull(),
  scheduleVersion: integer("schedule_version").notNull(),
  scheduleSnapshot: jsonb("schedule_snapshot").notNull(),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  cutoffAt: timestamp("cutoff_at", { withTimezone: true }).notNull(),
  processAt: timestamp("process_at", { withTimezone: true }).notNull(),
  totalKobo: bigint("total_kobo", { mode: "number" }).notNull(),
  status: text("status").notNull().default("committed"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("fulfillment_payout_cycles_status_process_idx").on(table.status, table.processAt),
  check("fulfillment_payout_cycles_channel_valid", sql`${table.channel} IN ('internal', 'gig')`),
  check("fulfillment_payout_cycles_recipient_valid", sql`${table.recipientKind} IN ('pool', 'participant')`),
  check("fulfillment_payout_cycles_period_valid", sql`${table.periodStart} < ${table.cutoffAt} AND ${table.cutoffAt} <= ${table.processAt}`),
  check("fulfillment_payout_cycles_total_positive", sql`${table.totalKobo} > 0`),
  check("fulfillment_payout_cycles_status_valid", sql`${table.status} IN ('committed', 'enqueued', 'processing', 'completed', 'failed')`),
]);

export const fulfillmentPayoutCycleLegs = pgTable("fulfillment_payout_cycle_legs", {
  cycleId: text("cycle_id").notNull().references(() => fulfillmentPayoutCycles.id),
  settlementId: text("settlement_id").notNull().references(() => fulfillmentLegSettlements.id),
  amountKobo: bigint("amount_kobo", { mode: "number" }).notNull(),
  status: text("status").notNull().default("pending"),
  providerRef: text("provider_ref"),
  failureReason: text("failure_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.cycleId, table.settlementId] }),
  index("fulfillment_payout_cycle_legs_settlement_status_idx").on(table.settlementId, table.status),
  check("fulfillment_payout_cycle_legs_amount_positive", sql`${table.amountKobo} > 0`),
  check("fulfillment_payout_cycle_legs_status_valid", sql`${table.status} IN ('pending', 'sent', 'queued', 'completed', 'failed')`),
]);

export const verificationDocuments = pgTable("verification_documents", {
  id: text("id").primaryKey(),
  pointId: text("point_id").notNull().references(() => logisticsNetworkPoints.id),
  organizationId: text("organization_id").notNull(),
  kind: text("kind").notNull(),
  evidenceRef: text("evidence_ref").notNull(),
  submittedByUserId: text("submitted_by_user_id").notNull(),
  submittedByParticipantId: text("submitted_by_participant_id").notNull(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
  validUntil: timestamp("valid_until", { withTimezone: true }),
  status: text("status").notNull().default("pending"),
  reviewedBy: text("reviewed_by"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  reviewReason: text("review_reason"),
  reviewEvidenceRef: text("review_evidence_ref"),
}, (table) => [
  uniqueIndex("verification_documents_evidence_unique").on(table.evidenceRef),
  index("verification_documents_review_queue_idx").on(table.status, table.submittedAt),
  index("verification_documents_point_kind_idx").on(table.pointId, table.organizationId, table.kind, table.status),
  check("verification_documents_kind_valid", sql`${table.kind} IN ('deed', 'lease', 'land-use', 'utility-bill')`),
  check("verification_documents_status_valid", sql`${table.status} IN ('pending', 'verified', 'rejected', 'expired')`),
  check("verification_documents_private_evidence", sql`${table.evidenceRef} LIKE 'r2://archive/evidence/property/%' AND char_length(${table.evidenceRef}) <= 2048`),
  check("verification_documents_lease_validity", sql`(
    ${table.kind} = 'lease' AND ${table.validUntil} IS NOT NULL AND ${table.validUntil} > ${table.submittedAt}
  ) OR (
    ${table.kind} <> 'lease' AND ${table.validUntil} IS NULL
  )`),
  check("verification_documents_review_shape", sql`(
    ${table.status} = 'pending' AND ${table.reviewedBy} IS NULL AND ${table.reviewedAt} IS NULL AND
    ${table.reviewReason} IS NULL AND ${table.reviewEvidenceRef} IS NULL
  ) OR (
    ${table.status} = 'expired' AND (
      (${table.reviewedBy} IS NULL AND ${table.reviewedAt} IS NULL AND ${table.reviewReason} IS NULL AND ${table.reviewEvidenceRef} IS NULL) OR
      (${table.reviewedBy} IS NOT NULL AND ${table.reviewedAt} IS NOT NULL AND ${table.reviewReason} IS NOT NULL AND ${table.reviewEvidenceRef} IS NOT NULL)
    )
  ) OR (
    ${table.status} IN ('verified', 'rejected') AND ${table.reviewedBy} IS NOT NULL AND ${table.reviewedAt} IS NOT NULL AND
    ${table.reviewedAt} >= ${table.submittedAt} AND ${table.reviewReason} IS NOT NULL AND
    btrim(${table.reviewReason}) = ${table.reviewReason} AND char_length(${table.reviewReason}) BETWEEN 1 AND 2000 AND
    ${table.reviewEvidenceRef} IS NOT NULL AND btrim(${table.reviewEvidenceRef}) = ${table.reviewEvidenceRef} AND
    char_length(${table.reviewEvidenceRef}) BETWEEN 1 AND 2048
  )`),
  check("verification_documents_no_self_review", sql`${table.reviewedBy} IS NULL OR (
    ${table.reviewedBy} <> ${table.submittedByUserId} AND ${table.reviewedBy} <> ${table.submittedByParticipantId}
  )`),
]);

export const premisesVerificationInspections = pgTable("premises_verification_inspections", {
  id: text("id").primaryKey(),
  pointId: text("point_id").notNull().references(() => logisticsNetworkPoints.id),
  organizationId: text("organization_id").notNull(),
  kind: text("kind").notNull(),
  source: text("source").notNull().default("operator"),
  evidenceRefs: text("evidence_refs").array().notNull(),
  inspectorUserId: text("inspector_user_id").notNull(),
  inspectorParticipantId: text("inspector_participant_id"),
  inspectedAt: timestamp("inspected_at", { withTimezone: true }).notNull(),
  submittedByUserId: text("submitted_by_user_id").notNull(),
  submittedByParticipantId: text("submitted_by_participant_id").notNull(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
  nextDueAt: timestamp("next_due_at", { withTimezone: true }).notNull(),
  note: text("note").notNull(),
  status: text("status").notNull().default("pending"),
  confirmedBy: text("confirmed_by"),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  reviewReason: text("review_reason"),
  reviewEvidenceRef: text("review_evidence_ref"),
}, (table) => [
  uniqueIndex("premises_inspections_one_pending_kind_unique").on(table.pointId, table.kind).where(sql`${table.status} = 'pending'`),
  uniqueIndex("premises_inspections_one_confirmed_initial_unique").on(table.pointId).where(sql`${table.kind} = 'initial' AND ${table.status} = 'confirmed'`),
  uniqueIndex("premises_inspections_actor_time_unique").on(table.pointId, table.kind, table.inspectorUserId, table.inspectedAt),
  index("premises_inspections_review_queue_idx").on(table.status, table.submittedAt),
  index("premises_inspections_point_date_idx").on(table.pointId, table.organizationId, table.inspectedAt),
  check("premises_inspections_kind_valid", sql`${table.kind} IN ('initial', 'monthly')`),
  check("premises_inspections_source_valid", sql`${table.source} IN ('operator', 'ops')`),
  check("premises_inspections_status_valid", sql`${table.status} IN ('pending', 'confirmed', 'rejected')`),
  check("premises_inspections_evidence_required", sql`array_length(${table.evidenceRefs}, 1) >= 1`),
  check("premises_inspections_actor_not_forged", sql`${table.inspectorUserId} = ${table.submittedByUserId}`),
  check("premises_inspections_time_valid", sql`${table.inspectedAt} <= ${table.submittedAt} AND ${table.nextDueAt} = ${table.inspectedAt} + interval '1 month'`),
  check("premises_inspections_note_valid", sql`btrim(${table.note}) = ${table.note} AND char_length(${table.note}) BETWEEN 1 AND 2000`),
  check("premises_inspections_review_shape", sql`(
    ${table.status} = 'pending' AND ${table.confirmedBy} IS NULL AND ${table.confirmedAt} IS NULL AND
    ${table.reviewReason} IS NULL AND ${table.reviewEvidenceRef} IS NULL
  ) OR (
    ${table.status} IN ('confirmed', 'rejected') AND ${table.confirmedBy} IS NOT NULL AND ${table.confirmedAt} IS NOT NULL AND
    ${table.confirmedAt} >= ${table.submittedAt} AND ${table.reviewReason} IS NOT NULL AND
    btrim(${table.reviewReason}) = ${table.reviewReason} AND char_length(${table.reviewReason}) BETWEEN 1 AND 2000 AND
    ${table.reviewEvidenceRef} IS NOT NULL AND btrim(${table.reviewEvidenceRef}) = ${table.reviewEvidenceRef} AND
    char_length(${table.reviewEvidenceRef}) BETWEEN 1 AND 2048
  )`),
  check("premises_inspections_no_self_confirmation", sql`${table.confirmedBy} IS NULL OR (
    ${table.source} = 'ops' AND ${table.confirmedBy} = ${table.inspectorUserId} AND ${table.submittedByUserId} = ${table.inspectorUserId}
  ) OR (
    ${table.confirmedBy} IS NOT NULL AND ${table.confirmedBy} <> ${table.submittedByUserId} AND ${table.confirmedBy} <> ${table.submittedByParticipantId} AND
    ${table.confirmedBy} <> ${table.inspectorUserId} AND
    (${table.inspectorParticipantId} IS NULL OR ${table.confirmedBy} <> ${table.inspectorParticipantId})
  )`),
]);

export const fulfillmentFinalHandoffs = pgTable("fulfillment_final_handoffs", {
  cartId: text("cart_id").primaryKey().references(() => fulfillmentCarts.cartId),
  deliveryGroupId: text("delivery_group_id").notNull().references(() => deliveryGroups.id),
  marketId: text("market_id").notNull(),
  buyerId: text("buyer_id").notNull(),
  custodyEventId: text("custody_event_id").notNull().references(() => custodyEvents.id),
  tripId: text("trip_id").references(() => fulfillmentTrips.id),
  action: text("action").notNull(),
  evidenceSnapshot: jsonb("evidence_snapshot").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  disputeAt: timestamp("dispute_at", { withTimezone: true }).notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("fulfillment_final_handoffs_due_idx").on(table.disputeAt, table.cartId),
  index("fulfillment_final_handoffs_group_idx").on(table.deliveryGroupId, table.occurredAt),
  index("fulfillment_final_handoffs_event_idx").on(table.custodyEventId),
  check("fulfillment_final_handoffs_action_valid", sql`${table.action} IN ('delivery', 'collection')`),
  check("fulfillment_final_handoffs_dispute_clock_valid", sql`${table.disputeAt} = ${table.occurredAt} + interval '30 minutes'`),
]);

export const fulfillmentOrderDisputes = pgTable("fulfillment_order_disputes", {
  id: text("id").primaryKey(),
  cartId: text("cart_id").notNull().references(() => fulfillmentCarts.cartId),
  openedBy: text("opened_by").notNull(),
  reason: text("reason").notNull(),
  evidenceRefs: text("evidence_refs").array().notNull(),
  status: text("status").notNull().default("open"),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
  resolution: jsonb("resolution"),
  resolvedBy: text("resolved_by"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  resolutionEvidenceRefs: text("resolution_evidence_refs").array(),
}, (table) => [
  uniqueIndex("fulfillment_order_disputes_one_open_cart_unique").on(table.cartId).where(sql`${table.status} = 'open'`),
  index("fulfillment_order_disputes_cart_status_idx").on(table.cartId, table.status, table.openedAt),
  check("fulfillment_order_disputes_status_valid", sql`${table.status} IN ('open', 'resolved')`),
  check("fulfillment_order_disputes_evidence_required", sql`array_length(${table.evidenceRefs}, 1) >= 1`),
  check("fulfillment_order_disputes_reason_valid", sql`btrim(${table.reason}) = ${table.reason} AND char_length(${table.reason}) BETWEEN 1 AND 2000`),
  check("fulfillment_order_disputes_resolution_shape", sql`(
    ${table.status} = 'open' AND ${table.resolution} IS NULL AND ${table.resolvedBy} IS NULL AND ${table.resolvedAt} IS NULL AND ${table.resolutionEvidenceRefs} IS NULL
  ) OR (
    ${table.status} = 'resolved' AND ${table.resolution} IS NOT NULL AND ${table.resolvedBy} IS NOT NULL AND ${table.resolvedAt} IS NOT NULL AND
    array_length(${table.resolutionEvidenceRefs}, 1) >= 1 AND ${table.resolvedAt} >= ${table.openedAt}
  )`),
]);

export const fulfillmentOrderSettlements = pgTable("fulfillment_order_settlements", {
  id: text("id").primaryKey(),
  cartId: text("cart_id").notNull().references(() => fulfillmentCarts.cartId),
  deliveryGroupId: text("delivery_group_id").notNull().references(() => deliveryGroups.id),
  marketId: text("market_id").notNull(),
  buyerId: text("buyer_id").notNull(),
  custodyEventId: text("custody_event_id").notNull().references(() => custodyEvents.id),
  tripId: text("trip_id").references(() => fulfillmentTrips.id),
  disputeId: text("dispute_id").references(() => fulfillmentOrderDisputes.id),
  buyerHoldKobo: bigint("buyer_hold_kobo", { mode: "number" }).notNull(),
  goodsKobo: bigint("goods_kobo", { mode: "number" }).notNull(),
  deliveryKobo: bigint("delivery_kobo", { mode: "number" }).notNull(),
  inputs: jsonb("inputs").notNull(),
  outcome: jsonb("outcome").notNull(),
  providerLegs: jsonb("provider_legs").notNull(),
  refundRequest: jsonb("refund_request"),
  evidenceSnapshot: jsonb("evidence_snapshot").notNull(),
  disputeResolutionSnapshot: jsonb("dispute_resolution_snapshot"),
  policySnapshot: jsonb("policy_snapshot").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("fulfillment_order_settlements_cart_unique").on(table.cartId),
  index("fulfillment_order_settlements_group_idx").on(table.deliveryGroupId, table.createdAt),
  index("fulfillment_order_settlements_market_idx").on(table.marketId, table.createdAt),
  check("fulfillment_order_settlements_amounts_valid", sql`${table.buyerHoldKobo} >= 0 AND ${table.goodsKobo} >= 0 AND ${table.deliveryKobo} >= 0 AND ${table.buyerHoldKobo} >= ${table.goodsKobo} + ${table.deliveryKobo}`),
]);

export const fulfillmentOrderLedgerEntries = pgTable("fulfillment_order_ledger_entries", {
  id: text("id").primaryKey(),
  settlementId: text("settlement_id").notNull().references(() => fulfillmentOrderSettlements.id),
  account: text("account").notNull(),
  partyId: text("party_id"),
  debitKobo: bigint("debit_kobo", { mode: "number" }).notNull().default(0),
  creditKobo: bigint("credit_kobo", { mode: "number" }).notNull().default(0),
  memo: text("memo").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("fulfillment_order_ledger_settlement_idx").on(table.settlementId),
  index("fulfillment_order_ledger_account_party_idx").on(table.account, table.partyId),
  check("fulfillment_order_ledger_account_valid", sql`${table.account} IN ('buyer_capture', 'seller_payable', 'platform_revenue', 'buyer_refund')`),
  check("fulfillment_order_ledger_single_sided", sql`(${table.debitKobo} > 0) <> (${table.creditKobo} > 0)`),
  check("fulfillment_order_ledger_amounts_nonnegative", sql`${table.debitKobo} >= 0 AND ${table.creditKobo} >= 0`),
]);
