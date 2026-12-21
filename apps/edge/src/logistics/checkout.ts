import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  CartUpdatedSchema,
  FulfillmentGeoPointSchema,
  PaymentHoldViewSchema,
  type PaymentHoldView,
} from "@market-runs/proto";
import type { Env } from "../config/env.js";
import { edgeRedis } from "../config/redis.js";
import { participant, requireTransactionRole } from "../app/middleware/participant.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { internalPost } from "../do/transport.js";
import { paymentsAuthConfigured, paymentsServiceHeaders } from "../config/payments-auth.js";
import { createLogisticsDatabase, logisticsDatabaseConfigured } from "./db.js";
import { PostgresLogisticsRouteCache } from "./postgres-route-cache.js";
import type { LogisticsRouteCache } from "./route-planner.js";
import {
  CheckoutError,
  PostgresCheckoutRepository,
  type CheckoutRepository,
} from "./checkout-repository.js";
import {
  FulfillmentCheckoutService,
  type CheckoutCartStore,
  type CheckoutPayments,
  type FulfillmentCheckoutFinalization,
} from "./checkout-service.js";

const Id = z.string().min(1).max(200);
const DestinationSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("collection"),
    collectionPointId: Id,
    instructions: z.string().trim().min(1).max(2000).optional(),
  }).strict(),
  z.object({
    mode: z.literal("home"),
    address: z.string().trim().min(1).max(1000),
    plusCode: z.string().trim().min(1).max(100).optional(),
    instructions: z.string().trim().min(1).max(2000).optional(),
    location: FulfillmentGeoPointSchema,
  }).strict(),
]);

export const FulfillmentQuoteRequestSchema = z.object({
  cartId: Id,
  destination: DestinationSchema,
  deliveryGroupId: Id.optional(),
}).strict();

export const FulfillmentDeliveryOptionsRequestSchema = z.object({
  cartId: Id,
  home: z.object({
    address: z.string().trim().min(1).max(1000),
    plusCode: z.string().trim().min(1).max(100).optional(),
    instructions: z.string().trim().min(1).max(2000).optional(),
    location: FulfillmentGeoPointSchema,
  }).strict().optional(),
}).strict();

export const FulfillmentCheckoutRequestSchema = z.object({
  cartId: Id,
  quoteId: Id,
  paymentRefs: z.array(z.string().min(1).max(200)).min(1).max(20),
}).strict();

export const BuyerCheckoutQuoteResponseSchema = z.object({
  quoteId: Id,
  cartId: Id,
  deliveryGroupId: Id,
  goodsKobo: z.number().int().nonnegative(),
  deliveryKobo: z.number().int().nonnegative(),
  totalKobo: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
}).strict();

const DeliveryEstimateFields = {
  goodsKobo: z.number().int().nonnegative(),
  deliveryKobo: z.number().int().nonnegative(),
  totalKobo: z.number().int().nonnegative(),
  estimateExpiresAt: z.number().int().nonnegative(),
};

export const BuyerDeliveryOptionResponseSchema = z.discriminatedUnion("kind", [
  z.object({
    ...DeliveryEstimateFields,
    kind: z.literal("collection"),
    collectionPoint: z.object({
      id: Id,
      name: z.string().trim().min(1).max(200),
      location: FulfillmentGeoPointSchema,
      collectionHours: z.record(z.unknown()),
      instructions: z.string().trim().min(1).max(2000).optional(),
    }).strict(),
  }).strict(),
  z.object({ ...DeliveryEstimateFields, kind: z.literal("home") }).strict(),
]);

export const BuyerDeliveryOptionsResponseSchema = z.object({
  cartId: Id,
  quoteRequired: z.literal(true),
  options: z.array(BuyerDeliveryOptionResponseSchema),
  unavailableCount: z.number().int().nonnegative(),
}).strict();

export const BuyerCheckoutConfirmationResponseSchema = z.object({
  deliveryGroupId: Id,
  status: z.literal("confirmed"),
  goodsKobo: z.number().int().nonnegative(),
  deliveryKobo: z.number().int().nonnegative(),
  totalKobo: z.number().int().nonnegative(),
}).strict();

