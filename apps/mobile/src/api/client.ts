import { ParticipantSelfSchema } from "@market-runs/proto";
import type { Cart, ConsumerPolicyAcceptance, DiscoveryResponse, Intent, IntentDiscoveryEntry, MarketRegistryEntry, ParticipantHistory, ParticipantRecorded, ParticipantSelf, PriceMove, Product, ShopItemDictionaryEntry, Store } from "@market-runs/proto";
import { EDGE_URL, newId } from "./config";
import { getActiveMarket } from "./active-market";
import { getActiveParticipant, participantHeaders, setActiveParticipant } from "./participant";
import { clearSession, sessionHeaders } from "./auth";
import { getActiveStore } from "./active-store";
import { clearCartId, recordCartId } from "./cart-state";

/**
 * The real API client — every method maps one-to-one onto the public edge
 * wire (see packages/proto for the message shapes). Errors surface the
 * server's JSON message so screens can show *why* a command was refused.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function assertAuthenticatedWrite(method: string | undefined, allowUnauthenticated = false): void {
  const verb = (method ?? "GET").toUpperCase();
  if (allowUnauthenticated || verb === "GET" || verb === "HEAD" || verb === "OPTIONS") return;
  if (!getActiveParticipant() || !sessionHeaders().authorization) {
    throw new Error("Sign in with your verified participant account before making changes.");
  }
}

async function request<T>(path: string, init?: RequestInit, options?: { allowUnauthenticatedWrite?: boolean }): Promise<T> {
  assertAuthenticatedWrite(init?.method, options?.allowUnauthenticatedWrite);
  const authorization = sessionHeaders();
  const response = await fetch(`${EDGE_URL}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...authorization, ...participantHeaders(), ...(init?.headers ?? {}) },
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const code = String(body.error ?? "unknown");
    if (response.status === 401 && authorization.authorization) {
      // Any authenticated 401 kills the cached session, regardless of error code.
      void clearSession();
    }
    throw new ApiError(response.status, code, String(body.message ?? response.statusText), body);
  }
  return body as T;
}

const command = <T = Record<string, unknown>>(body: unknown): Promise<T> => {
  const type = typeof body === "object" && body !== null && "type" in body ? body.type : undefined;
  return request<T>("/command", { method: "POST", body: JSON.stringify(body) }, { allowUnauthenticatedWrite: type === "participant.onboarded" });
};

/** The edge adopts buyer attribution from the authenticated session. */
function buyerAttribution(): { buyerId?: string } {
  return {};
}

/* ------------------------------------------------------------------ */
/* Participants & markets                                              */
/* ------------------------------------------------------------------ */

/** Document-only onboarding; the edge returns the participant-bound identity proof when eligible. */
export async function onboardParticipant(input: {
  role: "buyer" | "seller" | "runner";
  displayName: string;
  email: string;
  consentAt: number;
  consentVersion: string;
  consumerPolicyVersion: string;
  idDocumentType: "bvn" | "nin";
  idDocument: string;
  market: string;
  /** Reused only when a previous attempt returned a pending participant. */
  participantId?: string;
}): Promise<ParticipantRecorded> {
  const body = await command<ParticipantRecorded>({
    type: "participant.onboarded",
    participantId: input.participantId ?? newId("participant"),
    ...input,
  });
  return body;
}

/** Join another market (idempotent). */
export async function joinMarket(market: string): Promise<void> {
  const participant = getActiveParticipant();
  if (!participant) throw new ApiError(400, "no-participant", "Onboard first, then join markets.");
  await command({
    type: "market.joined",
    market,
    participantId: participant.id,
    role: participant.role,
  });
  await setActiveParticipant({ ...participant, markets: [...new Set([...participant.markets, market])] });
}

/** The zone registry, including each market's live authenticated seller count. */
export async function listMarkets(): Promise<MarketRegistryEntry[]> {
  const body = await request<{ markets: MarketRegistryEntry[] }>("/markets/catalog");
  return body.markets;
}

export async function getParticipant(participantId: string): Promise<ParticipantSelf | null> {
  try {
    const body = await request<{ participant: unknown }>(`/participants/${encodeURIComponent(participantId)}`);
    const parsed = ParticipantSelfSchema.safeParse(body.participant);
    if (!parsed.success) throw new ApiError(502, "bad-participant-response", "The participant self-profile was invalid.");
    return parsed.data;
  } catch {
    return null;
  }
}

export async function acceptConsumerPolicy(participantId: string, policyVersion: string): Promise<{
  acceptance: ConsumerPolicyAcceptance;
  participant: ParticipantSelf;
}> {
  return request(`/participants/${encodeURIComponent(participantId)}/consumer-policy-acceptance`, {
    method: "POST",
    body: JSON.stringify({ policyVersion }),
  });
}

export async function getHistory(): Promise<ParticipantHistory> {
  return request<ParticipantHistory>("/history");
}

/* ------------------------------------------------------------------ */
/* Buyer                                                               */
/* ------------------------------------------------------------------ */

