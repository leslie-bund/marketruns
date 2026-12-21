import { Hono, type Context } from "hono";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { assessStorageOverstay, STORAGE_OVERSTAY_PERIOD_MS, type DeclaredBag, type StorageQuoteInput } from "@market-runs/domain";
import { demurrageAssessments, sellerPenalties } from "../../../../infra/drizzle/logistics-governance.js";
import { fulfillmentOutbox as outboxTable } from "../../../../infra/drizzle/fulfillment.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { requireOpsFinance } from "../ops-console/auth.js";
import type { Env } from "../config/env.js";
import { edgeRedis } from "../config/redis.js";
import { createLogisticsDatabase, type LogisticsDatabase } from "./db.js";
import { afterLogisticsCommit, type LogisticsInvalidationRuntime } from "./repository.js";
import {
  parseSqlJson as parsed,
  readSqlRows as readRows,
  sqlMillis as millis,
  sqlNumber as numeric,
  sqlText as text,
  type SqlRow as Row,
} from "./sql-readers.js";

const IdSchema = z.string().trim().min(1).max(200);

export const SellerPenaltyMutationSchema = z.object({
  id: IdSchema.optional(),
  sellerId: IdSchema,
  marketId: IdSchema,
  discrepancyId: IdSchema.optional(),
  amountKobo: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  reason: z.string().trim().min(1).max(2000),
  evidenceRefs: z.array(z.string().trim().min(1).max(2048)).min(1).max(20),
}).strict();

export interface SellerPenaltyEntry {
  id: string;
  sellerId: string;
  marketId: string;
  discrepancyId: string | null;
  amountKobo: number;
  reason: string;
  evidenceRefs: string[];
  reviewedBy: string;
  reviewedAt: Date;
  createdAt: Date;
}

export interface SellerPenaltyRecord extends SellerPenaltyEntry {
  idempotent: boolean;
}

export interface DemurrageAssessmentRecord {
  id: string;
  deliveryGroupId: string;
  periodStart: number;
  periodEnd: number;
  amountKobo: number;
  status: "outstanding" | "paid" | "waived";
  calculationSnapshot: unknown;
  assessedAt: number;
}

export interface DemurrageSyncResult {
  groupsExamined: number;
  assessmentsCommitted: number;
  assessedKobo: number;
}

export interface GovernanceStore {
  recordSellerPenalty(entry: SellerPenaltyEntry): Promise<SellerPenaltyRecord>;
  listSellerPenalties(): Promise<SellerPenaltyEntry[]>;
  syncDemurrage(now: Date): Promise<DemurrageSyncResult>;
  listDemurrageAssessments(): Promise<DemurrageAssessmentRecord[]>;
}

export class GovernanceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "GovernanceError";
  }
}

export class LogisticsGovernanceService {
  constructor(private readonly store: GovernanceStore, private readonly now: () => number = Date.now) {}

  recordSellerPenalty(operatorId: string, input: z.input<typeof SellerPenaltyMutationSchema>) {
    const value = SellerPenaltyMutationSchema.parse(input);
    const at = new Date(this.now());
    return this.store.recordSellerPenalty({
      id: value.id ?? `seller-penalty:${crypto.randomUUID()}`,
      sellerId: value.sellerId,
      marketId: value.marketId,
      discrepancyId: value.discrepancyId ?? null,
      amountKobo: value.amountKobo,
      reason: value.reason,
      evidenceRefs: value.evidenceRefs,
      reviewedBy: operatorId,
      reviewedAt: at,
      createdAt: at,
    });
  }

  sellerPenalties() { return this.store.listSellerPenalties(); }
  demurrageAssessments() { return this.store.listDemurrageAssessments(); }
}

export function runDemurrageScheduler(store: GovernanceStore, now = new Date()): Promise<DemurrageSyncResult> {
  return store.syncDemurrage(now);
}

function penaltyView(row: Row): SellerPenaltyEntry {
  return {
    id: text(row.id), sellerId: text(row.seller_id), marketId: text(row.market_id),
    discrepancyId: row.discrepancy_id === null ? null : text(row.discrepancy_id),
    amountKobo: numeric(row.amount_kobo), reason: text(row.reason), evidenceRefs: parsed(row.evidence_refs as string[]),
    reviewedBy: text(row.reviewed_by), reviewedAt: new Date(millis(row.reviewed_at)), createdAt: new Date(millis(row.created_at)),
  };
}

function samePenalty(left: Row, right: SellerPenaltyEntry): boolean {
  return text(left.seller_id) === right.sellerId && text(left.market_id) === right.marketId &&
    (left.discrepancy_id === null ? null : text(left.discrepancy_id)) === right.discrepancyId &&
    numeric(left.amount_kobo) === right.amountKobo && text(left.reason) === right.reason &&
    JSON.stringify(parsed(left.evidence_refs)) === JSON.stringify(right.evidenceRefs);
}

