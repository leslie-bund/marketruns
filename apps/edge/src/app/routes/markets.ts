import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { heartbeatIsFresh, validateLocationFix, PRESENCE_HEARTBEAT_TTL_MS } from "@market-runs/domain";
import {
  ActiveRunsResponseSchema,
  AdminListSchema,
  AdminRunEntrySchema,
  MarketRegistryResponseSchema,
  MarketCatalogResponseSchema,
  CartQuoteRequestSchema,
  IntentSchema,
  LocationFixSchema,
  RunSchema,
  type ActiveRun,
  type LiveRun,
} from "@market-runs/proto";
import type { Env } from "../../config/env.js";
import { errorResponse, isWebSocketUpgrade, refusal } from "../../do/runtime/index.js";
import { OfferProductRequestSchema } from "../../do/schemas.js";
import { internalPost } from "../../do/transport.js";
import { cartIdForBuyer } from "../../config/ids.js";
import { requireRunnerEligibility, requireTransactionRole } from "../middleware/participant.js";
import { requireOpsRole, withOpsAuth } from "../../ops-console/auth.js";
import { correlationHeaders } from "../middleware/request-id.js";
import { coreRegistry } from "../../registry/index.js";
import { captureObjectKey } from "../../media.js";
import { gigRunnerRecipient } from "../../do/run/payments.js";
import { preAssignmentRunProjection } from "../run-access.js";
import { clearanceEligibleShopItemRecords, syncStoreToMarket } from "./store-governance.js";
import { createLogisticsDatabase } from "../../logistics/db.js";
import { recordRunnerPresence } from "../../logistics/runner-presence.js";

const RunnerTelemetryInput = z.object({
  runnerId: z.string().min(1).optional(),
  marketId: z.string().min(1).optional(),
  location: LocationFixSchema,
  batteryLevel: z.number().int().min(0).max(100),
  batteryObservedAt: z.number().int().nonnegative(),
  heartbeatAt: z.number().int().nonnegative(),
  currentRunId: z.string().min(1).nullable().optional(),
}).strict();

function scopeRest(c: Context<{ Bindings: Env }>, prefixSegments: number): string {
  const path = new URL(c.req.url).pathname;
  let idx = 0;
  for (let i = 0; i < prefixSegments; i += 1) idx = path.indexOf("/", idx + 1);
  if (idx === -1) return "/";
  return path.slice(idx) || "/";
}

function marketStub(c: Context<{ Bindings: Env }>): DurableObjectStub {
  return c.env.MARKET_DO.get(c.env.MARKET_DO.idFromName(decodeURIComponent(c.req.param("market") ?? "")));
}

function resolvedHeaders(c: Context<{ Bindings: Env }>, storeId?: string): Record<string, string> {
  const who = c.get("participant");
  return {
    "x-resolved-participant-id": who.id,
    "x-resolved-participant-role": who.role,
    "x-resolved-participant-source": who.source,
    ...(storeId ? { "x-store-id": storeId } : {}),
  };
}

async function ownedStore(c: Context<{ Bindings: Env }>, storeId: string, market: string) {
  const store = await coreRegistry(c.env).store(storeId);
  if (!store || store.market.toLowerCase() !== market.toLowerCase()) return null;
  return store.sellerParticipantId === c.get("participant").id ? store : null;
}

async function telemetryRunBelongsToRunner(c: Context<{ Bindings: Env }>, market: string, runId: string): Promise<boolean> {
  const response = await c.env.RUN_DO.get(c.env.RUN_DO.idFromName(runId)).fetch(new Request("http://do/", { headers: correlationHeaders(c) }));
  if (!response.ok) return false;
  const parsed = RunSchema.safeParse((await response.json() as { run?: unknown }).run);
  return parsed.success && parsed.data.runnerId === c.get("participant").id &&
    parsed.data.market.toLowerCase() === market.toLowerCase() &&
    ["assigned", "collecting", "delivering"].includes(parsed.data.status);
}