export async function listIntents(shopItemDictionaryIds?: string[] | null): Promise<Intent[]> {
  const scope = shopItemDictionaryIds && shopItemDictionaryIds.length > 0 ? `?shopItemDictionaryIds=${encodeURIComponent(shopItemDictionaryIds.join(","))}` : "";
  const body = await request<{ intents: Intent[] }>(`/markets/${encodeURIComponent(getActiveMarket())}/intents${scope}`);
  return body.intents;
}

/**
 * The filtered discovery read (proto/discovery.ts): one call returns the open
 * intents in the caller's scope WITH their live products inline — the end of
 * the all-intents + per-intent-products fan-out.
 *
 * Seller scope: intents whose shop item the store supplies (ADR-0006 — the
 * vocabulary is the room; a seller literally only receives intents for items
 * they listed).
 */
export async function discoverIntentsForItems(shopItemDictionaryIds: string[], storeId?: string): Promise<IntentDiscoveryEntry[]> {
  if (shopItemDictionaryIds.length === 0) return [];
  const query = new URLSearchParams({ shopItemDictionaryIds: shopItemDictionaryIds.join(",") });
  // Session-authenticated seller discovery is authorized against this owned store.
  if (storeId) query.set("storeId", storeId);
  const body = await request<DiscoveryResponse>(`/markets/${encodeURIComponent(getActiveMarket())}/discovery?${query}`);
  return body.intents;
}

/**
 * Buyer scope of the same discovery read: only the caller's own intents
 * ("buyers only ask for what they typed"). The edge derives the buyer scope
 * from the authenticated session.
 */
export async function discoverMyIntents(): Promise<IntentDiscoveryEntry[]> {
  const body = await request<DiscoveryResponse>(`/markets/${encodeURIComponent(getActiveMarket())}/discovery`, {
    headers: {},
  });
  return body.intents;
}

/** Active, clearance-eligible global dictionary entries linked in this Market. */
export async function listVocabulary(): Promise<Array<Pick<ShopItemDictionaryEntry, "id" | "name">>> {
  const body = await request<{ items: Array<Pick<ShopItemDictionaryEntry, "id" | "name">> }>(`/markets/${encodeURIComponent(getActiveMarket())}/vocabulary`);
  return body.items;
}