function storageAssessment(cartQuotes: Row[], periodStart: number, periodEnd: number, deliveryGroupId: string) {
  let amountKobo = 0;
  const cartQuoteIds: string[] = [];
  for (const quote of cartQuotes) {
    const snapshot = parsed((quote.snapshot ?? {}) as Row);
    const pricingInput = parsed((snapshot.pricingInput ?? {}) as Row);
    const storage = parsed(pricingInput.storage) as Omit<StorageQuoteInput, "bags"> | null | undefined;
    const bags = pricingInput.bags as DeclaredBag[] | undefined;
    if (!storage || !Array.isArray(bags)) throw new GovernanceError(409, "storage-snapshot-invalid", `Delivery Group ${deliveryGroupId} has an invalid storage snapshot`);
    amountKobo += assessStorageOverstay({ ...storage, bags, periodStart, periodEnd }).amountKobo;
    cartQuoteIds.push(text(quote.quoteId ?? quote.quote_id));
  }
  if (!Number.isSafeInteger(amountKobo) || amountKobo < 0) throw new GovernanceError(409, "demurrage-amount-invalid", "Demurrage assessment exceeds integer-kobo limits");
  return { amountKobo, cartQuoteIds };
}

export class PostgresGovernanceStore implements GovernanceStore {
  constructor(
    private readonly db: LogisticsDatabase,
    private readonly redis?: LogisticsInvalidationRuntime | null,
  ) {}

  async recordSellerPenalty(entry: SellerPenaltyEntry): Promise<SellerPenaltyRecord> {
    return this.db.transaction(async (tx) => {
      const inserted = await tx.insert(sellerPenalties).values(entry).onConflictDoNothing().returning({ id: sellerPenalties.id });
      const rows = await readRows(tx, sql`SELECT * FROM seller_penalties WHERE id = ${entry.id} LIMIT 1`);
      const existing = rows[0];
      if (!existing) throw new GovernanceError(503, "seller-penalty-unavailable", "Seller Penalty could not be read after review");
      if (inserted.length === 0 && !samePenalty(existing, entry)) {
        throw new GovernanceError(409, "seller-penalty-conflict", "Seller Penalty id is already bound to different review facts");
      }
      return { ...penaltyView(existing), idempotent: inserted.length === 0 };
    });
  }

  async listSellerPenalties(): Promise<SellerPenaltyEntry[]> {
    const rows = await readRows(this.db, sql`SELECT * FROM seller_penalties ORDER BY reviewed_at DESC LIMIT 500`);
    return rows.map(penaltyView);
  }

  async listDemurrageAssessments(): Promise<DemurrageAssessmentRecord[]> {
    const rows = await readRows(this.db, sql`SELECT * FROM demurrage_assessments ORDER BY assessed_at DESC LIMIT 500`);
    return rows.map((value) => {
      return {
        id: text(value.id), deliveryGroupId: text(value.delivery_group_id),
        periodStart: millis(value.period_start), periodEnd: millis(value.period_end), amountKobo: numeric(value.amount_kobo),
        status: text(value.status) as DemurrageAssessmentRecord["status"], calculationSnapshot: parsed(value.calculation_snapshot),
        assessedAt: millis(value.assessed_at),
      };
    });
  }

