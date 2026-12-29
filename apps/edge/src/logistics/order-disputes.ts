import { Hono, type Context, type MiddlewareHandler } from "hono";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Env } from "../config/env.js";
import { edgeRedis } from "../config/redis.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { participant, requireTransactionRole } from "../app/middleware/participant.js";
import { requireOpsRole } from "../ops-console/auth.js";
import { createLogisticsDatabase, logisticsDatabaseConfigured, type LogisticsDatabase } from "./db.js";
import {
  DrizzleFinalOrderStore,
  FinalOrderSettlementError,
  openFinalOrderDispute,
  resolveFinalOrderDispute,
  type FinalOrderDisputeResolution,
  type FinalOrderStore,
} from "./order-settlement.js";

const IdSchema = z.string().trim().min(1).max(200);
const EvidenceRefsSchema = z.array(z.string().trim().min(1).max(2048)).min(1).max(20);
const OpenDisputeSchema = z.object({
  disputeId: IdSchema.optional(),
  reason: z.string().trim().min(1).max(2000),
  evidenceRefs: EvidenceRefsSchema,
}).strict();
const ResolutionSchema = z.object({
  mode: z.enum(["completed", "aborted", "disputed", "expired"]),
  completedSellerIds: z.array(IdSchema).max(100).optional(),
  ambiguous: z.boolean().optional(),
  requestedPlatformLossKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  noWork: z.boolean().optional(),
  statutoryRemedy: z.boolean().optional(),
}).strict();
const ResolveDisputeSchema = z.object({
  resolution: ResolutionSchema,
  reason: z.string().trim().min(1).max(2000),
  evidenceRefs: EvidenceRefsSchema,
}).strict();
const ListQuerySchema = z.object({
  cartId: IdSchema.optional(),
  marketId: IdSchema.optional(),
  groupId: IdSchema.optional(),
  status: z.enum(["open", "resolved"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
}).strict();

export interface OrderDisputeCartRecord {
  cartId: string;
  deliveryGroupId: string;
  marketId: string;
  buyerId: string;
  settlementId: string | null;
}

export interface OrderDisputeRecord {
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
  resolution: FinalOrderDisputeResolution | null;
  resolvedBy: string | null;
  resolvedAt: number | null;
  resolutionEvidenceRefs: string[] | null;
  settlementId: string | null;
}

export interface OrderDisputeListQuery {
  cartId?: string | undefined;
  marketId?: string | undefined;
  groupId?: string | undefined;
  status?: "open" | "resolved" | undefined;
  limit: number;
  offset: number;
}

export interface OrderDisputeDirectory {
  cart(cartId: string): Promise<OrderDisputeCartRecord | null>;
  disputeById(disputeId: string): Promise<OrderDisputeRecord | null>;
  openForCart(cartId: string): Promise<OrderDisputeRecord | null>;
  latestResolvedForCart(cartId: string): Promise<OrderDisputeRecord | null>;
  listDisputes(query: OrderDisputeListQuery): Promise<{ items: OrderDisputeRecord[]; total: number }>;
  listSettlements(query: OrderDisputeListQuery): Promise<{ items: Array<Record<string, unknown>>; total: number }>;
  listLedger(query: OrderDisputeListQuery): Promise<{ items: Array<Record<string, unknown>>; total: number }>;
}

export interface OrderDisputeRouteOptions {
  store?: FinalOrderStore;
  directory?: OrderDisputeDirectory;
  now?: () => number;
  id?: () => string;
}

export type OrderDisputeHonoEnvironment = { Bindings: Env };
type OrderDisputeContext = Context<OrderDisputeHonoEnvironment>;
type Dependencies = { store: FinalOrderStore; directory: OrderDisputeDirectory };

class RouteError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function failure(error: unknown): Response {
  if (error instanceof RouteError) return errorResponse(error.status, error.code, error.message);
  if (error instanceof FinalOrderSettlementError) return errorResponse(422, error.code, error.message);
  if (error instanceof z.ZodError) return errorResponse(400, "invalid-request", "Request failed validation", { issues: error.issues });
  return errorResponse(503, "logistics-unavailable", error instanceof Error ? error.message : String(error));
}

function withDependencies(options: OrderDisputeRouteOptions, handler: (c: OrderDisputeContext, dependencies: Dependencies) => Promise<Response>) {
  return async (c: OrderDisputeContext): Promise<Response> => {
    let resources: ReturnType<typeof createLogisticsDatabase> | undefined;
    try {
      let store = options.store;
      let directory = options.directory;
      if (!store || !directory) {
        if (!logisticsDatabaseConfigured(c.env)) {
          return errorResponse(503, "logistics-database-unconfigured", "Configure HYPERDRIVE or local DATABASE_URL for final-order disputes");
        }
        resources = createLogisticsDatabase(c.env);
        store = new DrizzleFinalOrderStore(resources.db, edgeRedis(c.env));
        directory = new DrizzleOrderDisputeDirectory(resources.db);
      }
      return await handler(c, { store, directory });
    } catch (error) {
      return failure(error);
    } finally {
      if (resources) await resources.client.end().catch(() => undefined);
    }
  };
}

const participantAuthenticated: MiddlewareHandler<OrderDisputeHonoEnvironment> = async (c, next) => {
  const who = c.get("participant");
  if (!who || who.source === "anonymous" || who.source === "unauthenticated") {
    return errorResponse(401, "unauthorized", "An authenticated Participant is required");
  }
  await next();
};

const buyerOnly: MiddlewareHandler<OrderDisputeHonoEnvironment> = async (c, next) => {
  const denied = await requireTransactionRole(c, "buyer");
  if (denied) return denied;
  await next();
};

const opsAuthenticated: MiddlewareHandler<OrderDisputeHonoEnvironment> = async (c, next) => {
  const identity = c.get("opsIdentity");
  if (!identity) return errorResponse(401, "unauthenticated", "Existing Ops authentication is required");
  if (identity.mustChangePassword) return errorResponse(403, "password-change-required", "Change the bootstrap password before using logistics");
  await next();
};

function pathParam(c: OrderDisputeContext, name: string): string {
  return IdSchema.parse(c.req.param(name));
}

async function jsonBody<T>(c: OrderDisputeContext, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(await c.req.json().catch(() => null));
}

function disputeView(dispute: OrderDisputeRecord, idempotent = false) {
  return {
    disputeId: dispute.id,
    cartId: dispute.cartId,
    deliveryGroupId: dispute.deliveryGroupId,
    marketId: dispute.marketId,
    status: dispute.status,
    postSettlement: dispute.settlementId !== null,
    settlementId: dispute.settlementId,
    settlementUnchanged: dispute.settlementId !== null,
    idempotent,
  };
}

function sameOpenRequest(dispute: OrderDisputeRecord, input: z.infer<typeof OpenDisputeSchema>, buyerId: string): boolean {
  return dispute.openedBy === buyerId && dispute.reason === input.reason && canonicalJson(dispute.evidenceRefs) === canonicalJson(input.evidenceRefs);
}

export function fulfillmentOrderDisputeRoutes(options: OrderDisputeRouteOptions = {}): Hono<OrderDisputeHonoEnvironment> {
  const app = new Hono<OrderDisputeHonoEnvironment>();
  app.use("*", participant());
  app.use("*", participantAuthenticated);
  app.post("/delivery-groups/:groupId/carts/:cartId/dispute", buyerOnly, withDependencies(options, async (c, { store, directory }) => {
    const groupId = pathParam(c, "groupId");
    const cartId = pathParam(c, "cartId");
    const input = await jsonBody(c, OpenDisputeSchema);
    const buyerId = c.get("participant").id;
    const cart = await directory.cart(cartId);
    if (!cart || cart.deliveryGroupId !== groupId) throw new RouteError(404, "cart-not-found", "Cart was not found in this Delivery Group");
    if (cart.buyerId !== buyerId) throw new RouteError(403, "cart-forbidden", "Only the Cart Buyer can open a dispute");
    if (input.disputeId) {
      const existing = await directory.disputeById(input.disputeId);
      if (existing) {
        if (existing.cartId !== cartId || !sameOpenRequest(existing, input, buyerId)) {
          throw new RouteError(409, "dispute-id-conflict", "Dispute id already names a different complaint");
        }
        return jsonResponse(disputeView(existing, true));
      }
    }
    const open = await directory.openForCart(cartId);
    if (open) {
      if (sameOpenRequest(open, input, buyerId)) return jsonResponse(disputeView(open, true));
      throw new RouteError(409, "dispute-already-open", "This Cart already has an open dispute");
    }
    const disputeId = input.disputeId ?? (options.id ?? crypto.randomUUID)();
    await openFinalOrderDispute(store, {
      id: disputeId,
      cartId,
      openedBy: buyerId,
      reason: input.reason,
      evidenceRefs: input.evidenceRefs,
      openedAt: (options.now ?? Date.now)(),
    });
    const stored = await directory.disputeById(disputeId);
    if (!stored) throw new Error("Dispute was not readable after its durable write");
    return jsonResponse(disputeView(stored), 201);
  }));
  return app;
}

export function opsFinalOrderRoutes(options: OrderDisputeRouteOptions = {}): Hono<OrderDisputeHonoEnvironment> {
  const app = new Hono<OrderDisputeHonoEnvironment>();
  app.use("*", opsAuthenticated);

  app.get("/final-order-disputes", withDependencies(options, async (c, { directory }) => {
    const query = ListQuerySchema.parse(c.req.query());
    return jsonResponse(await directory.listDisputes(query));
  }));
  app.get("/final-order-settlements", withDependencies(options, async (c, { directory }) => {
    const query = ListQuerySchema.parse(c.req.query());
    return jsonResponse(await directory.listSettlements(query));
  }));
  app.get("/final-order-ledger", withDependencies(options, async (c, { directory }) => {
    const query = ListQuerySchema.parse(c.req.query());
    return jsonResponse(await directory.listLedger(query));
  }));
  app.post("/final-order-disputes/:cartId/resolution", requireOpsRole("admin"), withDependencies(options, async (c, { store, directory }) => {
    const cartId = pathParam(c, "cartId");
    const input = await jsonBody(c, ResolveDisputeSchema);
    const cart = await directory.cart(cartId);
    if (!cart) throw new RouteError(404, "cart-not-found", "Final-order Cart was not found");
    const actor = c.get("opsIdentity").id;
    const resolution: FinalOrderDisputeResolution = {
      mode: input.resolution.mode,
      reason: input.reason,
      ...(input.resolution.completedSellerIds !== undefined ? { completedSellerIds: input.resolution.completedSellerIds } : {}),
      ...(input.resolution.ambiguous !== undefined ? { ambiguous: input.resolution.ambiguous } : {}),
      ...(input.resolution.requestedPlatformLossKobo !== undefined ? { requestedPlatformLossKobo: input.resolution.requestedPlatformLossKobo } : {}),
      ...(input.resolution.noWork !== undefined ? { noWork: input.resolution.noWork } : {}),
      ...(input.resolution.statutoryRemedy !== undefined ? { statutoryRemedy: input.resolution.statutoryRemedy } : {}),
    };
    const open = await directory.openForCart(cartId);
    if (!open) {
      const resolved = await directory.latestResolvedForCart(cartId);
      if (resolved && resolved.resolvedBy === actor && canonicalJson(resolved.resolution) === canonicalJson(resolution) && canonicalJson(resolved.resolutionEvidenceRefs) === canonicalJson(input.evidenceRefs)) {
        return jsonResponse(disputeView(resolved, true));
      }
      throw new RouteError(409, "no-open-dispute", "Cart has no open dispute to resolve");
    }
    await resolveFinalOrderDispute(store, {
      disputeId: open.id,
      resolution,
      resolvedBy: actor,
      resolvedAt: (options.now ?? Date.now)(),
      resolutionEvidenceRefs: input.evidenceRefs,
    });
    const stored = await directory.disputeById(open.id);
    if (!stored || stored.status !== "resolved") throw new Error("Resolved dispute was not readable after its durable write");
    return jsonResponse(disputeView(stored));
  }));
  return app;
}

type Row = Record<string, unknown>;
async function rows(db: LogisticsDatabase, query: ReturnType<typeof sql>): Promise<Row[]> {
  const result = await db.execute(query);
  return Array.isArray(result) ? result as Row[] : Array.from(result as unknown as Iterable<Row>);
}
async function one(db: LogisticsDatabase, query: ReturnType<typeof sql>): Promise<Row | null> {
  return (await rows(db, query))[0] ?? null;
}
function parsed<T>(value: T): T { return typeof value === "string" ? JSON.parse(value) as T : value; }
function millis(value: unknown): number | null { return value === null || value === undefined ? null : value instanceof Date ? value.getTime() : new Date(String(value)).getTime(); }

function disputeFromRow(row: Row): OrderDisputeRecord {
  return {
    id: String(row.id), cartId: String(row.cart_id), deliveryGroupId: String(row.delivery_group_id),
    marketId: String(row.market_id), buyerId: String(row.buyer_id), openedBy: String(row.opened_by),
    reason: String(row.reason), evidenceRefs: row.evidence_refs as string[], status: row.status as "open" | "resolved",
    openedAt: millis(row.opened_at)!, resolution: row.resolution === null ? null : parsed(row.resolution) as FinalOrderDisputeResolution,
    resolvedBy: row.resolved_by === null ? null : String(row.resolved_by), resolvedAt: millis(row.resolved_at),
    resolutionEvidenceRefs: row.resolution_evidence_refs === null ? null : row.resolution_evidence_refs as string[],
    settlementId: row.settlement_id === null ? null : String(row.settlement_id),
  };
}

const DISPUTE_SELECT = sql`
  SELECT d.*, c.delivery_group_id, c.market_id, c.buyer_id, s.id AS settlement_id
  FROM fulfillment_order_disputes d
  JOIN fulfillment_carts c ON c.cart_id = d.cart_id
  LEFT JOIN fulfillment_order_settlements s ON s.cart_id = d.cart_id
`;

export class DrizzleOrderDisputeDirectory implements OrderDisputeDirectory {
  constructor(private readonly db: LogisticsDatabase) {}

  async cart(cartId: string): Promise<OrderDisputeCartRecord | null> {
    const row = await one(this.db, sql`
      SELECT c.cart_id, c.delivery_group_id, c.market_id, c.buyer_id, s.id AS settlement_id
      FROM fulfillment_carts c LEFT JOIN fulfillment_order_settlements s ON s.cart_id = c.cart_id
      WHERE c.cart_id = ${cartId} LIMIT 1
    `);
    return row ? {
      cartId: String(row.cart_id), deliveryGroupId: String(row.delivery_group_id), marketId: String(row.market_id),
      buyerId: String(row.buyer_id), settlementId: row.settlement_id === null ? null : String(row.settlement_id),
    } : null;
  }

  async disputeById(disputeId: string): Promise<OrderDisputeRecord | null> {
    const row = await one(this.db, sql`${DISPUTE_SELECT} WHERE d.id = ${disputeId} LIMIT 1`);
    return row ? disputeFromRow(row) : null;
  }

  async openForCart(cartId: string): Promise<OrderDisputeRecord | null> {
    const row = await one(this.db, sql`${DISPUTE_SELECT} WHERE d.cart_id = ${cartId} AND d.status = 'open' ORDER BY d.opened_at DESC, d.id DESC LIMIT 1`);
    return row ? disputeFromRow(row) : null;
  }

  async latestResolvedForCart(cartId: string): Promise<OrderDisputeRecord | null> {
    const row = await one(this.db, sql`${DISPUTE_SELECT} WHERE d.cart_id = ${cartId} AND d.status = 'resolved' ORDER BY d.resolved_at DESC, d.id DESC LIMIT 1`);
    return row ? disputeFromRow(row) : null;
  }

  async listDisputes(query: OrderDisputeListQuery) {
    const where = sql`
      WHERE (${query.cartId ?? null}::text IS NULL OR d.cart_id = ${query.cartId ?? null})
        AND (${query.marketId ?? null}::text IS NULL OR c.market_id = ${query.marketId ?? null})
        AND (${query.groupId ?? null}::text IS NULL OR c.delivery_group_id = ${query.groupId ?? null})
        AND (${query.status ?? null}::text IS NULL OR d.status = ${query.status ?? null})
    `;
    const [items, count] = await Promise.all([
      rows(this.db, sql`${DISPUTE_SELECT} ${where} ORDER BY d.opened_at DESC, d.id LIMIT ${query.limit} OFFSET ${query.offset}`),
      one(this.db, sql`
        SELECT count(*)::int AS count FROM fulfillment_order_disputes d JOIN fulfillment_carts c ON c.cart_id = d.cart_id ${where}
      `),
    ]);
    return { items: items.map(disputeFromRow), total: Number(count?.count ?? 0), limit: query.limit, offset: query.offset };
  }

  async listSettlements(query: OrderDisputeListQuery) {
    const where = sql`
      WHERE (${query.cartId ?? null}::text IS NULL OR s.cart_id = ${query.cartId ?? null})
        AND (${query.marketId ?? null}::text IS NULL OR s.market_id = ${query.marketId ?? null})
        AND (${query.groupId ?? null}::text IS NULL OR s.delivery_group_id = ${query.groupId ?? null})
    `;
    const [items, count] = await Promise.all([
      rows(this.db, sql`SELECT s.* FROM fulfillment_order_settlements s ${where} ORDER BY s.created_at DESC, s.id LIMIT ${query.limit} OFFSET ${query.offset}`),
      one(this.db, sql`SELECT count(*)::int AS count FROM fulfillment_order_settlements s ${where}`),
    ]);
    return {
      items: items.map((row) => ({
        id: String(row.id), cartId: String(row.cart_id), deliveryGroupId: String(row.delivery_group_id),
        marketId: String(row.market_id), buyerId: String(row.buyer_id), custodyEventId: String(row.custody_event_id),
        tripId: row.trip_id === null ? null : String(row.trip_id), disputeId: row.dispute_id === null ? null : String(row.dispute_id),
        buyerHoldKobo: Number(row.buyer_hold_kobo), goodsKobo: Number(row.goods_kobo), deliveryKobo: Number(row.delivery_kobo),
        inputs: parsed(row.inputs), outcome: parsed(row.outcome), providerLegs: parsed(row.provider_legs),
        refundRequest: row.refund_request === null ? null : parsed(row.refund_request), evidenceSnapshot: parsed(row.evidence_snapshot),
        disputeResolutionSnapshot: row.dispute_resolution_snapshot === null ? null : parsed(row.dispute_resolution_snapshot),
        policySnapshot: parsed(row.policy_snapshot), createdAt: millis(row.created_at),
      })),
      total: Number(count?.count ?? 0), limit: query.limit, offset: query.offset,
    };
  }

  async listLedger(query: OrderDisputeListQuery) {
    const marketId = query.marketId ?? null;
    const [items, count] = await Promise.all([
      rows(this.db, sql`
        SELECT * FROM (
          SELECT entry.id, entry.settlement_id, settlement.market_id, settlement.cart_id, NULL AS trip_id,
            entry.account, entry.party_id, entry.debit_kobo, entry.credit_kobo, entry.memo, entry.created_at
          FROM fulfillment_order_ledger_entries entry
          JOIN fulfillment_order_settlements settlement ON settlement.id = entry.settlement_id
          UNION ALL
          SELECT entry.id, entry.settlement_id, settlement.market_id, NULL AS cart_id, settlement.trip_id,
            entry.account, entry.party_id, entry.debit_kobo, entry.credit_kobo, entry.memo, entry.created_at
          FROM fulfillment_ledger_entries entry
          JOIN fulfillment_leg_settlements settlement ON settlement.id = entry.settlement_id
        ) ledger
        WHERE (${marketId}::text IS NULL OR ledger.market_id = ${marketId})
        ORDER BY ledger.created_at DESC, ledger.id LIMIT ${query.limit} OFFSET ${query.offset}
      `),
      one(this.db, sql`
        SELECT (
          SELECT count(*)::int FROM fulfillment_order_ledger_entries entry
          JOIN fulfillment_order_settlements settlement ON settlement.id = entry.settlement_id
          WHERE (${marketId}::text IS NULL OR settlement.market_id = ${marketId})
        ) + (
          SELECT count(*)::int FROM fulfillment_ledger_entries entry
          JOIN fulfillment_leg_settlements settlement ON settlement.id = entry.settlement_id
          WHERE (${marketId}::text IS NULL OR settlement.market_id = ${marketId})
        ) AS count
      `),
    ]);
    return {
      items: items.map((row) => ({
        id: String(row.id), settlementRecordId: String(row.settlement_id), marketId: String(row.market_id),
        cartId: row.cart_id === null ? null : String(row.cart_id), tripId: row.trip_id === null ? null : String(row.trip_id),
        account: String(row.account), partyId: row.party_id === null ? null : String(row.party_id),
        debitKobo: Number(row.debit_kobo), creditKobo: Number(row.credit_kobo), memo: String(row.memo), createdAt: millis(row.created_at),
      })),
      total: Number(count?.count ?? 0), limit: query.limit, offset: query.offset,
    };
  }
}
