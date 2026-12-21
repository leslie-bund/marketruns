import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  ProductOfferedSchema,
  BagCategorySchema,
  SellerListingFulfillmentSchema,
  type BagCategory,
  type PackagingSnapshot,
  type Product,
  type SellerListingSnapshot,
  type ShopItemRecord,
} from "@market-runs/proto";
import type { Env } from "../../config/env.js";
import { errorResponse, jsonResponse } from "../../do/runtime/index.js";
import { internalPost } from "../../do/transport.js";
import { RematchListingCommandSchema } from "../../do/schemas.js";
import { coreRegistry, headerAuthAllowed } from "../../registry/index.js";
import { participant, requireTransactionRole } from "../middleware/participant.js";
import { createLogisticsDatabase, logisticsDatabaseConfigured } from "../../logistics/db.js";

export interface RecommerceEnvironment extends Env {
  RECOMMERCE_INTERNAL_TOKEN?: string;
}

type RecommerceContext = Context<{ Bindings: RecommerceEnvironment }>;

export interface HistoricalPackagingRecommendation {
  bagCategoryId: string;
  bagCount: number;
  label?: string;
}

export interface PackagingCatalog {
  listBagCategories(): Promise<BagCategory[]>;
  historicalRecommendation(
    product: Product,
    listing: SellerListingSnapshot,
  ): Promise<HistoricalPackagingRecommendation | null>;
}

export interface FulfillmentListingRouteOptions {
  catalog?: PackagingCatalog;
  now?: () => number;
}

export interface InternalRecommerceRouteOptions {
  internalToken?: string;
}

class RecommerceRouteError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const IdSchema = z.string().trim().min(1).max(200);
const ListingContentSchema = z.record(z.unknown());
const ListingMediaSchema = z.array(z.record(z.unknown())).max(50);
const ListingTemplateSchema = z.record(z.unknown());
const ListingCreateSchema = z.object({
  id: IdSchema.optional(),
  storeId: IdSchema,
  marketId: IdSchema,
  name: z.string().trim().min(1).max(200),
  fulfillment: SellerListingFulfillmentSchema,
  bagCategoryId: IdSchema,
  bagCategoryVersion: z.number().int().positive(),
  content: ListingContentSchema.default({}),
  media: ListingMediaSchema.default([]),
  productTemplate: ListingTemplateSchema.default({}),
}).strict();
const ListingUpdateSchema = ListingCreateSchema.omit({
  id: true,
  storeId: true,
  marketId: true,
}).partial().refine((value) => Object.values(value).some((entry) => entry !== undefined), {
  message: "At least one Listing field must be supplied",
});
const PackagingMutationSchema = z.object({
  bagCategoryId: IdSchema,
  bagCount: z.number().int().positive(),
  submissionMethod: SellerListingFulfillmentSchema,
}).strict();
const DrainRequestSchema = z.object({
  marketId: IdSchema,
  sellerListingId: IdSchema.optional(),
}).strict();
const DrainResultSchema = z.object({ results: z.array(z.record(z.unknown())) });

function pathParam(c: RecommerceContext, name: string): string {
  return IdSchema.parse(c.req.param(name));
}

function participantAuthenticated(c: RecommerceContext): Response | null {
  const who = c.get("participant");
  if (!who || who.source === "anonymous" || who.source === "unauthenticated") {
    return errorResponse(401, "unauthorized", "An authenticated Participant is required");
  }
  return null;
}

const authenticated: MiddlewareHandler<{ Bindings: RecommerceEnvironment }> = async (c, next) => {
  const denied = participantAuthenticated(c);
  if (denied) return denied;
  await next();
};

const sellerOnly: MiddlewareHandler<{ Bindings: RecommerceEnvironment }> = async (c, next) => {
  const denied = await requireTransactionRole(c, "seller");
  if (denied) return denied;
  await next();
};

const buyerOnly: MiddlewareHandler<{ Bindings: RecommerceEnvironment }> = async (c, next) => {
  const denied = await requireTransactionRole(c, "buyer");
  if (denied) return denied;
  await next();
};