interface RunnerDiscoveryEligibility {
  buyerLocation: boolean;
  musterPoint: boolean;
}

async function runnerDiscoveryEligibility(
  c: Context<{ Bindings: Env }>,
  market: string,
): Promise<RunnerDiscoveryEligibility> {
  const runnerId = c.get("participant").id;
  const registry = coreRegistry(c.env);
  const capability = (await registry.participantCapabilities(runnerId)).find((entry) => entry.capability === "runner");
  const runnerKind = capability?.runnerKind ??
    (await registry.isInternalRunner(market, runnerId) ? "internal" : "gig");
  const eligible = async (destination: "buyer-location" | "muster-point"): Promise<boolean> => {
    const response = await marketStub(c).fetch(internalPost("/runner/eligibility", {
      runnerId,
      runId: `discovery:${market}:${runnerId}`,
      destination,
    }, correlationHeaders(c))).catch(() => null);
    return response?.ok === true;
  };
  if (runnerKind === "gig") {
    const recipient = await gigRunnerRecipient(c.env, runnerId);
    if (recipient instanceof Response || recipient.kind !== "participant" || recipient.runnerKind !== "gig" || recipient.runnerId !== runnerId) {
      return { buyerLocation: false, musterPoint: false };
    }
  }
  const [buyerLocation, musterPoint] = await Promise.all([eligible("buyer-location"), eligible("muster-point")]);
  return { buyerLocation, musterPoint };
}

function eligibleUnassignedRun(entry: LiveRun, eligibility: RunnerDiscoveryEligibility, now: number): boolean {
  if (entry.runnerId !== null || entry.status !== "unassigned") return false;
  const kind = entry.runKind ?? "buyer-location";
  if (kind === "muster-point") return eligibility.musterPoint;
  return eligibility.buyerLocation && entry.auctionExpiresAt !== undefined && entry.auctionExpiresAt > now;
}

