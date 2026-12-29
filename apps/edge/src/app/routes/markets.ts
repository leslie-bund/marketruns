import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { heartbeatIsFresh, runnerRiskCrossings, validateLocationFix, PRESENCE_HEARTBEAT_TTL_MS } from "@market-runs/domain";
import {
  MarketRegistryResponseSchema,
  MarketCatalogResponseSchema,
  IntentSchema,
  LocationFixSchema,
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
import { clearanceEligibleShopItemRecords, syncStoreToMarket } from "./store-governance.js";
import { createLogisticsDatabase } from "../../logistics/db.js";
import { postgresRunnerPresenceReader, recordRunnerPresence } from "../../logistics/runner-presence.js";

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

async function telemetryTripBelongsToRunner(
  db: ReturnType<typeof createLogisticsDatabase>["db"],
  market: string,
  tripId: string,
  runnerId: string,
): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT 1 FROM fulfillment_trips trip
    JOIN dispatch_assignments assignment ON assignment.trip_id = trip.id
    JOIN fulfillment_plan_groups membership ON membership.plan_id = trip.plan_id
    JOIN fulfillment_carts cart ON cart.delivery_group_id = membership.delivery_group_id
    WHERE trip.id = ${tripId} AND assignment.runner_id = ${runnerId}
      AND trip.status IN ('assigned', 'in-progress') AND cart.market_id = ${market}
    LIMIT 1
  `);
  return (Array.isArray(result) ? result : Array.from(result as unknown as Iterable<unknown>)).length === 1;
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
    const resources = createLogisticsDatabase(c.env);
    try {
      const tripId = parsed.data.currentRunId;
      if (tripId && !(await telemetryTripBelongsToRunner(resources.db, market, tripId, runnerId))) {
        return errorResponse(403, "forbidden", "The current Trip must be active and assigned to the resolved Runner");
      }
      const previous = tripId ? await postgresRunnerPresenceReader(resources.db).read(market, runnerId) : null;
      await recordRunnerPresence(resources.db, market, runnerId, {
        heartbeatAt: parsed.data.heartbeatAt,
        location: parsed.data.location,
        batteryLevel: parsed.data.batteryLevel,
        batteryObservedAt: parsed.data.batteryObservedAt,
      });
      const risks = tripId ? runnerRiskCrossings({
        present: previous !== null && previous.expiresAt > now && heartbeatIsFresh(previous.heartbeatAt, now),
        batteryPercent: previous?.batteryLevel ?? null,
      }, { present: true, batteryPercent: parsed.data.batteryLevel }) : [];
      return c.json({
        recorded: true,
        alerts: risks.map((kind) => ({
          id: `runner-risk:${tripId}:${kind}:${now}`,
          runId: tripId,
          runnerId,
          kind: kind === "battery-low" ? "battery-below-50" : kind,
          observedAt: now,
        })),
      });
    } finally {
      await resources.client.end().catch(() => undefined);
    }
  });
  app.all("/:market/runner/*", (c) => errorResponse(404, "not-found", `no route: ${c.req.method} ${new URL(c.req.url).pathname}`));
  app.all("/:market/ops/*", (c) => errorResponse(404, "not-found", `no route: ${c.req.method} ${new URL(c.req.url).pathname}`));
  app.all("/:market/muster/receipt", (c) => errorResponse(404, "not-found", `no route: ${c.req.method} ${new URL(c.req.url).pathname}`));
  app.all("/:market/muster/follow-ups", (c) => errorResponse(404, "not-found", `no route: ${c.req.method} ${new URL(c.req.url).pathname}`));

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
