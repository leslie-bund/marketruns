import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { TelemetryReporter } from "./telemetry.js";
import { cartDeadline, floorRate, plusCodeToLocation } from "@market-runs/domain";
import type { Cart, CartPaymentState, CartQuoteRequest, CheckoutRequested, Delivery, GeoPointValue, MusterPointSnapshot, PaymentHoldView, Product, RunDeliveryPricing, ServerEvent } from "@market-runs/proto";
import { CartQuoteRequestSchema, PaymentHoldViewSchema, TRIP_AUCTION_EXPIRY_MS } from "@market-runs/proto";
import type { Env } from "../config/env.js";
import {
  acceptHibernatedWebSocket,
  broadcast,
  conflict,
  errorResponse,
  expectCommand,
  handleWebSocketClose,
  handleWebSocketError,
  handleWebSocketMessage,
  internalErrorGuard,
  isWebSocketUpgrade,
  jsonResponse,
  notFound,
  parseClientCommand,
  parseInternal,
  refusal,
  serializeEvent,
} from "./runtime/index.js";
import { STATE_KEY } from "./state.js";
import type { CancelCartRequest, CartAppendRequest, CartPaymentStateRequest, CartProductPackagingRequest, GeoPoint, MarketConfig, RetireProductRequest } from "./schemas.js";
import { CancelCartRequestSchema, CartAppendRequestSchema, CartPaymentStateRequestSchema, CartProductPackagingRequestSchema, CloseGateResponseSchema, MarketConfigSchema } from "./schemas.js";
import { fetchInternal, internalPost } from "./transport.js";
import { routeTrip } from "./routing.js";
import type { TripRoute } from "./routing.js";
import { cartIdForBuyer, runIdForCart } from "../config/ids.js";
import { paymentsAuthConfigured, paymentsServiceHeaders } from "../config/payments-auth.js";
import { coreRegistry } from "../registry/index.js";
import { createLogisticsDatabase, logisticsDatabaseConfigured } from "../logistics/db.js";
import { PostgresCheckoutRepository, type StoredCheckoutQuote } from "../logistics/checkout-repository.js";
import type { FulfillmentCheckoutFinalization } from "../logistics/checkout-service.js";

/** Dev default for the payments worker; override with PAYMENTS_URL. */
const PAYMENTS_URL_DEFAULT = "http://localhost:8790";

/**
 * The checkout tombstone key (separate from STATE_KEY). Doctrine (ADR-0010):
 * retirement = archive snapshot + delete DO storage. This tombstone is NOT
 * retained state — it is the minimal receipt a client needs to recover its
 * runId by retrying a checkout whose response it lost. It never resurrects
 * the cart, never re-opens acceptances, and never seeds a second run.
 */
const TOMBSTONE_KEY = "cart:tombstone";

/** What remains of a checked-out cart: just enough to answer a checkout retry. */
export interface CartTombstone {
  retired: true;
  cartId: string;
  runId: string;
  retiredAt: number;
}

export const FULFILLMENT_TOMBSTONE_KEY = "cart:fulfillment-tombstone";
const FulfillmentCheckoutFinalizeSchema = z.object({
  type: z.literal("fulfillment.checkout.finalize"),
  cartId: z.string().min(1).max(200),
  buyerId: z.string().min(1).max(200),
  quoteId: z.string().min(1).max(200),
  deliveryGroupId: z.string().min(1).max(200),
  planId: z.string().min(1).max(200),
  paymentRefs: z.array(z.string().min(1).max(200)).min(1).max(20),
  goodsKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  deliveryKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  totalKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  durableCommittedAt: z.number().int().positive(),
}).strict();

export interface FulfillmentCartTombstone extends FulfillmentCheckoutFinalization {
  finalizedAt: number;
}

function samePaymentRefs(left: string[], right: string[]): boolean {
  return left.length === right.length && new Set(left).size === left.length && new Set(right).size === right.length &&
    left.every((reference) => right.includes(reference));
}

function fulfillmentCartFingerprint(cart: Cart): string {
  return JSON.stringify({
    id: cart.id,
    market: cart.market,
    buyerId: cart.buyerId,
    deadline: cart.deadline,
    status: cart.status,
    paymentStatus: cart.paymentStatus,
    products: cart.products,
  });
}

/**
 * The checkout payment gate (dev default OFF): truthy = checkout requires a
 * verified hold at the payments worker. Unset/""/"0"/"false" keeps the
 * unpaid dev posture — demo flows and e2e tests run without a PSP.
 */
function paymentsRequired(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
}

interface CartEntry {
  product: Product;
  /** The product's market, recorded at acceptance so the one-market rule is checkable. */
  market: string;
}

function checkoutStopKey(product: Product): string {
  return product.storeId !== undefined
    ? `store:${product.storeId}`
    : `legacy:${JSON.stringify([product.sellerName, product.exchangePoint])}`;
}

interface StopOrderEntry {
  key: string;
  sellerName: string;
  exchangePoint: string;
  storeId?: string;
  sellerParticipantId?: string;
}

interface CartGeography {
  waypoints: GeoPointValue[];
  stopLocations: GeoPointValue[];
  deliveryLocation: GeoPointValue;
}

interface CartPricing {
  config: MarketConfig;
  stopOrder: StopOrderEntry[];
  geography: CartGeography | null;
  trip: TripRoute | null;
  goodsKobo: number;
  floorRateKobo: number;
  deliveryPricing?: RunDeliveryPricing;
  musterPoint?: MusterPointSnapshot;
}

interface StoredCartQuote extends CartPricing {
  quoteId: string;
  delivery: Delivery;
  expiresAt: number;
  packagingFingerprint?: string;
}

function packagingFingerprint(entries: CartEntry[]): string {
  return JSON.stringify(entries.map((entry) => ({
    productId: entry.product.id,
    packaging: entry.product.packaging ?? null,
  })));
}

interface CartState {
  cartId?: string;
  market?: string;
  /** The cart's owner: the buyer whose acceptances fill it (one cart per buyer per market). */
  buyerId?: string;
  entries: CartEntry[];
  /** Recorded once, on the first acceptance (ADR-0003). */
  firstAcceptedAt?: number;
  acceptanceCount: number;
  /** The shared lap-timer deadline (domain cartDeadline). */
  deadline?: number;
  status: "open" | "checked-out" | "retired";
  paymentStatus?: CartPaymentState;
  releaseReason?: "aborted" | "deadline-expired";
  /** Durable cleanup progress after the replacement service has committed. */
  fulfillmentFinalization?: FulfillmentCartTombstone;
  /** Latest short-lived routed quote; invalidated whenever the cart changes. */
  quote?: StoredCartQuote;
  /** Deterministic-time seam: epoch offset added to Date.now(). 0 in production. */
  timeOffsetMs?: number;
}