function routeFailure(error: unknown): Response {
  if (error instanceof RecommerceRouteError) return errorResponse(error.status, error.code, error.message);
  if (error instanceof z.ZodError) {
    return errorResponse(400, "invalid-request", "Request failed validation", { issues: error.issues });
  }
  return errorResponse(503, "fulfillment-unavailable", error instanceof Error ? error.message : String(error));
}

async function requestJson<S extends z.ZodTypeAny>(c: RecommerceContext, schema: S): Promise<z.output<S>> {
  return schema.parse(await c.req.json().catch(() => null));
}

async function ownedStore(c: RecommerceContext, storeId: string, marketId: string) {
  const store = await coreRegistry(c.env).store(storeId);
  if (!store || store.sellerParticipantId !== c.get("participant").id ||
      store.market.toLowerCase() !== marketId.toLowerCase()) {
    throw new RecommerceRouteError(403, "forbidden", "Seller does not own this Store in the requested Market");
  }
  return store;
}

async function ownedListing(c: RecommerceContext, listingId: string): Promise<SellerListingSnapshot> {
  const listing = await coreRegistry(c.env).sellerListing(listingId);
  if (!listing) throw new RecommerceRouteError(404, "listing-not-found", "Seller Listing not found");
  if (listing.sellerId !== c.get("participant").id) {
    throw new RecommerceRouteError(403, "forbidden", "Seller does not own this Listing");
  }
  return listing;
}

function validateTemplateStore(productTemplate: Record<string, unknown>, shopItems: ShopItemRecord[]): void {
  const dictionaryId = productTemplate.shopItemDictionaryId;
  if (typeof dictionaryId !== "string") throw new RecommerceRouteError(400, "shop-item-selection-required", "The Listing template requires a global Shop Item dictionary entry");
  if (!shopItems.some((item) => item.active && item.dictionaryId === dictionaryId)) {
    throw new RecommerceRouteError(403, "shop-item-inactive", "The Listing template Shop Item is not active in this Store");
  }
}

async function ownedProduct(c: RecommerceContext, productId: string) {
  const response = await c.env.PRODUCT_DO.get(c.env.PRODUCT_DO.idFromName(productId)).fetch(new Request("http://do/"));
  if (!response.ok) return { response };
  const offered = ProductOfferedSchema.parse(await response.json());
  const product = offered.product;
  if (product.sellerParticipantId !== c.get("participant").id) {
    throw new RecommerceRouteError(403, "forbidden", "Seller does not own this Product");
  }
  if (!product.sellerListingId) {
    throw new RecommerceRouteError(409, "seller-listing-required", "Packaging requires a Product created from a Seller Listing");
  }
  const listing = await ownedListing(c, product.sellerListingId);
  return { product, listing };
}

function visibleCategories(categories: BagCategory[], snapshot?: PackagingSnapshot): BagCategory[] {
  return categories.filter((category) => category.active ||
    (snapshot !== undefined && category.id === snapshot.bagCategoryId && category.version === snapshot.bagCategoryVersion));
}

function packagingEnvelope(
  categories: BagCategory[],
  recommendation: HistoricalPackagingRecommendation | null,
  snapshot: PackagingSnapshot | undefined,
  submissionMethod: SellerListingSnapshot["fulfillment"],
) {
  return {
    bagCategories: visibleCategories(categories, snapshot),
    packaging: snapshot ? { snapshot, submissionMethod } : null,
    historicalRecommendation: recommendation,
  };
}

