import { sql, type SQL } from "drizzle-orm";
import type {
  LogisticsRoute,
  PackagingSnapshot,
  RunnerContract,
  SellerListingFulfillment,
} from "@market-runs/proto";
import type {
  CartFulfillmentQuote,
  CartFulfillmentQuoteInput,
  DeclaredBag,
  LogisticsPlanningReason,
  LogisticsReceivingWindow,
  LogisticsTransportLeg,
} from "@market-runs/domain";
import type { LogisticsDatabase } from "./db.js";
import { afterLogisticsCommit, type LogisticsInvalidationRuntime } from "./repository.js";

export class CheckoutError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CheckoutError";
  }
}

export type CheckoutDestination =
  | { mode: "collection"; collectionPointId: string; address: string; instructions?: string }
  | {
      mode: "home";
      address: string;
      plusCode?: string;
      instructions?: string;
      location: { latitude: number; longitude: number };
    };

export interface CheckoutPoint {
  id: string;
  kind: "sortation" | "consolidation";
  name: string;
  marketIds: string[];
  location: { latitude: number; longitude: number };
  operationalState: "active" | "paused" | "closed";
  verification: "pending" | "verified" | "suspended";
  verificationDueAt: number | null;
  bagCapacity: number;
  usableVolumeCm3: number;
  dailyRentKobo: number;
  minimumStorageKobo: number;
  storageMargin: { fixedKobo: number; bps: number };
  collectionHours?: Record<string, unknown>;
  collectionInstructions?: string;
  cutoffAt?: number | null;
  receivingHours?: LogisticsReceivingWindow[];
}

export interface CheckoutRoute extends LogisticsRoute {
  destinationPointId: string;
}

export interface CheckoutMarket {
  id: string;
  cutoffAt: number;
  bufferMs: number;
  sortationPerBagKobo: number;
  deliveryMargin: { fixedKobo: number; bps: number };
}

export interface CheckoutStore {
  id: string;
  marketId: string;
  location: { latitude: number; longitude: number };
}

export interface CheckoutPlanningContext {
  markets: CheckoutMarket[];
  points: CheckoutPoint[];
  routes: CheckoutRoute[];
  stores: CheckoutStore[];
  contracts: RunnerContract[];
  dispatchPolicies: Array<{
    id: string;
    marketId: string;
    leg: "first-mile" | "second-mile" | "last-mile";
    preferredChannel: "internal" | "gig";
    gigEnabled: boolean;
    preferredWindowMs: number;
    allRunnerWindowMs: number;
    active: boolean;
  }>;
  usedBagsByPoint: Record<string, number>;
}

export interface CheckoutProductSnapshot {
  productId: string;
  sellerListingId: string;
  storeId: string;
  fulfillment: SellerListingFulfillment;
  packaging: PackagingSnapshot;
  acceptedAt: number;
}

export interface CheckoutSecondMilePathLeg extends LogisticsTransportLeg {
  route: LogisticsRoute;
}

export interface CheckoutCartPathSnapshot {
  cartId: string;
  originMarketId: string;
  firstMileSortationPointId: string;
  finalConsolidationPointId: string;
  pointIds: string[];
  edgeIds: string[];
  maxHops: number;
  totalEstimatedCostKobo: number;
  totalEstimatedDurationMs: number;
  firstMile: {
    edgeId: string;
    edgeVersion: number;
    transportEstimateKobo: number;
    handlingKobo: number;
    route: LogisticsRoute | null;
  };
  secondMileLegs: CheckoutSecondMilePathLeg[];
  rateSnapshot: {
    id: string;
    version: number;
    runnerContractIds: string[];
  };
  reasons: LogisticsPlanningReason[];
}

export interface CheckoutQuoteSnapshot {
  cartFingerprint: string;
  bagCount: number;
  declaredBagVolumeCm3: number;
  products: CheckoutProductSnapshot[];
  bags: DeclaredBag[];
  runnerPickupStoreIds: string[];
  selfSubmissionStoreIds: string[];
  sortationPoint: CheckoutPoint;
  consolidationPoint: CheckoutPoint;
  reservedPointIds: string[];
  cutoffAt: number;
  pricingInput: CartFulfillmentQuoteInput;
  pricing: CartFulfillmentQuote;
  firstMileRoute: LogisticsRoute | null;
  secondMileRoute: LogisticsRoute;
  cartPath: CheckoutCartPathSnapshot;
  standaloneLastMileRoute: LogisticsRoute | null;
  standaloneLastMileAllocated: boolean;
  categoryVersions: Array<{ bagCategoryId: string; version: number }>;
  runnerContractIds: string[];
}