/**
 * Per cart: the single shared lap-timer deadline (ADR-0003). One open cart per
 * buyer per market — the deadline is shared across acceptances *within a
 * buyer's cart*. On expiry the whole cart retires atomically — every unbought
 * product retires with it and none is ever resurrected.
 */
export class CartDO extends DurableObject<Env> {
  private state: CartState = { entries: [], acceptanceCount: 0, status: "open" };
  /** The checkout tombstone, when this DO's previous cart was checked out (null otherwise). */
  private tombstone: CartTombstone | null = null;
  private fulfillmentTombstone: FulfillmentCartTombstone | null = null;
  private telemetry: TelemetryReporter;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.telemetry = new TelemetryReporter(ctx, "CartDO");
  }

  private now(): number {
    return Date.now() + (this.state.timeOffsetMs ?? 0);
  }

  async fetch(request: Request): Promise<Response> {
    // Doctrine: load state from storage at the start of every fetch.
    this.state =
      (await this.ctx.storage.get<CartState>(STATE_KEY)) ?? { entries: [], acceptanceCount: 0, status: "open" };
    this.tombstone = (await this.ctx.storage.get<CartTombstone>(TOMBSTONE_KEY)) ?? null;
    this.fulfillmentTombstone = (await this.ctx.storage.get<FulfillmentCartTombstone>(FULFILLMENT_TOMBSTONE_KEY)) ?? null;
    const url = new URL(request.url);
    const path = url.pathname.endsWith("/") && url.pathname.length > 1 ? url.pathname.slice(0, -1) : url.pathname;

    const objectName = this.ctx.id.name ?? "unknown";
    this.telemetry.beat(this.env, objectName, this.state.market);
    if (isWebSocketUpgrade(request)) return acceptHibernatedWebSocket(this.ctx, request);
    if (request.method === "GET" && path === "/ops/telemetry") return this.telemetry.snapshot(this.env, objectName, this.state.market);

    if (request.method === "POST" && path === "/accept") {
      const parsed = await parseInternal(request, CartAppendRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.acceptProduct(parsed.data));
    }
    if (request.method === "POST" && path === "/product-packaging") {
      const parsed = await parseInternal(request, CartProductPackagingRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.updateProductPackaging(parsed.data));
    }
    if (request.method === "POST" && path === "/payment-state") {
      const parsed = await parseInternal(request, CartPaymentStateRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.updatePaymentState(parsed.data));
    }
    if (request.method === "POST" && path === "/cancel") {
      const parsed = await parseInternal(request, CancelCartRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.cancelUnpaid(parsed.data));
    }
    if (request.method === "POST" && path === "/quote") {
      const parsed = await parseInternal(request, CartQuoteRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.quote(parsed.data, request.headers.get("x-participant-id") ?? undefined));
    }
    if (request.method === "GET" && path === "/delivery-options") {
      return internalErrorGuard(() => this.deliveryOptions());
    }
    if (request.method === "POST" && path === "/fulfillment-checkout") {
      const parsed = await parseInternal(request, FulfillmentCheckoutFinalizeSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.finalizeFulfillmentCheckout(parsed.data));
    }
    if (request.method === "POST" && path === "/checkout") {
      const parsed = await parseClientCommand(request);
      const command = expectCommand(parsed, "checkout.requested");
      if (command instanceof Response) return command;
      return internalErrorGuard(() => this.checkout(command, request.headers.get("x-request-id") ?? undefined));
    }
    if (request.method === "GET" && path === "/") {
      if (!this.state.cartId) return notFound("cart is empty or retired");
      const event: ServerEvent = { type: "cart.updated", cart: this.cartView() };
      return jsonResponse(event);
    }
    return notFound(`CartDO route not found: ${request.method} ${path}`);
  }

  /**
   * Accept a product into the cart: record firstAcceptedAt once, extend the
   * shared deadline per acceptance (domain cartDeadline), reschedule the alarm.
   */
  private async acceptProduct(data: CartAppendRequest): Promise<Response> {
    if (this.state.status !== "open") {
      return conflict(`cart is ${this.state.status}; new acceptances are refused`);
    }
    if (this.state.paymentStatus !== undefined && this.state.paymentStatus !== "unpaid") {
      return conflict(`cart payment is ${this.state.paymentStatus}; new acceptances are locked`);
    }
    if (this.state.cartId && this.state.cartId !== data.cartId) {
      return conflict(`cart id mismatch: this cart is ${this.state.cartId}`);
    }
    if (this.state.market && this.state.market !== data.market) {
      return conflict(`a cart may only hold products from one market (${this.state.market})`);
    }
    if (this.state.entries.some((entry) => entry.product.id === data.product.id)) {
      return conflict(`product ${data.product.id} is already in this cart`);
    }
    if (!this.state.cartId && this.fulfillmentTombstone) {
      await this.ctx.storage.delete(FULFILLMENT_TOMBSTONE_KEY);
      this.fulfillmentTombstone = null;
    }

    const now = this.now();
    this.state.cartId = data.cartId;
    this.state.market = data.market;
    this.state.buyerId ??= data.buyerId;
    this.state.firstAcceptedAt ??= now;
    this.state.acceptanceCount += 1;
    this.state.deadline = cartDeadline(this.state.firstAcceptedAt, this.state.acceptanceCount);
    this.state.entries.push({ product: data.product, market: data.market });
    delete this.state.quote;
    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.ctx.storage.setAlarm(this.state.deadline);

    const event: ServerEvent = { type: "cart.updated", cart: this.cartView() };
    broadcast(this.ctx, this.env,event);
    return jsonResponse(event);
  }

  private async updateProductPackaging(data: CartProductPackagingRequest): Promise<Response> {
    if (this.state.status !== "open") return conflict(`cart is ${this.state.status}; packaging corrections are refused`);
    if (this.state.paymentStatus !== undefined && this.state.paymentStatus !== "unpaid") {
      return conflict(`cart payment is ${this.state.paymentStatus}; packaging is locked`);
    }
    if (this.state.deadline !== undefined && this.now() >= this.state.deadline) return refusal("cart-deadline", "the cart deadline has lapsed");
    const entry = this.state.entries.find((candidate) => candidate.product.id === data.product.id);
    if (!entry) return notFound("Product is not in this Cart");
    if (data.product.status !== "accepted") return conflict("a Cart packaging correction must retain accepted status");
    entry.product = data.product;
    delete this.state.quote;
    await this.ctx.storage.put(STATE_KEY, this.state);
    const event: ServerEvent = { type: "cart.updated", cart: this.cartView() };
    broadcast(this.ctx, this.env, event);
    return jsonResponse(event);
  }

  private async updatePaymentState(data: CartPaymentStateRequest): Promise<Response> {
    if (this.state.status !== "open") return conflict(`cart is ${this.state.status}; payment state cannot change`);
    if (this.state.paymentStatus === "paid" && data.paymentStatus !== "paid") return conflict("a paid Cart cannot return to an unpaid state");
    this.state.paymentStatus = data.paymentStatus;
    await this.ctx.storage.put(STATE_KEY, this.state);
    if (data.paymentStatus === "unpaid" && this.state.deadline !== undefined) await this.ctx.storage.setAlarm(this.state.deadline);
    return jsonResponse({ type: "cart.updated", cart: this.cartView() } satisfies ServerEvent);
  }

  private async cancelUnpaid(data: CancelCartRequest): Promise<Response> {
    if (this.state.cartId !== data.cartId) return conflict("cancellation addresses a different Cart");
    if (data.buyerId !== undefined && this.state.buyerId !== data.buyerId) {
      return errorResponse(403, "forbidden", "only the Cart owner can cancel it");
    }
    if (this.state.status === "retired" && this.state.releaseReason === "aborted") return this.releaseUnpaid("aborted");
    if (this.state.status !== "open") return conflict(`cart is ${this.state.status}; cancellation is refused`);
    if (this.state.paymentStatus !== undefined && this.state.paymentStatus !== "unpaid") {
      return errorResponse(409, "payment-state-locked", `cart payment is ${this.state.paymentStatus}; Products remain locked pending authoritative resolution`);
    }
    return this.releaseUnpaid("aborted");
  }

  /** Authenticated collection quote: no holds, charges, runs, or retirement side effects. */
  private async quote(input: CartQuoteRequest, buyerId?: string): Promise<Response> {
    const state = this.state;
    if (!state.cartId || !state.market) return notFound("cart is empty or retired");
    if (state.status !== "open") return conflict(`cart is ${state.status}; quoting is refused`);
    if (state.buyerId !== undefined && buyerId !== undefined && state.buyerId !== buyerId) {
      return conflict(`cart ${state.cartId} belongs to ${state.buyerId}; ${buyerId} cannot quote it`);
    }
    if (state.deadline === undefined || this.now() >= state.deadline) {
      return refusal("cart-deadline", "the cart deadline has lapsed; a new quote cannot be issued");
    }
    const pricing = await this.calculatePricing(input.delivery);
    if (pricing instanceof Response) return pricing;
    const quoteId = crypto.randomUUID();
    const expiresAt = Math.min(this.now() + 5 * 60_000, state.deadline);
    this.state.quote = { quoteId, delivery: input.delivery, expiresAt, packagingFingerprint: packagingFingerprint(state.entries), ...pricing };
    await this.ctx.storage.put(STATE_KEY, this.state);
    return jsonResponse({
      quoteId,
      cartId: state.cartId,
      delivery: input.delivery,
      goodsKobo: pricing.goodsKobo,
      deliveryKobo: pricing.deliveryPricing?.buyerDeliveryChargeKobo ?? pricing.floorRateKobo,
      totalKobo: pricing.goodsKobo + (pricing.deliveryPricing?.buyerDeliveryChargeKobo ?? pricing.floorRateKobo),
      ...(pricing.deliveryPricing ? { deliveryPricing: pricing.deliveryPricing } : {}),
      ...(pricing.musterPoint ? { musterPoint: pricing.musterPoint } : {}),
      expiresAt,
    });
  }

  /** Registered choices only — the client never invents a muster-point name. */
  private async deliveryOptions(): Promise<Response> {
    if (!this.state.market) return notFound("cart is empty or retired");
    const marketStub = this.env.MARKET_DO.get(this.env.MARKET_DO.idFromName(this.state.market));
    const config = await this.marketConfig(marketStub);
    if (config instanceof Response) return config;
    const registered = await coreRegistry(this.env).listMusterPoints(this.state.market);
    const names = registered.filter((point) => point.active).map((point) => point.name);
    if (names.length > 0 || this.env.ALLOW_HEADER_AUTH !== "true") return jsonResponse({ musterPoints: names });
    return jsonResponse({ musterPoints: config.geo?.musterPoints.map((point) => point.name) ?? [] });
  }

  /** The one CartDO pricing path shared by quote and checkout. */
  private async calculatePricing(delivery: Delivery): Promise<CartPricing | Response> {
    const state = this.state;
    if (!state.market) return notFound("cart is empty or retired");
    for (const entry of state.entries) {
      const product = entry.product;
      if (!product.sellerListingId) continue;
      if (!product.packaging || !product.bagCategoryId || !product.bagCount || !product.fulfillment ||
          product.packaging.bagCategoryId !== product.bagCategoryId || product.packaging.bagCount !== product.bagCount) {
        return refusal(
          "packaging-required",
          `Product ${product.id} requires complete packaging and runner-pickup or seller-self-submit details before quote, payment, or custody codes`,
        );
      }
    }
    const marketStub = this.env.MARKET_DO.get(this.env.MARKET_DO.idFromName(state.market));
    const config = await this.marketConfig(marketStub);
    if (config instanceof Response) return config;

    const stopOrder: StopOrderEntry[] = [];
    for (const entry of state.entries) {
      const product = entry.product;
      const key = checkoutStopKey(product);
      if (!stopOrder.some((stop) => stop.key === key)) {
        stopOrder.push({
          key,
          sellerName: product.sellerName,
          exchangePoint: product.exchangePoint,
          ...(product.storeId ? { storeId: product.storeId } : {}),
          ...(product.sellerParticipantId ? { sellerParticipantId: product.sellerParticipantId } : {}),
        });
      }
    }

    let musterPoint: MusterPointSnapshot | undefined;
    if (delivery.kind === "muster-point") {
      const registry = coreRegistry(this.env);
      const registered = delivery.musterPointId
        ? await registry.musterPoint(delivery.musterPointId)
        : (await registry.listMusterPoints(state.market)).find((point) => point.name.toLowerCase() === delivery.name.toLowerCase());
      if (registered && (!registered.active || registered.marketId !== state.market)) {
        return refusal("muster-point-unavailable", "the selected Muster Point is not active in this Market");
      }
      if (registered) {
        const policy = await registry.marketMusterPolicy(state.market);
        musterPoint = {
          pointId: registered.id,
          marketId: registered.marketId,
          name: registered.name,
          location: registered.location,
          chargePolicy: registered.chargePolicyOverride ?? policy?.defaultChargePolicy ?? "buyer",
          collectionInstructions: registered.collectionInstructions,
        };
      } else if (this.env.ALLOW_HEADER_AUTH === "true") {
        const legacy = config.geo?.musterPoints.find((point) => point.name.toLowerCase() === delivery.name.toLowerCase());
        if (legacy) {
          musterPoint = {
            pointId: delivery.musterPointId ?? `legacy:${state.market}:${legacy.name}`,
            marketId: state.market,
            name: legacy.name,
            location: legacy,
            chargePolicy: "buyer",
            collectionInstructions: "Present the buyer collection challenge to point staff.",
          };
        }
      }
      if (!musterPoint) return refusal("muster-point-unresolved", "Checkout requires an active registered Muster Point and its charge policy");
    }

    const geography = await this.resolveGeography(stopOrder, delivery, config, musterPoint);
    if (!geography && this.env.ALLOW_HEADER_AUTH !== "true") {
      return refusal("location-unresolved", "Checkout geography is unresolved. Ops must configure the market center, every exchange point, and this buyer destination; the market center is never a fallback.");
    }
    const trip = geography && this.env.OSRM_BASE_URL ? await routeTrip(this.env.OSRM_BASE_URL, geography.waypoints) : null;
    const floorRateKobo = floorRate({
      ...config.floorRate,
      ...(trip ? { distanceMeters: trip.distanceMeters, estimatedDurationMs: trip.durationSeconds * 1000 } : {}),
    });
    const deliveryMarginKobo = Math.min(config.settlement.deliveryMarginKobo, floorRateKobo);
    const deliveryPricing: RunDeliveryPricing | undefined = musterPoint === undefined ? undefined : {
      runnerDeliveryBasisKobo: floorRateKobo,
      buyerDeliveryChargeKobo: musterPoint.chargePolicy === "buyer" ? floorRateKobo : 0,
      platformDeliveryFundingKobo: musterPoint.chargePolicy === "platform" ? floorRateKobo : 0,
      deliveryMarginKobo,
      netRunnerPayableKobo: floorRateKobo - deliveryMarginKobo,
    };
    return {
      config,
      stopOrder,
      geography,
      trip,
      goodsKobo: state.entries.reduce((sum, entry) => sum + entry.product.priceKobo, 0),
      floorRateKobo,
      ...(deliveryPricing ? { deliveryPricing } : {}),
      ...(musterPoint ? { musterPoint } : {}),
    };
  }

  private async replacementCheckoutQuote(cartId: string): Promise<StoredCheckoutQuote | null | Response> {
    if (!logisticsDatabaseConfigured(this.env)) {
      return errorResponse(503, "durable-commit-unavailable", "The replacement checkout commit cannot be verified without its durable database");
    }
    const resources = createLogisticsDatabase(this.env);
    try {
      return await new PostgresCheckoutRepository(resources.db).quoteByCart(cartId);
    } catch (error) {
      return errorResponse(503, "durable-commit-unavailable", error instanceof Error ? error.message : String(error));
    } finally {
      await resources.client.end().catch(() => undefined);
    }
  }

  private sameFulfillmentFinalization(
    stored: FulfillmentCartTombstone,
    request: FulfillmentCheckoutFinalization,
  ): boolean {
    return stored.cartId === request.cartId && stored.buyerId === request.buyerId &&
      stored.quoteId === request.quoteId && stored.deliveryGroupId === request.deliveryGroupId &&
      stored.planId === request.planId && stored.goodsKobo === request.goodsKobo &&
      stored.deliveryKobo === request.deliveryKobo && stored.totalKobo === request.totalKobo &&
      samePaymentRefs(stored.paymentRefs, request.paymentRefs);
  }

  private fulfillmentRetryMismatch(): Response {
    return errorResponse(
      409,
      "fulfillment-checkout-retry-mismatch",
      "A fulfillment Cart retry must reuse its original Buyer, quote, Delivery Group, Fulfillment Plan, amounts, and payment references",
    );
  }

  private async finalizeFulfillmentCheckout(request: FulfillmentCheckoutFinalization): Promise<Response> {
    const tombstone = this.fulfillmentTombstone;
    if (tombstone) {
      if (tombstone.cartId !== request.cartId) return notFound("fulfillment Cart is retired or unknown");
      if (!this.sameFulfillmentFinalization(tombstone, request)) return this.fulfillmentRetryMismatch();
      return jsonResponse({ cartId: tombstone.cartId, status: "finalized", finalizedAt: tombstone.finalizedAt });
    }

    const state = this.state;
    const inFlight = state.fulfillmentFinalization;
    if (inFlight && !this.sameFulfillmentFinalization(inFlight, request)) return this.fulfillmentRetryMismatch();
    if (!state.cartId || !state.market) return notFound("cart is empty or retired");
    if (state.cartId !== request.cartId) return conflict("fulfillment finalization addresses a different Cart");
    if (state.buyerId !== request.buyerId) return errorResponse(403, "cart-forbidden", "The Cart belongs to another Buyer");
    if ((!inFlight && state.status !== "open") || (inFlight && state.status !== "checked-out")) {
      return conflict(`cart is ${state.status}; fulfillment finalization is refused`);
    }
    if (!inFlight && state.paymentStatus !== undefined && state.paymentStatus !== "unpaid") {
      return errorResponse(409, "payment-state-locked", "Only an open unpaid Cart can begin fulfillment finalization");
    }

    const quote = await this.replacementCheckoutQuote(request.cartId);
    if (quote instanceof Response) return quote;
    if (!quote || (quote.status !== "committed" && quote.status !== "finalized") ||
        quote.quoteId !== request.quoteId || quote.cartId !== request.cartId || quote.buyerId !== request.buyerId ||
        quote.marketId !== state.market || quote.deliveryGroupId !== request.deliveryGroupId || quote.planId !== request.planId ||
        !samePaymentRefs(quote.paymentRefs, request.paymentRefs)) {
      return errorResponse(409, "durable-commit-mismatch", "The replacement checkout has no matching durable committed quote and payment receipt");
    }
    const goodsKobo = state.entries.reduce((sum, entry) => sum + entry.product.priceKobo, 0);
    if (quote.goodsKobo !== request.goodsKobo || quote.deliveryKobo !== request.deliveryKobo ||
        quote.totalKobo !== request.totalKobo || goodsKobo !== request.goodsKobo ||
        request.goodsKobo + request.deliveryKobo !== request.totalKobo) {
      return errorResponse(409, "fulfillment-amount-mismatch", "Fulfillment finalization amounts do not match the live Cart and committed quote");
    }
    if (request.durableCommittedAt < quote.createdAt) {
      return errorResponse(409, "durable-commit-mismatch", "durableCommittedAt predates the replacement quote");
    }
    if (!inFlight && fulfillmentCartFingerprint(this.cartView()) !== quote.snapshot.cartFingerprint) {
      return errorResponse(409, "quote-mismatch", "The live Cart changed after the replacement quote was issued");
    }

    const finalization: FulfillmentCartTombstone = inFlight ?? { ...request, finalizedAt: this.now() };
    if (!inFlight) {
      state.paymentStatus = "paid";
      state.status = "checked-out";
      state.fulfillmentFinalization = finalization;
      delete state.quote;
      await this.ctx.storage.put(STATE_KEY, state);
    }

    for (const entry of state.entries) {
      const retired = await this.env.PRODUCT_DO.get(this.env.PRODUCT_DO.idFromName(entry.product.id)).fetch(
        internalPost("/retire", { reason: "sold" } satisfies RetireProductRequest),
      );
      if (!retired.ok) {
        return errorResponse(502, "fulfillment-finalization-retryable", `Product ${entry.product.id} could not be retired; durable fulfillment remains committed`);
      }
    }

    const cartRetired: ServerEvent = {
      type: "cart.retired",
      cartId: state.cartId,
      market: state.market,
      reason: "checked-out",
      retiredAt: finalization.finalizedAt,
      snapshot: { ...this.cartView(), status: "checked-out", paymentStatus: "paid" },
    };
    broadcast(this.ctx, this.env, cartRetired);
    await this.env.ARCHIVE_QUEUE.send(serializeEvent(cartRetired));

    await this.ctx.storage.deleteAll();
    if (this.tombstone) await this.ctx.storage.put(TOMBSTONE_KEY, this.tombstone);
    await this.ctx.storage.put(FULFILLMENT_TOMBSTONE_KEY, finalization);
    this.fulfillmentTombstone = finalization;
    return jsonResponse({ cartId: state.cartId, status: "finalized", finalizedAt: finalization.finalizedAt });
  }

  /**
   * Checkout: validate one market, the close gate (a clear refusal when the
   * market is too close to closing), and the floor-rate delivery; then create
   * the Run (idFromName on RUN_DO, stops seeded from the accepted products),
   * emit checkout.accepted, retire the cart and its products.
   */
  private async checkout(command: CheckoutRequested, requestId?: string): Promise<Response> {
    const state = this.state;
    // Correlation: thread the edge's request id onto every internal fetch and
    // queue message this checkout spawns (append-only trace seam).
    const correlation = requestId !== undefined ? { headers: { "x-request-id": requestId } } : {};
    if (!state.cartId || !state.market) {
      // No live cart. If the command addresses a cart this DO already checked
      // out, the tombstone answers the retry: 409 with the runId, so a client
      // that lost the original response recovers its run — never a second run.
      const tombstone = this.tombstone;
      if (tombstone && tombstone.cartId === command.cartId) {
        return errorResponse(
          409,
          "cart-already-checked-out",
          `cart ${command.cartId} was already checked out; the run is ${tombstone.runId}`,
          { runId: tombstone.runId, retiredAt: tombstone.retiredAt },
        );
      }
      return notFound("cart is empty or retired");
    }
    if (command.cartId !== state.cartId) {
      // A retry naming the retired cart (not the live one) still recovers its runId.
      const tombstone = this.tombstone;
      if (tombstone && tombstone.cartId === command.cartId) {
        return errorResponse(
          409,
          "cart-already-checked-out",
          `cart ${command.cartId} was already checked out; the run is ${tombstone.runId}`,
          { runId: tombstone.runId, retiredAt: tombstone.retiredAt },
        );
      }
      return conflict(`checkout.requested addresses cart ${command.cartId}, not this cart`);
    }
    if (state.status !== "open") return conflict(`cart is ${state.status}; checkout is refused`);
    // One buyer per cart: an identified caller may only check out their own cart.
    if (state.buyerId !== undefined && state.buyerId !== "buyer:anonymous" && command.buyerId !== undefined && command.buyerId !== state.buyerId) {
      return conflict(`cart ${state.cartId} belongs to ${state.buyerId}; ${command.buyerId} cannot check it out`);
    }
    if (command.delivery.kind === "muster-point" && command.proposedDeliveryPriceKobo !== undefined) {
      return conflict("Muster Point Runs use their routed Floor Rate, not a buyer-proposed auction price");
    }
    const now = this.now();
    if (state.firstAcceptedAt === undefined || state.deadline === undefined) {
      return conflict("cart has no acceptance clock");
    }
    if (now >= state.deadline) {
      return refusal(
        "cart-deadline",
        `the cart deadline lapsed at ${new Date(state.deadline).toISOString()} — the whole cart retires and is never resurrected`,
      );
    }

    // One market per cart (GLOSSARY.md).
    const markets = new Set(state.entries.map((entry) => entry.market));
    if (markets.size !== 1 || !markets.has(state.market)) {
      return conflict("a cart may only contain products from one market");
    }

    const marketStub = this.env.MARKET_DO.get(this.env.MARKET_DO.idFromName(state.market));

    // The market close gate: refuse clearly when the trip cannot finish before close.
    const gate = await fetchInternal(marketStub, new Request("http://do/close-gate", correlation), CloseGateResponseSchema);
    if (gate instanceof Response) return gate;
    if (!gate.ok) {
      return refusal("market-close-gate", gate.refusal ?? "the market is too close to closing for this trip");
    }

    let pricing: CartPricing;
    if (command.quoteId) {
      const quoted = state.quote;
      if (!quoted || quoted.quoteId !== command.quoteId || JSON.stringify(quoted.delivery) !== JSON.stringify(command.delivery)) {
        return refusal("quote-mismatch", "the quote does not match this cart and delivery; request a fresh quote");
      }
      if (this.now() >= quoted.expiresAt) {
        return refusal("quote-expired", "the routed quote expired; request a fresh quote before checkout");
      }
      if (quoted.packagingFingerprint !== undefined && quoted.packagingFingerprint !== packagingFingerprint(state.entries)) {
        return refusal("quote-mismatch", "packaging changed after this quote; request a fresh quote");
      }
      pricing = quoted;
    } else {
      const calculated = await this.calculatePricing(command.delivery);
      if (calculated instanceof Response) return calculated;
      pricing = calculated;
    }
    const { config, stopOrder, geography, trip, floorRateKobo, deliveryPricing, musterPoint } = pricing;

    const stops = stopOrder.map((stop, index) => ({
      sellerName: stop.sellerName,
      ...(stop.storeId ? { storeId: stop.storeId } : {}),
      ...(stop.sellerParticipantId ? { sellerParticipantId: stop.sellerParticipantId } : {}),
      exchangePoint: stop.exchangePoint,
      shopItems: state.entries
        .filter((entry) => checkoutStopKey(entry.product) === stop.key)
        .map((entry) => entry.product.shopItem),
      status: (index === 0 ? "next" : "upcoming") as "next" | "upcoming",
      ...(trip?.legs[index]
        ? { legDistanceMeters: trip.legs[index].distanceMeters, legDurationSeconds: trip.legs[index].durationSeconds }
        : {}),
      ...(geography ? { location: geography.stopLocations[index]! } : {}),
    }));

    // Seller participant ids resolve payout accounts; Store ids independently
    // key stop completion. Display names remain the legacy fallback for both.
    const legs: Array<{ sellerId: string; amountKobo: number; storeId?: string }> = [];
    for (const entry of state.entries) {
      const sellerId = entry.product.sellerParticipantId ?? entry.product.sellerName;
      const storeId = entry.product.storeId;
      const leg = legs.find((candidate) => candidate.sellerId === sellerId && candidate.storeId === storeId);
      if (leg) leg.amountKobo += entry.product.priceKobo;
      else legs.push({ sellerId, amountKobo: entry.product.priceKobo, ...(storeId !== undefined ? { storeId } : {}) });
    }

    // The buyer is the checkout caller, falling back to the cart's recorded owner.
    const buyerId = command.buyerId ?? state.buyerId ?? "buyer:anonymous";

    // Payment gate (Env.PAYMENTS_REQUIRED, dev default OFF): one or more holds
    // belonging to this cart and buyer must cover goods + delivery. Additional
    // references are exact top-ups after a reroute/shortfall, never re-charges
    // of an existing hold. The gate only reads and binds verified holds.
    const paymentRefs = [...new Set([...(command.paymentRef ? [command.paymentRef] : []), ...(command.paymentRefs ?? [])])];
    if (paymentsRequired(this.env.PAYMENTS_REQUIRED) && paymentRefs.length > 0) {
      state.paymentStatus = "pending";
      await this.ctx.storage.put(STATE_KEY, state);
    }
    const verifiedHolds = new Map<string, PaymentHoldView>();
    let heldKobo: number | undefined;
    if (paymentsRequired(this.env.PAYMENTS_REQUIRED)) {
      if (paymentRefs.length === 0) {
        return refusal(
          "payment-required",
          "checkout requires a confirmed payment hold — confirm the charge and pass its txRef as paymentRef",
        );
      }
      const checkoutDeliveryKobo = command.delivery.kind === "plus-code"
        ? command.proposedDeliveryPriceKobo ?? floorRateKobo
        : deliveryPricing?.buyerDeliveryChargeKobo ?? floorRateKobo;
      const checkoutTotalKobo = legs.reduce((sum, leg) => sum + leg.amountKobo, 0) + checkoutDeliveryKobo;
      heldKobo = 0;
      for (const paymentRef of paymentRefs) {
        const hold = await this.verifyCheckoutHold(paymentRef, { cartId: state.cartId, buyerId });
        if (hold instanceof Response) return hold;
        verifiedHolds.set(paymentRef, hold);
        heldKobo += hold.amountKobo;
      }
      if (heldKobo < checkoutTotalKobo) {
        const message = `the holds cover ${heldKobo} kobo; the checkout total is ${checkoutTotalKobo} kobo`;
        return errorResponse(409, "payment-hold-insufficient", message, {
          refusal: message,
          heldKobo,
          requiredKobo: checkoutTotalKobo,
          shortfallKobo: checkoutTotalKobo - heldKobo,
        });
      }
    }

    const runId = runIdForCart(state.cartId);
    const runKind = command.delivery.kind === "muster-point" ? "muster-point" as const : "buyer-location" as const;
    const legacyAssigned = runKind === "buyer-location" && this.env.ALLOW_HEADER_AUTH === "true";
    const run = {
      id: runId,
      market: state.market,
      status: (legacyAssigned ? "assigned" : "unassigned") as "assigned" | "unassigned",
      kind: runKind,
      floorRateKobo,
      ...(deliveryPricing ? { deliveryPricing } : {}),
      ...(musterPoint ? { musterPoint } : {}),
      ...(runKind === "buyer-location" && !legacyAssigned
        ? { auctionExpiresAt: Math.min(now + TRIP_AUCTION_EXPIRY_MS, config.closeAt) }
        : {}),
      delivery: command.delivery,
      receiver: command.receiver,
      delegatedByParticipantId: buyerId,
      stops,
      handoffs: [],
      route: {
        distanceMeters: trip?.distanceMeters ?? config.floorRate.distanceMeters,
        durationSeconds: trip?.durationSeconds ?? config.floorRate.estimatedDurationMs / 1000,
        ...(trip?.geometry ? { geometry: trip.geometry } : {}),
        ...(geography ? { destination: geography.deliveryLocation } : {}),
      },
    };

    // Buyer-location demos retain their seeded runner. Production buyer-location
    // Runs await explicit auction selection; every Muster Run awaits acceptance.
    const runnerId = legacyAssigned ? "runner:internal" : null;
    const sellerParticipantIds = [...new Set(state.entries.flatMap((entry) => entry.product.sellerParticipantId ? [entry.product.sellerParticipantId] : []))];
    // Bind verified holds before exposing a live Run. Expiry and refunds can then
    // discover only real bound buyer funds; a bind failure leaves checkout retryable.
    if (paymentsRequired(this.env.PAYMENTS_REQUIRED)) {
      state.paymentStatus = "ambiguous";
      await this.ctx.storage.put(STATE_KEY, state);
      for (const paymentRef of paymentRefs) {
        const verified = verifiedHolds.get(paymentRef)!;
        if (verified.runId === runId) continue;
        if (verified.runId !== null) return refusal("payment-hold-mismatch", "the hold is bound to a different Run");
        const bindFailure = await this.bindHoldToRun(paymentRef, runId);
        if (bindFailure) return bindFailure;
      }
    }

    const runStub = this.env.RUN_DO.get(this.env.RUN_DO.idFromName(runId));
    const seeded = await runStub.fetch(
      internalPost(
        "/seed",
        {
          run,
          legs,
          settlement: config.settlement,
          buyerId,
          runnerId,
          ...(sellerParticipantIds.length > 0 ? { sellerParticipantIds } : {}),
          ...(heldKobo !== undefined ? { buyerHoldKobo: heldKobo } : {}),
          ...(command.proposedDeliveryPriceKobo !== undefined ? { proposedDeliveryPriceKobo: command.proposedDeliveryPriceKobo } : {}),
          paymentRefs,
        },
        correlation.headers !== undefined ? new Headers(correlation.headers) : undefined,
      ),
    );
    if (!seeded.ok) {
      return new Response(await seeded.text(), { status: 502, headers: { "content-type": "application/json" } });
    }
    const seedReceipt = await seeded.json() as { deliveryCode?: string; deliveryCodeExpiresAt?: number };
    if (!seedReceipt.deliveryCode || seedReceipt.deliveryCodeExpiresAt === undefined) {
      return errorResponse(502, "bad-run-response", "run did not issue a delivery code");
    }
    state.paymentStatus = "paid";
    await this.ctx.storage.put(STATE_KEY, state);

    // Announce the live Run so the archive consumer can maintain the
    // live_runs index (admin ops dashboard). Fire-and-forget: a queue
    // failure never blocks checkout — the seeded RunDO re-emits it on retry
    // and before auction/Muster assignment work.
    // storeIds: canonical Store ids, with sellerName retained only for
    // legacy Products, so a seller can discover runs containing their products.
    const storeIds = [...new Set(state.entries.map((entry) => entry.product.storeId ?? entry.product.sellerName))];
    const runStarted: ServerEvent = {
      type: "run.started",
      runId,
      market: state.market,
      status: run.status,
      runKind,
      runnerId,
      ...(deliveryPricing ? { deliveryPricing } : {}),
      ...(musterPoint ? { musterPoint } : {}),
      ...(run.auctionExpiresAt !== undefined ? { auctionExpiresAt: run.auctionExpiresAt } : {}),
      buyerId,
      startedAt: now,
      stopCount: stops.length,
      storeIds,
      ...(sellerParticipantIds.length > 0 ? { sellerParticipantIds } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
    };
    await this.env.ARCHIVE_QUEUE.send(serializeEvent(runStarted)).catch((error: unknown) => {
      console.error("run.started archive send failed", error);
    });

    // Checkout accepted: the buyer is committed; the Run takes over.
    const accepted: ServerEvent = {
      type: "checkout.accepted",
      cartId: state.cartId,
      runId,
      floorRateKobo,
      ...(command.proposedDeliveryPriceKobo !== undefined ? { proposedDeliveryPriceKobo: command.proposedDeliveryPriceKobo } : {}),
      ...(deliveryPricing ? { deliveryPricing } : {}),
      ...(musterPoint ? { musterPoint } : {}),
      delivery: command.delivery,
      receiver: command.receiver,
      buyerId,
      runnerId,
    };
    // The broadcast and notification pipeline never carry the raw delivery code.
    broadcast(this.ctx, this.env, accepted);

    // Retirement: every product is sold; the cart is checked out. Archive
    // snapshots go on the queue, then DO storage is deleted (ADR-0010).
    const retiredAt = now;
    for (const entry of state.entries) {
      const productStub = this.env.PRODUCT_DO.get(this.env.PRODUCT_DO.idFromName(entry.product.id));
      await productStub
        .fetch(
          internalPost(
            "/retire",
            { reason: "sold" } satisfies RetireProductRequest,
            correlation.headers !== undefined ? new Headers(correlation.headers) : undefined,
          ),
        )
        .catch(() => {
          // A failed notification leaves the product to its own TTL clock;
          // the cart record below remains the source of truth for the sale.
        });
    }
    const cartRetired: ServerEvent = {
      type: "cart.retired",
      cartId: state.cartId,
      market: state.market,
      reason: "checked-out",
      retiredAt,
      snapshot: { ...this.cartView(), status: "checked-out" },
      ...(requestId !== undefined ? { requestId } : {}),
    };
    broadcast(this.ctx, this.env,cartRetired);
    await this.env.ARCHIVE_QUEUE.send(serializeEvent(cartRetired));
    // Doctrine (ADR-0010): retirement = archive snapshot + delete DO storage.
    // The tombstone is the ONE exception — a minimal receipt so a checkout
    // retry can recover its runId (409 cart-already-checked-out) instead of a
    // bare 404. It is not retained cart state and can never seed a second run
    // (RunDO seed idempotency remains the second line of defense).
    await this.ctx.storage.deleteAll();
    const tombstone: CartTombstone = { retired: true, cartId: state.cartId, runId, retiredAt };
    await this.ctx.storage.put(TOMBSTONE_KEY, tombstone);
    this.tombstone = tombstone;
    return jsonResponse({
      ...accepted,
      deliveryCode: seedReceipt.deliveryCode,
      deliveryCodeExpiresAt: seedReceipt.deliveryCodeExpiresAt,
    });
  }

  private async marketConfig(
    marketStub: DurableObjectStub,
    correlation: { headers?: Record<string, string> } = {},
  ): Promise<MarketConfig | Response> {
    return fetchInternal(marketStub, new Request("http://do/config", correlation), MarketConfigSchema);
  }

  private paymentsBaseUrl(): string {
    return (this.env.PAYMENTS_URL ?? PAYMENTS_URL_DEFAULT).replace(/\/+$/, "");
  }

  /** Read one verified hold; aggregate coverage is checked across all references. */
  private async verifyCheckoutHold(
    paymentRef: string,
    context: { cartId: string; buyerId: string },
  ): Promise<PaymentHoldView | Response> {
    if (!paymentsAuthConfigured(this.env)) {
      return errorResponse(502, "payments-auth-unconfigured", "PAYMENTS_INTERNAL_TOKEN is required; checkout is not completed");
    }
    let upstream: Response;
    try {
      upstream = await fetch(`${this.paymentsBaseUrl()}/payments/holds/${encodeURIComponent(paymentRef)}`, {
        headers: paymentsServiceHeaders(this.env),
      });
    } catch {
      return errorResponse(502, "payments-unavailable", "the payments service did not respond; checkout is not completed");
    }
    if (upstream.status === 404) {
      return refusal(
        "payment-hold-not-found",
        "no confirmed hold exists for this paymentRef — confirm the charge at /payments/charges/confirm first",
      );
    }
    if (!upstream.ok) {
      return errorResponse(502, "payments-unavailable", `the payments service answered ${upstream.status}`);
    }
    let raw: unknown;
    try {
      raw = await upstream.json();
    } catch {
      return errorResponse(502, "bad-payments-response", "the hold read was not JSON");
    }
    const hold = PaymentHoldViewSchema.safeParse(raw);
    if (!hold.success) {
      return errorResponse(502, "bad-payments-response", "the hold read failed validation");
    }
    if (hold.data.status !== "held") {
      return refusal("payment-hold-not-held", `the hold is ${hold.data.status}; checkout requires a held hold`);
    }
    if (hold.data.cartId !== context.cartId) {
      return refusal("payment-hold-mismatch", "the hold belongs to a different cart");
    }
    if (hold.data.buyerId !== context.buyerId) {
      return refusal("payment-hold-mismatch", "the hold belongs to a different buyer");
    }
    return hold.data;
  }

  /** Bind a verified hold before the Run becomes live; failures refuse a retryable checkout. */
  private async bindHoldToRun(paymentRef: string, runId: string): Promise<Response | null> {
    if (!paymentsAuthConfigured(this.env)) {
      return errorResponse(502, "payments-auth-unconfigured", "PAYMENTS_INTERNAL_TOKEN is required; checkout is not completed");
    }
    try {
      const bound = await fetch(`${this.paymentsBaseUrl()}/payments/holds/${encodeURIComponent(paymentRef)}/bind`, {
        method: "POST",
        headers: paymentsServiceHeaders(this.env, { "content-type": "application/json" }),
        body: JSON.stringify({ runId }),
      });
      if (!bound.ok) {
        console.error(JSON.stringify({ event: "payment.hold_bind_failed", paymentRef, runId, status: bound.status }));
        return errorResponse(502, "payment-hold-bind-failed", "the verified hold could not be bound; retry checkout");
      }
      return null;
    } catch (error) {
      console.error(JSON.stringify({ event: "payment.hold_bind_failed", paymentRef, runId, error: String(error) }));
      return errorResponse(502, "payment-hold-bind-failed", "the verified hold could not be bound; retry checkout");
    }
  }

  /**
   * Resolve the trip's geography from the market config: runner start (market
   * center) → seller stops in order → delivery. Unknown names/codes fail closed:
   * the center is a short-Plus-Code reference, never an enforcement fallback.
   */
  private async resolveGeography(
    stopOrder: StopOrderEntry[],
    delivery: Delivery,
    config: MarketConfig,
    musterPoint?: MusterPointSnapshot,
  ): Promise<CartGeography | null> {
    const geo = config.geo;
    if (!geo) return null;
    const center: GeoPointValue = geo.center;

    const findPoint = (points: GeoPoint[], name: string): GeoPointValue | undefined =>
      points.find((point) => point.name === name) ??
      points.find((point) => point.name.toLowerCase() === name.toLowerCase());

    const registry = stopOrder.some((stop) => stop.storeId !== undefined) ? coreRegistry(this.env) : null;
    const stopLocations = await Promise.all(stopOrder.map(async (stop) => {
      const store = stop.storeId === undefined || registry === null ? null : await registry.store(stop.storeId);
      return store?.pickupLocation?.location ?? findPoint(geo.exchangePoints, stop.exchangePoint);
    }));
    if (stopLocations.some((point) => point === undefined)) return null;

    const deliveryLocation = delivery.kind === "muster-point"
      ? musterPoint?.location ?? findPoint(geo.musterPoints, delivery.name)
      : plusCodeToLocation(delivery.plusCode, center);
    if (!deliveryLocation) return null;

    return {
      waypoints: [center, ...stopLocations as GeoPointValue[], deliveryLocation],
      stopLocations: stopLocations as GeoPointValue[],
      deliveryLocation,
    };
  }

  /** The wire projection of this cart. */
  private cartView(): Cart {
    const state = this.state;
    return {
      id: state.cartId ?? cartIdForBuyer(state.market ?? "unknown", state.buyerId ?? "buyer:anonymous"),
      market: state.market ?? "unknown",
      products: state.entries.map((entry) => entry.product),
      firstAcceptedAt: state.firstAcceptedAt ?? 0,
      acceptanceCount: state.acceptanceCount,
      deadline: state.deadline ?? 0,
      status: state.status,
      ...(state.buyerId ? { buyerId: state.buyerId } : {}),
      ...(state.paymentStatus ? { paymentStatus: state.paymentStatus } : {}),
    };
  }

  private async releaseUnpaid(reason: "aborted" | "deadline-expired"): Promise<Response> {
    if (!this.state.cartId || !this.state.market || this.state.deadline === undefined) return notFound("cart is empty or retired");
    this.state.status = "retired";
    this.state.releaseReason = reason;
    await this.ctx.storage.put(STATE_KEY, this.state);
    const retiredAt = this.now();
    const retiredProducts = this.state.entries.map((entry) => ({ ...entry.product, status: "retired" as const }));

    const retireRequest: RetireProductRequest = { reason: "cart-retired" };
    for (const entry of this.state.entries) {
      const productStub = this.env.PRODUCT_DO.get(this.env.PRODUCT_DO.idFromName(entry.product.id));
      const retired = await productStub.fetch(internalPost("/retire", retireRequest));
      if (!retired.ok) throw new Error(`Product ${entry.product.id} could not be retired (${retired.status}); Cart release remains retryable`);
    }

    const cartRetired: ServerEvent = {
      type: "cart.retired",
      cartId: this.state.cartId,
      market: this.state.market,
      reason,
      retiredAt,
      snapshot: {
        id: this.state.cartId,
        market: this.state.market,
        products: retiredProducts,
        firstAcceptedAt: this.state.firstAcceptedAt ?? 0,
        acceptanceCount: this.state.acceptanceCount,
        deadline: this.state.deadline,
        status: "retired",
        ...(this.state.buyerId ? { buyerId: this.state.buyerId } : {}),
        ...(this.state.paymentStatus ? { paymentStatus: this.state.paymentStatus } : {}),
      },
    };
    broadcast(this.ctx, this.env, cartRetired);
    await this.env.ARCHIVE_QUEUE.send(serializeEvent(cartRetired));
    const tombstone = (await this.ctx.storage.get<CartTombstone>(TOMBSTONE_KEY)) ?? null;
    await this.ctx.storage.deleteAll();
    if (tombstone) await this.ctx.storage.put(TOMBSTONE_KEY, tombstone);
    return jsonResponse(cartRetired);
  }

  async alarm(): Promise<void> {
    // Doctrine: load state from storage at the start of the alarm.
    this.state =
      (await this.ctx.storage.get<CartState>(STATE_KEY)) ?? { entries: [], acceptanceCount: 0, status: "open" };
    if (this.state.status === "retired" && this.state.releaseReason === "deadline-expired") {
      await this.releaseUnpaid("deadline-expired");
      return;
    }
    if (this.state.status !== "open" || this.state.deadline === undefined) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    if (this.state.paymentStatus !== undefined && this.state.paymentStatus !== "unpaid") {
      // A lapsed deadline never overrides payment pending/ambiguous/paid state.
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const now = this.now();
    if (now < this.state.deadline) {
      await this.ctx.storage.put(STATE_KEY, this.state);
      await this.ctx.storage.setAlarm(this.state.deadline);
      return;
    }
    await this.releaseUnpaid("deadline-expired");
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    handleWebSocketMessage(ws, message);
    this.telemetry.beat(this.env, this.ctx.id.name ?? "unknown", this.state.market, true);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    handleWebSocketClose(ws, code, reason);
    this.telemetry.beat(this.env, this.ctx.id.name ?? "unknown", this.state.market, true);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    handleWebSocketError(ws);
  }
}