async function sortationVerifiedRecommendation(
  client: ReturnType<typeof createLogisticsDatabase>["client"],
  product: Product,
  listing: SellerListingSnapshot,
): Promise<HistoricalPackagingRecommendation | null> {
  const rows = await client`
    SELECT p.bag_category_id, p.bag_count
    FROM fulfillment_product_packaging p
    JOIN fulfillment_carts c ON c.cart_id = p.cart_id AND c.payment_status = 'paid'
    JOIN seller_listings historical_listing ON historical_listing.id = p.seller_listing_id
    JOIN second_mile_load_carts lc ON lc.cart_id = p.cart_id
    JOIN second_mile_loads l ON l.id = lc.load_id
    WHERE p.product_id <> ${product.id}
      AND historical_listing.market_id = ${listing.marketId}
      AND historical_listing.product_template->>'shopItemDictionaryId' = ${product.shopItemDictionaryId}
      AND historical_listing.product_template->>'unit' = ${product.unit}
      AND l.sortation_verified_at IS NOT NULL
      AND l.sortation_verified_by IS NOT NULL
      AND l.sortation_evidence_snapshot IS NOT NULL
    ORDER BY l.sortation_verified_at DESC, p.product_id DESC
    LIMIT 1`;
  const row = rows[0];
  if (!row) return null;
  return {
    bagCategoryId: String(row.bag_category_id),
    bagCount: Number(row.bag_count),
    label: "Most recent sortation-verified similar sale",
  };
}

function bagCategoryFromRow(row: Record<string, unknown>): BagCategory {
  return BagCategorySchema.parse({
    id: row.id,
    version: Number(row.version),
    name: row.name,
    lengthCm: Number(row.length_cm),
    widthCm: Number(row.width_cm),
    heightCm: Number(row.height_cm),
    maxWeightKg: Number(row.max_weight_kg),
    referenceWeightKg: Number(row.reference_weight_kg),
    svgRef: row.svg_ref,
    active: Boolean(row.active),
  });
}

async function withPackagingCatalog<T>(
  c: RecommerceContext,
  options: FulfillmentListingRouteOptions,
  product: Product,
  listing: SellerListingSnapshot,
  handler: (
    categories: BagCategory[],
    recommendation: HistoricalPackagingRecommendation | null,
  ) => Promise<T>,
): Promise<T | Response> {
  if (options.catalog) {
    const [categories, recommendation] = await Promise.all([
      options.catalog.listBagCategories(),
      options.catalog.historicalRecommendation(product, listing),
    ]);
    return handler(categories, recommendation);
  }
  if (!logisticsDatabaseConfigured(c.env)) {
    return errorResponse(
      503,
      "fulfillment-database-unconfigured",
      "Configure HYPERDRIVE or DATABASE_URL for Bag Categories and verified packaging history",
    );
  }
  const resources = createLogisticsDatabase(c.env);
  try {
    const [categoryRows, recommendation] = await Promise.all([
      resources.client`SELECT * FROM bag_categories ORDER BY id, version`,
      sortationVerifiedRecommendation(resources.client, product, listing),
    ]);
    const categories = categoryRows.map((row) => bagCategoryFromRow(row ?? {}));
    return await handler(categories, recommendation);
  } finally {
    await resources.client.end().catch(() => undefined);
  }
}