  async syncDemurrage(now: Date): Promise<DemurrageSyncResult> {
    let groupIds: string[] = [];
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const groups = await readRows(tx, sql`
        SELECT dg.*, (
          SELECT MAX(handoff.occurred_at) FROM fulfillment_final_handoffs handoff
          WHERE handoff.delivery_group_id = dg.id
        ) AS final_handoff_at
        FROM delivery_groups dg
        WHERE dg.mode = 'collection' AND dg.locked_at IS NOT NULL
          AND COALESCE(dg.prepaid_storage_ends_at, dg.locked_at + interval '24 hours') < ${now.toISOString()}::timestamptz
        ORDER BY dg.locked_at, dg.id
        LIMIT 100
        FOR UPDATE
      `);
      groupIds = groups.map((group) => text(group.id));
      let assessmentsCommitted = 0;
      let assessedKobo = 0;
      for (const group of groups) {
        const deliveryGroupId = text(group.id);
        const lockedAt = millis(group.locked_at);
        const prepaidEndsAt = group.prepaid_storage_ends_at === null ? lockedAt + STORAGE_OVERSTAY_PERIOD_MS : millis(group.prepaid_storage_ends_at);
        const finalHandoffAt = group.final_handoff_at === null ? null : millis(group.final_handoff_at);
        const chargeThrough = Math.min(now.getTime(), finalHandoffAt ?? now.getTime());
        const periodCount = Math.max(0, Math.ceil((chargeThrough - prepaidEndsAt) / STORAGE_OVERSTAY_PERIOD_MS));
        const charges = parsed((group.charge_snapshot ?? {}) as Record<string, unknown>);
        const cartQuotes = Array.isArray(charges.cartQuotes) ? charges.cartQuotes as Row[] : [];
        if (cartQuotes.length === 0) throw new GovernanceError(409, "storage-snapshot-missing", `Delivery Group ${deliveryGroupId} has no paid storage snapshots`);
        for (let period = 0; period < periodCount; period += 1) {
          const periodStart = prepaidEndsAt + period * STORAGE_OVERSTAY_PERIOD_MS;
          const periodEnd = periodStart + STORAGE_OVERSTAY_PERIOD_MS;
          const { amountKobo, cartQuoteIds } = storageAssessment(cartQuotes, periodStart, periodEnd, deliveryGroupId);
          if (amountKobo === 0) continue;
          const id = `demurrage:${deliveryGroupId}:${periodStart}`;
          const inserted = await tx.insert(demurrageAssessments).values({
            id, deliveryGroupId, periodStart: new Date(periodStart), periodEnd: new Date(periodEnd), amountKobo,
            status: "outstanding", calculationSnapshot: { includedHours: 24, cartQuoteIds, dailyAmountKobo: amountKobo },
            assessedAt: now, createdAt: now,
          }).onConflictDoNothing().returning({ id: demurrageAssessments.id });
          if (inserted.length === 0) continue;
          assessmentsCommitted += 1;
          assessedKobo += amountKobo;
          await tx.insert(outboxTable).values({
            id: `outbox:${id}`, aggregateType: "delivery-group", aggregateId: deliveryGroupId,
            eventType: "logistics.demurrage.assessed", dedupeKey: `logistics.demurrage.assessed:${id}`,
            payload: { assessmentId: id, deliveryGroupId, periodStart, periodEnd, amountKobo },
            status: "pending", availableAt: now, createdAt: now,
          });
        }
        await tx.execute(sql`
          UPDATE delivery_groups AS target SET
            collection_available_from = COALESCE(target.collection_available_from, target.locked_at),
            prepaid_storage_ends_at = COALESCE(target.prepaid_storage_ends_at, target.locked_at + interval '24 hours'),
            outstanding_demurrage_kobo = totals.total,
            action_state = CASE WHEN totals.total > 0 THEN 'awaiting-demurrage-payment' ELSE target.action_state END,
            updated_at = ${now.toISOString()}::timestamptz
          FROM (
            SELECT COALESCE(SUM(amount_kobo), 0) AS total FROM demurrage_assessments
            WHERE delivery_group_id = ${deliveryGroupId} AND status = 'outstanding'
          ) AS totals
          WHERE target.id = ${deliveryGroupId}
        `);
      }
      return { groupsExamined: groups.length, assessmentsCommitted, assessedKobo };
    }), () => ({ groupIds }));
  }
}

export interface GovernanceRouteOptions {
  store?: GovernanceStore;
  now?: () => number;
}

type GovernanceContext = Context<{ Bindings: Env }>;

function failure(error: unknown): Response {
  if (error instanceof GovernanceError) return errorResponse(error.status, error.code, error.message);
  if (error instanceof z.ZodError) return errorResponse(400, "invalid-request", "Request failed validation", { issues: error.issues });
  return errorResponse(503, "logistics-governance-unavailable", error instanceof Error ? error.message : String(error));
}

function handle(options: GovernanceRouteOptions, handler: (c: GovernanceContext, service: LogisticsGovernanceService) => Promise<Response>) {
  return async (c: GovernanceContext): Promise<Response> => {
    let resources: ReturnType<typeof createLogisticsDatabase> | undefined;
    try {
      const store = options.store ?? new PostgresGovernanceStore((resources = createLogisticsDatabase(c.env)).db, edgeRedis(c.env));
      return await handler(c, new LogisticsGovernanceService(store, options.now));
    } catch (error) {
      return failure(error);
    } finally {
      if (resources) await resources.client.end().catch(() => undefined);
    }
  };
}

export function opsGovernanceRoutes(options: GovernanceRouteOptions = {}): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.get("/seller-penalties", handle(options, async (_c, service) => jsonResponse({ penalties: await service.sellerPenalties() })));
  app.post("/seller-penalties", requireOpsFinance(), handle(options, async (c, service) => {
    const identity = c.get("opsIdentity");
    if (!identity) throw new GovernanceError(401, "unauthenticated", "Existing Ops authentication is required");
    const result = await service.recordSellerPenalty(identity.id, await c.req.json().catch(() => null));
    return jsonResponse(result, result.idempotent ? 200 : 201);
  }));
  app.get("/demurrage-assessments", handle(options, async (_c, service) => jsonResponse({ assessments: await service.demurrageAssessments() })));
  return app;
}