const FinalizationReceiptSchema = z.object({
  cartId: Id,
  status: z.literal("finalized"),
  finalizedAt: z.number().int().nonnegative(),
}).strict();

export type CheckoutHonoEnvironment = { Bindings: Env };
type CheckoutContext = Context<CheckoutHonoEnvironment>;

export class DurableObjectCheckoutCartStore implements CheckoutCartStore {
  constructor(private readonly env: Pick<Env, "CART_DO">) {}

  async read(cartId: string) {
    const response = await this.stub(cartId).fetch(new Request("http://do/"));
    if (response.status === 404) throw new CheckoutError(404, "cart-not-found", "The live Cart is empty, retired, or already finalized");
    if (!response.ok) throw new CheckoutError(502, "cart-read-failed", "CartDO did not return the live Cart");
    const parsed = CartUpdatedSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new CheckoutError(502, "bad-cart-response", "CartDO returned an invalid live Cart projection");
    return parsed.data.cart;
  }

  async finalize(request: FulfillmentCheckoutFinalization) {
    const response = await this.stub(request.cartId).fetch(internalPost("/fulfillment-checkout", {
      type: "fulfillment.checkout.finalize",
      ...request,
    }));
    if (!response.ok) {
      throw new CheckoutError(502, "cart-finalization-unavailable", "CartDO must implement POST /fulfillment-checkout; durable fulfillment remains committed and retryable");
    }
    const parsed = FinalizationReceiptSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new CheckoutError(502, "bad-cart-finalization", "CartDO returned an invalid fulfillment finalization receipt");
    return parsed.data;
  }

  private stub(cartId: string): DurableObjectStub {
    return this.env.CART_DO.get(this.env.CART_DO.idFromName(cartId));
  }
}

export class HttpCheckoutPayments implements CheckoutPayments {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly env: Pick<Env, "PAYMENTS_URL" | "PAYMENTS_INTERNAL_TOKEN" | "ALLOW_HEADER_AUTH" | "PAYMENTS_SERVICE">,
    fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? ((input, init) => fetch(input, init));
  }

  async verifyHold(paymentRef: string): Promise<PaymentHoldView> {
    if (!paymentsAuthConfigured(this.env)) throw new CheckoutError(502, "payments-auth-unconfigured", "Payments service authentication is required");
    let response: Response;
    try {
      response = await this.request(`/payments/holds/${encodeURIComponent(paymentRef)}`, {
        headers: paymentsServiceHeaders(this.env),
      });
    } catch {
      throw new CheckoutError(502, "payments-unavailable", "The payments service did not respond; checkout was not committed");
    }
    if (response.status === 404) throw new CheckoutError(409, "payment-hold-not-found", "No server-confirmed hold exists for this payment reference");
    if (!response.ok) throw new CheckoutError(502, "payments-unavailable", "The payments service could not verify the hold");
    const parsed = PaymentHoldViewSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new CheckoutError(502, "bad-payments-response", "The payments hold read failed validation");
    return parsed.data;
  }

  async bindHold(paymentRef: string, input: { cartId: string; deliveryGroupId: string; planId: string }): Promise<void> {
    try {
      const response = await this.request(`/payments/holds/${encodeURIComponent(paymentRef)}/bind`, {
        method: "POST",
        headers: paymentsServiceHeaders(this.env, { "content-type": "application/json" }),
        body: JSON.stringify({
          runId: `fulfillment-cart:${input.cartId}`,
          fulfillmentCartId: input.cartId,
          deliveryGroupId: input.deliveryGroupId,
          planId: input.planId,
        }),
      });
      if (!response.ok) throw new CheckoutError(502, "payment-hold-bind-failed", "The verified hold could not be bound; durable checkout remains retryable");
    } catch (error) {
      if (error instanceof CheckoutError) throw error;
      throw new CheckoutError(502, "payment-hold-bind-failed", "The hold bind outcome is ambiguous; retry without releasing any Listing");
    }
  }

  private request(path: string, init?: RequestInit): Promise<Response> {
    const target = `${this.baseUrl()}${path}`;
    return this.env.PAYMENTS_SERVICE
      ? this.env.PAYMENTS_SERVICE.fetch(target, init)
      : this.fetchImpl(target, init);
  }

  private baseUrl(): string {
    return (this.env.PAYMENTS_URL ?? "http://localhost:8790").replace(/\/+$/, "");
  }
}