/** Buyer discovery: every live product offered against an intent. */
export async function listIntentProducts(intentId: string): Promise<Product[]> {
  const { productIds } = await request<{ productIds: string[] }>(
    `/markets/${encodeURIComponent(getActiveMarket())}/intents/${encodeURIComponent(intentId)}/products`,
  );
  const products = await Promise.all(
    productIds.map(async (id) => {
      try {
        const body = await request<{ product: Product }>(`/products/${encodeURIComponent(id)}`);
        return body.product;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    }),
  );
  return products.filter((product): product is Product => product !== null);
}

export async function postIntent(input: {
  shopItemDictionaryId: string;
  quantity: number;
  unit: string;
  priceBand: { minKobo: number; maxKobo: number };
  note?: string;
  photoCaptureRef?: string;
  videoCaptureRef?: string;
}): Promise<Intent> {
  const body = await command<{ intent: Intent }>({
    type: "intent.posted",
    intentId: newId("intent"),
    ...input,
    market: getActiveMarket(),
    ...buyerAttribution(),
  });
  return body.intent;
}

export interface ProductThread {
  product: Product;
  /** The negotiation thread so far: the initial offer plus every adjustment. */
  priceHistory: PriceMove[];
}

export async function getProduct(productId: string): Promise<ProductThread | null> {
  try {
    const body = await request<{ product: Product; priceHistory?: PriceMove[] }>(`/products/${encodeURIComponent(productId)}`);
    return { product: body.product, priceHistory: body.priceHistory ?? [] };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export async function buyerOffer(productId: string, priceKobo: number): Promise<void> {
  await command({ type: "negotiation.price-adjusted", productId, by: "buyer", priceKobo, at: Date.now() });
}

export async function acceptProduct(productId: string): Promise<Cart> {
  const body = await command<{ cart: Cart }>({ type: "product.accepted", productId });
  // Primary source of the cart id: the edge-issued cart.updated payload.
  void recordCartId(body.cart.market, body.cart.id);
  return body.cart;
}

/**
 * The caller's own cart in the active market, keyed off the identity headers
 * This is the re-discovery path after an app restart or market switch; 404
 * means no open cart.
 */
export async function getCart(): Promise<Cart | null> {
  const market = getActiveMarket();
  try {
    const body = await request<{ cart: Cart }>(`/markets/${encodeURIComponent(market)}/cart`, { headers: {} });
    // Only an open cart is checkout-able; a retired/checked-out id is dead weight.
    if (body.cart.status === "open") void recordCartId(market, body.cart.id);
    else void clearCartId(market);
    return body.cart;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      void clearCartId(market);
      return null;
    }
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Seller                                                              */
/* ------------------------------------------------------------------ */

/** Recover the authenticated seller's owned store after reinstall or cache loss. */
export async function getOwnedStore(): Promise<Store | null> {
  try {
    const body = await request<{ store: Store }>(`/markets/${encodeURIComponent(getActiveMarket())}/store`);
    return body.store;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/**
 * Register the device's store when joining the market (GLOSSARY: Store). The
 * store's shop items grow the market vocabulary and scope which intents reach
 * this seller.
 */
export async function registerStore(input: {
  name: string;
  exchangePoint: string;
  shopItems: string[];
}): Promise<Store> {
  const body = await command<{ store: Store }>({
    type: "store.registered",
    storeId: newId("store"),
    market: getActiveMarket(),
    ...input,
  });
  return body.store;
}

export async function offerProduct(input: {
  intentId: string;
  shopItem: string;
  quantity: number;
  unit: string;
  priceKobo: number;
  photoCaptureRef?: string;
  videoCaptureRef?: string;
}): Promise<Product> {
  const productId = newId("product");
  const store = getActiveStore();
  const participant = getActiveParticipant();
  if (!store || !participant) {
    throw new ApiError(400, "store-required", "Sign in and create your store before offering a product.");
  }
  const body = await request<{ product: Product }>(`/markets/${encodeURIComponent(getActiveMarket())}/offers`, {
    method: "POST",
    body: JSON.stringify({
      productId,
      ...input,
      market: getActiveMarket(),
      storeId: store.id,
      sellerName: store.name,
      sellerParticipantId: participant.id,
      exchangePoint: store.exchangePoint,
    }),
  });
  return body.product;
}

export async function sellerOffer(productId: string, priceKobo: number): Promise<void> {
  await command({ type: "negotiation.price-adjusted", productId, by: "seller", priceKobo, at: Date.now() });
}

/* ------------------------------------------------------------------ */
/* Captures (camera-only media → R2 via the edge capture endpoint)      */
/* ------------------------------------------------------------------ */

/**
 * Upload camera bytes to the capture endpoint; returns the signed reference
 * the domain stores (never bytes) plus a read-back URL for previews.
 */
export async function uploadCapture(
  localUri: string,
  media: { contentType?: string; durationMs?: number; purpose?: "product" | "intent" } = {},
): Promise<{ ref: string; url: string }> {
  assertAuthenticatedWrite("POST");
  const blob = await (await fetch(localUri)).blob();
  const authorization = sessionHeaders();
  const contentType = media.contentType ?? blob.type ?? "image/jpeg";
  const response = await fetch(`${EDGE_URL}/captures`, {
    method: "POST",
    headers: {
      "content-type": contentType || "image/jpeg",
      ...authorization,
      ...participantHeaders(),
      ...(media.purpose ? { "x-capture-purpose": media.purpose } : {}),
      ...(media.durationMs !== undefined ? { "x-capture-duration-ms": String(Math.round(media.durationMs)) } : {}),
    },
    body: blob,
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    if (response.status === 401 && authorization.authorization) void clearSession();
    throw new ApiError(response.status, String(body.error ?? "unknown"), String(body.message ?? "capture upload failed"));
  }
  return { ref: String(body.ref), url: `${EDGE_URL}${String(body.url)}` };
}

export async function uploadLinkedCapture(
  localUri: string,
  input: { captureId: string; token: string },
): Promise<{ ref: string; capturedAt: number }> {
  assertAuthenticatedWrite("POST");
  const blob = await (await fetch(localUri)).blob();
  const authorization = sessionHeaders();
  const response = await fetch(`${EDGE_URL}/captures/linked/${encodeURIComponent(input.captureId)}`, {
    method: "POST",
    headers: {
      "content-type": blob.type || "image/jpeg",
      "x-capture-token": input.token,
      ...authorization,
      ...participantHeaders(),
    },
    body: blob,
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    if (response.status === 401 && authorization.authorization) void clearSession();
    throw new ApiError(response.status, String(body.error ?? "unknown"), String(body.message ?? "Linked capture upload failed"));
  }
  if (typeof body.ref !== "string" || typeof body.capturedAt !== "number" || !Number.isSafeInteger(body.capturedAt)) {
    throw new ApiError(502, "invalid-fulfillment-response", "The linked capture response is invalid");
  }
  return { ref: body.ref, capturedAt: body.capturedAt };
}

/** Read-back URL for a stored capture reference (r2://archive/captures/x.jpg → edge URL). */
export function captureUrl(ref: string): string {
  return `${EDGE_URL}/captures/${encodeURIComponent(ref.replace(/^r2:\/\/archive\//, ""))}`;
}

/** Product media is authorized against the product's buyer or selling owner, never public by capture key. */
export function productCaptureUrl(productId: string, media: "photo" | "video" = "photo"): string {
  return `${EDGE_URL}/products/${encodeURIComponent(productId)}/capture?media=${media}`;
}

/** Intent media is authorized against its buyer and sellers whose stores match the requested item. */
export function intentCaptureUrl(market: string, intentId: string, media: "photo" | "video" = "photo"): string {
  return `${EDGE_URL}/markets/${encodeURIComponent(market)}/intents/${encodeURIComponent(intentId)}/capture?media=${media}`;
}