export function fulfillmentListingRoutes(options: FulfillmentListingRouteOptions = {}): Hono<{ Bindings: RecommerceEnvironment }> {
  const app = new Hono<{ Bindings: RecommerceEnvironment }>();
  const now = options.now ?? Date.now;
  app.use("*", participant());
  app.use("*", authenticated);
  app.onError((error) => routeFailure(error));

  app.get("/seller/listings", sellerOnly, async (c) => {
    const listings = await coreRegistry(c.env).listSellerListings({ sellerId: c.get("participant").id });
    return jsonResponse({ listings });
  });

  app.post("/seller/listings", sellerOnly, async (c) => {
    const input = await requestJson(c, ListingCreateSchema);
    const store = await ownedStore(c, input.storeId, input.marketId);
    validateTemplateStore(input.productTemplate, store.shopItemRecords);
    const registry = coreRegistry(c.env);
    const id = input.id ?? `seller-listing:${crypto.randomUUID()}`;
    if (await registry.sellerListing(id)) {
      return errorResponse(409, "listing-already-exists", "Seller Listing id already exists");
    }
    const timestamp = now();
    const listing: SellerListingSnapshot = {
      id,
      sellerId: c.get("participant").id,
      storeId: input.storeId,
      marketId: input.marketId,
      name: input.name,
      fulfillment: input.fulfillment,
      bagCategoryId: input.bagCategoryId,
      bagCategoryVersion: input.bagCategoryVersion,
      state: "active",
      activeProductId: null,
      content: input.content,
      media: input.media,
      productTemplate: input.productTemplate,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await registry.saveSellerListing(listing);
    return jsonResponse({ listing }, 201);
  });

  app.get("/seller/listings/:listingId", sellerOnly, async (c) => {
    return jsonResponse({ listing: await ownedListing(c, pathParam(c, "listingId")) });
  });

  app.put("/seller/listings/:listingId", sellerOnly, async (c) => {
    const existing = await ownedListing(c, pathParam(c, "listingId"));
    const input = await requestJson(c, ListingUpdateSchema);
    if (input.productTemplate) {
      const store = await ownedStore(c, existing.storeId, existing.marketId);
      validateTemplateStore(input.productTemplate, store.shopItemRecords);
    }
    const listing: SellerListingSnapshot = {
      ...existing,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.fulfillment !== undefined ? { fulfillment: input.fulfillment } : {}),
      ...(input.bagCategoryId !== undefined ? { bagCategoryId: input.bagCategoryId } : {}),
      ...(input.bagCategoryVersion !== undefined ? { bagCategoryVersion: input.bagCategoryVersion } : {}),
      ...(input.content !== undefined ? { content: input.content } : {}),
      ...(input.media !== undefined ? { media: input.media } : {}),
      ...(input.productTemplate !== undefined ? { productTemplate: input.productTemplate } : {}),
      sellerId: c.get("participant").id,
      updatedAt: now(),
    };
    await coreRegistry(c.env).saveSellerListing(listing);
    return jsonResponse({ listing });
  });

  app.delete("/seller/listings/:listingId", sellerOnly, async (c) => {
    const existing = await ownedListing(c, pathParam(c, "listingId"));
    if (existing.activeProductId) {
      return errorResponse(409, "listing-has-active-product", "A Listing with an active Product cannot be deactivated");
    }
    const listing: SellerListingSnapshot = { ...existing, state: "inactive", activeProductId: null, updatedAt: now() };
    await coreRegistry(c.env).saveSellerListing(listing);
    return jsonResponse({ deleted: true, deletion: "deactivated", listing });
  });

  app.post("/seller/listings/:listingId/reactivate", sellerOnly, async (c) => {
    const existing = await ownedListing(c, pathParam(c, "listingId"));
    if (existing.activeProductId) {
      return errorResponse(409, "listing-has-active-product", "The Listing already has an active Product");
    }
    if (existing.state !== "inactive") return jsonResponse({ listing: existing });
    const listing = await coreRegistry(c.env).reactivateSellerListing(existing.id, c.get("participant").id, now());
    if (!listing) return errorResponse(409, "listing-reactivation-refused", "Seller Listing could not be reactivated");
    return jsonResponse({ listing });
  });

  app.get("/products/:productId/packaging", sellerOnly, async (c) => {
    const owned = await ownedProduct(c, pathParam(c, "productId"));
    if ("response" in owned) return owned.response;
    return await withPackagingCatalog(c, options, owned.product, owned.listing, async (categories, recommendation) =>
      jsonResponse(packagingEnvelope(
        categories,
        recommendation,
        owned.product.packaging,
        owned.product.fulfillment ?? owned.listing.fulfillment,
      )));
  });

  app.put("/products/:productId/packaging", sellerOnly, async (c) => {
    const owned = await ownedProduct(c, pathParam(c, "productId"));
    if ("response" in owned) return owned.response;
    const input = await requestJson(c, PackagingMutationSchema);
    return await withPackagingCatalog(c, options, owned.product, owned.listing, async (categories, recommendation) => {
      const category = categories
        .filter((candidate) => candidate.id === input.bagCategoryId && candidate.active)
        .sort((left, right) => right.version - left.version)[0];
      if (!category) {
        const known = categories.some((candidate) => candidate.id === input.bagCategoryId);
        return errorResponse(
          known ? 409 : 404,
          known ? "bag-category-inactive" : "bag-category-not-found",
          known ? "The selected Bag Category is not active" : "Bag Category not found",
        );
      }
      const snapshot: PackagingSnapshot = {
        bagCategoryId: category.id,
        bagCategoryVersion: category.version,
        bagCount: input.bagCount,
        lengthCm: category.lengthCm,
        widthCm: category.widthCm,
        heightCm: category.heightCm,
        maxWeightKg: category.maxWeightKg,
        referenceWeightKg: category.referenceWeightKg,
        svgRef: category.svgRef,
      };
      const updated = await c.env.PRODUCT_DO.get(c.env.PRODUCT_DO.idFromName(owned.product.id)).fetch(internalPost("/packaging", {
        productId: owned.product.id,
        packaging: snapshot,
        submissionMethod: input.submissionMethod,
      }));
      if (!updated.ok) return updated;
      return jsonResponse(packagingEnvelope(categories, recommendation, snapshot, input.submissionMethod));
    });
  });

  app.post("/carts/:cartId/cancel", buyerOnly, async (c) => {
    const cartId = pathParam(c, "cartId");
    return c.env.CART_DO.get(c.env.CART_DO.idFromName(cartId)).fetch(internalPost("/cancel", {
      cartId,
      buyerId: c.get("participant").id,
    }));
  });

  return app;
}

