import { bigint, check, index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { deliveryGroups, packagingDiscrepancies } from "./fulfillment.js";

export const sellerPenalties = pgTable("seller_penalties", {
  id: text("id").primaryKey(),
  sellerId: text("seller_id").notNull(),
  marketId: text("market_id").notNull(),
  discrepancyId: text("discrepancy_id").references(() => packagingDiscrepancies.id),
  amountKobo: bigint("amount_kobo", { mode: "number" }).notNull(),
  reason: text("reason").notNull(),
  evidenceRefs: text("evidence_refs").array().notNull(),
  reviewedBy: text("reviewed_by").notNull(),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("seller_penalties_seller_reviewed_idx").on(table.sellerId, table.reviewedAt),
  index("seller_penalties_market_reviewed_idx").on(table.marketId, table.reviewedAt),
  uniqueIndex("seller_penalties_discrepancy_unique").on(table.discrepancyId).where(sql`${table.discrepancyId} IS NOT NULL`),
  check("seller_penalties_amount_positive", sql`${table.amountKobo} > 0`),
  check("seller_penalties_reason_valid", sql`btrim(${table.reason}) = ${table.reason} AND char_length(${table.reason}) BETWEEN 1 AND 2000`),
  check("seller_penalties_evidence_required", sql`array_length(${table.evidenceRefs}, 1) >= 1`),
  check("seller_penalties_review_valid", sql`${table.reviewedAt} <= ${table.createdAt}`),
]);

export const demurrageAssessments = pgTable("demurrage_assessments", {
  id: text("id").primaryKey(),
  deliveryGroupId: text("delivery_group_id").notNull().references(() => deliveryGroups.id),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
  amountKobo: bigint("amount_kobo", { mode: "number" }).notNull(),
  status: text("status").notNull().default("outstanding"),
  calculationSnapshot: jsonb("calculation_snapshot").notNull(),
  assessedAt: timestamp("assessed_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("demurrage_assessments_group_period_unique").on(table.deliveryGroupId, table.periodStart),
  index("demurrage_assessments_group_status_idx").on(table.deliveryGroupId, table.status),
  check("demurrage_assessments_period_valid", sql`${table.periodEnd} = ${table.periodStart} + interval '24 hours'`),
  check("demurrage_assessments_amount_positive", sql`${table.amountKobo} > 0`),
  check("demurrage_assessments_status_valid", sql`${table.status} IN ('outstanding', 'paid', 'waived')`),
  check("demurrage_assessments_assessment_valid", sql`${table.assessedAt} >= ${table.periodStart}`),
]);