export type CheckoutQuoteStatus = "quoted" | "committed" | "finalized";

export interface StoredCheckoutQuote {
  quoteId: string;
  cartId: string;
  buyerId: string;
  marketId: string;
  deliveryGroupId: string;
  planId: string;
  serviceDay: string;
  destination: CheckoutDestination;
  goodsKobo: number;
  deliveryKobo: number;
  totalKobo: number;
  createdAt: number;
  expiresAt: number;
  status: CheckoutQuoteStatus;
  paymentRefs: string[];
  snapshot: CheckoutQuoteSnapshot;
}

export interface CheckoutGroupRecord {
  id: string;
  buyerId: string;
  consolidationPointId: string;
  destination: CheckoutDestination;
  serviceDay: string;
  planId: string;
  lockedAt: number | null;
}

export interface CheckoutCommitInput {
  quote: StoredCheckoutQuote;
  paymentRefs: string[];
  holds: Array<{ paymentRef: string; amountKobo: number }>;
  now: number;
}

export interface CheckoutRepository {
  planningContext(marketId: string, now: number, excludeCartId?: string): Promise<CheckoutPlanningContext>;
  deliveryGroup(id: string): Promise<CheckoutGroupRecord | null>;
  quoteById(id: string): Promise<StoredCheckoutQuote | null>;
  quoteByCart(cartId: string): Promise<StoredCheckoutQuote | null>;
  saveQuote(quote: StoredCheckoutQuote): Promise<void>;
  commit(input: CheckoutCommitInput): Promise<{ deliveryGroupId: string; planId: string }>;
  markFinalized(cartId: string, finalizedAt: number): Promise<void>;
}

type Row = Record<string, unknown>;
type Transaction = Parameters<Parameters<LogisticsDatabase["transaction"]>[0]>[0];
type Executor = LogisticsDatabase | Transaction;

async function rows(executor: Executor, query: SQL): Promise<Row[]> {
  const result = await executor.execute(query);
  return Array.isArray(result) ? result as Row[] : Array.from(result as unknown as Iterable<Row>);
}

async function one(executor: Executor, query: SQL): Promise<Row | null> {
  return (await rows(executor, query))[0] ?? null;
}

function parseJson<T>(value: T): T {
  if (typeof value !== "string") return value;
  return JSON.parse(value) as T;
}

function millis(value: unknown): number {
  return value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
}