export interface FulfillmentCheckoutRouteOptions {
  service?: FulfillmentCheckoutService;
  repository?: CheckoutRepository;
  carts?: CheckoutCartStore;
  payments?: CheckoutPayments;
  routeCache?: LogisticsRouteCache;
  osrmBaseUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  id?: () => string;
  quoteTtlMs?: number;
}

function failure(error: unknown): Response {
  if (error instanceof CheckoutError) return errorResponse(error.status, error.code, error.message, error.details);
  if (error instanceof z.ZodError) return errorResponse(400, "invalid-request", "Request failed validation", { issues: error.issues });
  return errorResponse(503, "fulfillment-checkout-unavailable", error instanceof Error ? error.message : String(error));
}

export function fulfillmentCheckoutRoutes(options: FulfillmentCheckoutRouteOptions = {}): Hono<CheckoutHonoEnvironment> {
  const app = new Hono<CheckoutHonoEnvironment>();
  app.use("*", participant());
  const buyerOnly = async (c: CheckoutContext, next: () => Promise<void>) => {
    const who = c.get("participant");
    if (who.source === "anonymous" || who.source === "unauthenticated") return errorResponse(401, "unauthorized", "An authenticated Participant is required");
    const denied = await requireTransactionRole(c, "buyer");
    if (denied) return denied;
    await next();
  };
  for (const path of ["/delivery-options", "/quote", "/checkout"]) app.use(path, buyerOnly);

  const handle = (handler: (c: CheckoutContext, service: FulfillmentCheckoutService) => Promise<Response>) => async (c: CheckoutContext): Promise<Response> => {
    let resources: ReturnType<typeof createLogisticsDatabase> | undefined;
    try {
      let service = options.service;
      if (!service) {
        if (!options.repository && !logisticsDatabaseConfigured(c.env)) {
          return errorResponse(503, "logistics-database-unconfigured", "Configure HYPERDRIVE or local DATABASE_URL for fulfillment checkout");
        }
        if (!options.repository) resources = createLogisticsDatabase(c.env);
        const repository = options.repository ?? new PostgresCheckoutRepository(resources!.db, edgeRedis(c.env));
        const routeCache = options.routeCache ?? (resources ? new PostgresLogisticsRouteCache(resources.db) : undefined);
        if (!routeCache) throw new CheckoutError(503, "route-cache-unconfigured", "A Postgres logistics route cache is required");
        service = new FulfillmentCheckoutService({
          repository,
          carts: options.carts ?? new DurableObjectCheckoutCartStore(c.env),
          payments: options.payments ?? new HttpCheckoutPayments(c.env, options.fetchImpl),
          routeCache,
          osrmBaseUrl: options.osrmBaseUrl ?? c.env.OSRM_BASE_URL ?? "",
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(options.now ? { now: options.now } : {}),
          ...(options.id ? { id: options.id } : {}),
          ...(options.quoteTtlMs !== undefined ? { quoteTtlMs: options.quoteTtlMs } : {}),
        });
      }
      return await handler(c, service);
    } catch (error) {
      return failure(error);
    } finally {
      if (resources) await resources.client.end().catch(() => undefined);
    }
  };

  app.post("/delivery-options", handle(async (c, service) => {
    const input = FulfillmentDeliveryOptionsRequestSchema.parse(await c.req.json().catch(() => null));
    return jsonResponse(BuyerDeliveryOptionsResponseSchema.parse(await service.deliveryOptions(c.get("participant").id, input)));
  }));

  app.post("/quote", handle(async (c, service) => {
    const input = FulfillmentQuoteRequestSchema.parse(await c.req.json().catch(() => null));
    return jsonResponse(BuyerCheckoutQuoteResponseSchema.parse(await service.quote(c.get("participant").id, input)));
  }));

  app.post("/checkout", handle(async (c, service) => {
    const input = FulfillmentCheckoutRequestSchema.parse(await c.req.json().catch(() => null));
    return jsonResponse(BuyerCheckoutConfirmationResponseSchema.parse(await service.checkout(c.get("participant").id, input)));
  }));

  return app;
}