export async function drainMarketRematch(
  env: Env,
  input: { marketId: string; sellerListingId?: string | undefined },
) {
  const stub = env.MARKET_DO.get(env.MARKET_DO.idFromName(input.marketId));
  const pending = await stub.fetch(new Request("http://do/rematch-outbox"));
  if (!pending.ok) throw new RecommerceRouteError(502, "rematch-read-failed", `MarketDO returned ${pending.status}`);
  const commands = z.object({ commands: z.array(RematchListingCommandSchema) }).parse(await pending.json()).commands
    .filter((command) => !input.sellerListingId || command.sellerListingId === input.sellerListingId);
  if (commands.length === 0) return { marketId: input.marketId, examined: 0, succeeded: 0, remaining: 0, results: [] };

  const consumed = await stub.fetch(internalPost("/rematch", {
    ...(input.sellerListingId ? { sellerListingId: input.sellerListingId } : {}),
  }));
  if (!consumed.ok) throw new RecommerceRouteError(502, "rematch-consume-failed", `MarketDO returned ${consumed.status}`);
  const results = DrainResultSchema.parse(await consumed.json()).results;
  const after = await stub.fetch(new Request("http://do/rematch-outbox"));
  if (!after.ok) throw new RecommerceRouteError(502, "rematch-read-failed", `MarketDO returned ${after.status}`);
  const remaining = z.object({ commands: z.array(RematchListingCommandSchema) }).parse(await after.json()).commands
    .filter((command) => !input.sellerListingId || command.sellerListingId === input.sellerListingId).length;
  return {
    marketId: input.marketId,
    examined: commands.length,
    succeeded: results.filter((result) => result.rematched === true).length,
    remaining,
    results,
  };
}

async function tokenMatches(provided: string | undefined, expected: string): Promise<boolean> {
  if (!provided) return false;
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index]! ^ b[index]!;
  return difference === 0;
}

export function internalRecommerceRoutes(options: InternalRecommerceRouteOptions = {}): Hono<{ Bindings: RecommerceEnvironment }> {
  const app = new Hono<{ Bindings: RecommerceEnvironment }>();
  app.onError((error) => routeFailure(error));
  app.post("/drain", async (c) => {
    const configured = options.internalToken ?? c.env.RECOMMERCE_INTERNAL_TOKEN;
    if (!configured && !headerAuthAllowed(c.env)) {
      return errorResponse(503, "recommerce-auth-unconfigured", "RECOMMERCE_INTERNAL_TOKEN is required");
    }
    if (configured && !(await tokenMatches(c.req.header("x-recommerce-internal"), configured))) {
      return errorResponse(403, "unauthorized-internal", "Valid recommerce internal authentication is required");
    }
    const input = await requestJson(c, DrainRequestSchema);
    return jsonResponse(await drainMarketRematch(c.env, input));
  });
  return app;
}