export function marketsRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.get("/", async (c) => {
    const filter = c.req.query("market")?.trim().toLowerCase();
    const markets = await coreRegistry(c.env).listMarkets();
    return c.json(MarketRegistryResponseSchema.parse({ markets: markets.filter((market) => !filter || market.id.toLowerCase() === filter || market.name.toLowerCase() === filter) }));
  });

  /** Minimal anonymous catalogue for the mobile market picker (no session or participant headers). */
  app.get("/catalog", async (c) => {
    const filter = c.req.query("market")?.trim().toLowerCase();
    const rows = await coreRegistry(c.env).listMarkets();
    const markets = rows
      .filter((market) => !filter || market.id.toLowerCase() === filter || market.name.toLowerCase() === filter)
      .map(({ id, name, opensAt, closesAt, onlineSellers }) => ({ id, name, opensAt, closesAt, onlineSellers }));
    return c.json(MarketCatalogResponseSchema.parse({ markets }));
  });

  app.get("/:market/store", async (c) => {
    const denied = await requireTransactionRole(c, "seller");
    if (denied) return denied;
    const market = decodeURIComponent(c.req.param("market"));
    const store = await coreRegistry(c.env).storeForSeller(market, c.get("participant").id);
    if (!store) return errorResponse(404, "store-not-found", "no owned store in this market");
    return c.json({ store });
  });

  app.post("/:market/offers", async (c) => {
    const denied = await requireTransactionRole(c, "seller");
    if (denied) return denied;
    const market = decodeURIComponent(c.req.param("market"));
    let raw: unknown;
    try { raw = await c.req.json(); } catch { return errorResponse(400, "invalid-body", "request body is not valid JSON"); }
    const parsed = OfferProductRequestSchema.safeParse(raw);
    if (!parsed.success) return errorResponse(400, "invalid-body", "request body failed offer validation", { issues: parsed.error.issues });
    if (parsed.data.market !== market) return errorResponse(400, "invalid-body", `offer market ${parsed.data.market} does not match route market ${market}`);
    let data = parsed.data;
    if (c.get("participant").source === "session") {
      if (!data.storeId) return errorResponse(400, "invalid-body", "authenticated offers require storeId");
      const store = await ownedStore(c, data.storeId, market);
      if (!store) return errorResponse(403, "forbidden", "seller does not own this store in the market");
      if (!store.shopItemRecords.some((item) => item.active && item.dictionaryId === data.shopItemDictionaryId)) {
        return errorResponse(403, "forbidden", "Shop Item dictionary entry is not registered to this store");
      }
      data = { ...data, storeId: store.id, sellerParticipantId: store.sellerParticipantId, sellerName: store.name, exchangePoint: store.exchangePoint };
    }
    const stub = c.env.PRODUCT_DO.get(c.env.PRODUCT_DO.idFromName(data.productId));
    return stub.fetch(internalPost("/offer", data, correlationHeaders(c, { "x-market-id": market, ...resolvedHeaders(c) })));
  });

  app.post("/:market/cart/quote", async (c) => {
    const denied = await requireTransactionRole(c, "buyer");
    if (denied) return denied;
    let raw: unknown;
    try { raw = await c.req.json(); } catch { return errorResponse(400, "invalid-body", "request body is not valid JSON"); }
    const parsed = CartQuoteRequestSchema.safeParse(raw);
    if (!parsed.success) return errorResponse(400, "invalid-body", "request body failed quote validation", { issues: parsed.error.issues });
    const market = decodeURIComponent(c.req.param("market"));
    const who = c.get("participant");
    const buyerId = who.source === "anonymous" ? "buyer:anonymous" : who.id;
    const cartId = cartIdForBuyer(market, buyerId);
    return c.env.CART_DO.get(c.env.CART_DO.idFromName(cartId)).fetch(
      internalPost("/quote", parsed.data, correlationHeaders(c, { "x-participant-id": buyerId })),
    );
  });

  app.get("/:market/cart/delivery-options", async (c) => {
    const denied = await requireTransactionRole(c, "buyer");
    if (denied) return denied;
    const market = decodeURIComponent(c.req.param("market"));
    const who = c.get("participant");
    const buyerId = who.source === "anonymous" ? "buyer:anonymous" : who.id;
    const cartId = cartIdForBuyer(market, buyerId);
    return c.env.CART_DO.get(c.env.CART_DO.idFromName(cartId)).fetch(
      new Request("http://do/delivery-options", { headers: correlationHeaders(c) }),
    );
  });

  app.get("/:market/cart", (c) => {
    const market = decodeURIComponent(c.req.param("market"));
    const who = c.get("participant");
    if (who.source === "unauthenticated") return errorResponse(401, "unauthorized", "a Bearer session is required");
    const buyerId = who.source === "anonymous" ? "buyer:anonymous" : who.id;
    const cartId = cartIdForBuyer(market, buyerId);
    return c.env.CART_DO.get(c.env.CART_DO.idFromName(cartId)).fetch(new Request("http://do/", { headers: correlationHeaders(c) }));
  });

  app.post("/:market/runner/telemetry", async (c) => {
    const market = decodeURIComponent(c.req.param("market"));
    const denied = await requireRunnerEligibility(c, market);
    if (denied) return denied;
    const parsed = RunnerTelemetryInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-body", "Runner telemetry failed validation", { issues: parsed.error.issues });
    const runnerId = c.get("participant").id;
    if ((parsed.data.runnerId !== undefined && parsed.data.runnerId !== runnerId) ||
        (parsed.data.marketId !== undefined && parsed.data.marketId.toLowerCase() !== market.toLowerCase())) {
      return errorResponse(403, "forbidden", "Runner telemetry must match the resolved Runner and route Market");
    }
    const now = Date.now();
    const location = validateLocationFix(parsed.data.location, now);
    if (!location.ok) return refusal(location.code, location.message);
    if (!heartbeatIsFresh(parsed.data.heartbeatAt, now)) return refusal("heartbeat-not-fresh", "Runner heartbeat is missing, stale, or in the future");
    if (parsed.data.batteryObservedAt > now + 5_000 || now - parsed.data.batteryObservedAt > PRESENCE_HEARTBEAT_TTL_MS) {
      return refusal("battery-not-fresh", "Runner battery observation is stale or in the future");
    }
    if (parsed.data.currentRunId && !(await telemetryRunBelongsToRunner(c, market, parsed.data.currentRunId))) {
      return errorResponse(403, "forbidden", "currentRunId must be an active Run assigned to the resolved Runner");
    }
    const response = await marketStub(c).fetch(internalPost("/runner/telemetry", {
      ...parsed.data,
      runnerId,
      marketId: market,
    }, correlationHeaders(c, resolvedHeaders(c))));
    if (response.ok) {
      const resources = createLogisticsDatabase(c.env);
      try {
        await recordRunnerPresence(resources.db, market, runnerId, {
          heartbeatAt: parsed.data.heartbeatAt,
          location: parsed.data.location,
          batteryLevel: parsed.data.batteryLevel,
          batteryObservedAt: parsed.data.batteryObservedAt,
        });
      } finally {
        await resources.client.end().catch(() => undefined);
      }
    }
    return response;
  });
  app.all("/:market/runner/*", (c) => errorResponse(404, "not-found", `no route: ${c.req.method} ${new URL(c.req.url).pathname}`));
  app.all("/:market/ops/*", (c) => errorResponse(404, "not-found", `no route: ${c.req.method} ${new URL(c.req.url).pathname}`));
  app.all("/:market/muster/receipt", (c) => errorResponse(404, "not-found", `no route: ${c.req.method} ${new URL(c.req.url).pathname}`));
  app.all("/:market/muster/follow-ups", (c) => errorResponse(404, "not-found", `no route: ${c.req.method} ${new URL(c.req.url).pathname}`));

  app.get("/:market/runs/active", async (c) => {
    const market = decodeURIComponent(c.req.param("market"));
    const who = c.get("participant");
    if (who.source === "unauthenticated") return errorResponse(401, "unauthorized", "a Bearer session is required");
    if (who.source === "anonymous") return c.json(ActiveRunsResponseSchema.parse({ runs: [] }));
    const degraded = (warning: string) => c.json(ActiveRunsResponseSchema.parse({ runs: [], warning }));
    let sellerStoreId = "";
    let includeUnassigned = false;
    let discoveryEligibility: RunnerDiscoveryEligibility | null = null;
    const buyerScope = who.role === "buyer";
    if (who.role !== "buyer" && who.role !== "seller" && who.role !== "runner") return errorResponse(403, "forbidden", "invalid participant role");
    if (who.role === "seller") {
      sellerStoreId = c.req.query("storeId") ?? "";
      if (!sellerStoreId) return errorResponse(400, "invalid-query", "seller run discovery requires storeId");
      if (who.source === "session" && !(await ownedStore(c, sellerStoreId, market))) {
        return errorResponse(403, "forbidden", "seller does not own this store in the market");
      }
    } else if (who.role === "runner" && who.source === "session") {
      includeUnassigned = true;
      discoveryEligibility = await runnerDiscoveryEligibility(c, market);
    }
    if (!c.env.OPS_ARCHIVE_URL) return degraded("live run discovery is unavailable: the live_runs index is not configured");
    const target = new URL("/admin/runs", c.env.OPS_ARCHIVE_URL);
    target.searchParams.set("market", market);
    if (sellerStoreId) target.searchParams.set("storeId", sellerStoreId);
    else if (!includeUnassigned && !buyerScope) target.searchParams.set("runnerId", who.id);
    target.searchParams.set("kind", "live");
    target.searchParams.set("limit", "200");
    let upstream: Response;
    try {
      upstream = await (c.env.ARCHIVE_SERVICE ?? { fetch }).fetch(target, {
        headers: correlationHeaders(c, {
          ...(c.env.ARCHIVE_INTERNAL_TOKEN ? { "x-archive-internal": c.env.ARCHIVE_INTERNAL_TOKEN } : {}),
        }),
      });
    }
    catch { return degraded("live run discovery is unavailable: the live_runs index did not respond"); }
    if (!upstream.ok) return degraded(`live run discovery is unavailable: the live_runs index answered ${upstream.status}`);
    let raw: unknown;
    try { raw = await upstream.json(); } catch { return degraded("live run discovery is unavailable: the live_runs index returned non-JSON"); }
    const parsed = AdminListSchema(AdminRunEntrySchema).safeParse(raw);
    if (!parsed.success) return degraded("live run discovery is unavailable: the live_runs index returned an unexpected shape");
    const eligibleEntries = parsed.data.items
      .filter((entry): entry is LiveRun => entry.kind === "live" && entry.retiredAt === null &&
        (sellerStoreId ? entry.storeIds.includes(sellerStoreId) : buyerScope ? entry.buyerId === who.id :
          entry.runnerId === who.id || (includeUnassigned && discoveryEligibility !== null && eligibleUnassignedRun(entry, discoveryEligibility, Date.now()))))
      .sort((a, b) => b.startedAt - a.startedAt);
    const runs = await Promise.all(eligibleEntries.map(async (entry) => {
      if (!includeUnassigned || entry.runnerId !== null) {
        const active: ActiveRun = { runId: entry.runId, market: entry.market, status: entry.status, buyerId: entry.buyerId, startedAt: entry.startedAt, stopCount: entry.stopCount };
        return active;
      }
      const response = await c.env.RUN_DO.get(c.env.RUN_DO.idFromName(entry.runId)).fetch(new Request("http://do/", { headers: correlationHeaders(c) })).catch(() => null);
      if (!response?.ok) return null;
      const current = RunSchema.safeParse((await response.json().catch(() => null) as { run?: unknown } | null)?.run);
      if (!current.success || current.data.runnerId || current.data.status !== "unassigned") return null;
      return { ...preAssignmentRunProjection(current.data), runId: entry.runId, startedAt: entry.startedAt, stopCount: entry.stopCount };
    }));
    return c.json({ runs: runs.filter((run) => run !== null) });
  });

  /** Market config writes are ops-only; Better Auth is the deployed guard. */
  app.post("/:market/config", withOpsAuth(), requireOpsRole("admin"), (c) =>
    forwardTo(c, marketStub(c), "/config", { extraHeaders: { "x-market-id": decodeURIComponent(c.req.param("market") ?? "") } }),
  );

  app.get("/:market/intents/:intentId/capture", async (c) => {
    const who = c.get("participant");
    if (who.source === "anonymous" || who.source === "unauthenticated") {
      return errorResponse(401, "unauthorized", "a participant identity is required to read intent media");
    }
    const intentId = decodeURIComponent(c.req.param("intentId"));
    const response = await marketStub(c).fetch(new Request(`http://do/intent-media/${encodeURIComponent(intentId)}`, {
      headers: correlationHeaders(c, resolvedHeaders(c)),
    }));
    if (!response.ok) return response;
    const body = await response.json() as { intent?: unknown };
    const parsed = IntentSchema.safeParse(body.intent);
    if (!parsed.success) return errorResponse(502, "bad-intent-response", "intent media authorization returned an invalid intent");
    const media = c.req.query("media") ?? "photo";
    if (media !== "photo" && media !== "video") return errorResponse(400, "invalid-query", "media must be photo or video");
    const ref = media === "video" ? parsed.data.videoCaptureRef : parsed.data.photoCaptureRef;
    const key = ref ? captureObjectKey(ref) : null;
    if (!key) return errorResponse(404, "not-found", "intent has no capture");
    const object = await c.env.ARCHIVE_BUCKET.get(key);
    if (!object) return errorResponse(404, "not-found", "unknown capture");
    return new Response(object.body, {
      headers: {
        "content-type": object.httpMetadata?.contentType ?? "application/octet-stream",
        "cache-control": "private, no-store",
      },
    });
  });

  app.get("/:market/discovery", async (c) => {
    const who = c.get("participant");
    const market = decodeURIComponent(c.req.param("market"));
    const search = new URL(c.req.url).searchParams;
    if (who.source === "session" && who.role === "buyer") search.set("buyerId", who.id);
    if (who.source === "session" && who.role === "seller") {
      const denied = await requireTransactionRole(c, "seller");
      if (denied) return denied;
      const storeId = c.req.query("storeId") ?? "";
      const store = storeId ? await ownedStore(c, storeId, market) : null;
      if (!store) return errorResponse(403, "forbidden", "seller discovery requires an owned storeId");
      const eligibleItems = (await clearanceEligibleShopItemRecords(coreRegistry(c.env), store)).map((item) => item.dictionaryId);
      const failed = await syncStoreToMarket(c.env, coreRegistry(c.env), store.id, correlationHeaders(c));
      if (failed) return failed;
      search.set("shopItemDictionaryIds", eligibleItems.join(","));
    }
    return forwardTo(c, marketStub(c), "/discovery", { extraHeaders: { "x-market-id": market }, search: `?${search.toString()}` });
  });

  app.all("/:market", async (c) => {
    const market = decodeURIComponent(c.req.param("market"));
    const storeId = await authorizeSocket(c, market);
    if (storeId instanceof Response) return storeId;
    return forwardTo(c, marketStub(c), "/", { extraHeaders: { "x-market-id": market, ...resolvedHeaders(c, storeId) } });
  });
  app.all("/:market/*", async (c) => {
    const market = decodeURIComponent(c.req.param("market"));
    const storeId = await authorizeSocket(c, market);
    if (storeId instanceof Response) return storeId;
    return forwardTo(c, marketStub(c), scopeRest(c, 2), { extraHeaders: { "x-market-id": market, ...resolvedHeaders(c, storeId) } });
  });
  return app;
}

