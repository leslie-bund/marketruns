import { sql } from "drizzle-orm";
import { boolean, check, doublePrecision, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { deliveryGroups, fulfillmentTrips, logisticsNetworkPoints, secondMileLoads } from "./fulfillment.js";

export const logisticsRouteRestrictions = pgTable("logistics_route_restrictions", {
  id: text("id").primaryKey(),
  originPointId: text("origin_point_id").notNull().references(() => logisticsNetworkPoints.id),
  destinationPointId: text("destination_point_id").notNull().references(() => logisticsNetworkPoints.id),
  reason: text("reason").notNull(),
  active: boolean("active").notNull().default(true),
  effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
  effectiveTo: timestamp("effective_to", { withTimezone: true }),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("logistics_route_restrictions_one_active_pair_unique").on(table.originPointId, table.destinationPointId).where(sql`${table.active} = true`),
  index("logistics_route_restrictions_active_idx").on(table.active, table.effectiveFrom, table.effectiveTo),
  check("logistics_route_restrictions_endpoints_differ", sql`${table.originPointId} <> ${table.destinationPointId}`),
  check("logistics_route_restrictions_reason_valid", sql`btrim(${table.reason}) = ${table.reason} AND char_length(${table.reason}) BETWEEN 1 AND 2000`),
  check("logistics_route_restrictions_effective_range_valid", sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} > ${table.effectiveFrom}`),
]);

export const marketPalletPolicies = pgTable("market_pallet_policies", {
  marketId: text("market_id").primaryKey(),
  maxWeightKg: doublePrecision("max_weight_kg").notNull(),
  maxVolumeCm3: doublePrecision("max_volume_cm3").notNull(),
  maxCartCount: integer("max_cart_count"),
  maxBagCount: integer("max_bag_count"),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check("market_pallet_policies_weight_valid", sql`${table.maxWeightKg} > 0`),
  check("market_pallet_policies_volume_valid", sql`${table.maxVolumeCm3} > 0`),
  check("market_pallet_policies_counts_valid", sql`(${table.maxCartCount} IS NULL OR ${table.maxCartCount} > 0) AND (${table.maxBagCount} IS NULL OR ${table.maxBagCount} > 0)`),
]);

export const executionPlans = pgTable("execution_plans", {
  id: text("id").notNull(),
  version: integer("version").notNull(),
  originPointId: text("origin_point_id").notNull().references(() => logisticsNetworkPoints.id),
  deliveryGroupId: text("delivery_group_id").references(() => deliveryGroups.id),
  tripId: text("trip_id"),
  status: text("status").notNull().default("draft"),
  reason: text("reason").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.id, table.version] }),
  index("execution_plans_status_created_idx").on(table.status, table.createdAt),
  index("execution_plans_delivery_group_idx").on(table.deliveryGroupId, table.createdAt),
  check("execution_plans_version_positive", sql`${table.version} > 0`),
  check("execution_plans_status_valid", sql`${table.status} IN ('draft', 'approved', 'offered', 'assigned', 'in-progress', 'completed', 'cancelled')`),
  check("execution_plans_reason_valid", sql`btrim(${table.reason}) = ${table.reason} AND char_length(${table.reason}) BETWEEN 1 AND 2000`),
]);

export const runnerContractHistory = pgTable("runner_contract_history", {
  id: text("id").notNull(),
  version: integer("version").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.id, table.version] }),
  index("runner_contract_history_runner_created_idx").on(table.id, table.createdAt),
  check("runner_contract_history_version_positive", sql`${table.version} > 0`),
]);

export const fulfillmentTripPallets = pgTable("fulfillment_trip_pallets", {
  tripId: text("trip_id").notNull().references(() => fulfillmentTrips.id, { onDelete: "cascade" }),
  loadId: text("load_id").notNull().references(() => secondMileLoads.id),
  sequence: integer("sequence").notNull(),
}, (table) => [
  primaryKey({ columns: [table.tripId, table.loadId] }),
  uniqueIndex("fulfillment_trip_pallets_sequence_unique").on(table.tripId, table.sequence),
  index("fulfillment_trip_pallets_load_idx").on(table.loadId),
  check("fulfillment_trip_pallets_sequence_positive", sql`${table.sequence} > 0`),
]);

export const executionPlanApprovals = pgTable("execution_plan_approvals", {
  planId: text("plan_id").notNull(),
  version: integer("version").notNull(),
  pointId: text("point_id").notNull().references(() => logisticsNetworkPoints.id),
  approvedBy: text("approved_by").notNull(),
  approvedAt: timestamp("approved_at", { withTimezone: true }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.planId, table.version, table.pointId] }),
  index("execution_plan_approvals_point_idx").on(table.pointId, table.approvedAt),
  check("execution_plan_approvals_version_positive", sql`${table.version} > 0`),
]);