function date(value: number | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function textArray(values: readonly string[]): string {
  return `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
}

function text(value: unknown): string {
  return String(value);
}

function numeric(value: unknown): number {
  return Number(value);
}

function quoteProjection(row: Row): StoredCheckoutQuote {
  return {
    quoteId: text(row.quote_id),
    cartId: text(row.cart_id),
    buyerId: text(row.buyer_id),
    marketId: text(row.market_id),
    deliveryGroupId: text(row.delivery_group_id),
    planId: text(row.plan_id),
    serviceDay: text(row.service_day),
    destination: parseJson(row.destination as CheckoutDestination),
    goodsKobo: numeric(row.goods_kobo),
    deliveryKobo: numeric(row.delivery_kobo),
    totalKobo: numeric(row.total_kobo),
    createdAt: millis(row.created_at),
    expiresAt: millis(row.expires_at),
    status: text(row.status) as CheckoutQuoteStatus,
    paymentRefs: parseJson((row.payment_refs ?? []) as string[]),
    snapshot: parseJson(row.snapshot as CheckoutQuoteSnapshot),
  };
}

function json(value: unknown): string {
  return JSON.stringify(value, (_key, entry) => typeof entry === "bigint" ? entry.toString() : entry);
}

function sameDestination(left: CheckoutDestination, right: CheckoutDestination): boolean {
  if (left.mode !== right.mode || left.address !== right.address || left.instructions !== right.instructions) return false;
  if (left.mode === "collection" && right.mode === "collection") return left.collectionPointId === right.collectionPointId;
  if (left.mode === "home" && right.mode === "home") {
    return left.plusCode === right.plusCode && left.location.latitude === right.location.latitude && left.location.longitude === right.location.longitude;
  }
  return false;
}

export class PostgresCheckoutRepository implements CheckoutRepository {
  constructor(
    private readonly db: LogisticsDatabase,
    private readonly redis?: LogisticsInvalidationRuntime | null,
  ) {}

  async planningContext(marketId: string, now: number, excludeCartId?: string): Promise<CheckoutPlanningContext> {
    const [marketRows, pointRows, routeRows, storeRows, contractRows, policyRows, usageRows] = await Promise.all([
      rows(this.db, sql`
        SELECT id, config FROM markets WHERE id = ${marketId} AND active = true
      `),
      rows(this.db, sql`
        SELECT p.*, COALESCE(jsonb_agg(mapping.market_id) FILTER (WHERE mapping.market_id IS NOT NULL), '[]'::jsonb) AS market_ids
        FROM logistics_network_points p
        LEFT JOIN logistics_market_points mapping ON mapping.point_id = p.id
        GROUP BY p.id ORDER BY p.id
      `),
      rows(this.db, sql`
        SELECT * FROM logistics_routes WHERE leg = 'second-mile' ORDER BY id, version
      `),
      rows(this.db, sql`
        SELECT id, market_id, pickup_latitude, pickup_longitude FROM stores
        WHERE market_id = ${marketId} AND pickup_latitude IS NOT NULL AND pickup_longitude IS NOT NULL
      `),
      rows(this.db, sql`
        SELECT * FROM runner_contracts
        WHERE active = true AND effective_from <= ${date(now)}
          AND (effective_to IS NULL OR effective_to > ${date(now)})
        ORDER BY id
      `),
      rows(this.db, sql`
        SELECT * FROM dispatch_policies WHERE market_id = ${marketId} AND active = true ORDER BY leg
      `),
      rows(this.db, sql`
        SELECT p.id, (
          COALESCE((
            SELECT SUM((q.snapshot->>'bagCount')::integer)
            FROM fulfillment_checkout_quotes q, jsonb_array_elements_text(q.snapshot->'reservedPointIds') reserved(point_id)
            WHERE q.status = 'quoted' AND q.expires_at > ${date(now)} AND q.cart_id <> ${excludeCartId ?? ""}
              AND reserved.point_id = p.id
          ), 0) +
          COALESCE((
            SELECT SUM(fc.bag_count)
            FROM fulfillment_carts fc
            JOIN fulfillment_checkout_quotes committed ON committed.cart_id = fc.cart_id
              AND committed.status IN ('committed', 'finalized'),
            jsonb_array_elements_text(committed.snapshot->'reservedPointIds') durable(point_id)
            WHERE durable.point_id = p.id
          ), 0)
        )::integer AS used_bags
        FROM logistics_network_points p
      `),
    ]);
    if (marketRows.length !== 1) throw new CheckoutError(409, "market-unavailable", "The Cart Market is not active");
    const config = parseJson(marketRows[0]!.config as Record<string, unknown>);
    const pricing = config.fulfillmentPricing as Record<string, unknown> | undefined;
    const rawCutoff = config.closeAt;
    const cutoffAt = typeof rawCutoff === "number" ? rawCutoff : Number(rawCutoff) || Date.parse(String(rawCutoff));
    if (!Number.isSafeInteger(cutoffAt) || !pricing) {
      throw new CheckoutError(409, "market-pricing-unavailable", "Market cutoff and fulfillment pricing must be configured");
    }
    const market: CheckoutMarket = {
      id: marketId,
      cutoffAt,
      bufferMs: numeric(config.bufferMs ?? 0),
      sortationPerBagKobo: numeric(pricing.sortationPerBagKobo),
      deliveryMargin: {
        fixedKobo: numeric((pricing.deliveryMargin as Record<string, unknown>).fixedKobo),
        bps: numeric((pricing.deliveryMargin as Record<string, unknown>).bps),
      },
    };
    const points = pointRows.map((row): CheckoutPoint => ({
      id: text(row.id),
      kind: text(row.kind) as CheckoutPoint["kind"],
      name: text(row.name),
      marketIds: parseJson(row.market_ids as string[]),
      location: { latitude: numeric(row.latitude), longitude: numeric(row.longitude) },
      operationalState: text(row.operational_state) as CheckoutPoint["operationalState"],
      verification: text(row.verification) as CheckoutPoint["verification"],
      verificationDueAt: row.verification_due_at === null ? null : millis(row.verification_due_at),
      bagCapacity: numeric(row.bag_capacity),
      usableVolumeCm3: numeric(row.usable_volume_cm3),
      dailyRentKobo: numeric(row.daily_rent_kobo),
      minimumStorageKobo: numeric(row.minimum_storage_kobo),
      storageMargin: parseJson(row.storage_margin_snapshot as CheckoutPoint["storageMargin"]),
      collectionHours: parseJson(row.collection_hours as Record<string, unknown>),
      ...(row.collection_instructions !== null ? { collectionInstructions: text(row.collection_instructions) } : {}),
      cutoffAt: row.cutoff_at === undefined || row.cutoff_at === null ? market.cutoffAt : millis(row.cutoff_at),
      receivingHours: row.receiving_hours === undefined ? [] : parseJson(row.receiving_hours as CheckoutPoint["receivingHours"]) ?? [],
    }));
    const contracts = contractRows.map((row): RunnerContract => {
      const base = {
        id: text(row.id), runnerId: text(row.runner_id), channel: text(row.channel) as "internal" | "gig", active: Boolean(row.active),
      };
      if (row.leg === "first-mile") return { ...base, leg: "first-mile", fixedConsignmentFeeKobo: numeric(row.fixed_consignment_fee_kobo) };
      if (row.leg === "second-mile") return {
        ...base,
        leg: "second-mile",
        rate: {
          amountKobo: numeric(row.rate_amount_kobo), weightAmount: numeric(row.rate_weight_amount),
          weightUnitKg: numeric(row.rate_weight_unit_kg), distanceKm: numeric(row.rate_distance_km),
        },
      };
      return { ...base, leg: "last-mile", floorRate: parseJson(row.floor_rate as { baseKobo: number; perKilometerKobo: number; perMinuteKobo: number }) };
    });
    return {
      markets: [market],
      points,
      routes: routeRows.flatMap((row): CheckoutRoute[] => {
        if (row.destination_point_id === null) return [];
        return [{
          id: text(row.id),
          version: numeric(row.version),
          leg: "second-mile",
          originPointId: text(row.origin_point_id),
          destinationPointId: text(row.destination_point_id),
          geometry: parseJson(row.geometry as LogisticsRoute["geometry"]),
          distanceMeters: Math.ceil(numeric(row.distance_meters)),
          durationMs: numeric(row.duration_ms),
          stops: parseJson(row.stops as LogisticsRoute["stops"]),
          active: Boolean(row.active),
        }];
      }),
      stores: storeRows.map((row) => ({
        id: text(row.id), marketId: text(row.market_id),
        location: { latitude: numeric(row.pickup_latitude), longitude: numeric(row.pickup_longitude) },
      })),
      contracts,
      dispatchPolicies: policyRows.map((row) => ({
        id: text(row.id), marketId: text(row.market_id), leg: text(row.leg) as "first-mile" | "second-mile" | "last-mile",
        preferredChannel: text(row.preferred_channel) as "internal" | "gig", gigEnabled: Boolean(row.gig_enabled),
        preferredWindowMs: numeric(row.preferred_window_ms), allRunnerWindowMs: numeric(row.all_runner_window_ms), active: Boolean(row.active),
      })),
      usedBagsByPoint: Object.fromEntries(usageRows.map((row) => [text(row.id), numeric(row.used_bags)])),
    };
  }

  async deliveryGroup(id: string): Promise<CheckoutGroupRecord | null> {
    const row = await one(this.db, sql`
      SELECT dg.*, pg.plan_id, dg.charge_snapshot->>'serviceDay' AS service_day
      FROM delivery_groups dg
      JOIN fulfillment_plan_groups pg ON pg.delivery_group_id = dg.id
      WHERE dg.id = ${id} LIMIT 1
    `);
    if (!row) return null;
    return {
      id: text(row.id), buyerId: text(row.buyer_id), consolidationPointId: text(row.consolidation_point_id),
      destination: parseJson(row.destination as CheckoutDestination), serviceDay: text(row.service_day), planId: text(row.plan_id),
      lockedAt: row.locked_at === null ? null : millis(row.locked_at),
    };
  }

  async quoteById(id: string): Promise<StoredCheckoutQuote | null> {
    const row = await one(this.db, sql`SELECT * FROM fulfillment_checkout_quotes WHERE quote_id = ${id}`);
    return row ? quoteProjection(row) : null;
  }

  async quoteByCart(cartId: string): Promise<StoredCheckoutQuote | null> {
    const row = await one(this.db, sql`SELECT * FROM fulfillment_checkout_quotes WHERE cart_id = ${cartId}`);
    return row ? quoteProjection(row) : null;
  }

  async saveQuote(quote: StoredCheckoutQuote): Promise<void> {
    await this.db.transaction(async (tx) => {
      const existing = await one(tx, sql`SELECT * FROM fulfillment_checkout_quotes WHERE cart_id = ${quote.cartId} FOR UPDATE`);
      if (existing && text(existing.status) !== "quoted") {
        throw new CheckoutError(409, "checkout-already-committed", "A paid Cart cannot receive a replacement quote");
      }
      const pointIds = quote.snapshot.reservedPointIds;
      const points = await rows(tx, sql`
        SELECT id, bag_capacity, operational_state, verification, verification_due_at
        FROM logistics_network_points WHERE id = ANY(${textArray(pointIds)}::text[]) FOR UPDATE
      `);
      if (points.length !== pointIds.length || points.some((point) =>
        point.operational_state !== "active" || point.verification !== "verified" ||
        (point.verification_due_at !== null && millis(point.verification_due_at) <= quote.createdAt)
      )) {
        throw new CheckoutError(409, "point-not-operational", "Quote Points are no longer operational and verified");
      }
      for (const point of points) {
        const used = await one(tx, sql`
          SELECT COALESCE(SUM((q.snapshot->>'bagCount')::integer), 0)::integer AS used
          FROM fulfillment_checkout_quotes q, jsonb_array_elements_text(q.snapshot->'reservedPointIds') reserved(point_id)
          WHERE q.status = 'quoted' AND q.expires_at > ${date(quote.createdAt)} AND q.cart_id <> ${quote.cartId}
            AND reserved.point_id = ${text(point.id)}
        `);
        const durable = await one(tx, sql`
          SELECT COALESCE(SUM(fc.bag_count), 0)::integer AS used
          FROM fulfillment_carts fc
          JOIN fulfillment_checkout_quotes committed ON committed.cart_id = fc.cart_id
            AND committed.status IN ('committed', 'finalized'),
          jsonb_array_elements_text(committed.snapshot->'reservedPointIds') reserved(point_id)
          WHERE reserved.point_id = ${text(point.id)}
        `);
        if (numeric(used?.used ?? 0) + numeric(durable?.used ?? 0) + quote.snapshot.bagCount > numeric(point.bag_capacity)) {
          throw new CheckoutError(422, "manual-quote-required", "The declared Bags exceed available Point capacity", { reason: "bag-capacity" });
        }
      }
      await tx.execute(sql`
        INSERT INTO fulfillment_checkout_quotes (
          quote_id, cart_id, buyer_id, market_id, delivery_group_id, plan_id, service_day, destination,
          goods_kobo, delivery_kobo, total_kobo, status, payment_refs, snapshot, created_at, expires_at
        ) VALUES (
          ${quote.quoteId}, ${quote.cartId}, ${quote.buyerId}, ${quote.marketId}, ${quote.deliveryGroupId}, ${quote.planId},
          ${quote.serviceDay}, ${JSON.stringify(quote.destination)}::jsonb, ${quote.goodsKobo}, ${quote.deliveryKobo},
          ${quote.totalKobo}, 'quoted', ${JSON.stringify(quote.paymentRefs)}::jsonb, ${json(quote.snapshot)}::jsonb, ${date(quote.createdAt)}, ${date(quote.expiresAt)}
        )
        ON CONFLICT (cart_id) DO UPDATE SET
          quote_id = EXCLUDED.quote_id, delivery_group_id = EXCLUDED.delivery_group_id, plan_id = EXCLUDED.plan_id,
          service_day = EXCLUDED.service_day, destination = EXCLUDED.destination, goods_kobo = EXCLUDED.goods_kobo,
          delivery_kobo = EXCLUDED.delivery_kobo, total_kobo = EXCLUDED.total_kobo, payment_refs = EXCLUDED.payment_refs,
          snapshot = EXCLUDED.snapshot,
          created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at
      `);
    });
  }

  async commit(input: CheckoutCommitInput): Promise<{ deliveryGroupId: string; planId: string }> {
    const quote = input.quote;
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const current = await one(tx, sql`SELECT * FROM fulfillment_checkout_quotes WHERE cart_id = ${quote.cartId} FOR UPDATE`);
      if (!current || text(current.quote_id) !== quote.quoteId || text(current.buyer_id) !== quote.buyerId) {
        throw new CheckoutError(409, "quote-mismatch", "The quote does not match this Cart");
      }
      if (text(current.status) !== "quoted") return { deliveryGroupId: text(current.delivery_group_id), planId: text(current.plan_id) };
      if (millis(current.expires_at) <= input.now) throw new CheckoutError(409, "quote-expired", "The quote expired; request a fresh quote");

      const existingCart = await one(tx, sql`SELECT cart_id, delivery_group_id FROM fulfillment_carts WHERE cart_id = ${quote.cartId}`);
      if (existingCart) {
        if (text(existingCart.delivery_group_id) !== quote.deliveryGroupId) throw new CheckoutError(409, "cart-already-grouped", "The Cart belongs to another Delivery Group");
        return { deliveryGroupId: quote.deliveryGroupId, planId: quote.planId };
      }

      let group = await one(tx, sql`SELECT * FROM delivery_groups WHERE id = ${quote.deliveryGroupId} FOR UPDATE`);
      if (group) {
        const storedDay = text(parseJson(group.charge_snapshot as Record<string, unknown>).serviceDay);
        if (text(group.buyer_id) !== quote.buyerId || text(group.consolidation_point_id) !== quote.snapshot.consolidationPoint.id ||
            group.locked_at !== null || storedDay !== quote.serviceDay ||
            !sameDestination(parseJson(group.destination as CheckoutDestination), quote.destination)) {
          throw new CheckoutError(409, "group-join-refused", "The Delivery Group is locked or does not match Buyer, destination, and service day");
        }
      } else {
        await tx.execute(sql`
          INSERT INTO delivery_groups (
            id, buyer_id, consolidation_point_id, mode, destination, charge_snapshot, buyer_status, created_at, updated_at
          ) VALUES (
            ${quote.deliveryGroupId}, ${quote.buyerId}, ${quote.snapshot.consolidationPoint.id}, ${quote.destination.mode},
            ${JSON.stringify(quote.destination)}::jsonb, ${JSON.stringify({
              serviceDay: quote.serviceDay, goodsKobo: 0, deliveryKobo: 0, totalKobo: 0, cartQuotes: [], standaloneLastMileRoutes: [],
            })}::jsonb, 'confirmed', ${date(input.now)}, ${date(input.now)}
          )
        `);
        await tx.execute(sql`INSERT INTO fulfillment_plans (id, status, created_at, updated_at) VALUES (${quote.planId}, 'draft', ${date(input.now)}, ${date(input.now)})`);
        await tx.execute(sql`
          INSERT INTO fulfillment_plan_groups (plan_id, delivery_group_id, sequence) VALUES (${quote.planId}, ${quote.deliveryGroupId}, 1)
        `);
        group = await one(tx, sql`SELECT * FROM delivery_groups WHERE id = ${quote.deliveryGroupId}`);
      }

      const pointIds = quote.snapshot.reservedPointIds;
      const operational = await rows(tx, sql`
        SELECT id, bag_capacity FROM logistics_network_points WHERE id = ANY(${textArray(pointIds)}::text[])
          AND operational_state = 'active' AND verification = 'verified'
          AND (verification_due_at IS NULL OR verification_due_at > ${date(input.now)})
        FOR UPDATE
      `);
      if (operational.length !== pointIds.length) throw new CheckoutError(409, "point-not-operational", "A quote Point became nonoperational; request a fresh quote");
      const selectedRoutes = await rows(tx, sql`
        SELECT id, version, active FROM logistics_routes
        WHERE id = ANY(${textArray(quote.snapshot.cartPath.secondMileLegs.map((leg) => leg.edgeId))}::text[]) FOR UPDATE
      `);
      for (const leg of quote.snapshot.cartPath.secondMileLegs) {
        if (!selectedRoutes.some((route) => text(route.id) === leg.edgeId && numeric(route.version) === leg.edgeVersion && Boolean(route.active))) {
          throw new CheckoutError(409, "route-version-changed", "A selected Directed Route version is no longer active; request a fresh quote", {
            routeId: leg.edgeId,
            version: leg.edgeVersion,
          });
        }
      }
      const contractIds = quote.snapshot.cartPath.rateSnapshot.runnerContractIds;
      const contracts = await rows(tx, sql`
        SELECT id FROM runner_contracts WHERE id = ANY(${textArray(contractIds)}::text[])
          AND active = true AND effective_from <= ${date(input.now)} AND (effective_to IS NULL OR effective_to > ${date(input.now)})
        FOR UPDATE
      `);
      if (contracts.length !== contractIds.length) {
        throw new CheckoutError(409, "runner-rate-unavailable", "A selected Runner rate snapshot is no longer active; request a fresh quote");
      }
      for (const point of operational) {
        const pointId = text(point.id);
        const quoted = await one(tx, sql`
          SELECT COALESCE(SUM((q.snapshot->>'bagCount')::integer), 0)::integer AS used
          FROM fulfillment_checkout_quotes q, jsonb_array_elements_text(q.snapshot->'reservedPointIds') reserved(point_id)
          WHERE q.status = 'quoted' AND q.expires_at > ${date(input.now)} AND q.cart_id <> ${quote.cartId}
            AND reserved.point_id = ${pointId}
        `);
        const durable = await one(tx, sql`
          SELECT COALESCE(SUM(fc.bag_count), 0)::integer AS used
          FROM fulfillment_carts fc
          JOIN fulfillment_checkout_quotes committed ON committed.cart_id = fc.cart_id
            AND committed.status IN ('committed', 'finalized'),
          jsonb_array_elements_text(committed.snapshot->'reservedPointIds') reserved(point_id)
          WHERE reserved.point_id = ${pointId}
        `);
        if (numeric(quoted?.used ?? 0) + numeric(durable?.used ?? 0) + quote.snapshot.bagCount > numeric(point.bag_capacity)) {
          throw new CheckoutError(422, "manual-quote-required", "A Cart Path Point no longer has enough Bag capacity", {
            reason: "bag-capacity",
            pointId,
          });
        }
      }

      await tx.execute(sql`
        INSERT INTO fulfillment_carts (
          cart_id, delivery_group_id, market_id, buyer_id, payment_status, preparation_status,
          bag_count, declared_bag_volume_cm3, paid_at, created_at, updated_at
        ) VALUES (
          ${quote.cartId}, ${quote.deliveryGroupId}, ${quote.marketId}, ${quote.buyerId}, 'paid', 'being-prepared',
          ${quote.snapshot.bagCount}, ${quote.snapshot.declaredBagVolumeCm3}, ${date(input.now)}, ${date(input.now)}, ${date(input.now)}
        )
      `);
      for (const product of quote.snapshot.products) {
        await tx.execute(sql`
          INSERT INTO fulfillment_product_packaging (
            product_id, cart_id, seller_listing_id, bag_category_id, bag_category_version, bag_count,
            length_cm, width_cm, height_cm, max_weight_kg, reference_weight_kg, svg_ref, accepted_at
          ) VALUES (
            ${product.productId}, ${quote.cartId}, ${product.sellerListingId}, ${product.packaging.bagCategoryId},
            ${product.packaging.bagCategoryVersion}, ${product.packaging.bagCount}, ${product.packaging.lengthCm},
            ${product.packaging.widthCm}, ${product.packaging.heightCm}, ${product.packaging.maxWeightKg},
            ${product.packaging.referenceWeightKg}, ${product.packaging.svgRef}, ${date(product.acceptedAt)}
          )
        `);
      }

      await tx.execute(sql`
        INSERT INTO fulfillment_cart_paths (
          cart_id, delivery_group_id, origin_market_id, first_sortation_point_id, final_consolidation_point_id,
          point_ids, edge_ids, path_snapshot, total_estimated_cost_kobo, total_estimated_duration_ms, created_at
        ) VALUES (
          ${quote.cartId}, ${quote.deliveryGroupId}, ${quote.marketId}, ${quote.snapshot.sortationPoint.id},
          ${quote.snapshot.consolidationPoint.id}, ${textArray(quote.snapshot.cartPath.pointIds)}::text[],
          ${textArray(quote.snapshot.cartPath.edgeIds)}::text[], ${json(quote.snapshot.cartPath)}::jsonb,
          ${quote.snapshot.cartPath.totalEstimatedCostKobo}, ${quote.snapshot.cartPath.totalEstimatedDurationMs}, ${date(input.now)}
        )
      `);

      const loadId = `load:${quote.cartId}`;
      await tx.execute(sql`
        INSERT INTO second_mile_loads (
          id, pallet_id, sortation_point_id, consolidation_point_id, status, bag_capacity, declared_bag_count, created_at
        ) VALUES (
          ${loadId}, ${`pallet:${quote.cartId}`}, ${quote.snapshot.sortationPoint.id}, ${quote.snapshot.consolidationPoint.id},
          'building', ${quote.snapshot.sortationPoint.bagCapacity}, ${quote.snapshot.bagCount}, ${date(input.now)}
        )
      `);
      await tx.execute(sql`INSERT INTO second_mile_load_carts (load_id, cart_id, sequence, added_at) VALUES (${loadId}, ${quote.cartId}, 1, ${date(input.now)})`);

      const routes = [
        ...(quote.snapshot.firstMileRoute ? [{ route: quote.snapshot.firstMileRoute, secondMileSequence: null }] : []),
        ...quote.snapshot.cartPath.secondMileLegs.map((leg, index) => ({ route: leg.route, secondMileSequence: index + 1 })),
      ];
      for (const entry of routes) {
        const route = entry.route;
        const tripId = route.leg === "second-mile" && quote.snapshot.cartPath.secondMileLegs.length > 1
          ? `trip:second-mile:${quote.cartId}:${entry.secondMileSequence}`
          : `trip:${route.leg}:${quote.cartId}`;
        await tx.execute(sql`
          INSERT INTO fulfillment_trips (
            id, plan_id, leg, route_id, route_version, proposed_geometry, proposed_distance_meters,
            proposed_duration_ms, second_mile_load_id, status, created_at
          ) VALUES (
            ${tripId}, ${quote.planId}, ${route.leg}, ${route.id}, ${route.version}, ${JSON.stringify(route.geometry)}::jsonb,
            ${route.distanceMeters}, ${route.durationMs}, ${route.leg === "second-mile" ? loadId : null}, 'proposed', ${date(input.now)}
          )
        `);
        for (const stop of route.stops) {
          await tx.execute(sql`
            INSERT INTO fulfillment_trip_stops (
              id, trip_id, sequence, kind, point_id, delivery_group_id, latitude, longitude, instructions
            ) VALUES (
              ${`stop:${tripId}:${stop.sequence}`}, ${tripId}, ${stop.sequence}, ${stop.kind}, ${stop.pointId ?? null},
              ${stop.deliveryGroupId ?? null}, ${stop.location.latitude}, ${stop.location.longitude}, ${stop.instructions ?? null}
            )
          `);
        }
      }

      for (const hold of input.holds) {
        await tx.execute(sql`
          INSERT INTO fulfillment_checkout_holds (cart_id, payment_ref, amount_kobo, status, created_at)
          VALUES (${quote.cartId}, ${hold.paymentRef}, ${hold.amountKobo}, 'verified', ${date(input.now)})
        `);
      }
      const charges = parseJson(group!.charge_snapshot as Record<string, unknown>);
      const cartQuotes = [...(charges.cartQuotes as unknown[] ?? []), quote];
      const standaloneLastMileRoutes = [
        ...(charges.standaloneLastMileRoutes as unknown[] ?? []),
        ...(quote.snapshot.standaloneLastMileRoute ? [{
          deliveryGroupId: quote.deliveryGroupId,
          route: quote.snapshot.standaloneLastMileRoute,
          floorRateInputs: quote.snapshot.pricingInput.lastMileStandalone,
        }] : []),
      ];
      const updatedCharges = {
        ...charges,
        goodsKobo: numeric(charges.goodsKobo ?? 0) + quote.goodsKobo,
        deliveryKobo: numeric(charges.deliveryKobo ?? 0) + quote.deliveryKobo,
        totalKobo: numeric(charges.totalKobo ?? 0) + quote.totalKobo,
        cartQuotes,
        standaloneLastMileRoutes,
      };
      await tx.execute(sql`UPDATE delivery_groups SET charge_snapshot = ${json(updatedCharges)}::jsonb, updated_at = ${date(input.now)} WHERE id = ${quote.deliveryGroupId}`);
      await tx.execute(sql`
        INSERT INTO fulfillment_outbox (
          id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at, created_at
        ) VALUES (
          ${`outbox:checkout:${quote.cartId}`}, 'fulfillment-cart', ${quote.cartId}, 'fulfillment.checkout.committed',
          ${`fulfillment.checkout.committed:${quote.cartId}`}, ${JSON.stringify({
            cartId: quote.cartId, deliveryGroupId: quote.deliveryGroupId, planId: quote.planId,
            paymentRefs: input.paymentRefs, routeIds: routes.map((entry) => entry.route.id), secondMileLoadId: loadId,
            cartPathId: quote.cartId, secondMileTripCount: quote.snapshot.cartPath.secondMileLegs.length,
          })}::jsonb, 'pending', ${date(input.now)}, ${date(input.now)}
        )
      `);
      await tx.execute(sql`UPDATE fulfillment_checkout_quotes SET status = 'committed', payment_refs = ${JSON.stringify(input.paymentRefs)}::jsonb WHERE cart_id = ${quote.cartId}`);
      return { deliveryGroupId: quote.deliveryGroupId, planId: quote.planId };
    }), (result) => ({ groupIds: [result.deliveryGroupId] }));
  }

  async markFinalized(cartId: string, finalizedAt: number): Promise<void> {
    let deliveryGroupId = "";
    await afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const updated = await rows(tx, sql`
        UPDATE fulfillment_checkout_quotes SET status = 'finalized'
        WHERE cart_id = ${cartId} AND status IN ('committed', 'finalized') RETURNING quote_id, delivery_group_id
      `);
      deliveryGroupId = text(updated[0]?.delivery_group_id ?? "");
      if (updated.length === 0) throw new CheckoutError(409, "checkout-not-committed", "Cart finalization requires durable checkout");
      await tx.execute(sql`
        INSERT INTO fulfillment_outbox (
          id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at, created_at
        ) VALUES (
          ${`outbox:finalized:${cartId}`}, 'fulfillment-cart', ${cartId}, 'fulfillment.checkout.finalized',
          ${`fulfillment.checkout.finalized:${cartId}`}, ${JSON.stringify({ cartId, finalizedAt })}::jsonb,
          'pending', ${date(finalizedAt)}, ${date(finalizedAt)}
        ) ON CONFLICT (dedupe_key) DO NOTHING
      `);
    }), () => ({ groupIds: deliveryGroupId ? [deliveryGroupId] : [] }));
  }
}
