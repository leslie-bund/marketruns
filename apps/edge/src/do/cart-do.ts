import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { TelemetryReporter } from "./telemetry.js";
import { cartDeadline } from "@market-runs/domain";
import type { Cart, CartPaymentState, Product, ServerEvent } from "@market-runs/proto";
import type { Env } from "../config/env.js";
import {
  acceptHibernatedWebSocket,
  broadcast,
  conflict,
  errorResponse,
  handleWebSocketClose,
  handleWebSocketError,
  handleWebSocketMessage,
  internalErrorGuard,
  isWebSocketUpgrade,
  jsonResponse,
  notFound,
  parseInternal,
  refusal,
  serializeEvent,
} from "./runtime/index.js";
import { STATE_KEY } from "./state.js";
import type { CancelCartRequest, CartAppendRequest, CartPaymentStateRequest, CartProductPackagingRequest, RetireProductRequest } from "./schemas.js";
import { CancelCartRequestSchema, CartAppendRequestSchema, CartPaymentStateRequestSchema, CartProductPackagingRequestSchema } from "./schemas.js";
import { internalPost } from "./transport.js";
import { cartIdForBuyer } from "../config/ids.js";
import { createLogisticsDatabase, logisticsDatabaseConfigured } from "../logistics/db.js";
import { PostgresCheckoutRepository, type StoredCheckoutQuote } from "../logistics/checkout-repository.js";
import type { FulfillmentCheckoutFinalization } from "../logistics/checkout-service.js";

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

interface CartEntry {
  product: Product;
  /** The product's market, recorded at acceptance so the one-market rule is checkable. */
  market: string;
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
    if (request.method === "POST" && path === "/fulfillment-checkout") {
      const parsed = await parseInternal(request, FulfillmentCheckoutFinalizeSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.finalizeFulfillmentCheckout(parsed.data));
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
    await this.ctx.storage.put(FULFILLMENT_TOMBSTONE_KEY, finalization);
    this.fulfillmentTombstone = finalization;
    return jsonResponse({ cartId: state.cartId, status: "finalized", finalizedAt: finalization.finalizedAt });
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
    await this.ctx.storage.deleteAll();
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