/** Authenticate WS identity and validate seller store attachment before any upgrade. */
async function authorizeSocket(c: Context<{ Bindings: Env }>, market: string): Promise<string | undefined | Response> {
  if (!isWebSocketUpgrade(c.req.raw)) return undefined;
  const who = c.get("participant");
  if (who.source === "unauthenticated") return errorResponse(401, "unauthorized", "WebSockets require a Bearer session");
  if (who.source === "session" && who.role === "seller") {
    const storeId = c.req.query("storeId") ?? "";
    const store = storeId ? await ownedStore(c, storeId, market) : null;
    if (!store) return errorResponse(403, "forbidden", "seller WebSocket requires an owned storeId");
    // Connection alone never makes a seller online; the first valid foreground fix does.
    return storeId;
  }
  return undefined;
}

/** Forward method/body plus server-resolved identity; client identity headers are never authoritative. */
export function forwardTo(
  c: Context<{ Bindings: Env }>,
  stub: DurableObjectStub,
  rest: string,
  options?: { extraHeaders?: Record<string, string>; search?: string },
): Promise<Response> {
  const headers = new Headers(c.req.raw.headers);
  const who = c.get("participant") ?? { id: "anonymous", role: "buyer" as const, source: "anonymous" as const };
  if (who.source !== "anonymous") headers.set("x-participant-id", who.id);
  else headers.delete("x-participant-id");
  headers.set("x-participant-role", who.role);
  headers.set("x-resolved-participant-id", who.id);
  headers.set("x-resolved-participant-role", who.role);
  headers.set("x-resolved-participant-source", who.source);
  for (const [name, value] of Object.entries(options?.extraHeaders ?? {})) headers.set(name, value);
  headers.set("x-request-id", c.get("requestId"));
  const init: RequestInit = { method: c.req.method, headers };
  if (c.req.method !== "GET" && c.req.method !== "HEAD") init.body = c.req.raw.body;
  const search = options?.search ?? new URL(c.req.url).search;
  return stub.fetch(new Request(`http://do${rest}${search}`, init));
}
