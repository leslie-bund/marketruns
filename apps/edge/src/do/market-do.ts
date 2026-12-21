import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { TelemetryReporter } from "./telemetry.js";
import { INTENT_TTL_MS, PRESENCE_HEARTBEAT_TTL_MS, marketCloseGateOk, runnerNewWorkEligibility, validateLocationWithinFence } from "@market-runs/domain";
import type { DiscoveryResponse, Intent, IntentPosted, MarketJoined, Product, RunRecipientSnapshot, RunnerOperationalStatus, RunnerTelemetry, ServerEvent, Store, StoreRegistered } from "@market-runs/proto";
import { ProductOfferedSchema, ShopItemRecordSchema } from "@market-runs/proto";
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
  serializeEvent,
} from "./runtime/index.js";
import { fetchInternal, internalPost } from "./transport.js";
import { STATE_KEY } from "./state.js";
import { coreRegistry, headerAuthAllowed } from "../registry/index.js";
import { validateCaptureMedia } from "../media.js";
import { approvedInternalRunnerPool } from "../app/runner-work.js";
import { resolveShopItemDictionaryEntry } from "../app/shop-item-dictionary.js";
import {
  IntentProductRequestSchema,
  MARKET_OPEN_WINDOW_MS,
  MarketConfigSchema,
  defaultMarketConfig,
  type CloseGateResponse,
  type IntentLookupResponse,
  type IntentProductRequest,
  type IntentProductsResponse,
  type MarketConfig,
  RunnerTelemetryRequestSchema,
  RunnerAssignmentRequestSchema,
  RunnerReleaseRequestSchema,
  MusterFollowUpRequestSchema,
  RematchListingCommandSchema,
  RematchListingRequestSchema,
  type RematchListingCommand,
  type RematchListingRequest,
} from "./schemas.js";

interface StoredIntent {
  intent: Intent;
  /** createdAt + INTENT_TTL_MS; the intent dies here. */
  expiresAt: number;
}

interface MusterFollowUp {
  runId: string;
  pointId: string;
  receivedAt: number;
  reminderAt: number;
  escalationAt: number;
  reminderMarkedAt?: number;
  escalationMarkedAt?: number;
}

interface MarketState {
  marketId?: string;
  intents: StoredIntent[];
  /**
   * Products offered against each open intent, in offer order — the buyer's
   * discovery index. Populated by the ProductDO at offer time; entries for
   * expired intents are pruned on read.
   */
  intentProducts: Record<string, string[]>;
  /**
   * The market's store registry (GLOSSARY: Store). A store's shop items feed
   * the market vocabulary that scopes intents to stores (ADR-0006).
   */
  stores: Store[];
  /** Participants who joined this market (all roles). */
  members: MarketMember[];
  config?: MarketConfig;
  runnerTelemetry?: Record<string, RunnerTelemetry>;
  /** Exclusive live-work ownership; durable membership is deliberately separate. */
  activeRunnerRuns?: Record<string, string>;
  runnerCompletedRuns?: Record<string, number>;
  /** Persistent 24/72-hour collection clocks survive RunDO deletion. */
  musterFollowUps?: Record<string, MusterFollowUp>;
  /** Global dictionary merges preserve matching for existing Intents. */
  shopItemDictionaryRedirects?: Record<string, string>;
  /** Durable fresh-Product commands awaiting the explicit rematch consumer. */
  rematchOutbox?: Record<string, RematchListingCommand>;
  /** Deterministic-time seam: epoch offset added to Date.now(). 0 in production. */
  timeOffsetMs?: number;
}

interface MarketMember {
  participantId: string;
  role: "buyer" | "seller" | "runner";
  joinedAt: number;
}

function emptyMarketState(): MarketState {
  return {
    intents: [],
    intentProducts: {},
    stores: [],
    members: [],
    runnerTelemetry: {},
    shopItemDictionaryRedirects: {},
    activeRunnerRuns: {},
    runnerCompletedRuns: {},
    musterFollowUps: {},
    rematchOutbox: {},
  };
}

/**
 * Per market zone: intents, the open/close gate, and market config (floor-rate
 * and settlement coefficients). Live state only — durable records leave at
 * retirement via the archive queue (ADR-0010).
 */
export class MarketDO extends DurableObject<Env> {
  private state: MarketState = emptyMarketState();
  private telemetry: TelemetryReporter;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.telemetry = new TelemetryReporter(ctx, "MarketDO");
  }

  private now(): number {
    return Date.now() + (this.state.timeOffsetMs ?? 0);
  }

  async fetch(request: Request): Promise<Response> {
    // Doctrine: load state from storage at the start of every fetch.
    this.state = (await this.ctx.storage.get<MarketState>(STATE_KEY)) ?? emptyMarketState();
    this.state.intentProducts ??= {}; // storage written before the discovery index existed
    this.state.stores ??= []; // storage written before the store registry existed
    this.state.members ??= []; // storage written before membership existed
    this.state.runnerTelemetry ??= {};
    this.state.shopItemDictionaryRedirects ??= {};
    this.state.activeRunnerRuns ??= {};
    this.state.runnerCompletedRuns ??= {};
    this.state.musterFollowUps ??= {};
    this.state.rematchOutbox ??= {};
    const url = new URL(request.url);
    const path = url.pathname.endsWith("/") && url.pathname.length > 1 ? url.pathname.slice(0, -1) : url.pathname;

    const objectName = this.ctx.id.name ?? "unknown";
    this.telemetry.beat(this.env, objectName, this.state.marketId ?? objectName);
    if (isWebSocketUpgrade(request)) return acceptHibernatedWebSocket(this.ctx, request, { marketId: this.state.marketId });
    if (request.method === "GET" && path === "/ops/telemetry") return this.telemetry.snapshot(this.env, objectName, this.state.marketId ?? objectName);

    const runnerCoordinationRoute = [
      "/runner/status",
      "/runner/reserve",
      "/runner/global-release",
      "/runner/eligibility",
      "/runner/assign",
      "/runner/release",
      "/runner/complete",
      "/muster/receipt",
      "/muster/follow-ups",
    ].includes(path);
    if (runnerCoordinationRoute && request.headers.has("x-resolved-participant-id")) {
      return notFound("internal Runner coordination route is not participant-addressable");
    }
    if (request.method === "GET" && path === "/runner/status") {
      const runnerId = url.searchParams.get("runnerId") ?? "";
      return jsonResponse({ activeRunId: this.state.activeRunnerRuns?.[runnerId] ?? null });
    }
    if (request.method === "POST" && path === "/runner/reserve") {
      const parsed = await parseInternal(request, RunnerReleaseRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.ctx.blockConcurrencyWhile(async () => {
        this.state = (await this.ctx.storage.get<MarketState>(STATE_KEY)) ?? emptyMarketState();
        this.state.activeRunnerRuns ??= {};
        const active = this.state.activeRunnerRuns[parsed.data.runnerId];
        if (active && active !== parsed.data.runId) return conflict("runner already has an active Run");
        this.state.activeRunnerRuns[parsed.data.runnerId] = parsed.data.runId;
        await this.ctx.storage.put(STATE_KEY, this.state);
        return jsonResponse({ reserved: true });
      }));
    }
    if (request.method === "POST" && path === "/runner/global-release") {
      const parsed = await parseInternal(request, RunnerReleaseRequestSchema);
      if (!parsed.ok) return parsed.response;
      if (this.state.activeRunnerRuns?.[parsed.data.runnerId] === parsed.data.runId) {
        delete this.state.activeRunnerRuns![parsed.data.runnerId];
        await this.ctx.storage.put(STATE_KEY, this.state);
      }
      return jsonResponse({ released: true });
    }
    if (request.method === "POST" && path === "/runner/telemetry") {
      const parsed = await parseInternal(request, RunnerTelemetryRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.recordRunnerTelemetry(parsed.data, request.headers.get("x-resolved-participant-id")));
    }
    if (request.method === "POST" && path === "/runner/eligibility") {
      const parsed = await parseInternal(request, RunnerAssignmentRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(async () => {
        const eligible = await this.runnerEligibility(parsed.data.runnerId, parsed.data.destination, parsed.data.runId);
        return eligible instanceof Response ? eligible : jsonResponse(eligible);
      });
    }
    if (request.method === "POST" && path === "/runner/assign") {
      const parsed = await parseInternal(request, RunnerAssignmentRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.ctx.blockConcurrencyWhile(() => this.assignRunner(parsed.data)));
    }
    if (request.method === "POST" && (path === "/runner/release" || path === "/runner/complete")) {
      const parsed = await parseInternal(request, RunnerReleaseRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.releaseRunner(parsed.data.runnerId, parsed.data.runId, path === "/runner/complete"));
    }
    if (request.method === "POST" && path === "/muster/receipt") {
      const parsed = await parseInternal(request, MusterFollowUpRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.scheduleMusterFollowUp(parsed.data));
    }
    if (request.method === "GET" && path === "/muster/follow-ups") {
      const runId = url.searchParams.get("runId");
      const followUp = runId ? this.state.musterFollowUps?.[runId] : undefined;
      return jsonResponse({ followUp: followUp ?? null });
    }

    if (request.method === "POST" && path === "/rematch-outbox") {
      const parsed = await parseInternal(request, RematchListingCommandSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.enqueueRematch(parsed.data));
    }
    if (request.method === "GET" && path === "/rematch-outbox") {
      return jsonResponse({ commands: Object.values(this.state.rematchOutbox ?? {}) });
    }
    if (request.method === "POST" && path === "/rematch") {
      const parsed = await parseInternal(request, RematchListingRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.consumeRematches(parsed.data));
    }

    if (request.method === "POST" && path === "/ops/store") {
      const schema = z.object({
        store: z.object({
          id: z.string(), market: z.string(), name: z.string(), sellerParticipantId: z.string(), exchangePoint: z.string(),
          shopItems: z.array(z.string()).max(500),
          shopItemRecords: z.array(ShopItemRecordSchema).max(500),
        }),
      });
      const parsed = await parseInternal(request, schema); if (!parsed.ok) return parsed.response;
      const value = parsed.data.store;
      const existing = this.state.stores.find((store) => store.id === value.id);
      if (existing && (existing.sellerParticipantId !== value.sellerParticipantId || existing.market !== value.market)) {
        return conflict("store owner and market are immutable");
      }
      if (existing) Object.assign(existing, value);
      else this.state.stores.push({ ...value, joinedAt: this.now() });
      await this.ctx.storage.put(STATE_KEY, this.state);
      const store = existing ?? this.state.stores.find((entry) => entry.id === value.id)!;
      const event: ServerEvent = { type: "store.recorded", store };
      if (!existing) broadcast(this.ctx, this.env, event);
      return jsonResponse(existing ? { store } : event);
    }
    if (request.method === "POST" && path === "/ops/store-delete") {
      const parsed = await parseInternal(request, z.object({ storeId: z.string() })); if (!parsed.ok) return parsed.response;
      this.state.stores = this.state.stores.filter((store) => store.id !== parsed.data.storeId);
      await this.ctx.storage.put(STATE_KEY, this.state);
      return jsonResponse({ deleted: true });
    }

    if (request.method === "POST" && path === "/ops/dictionary-merge") {
      const parsed = await parseInternal(request, z.object({ sourceId: z.string().min(1), targetId: z.string().min(1) }).strict());
      if (!parsed.ok) return parsed.response;
      if (parsed.data.sourceId === parsed.data.targetId) return conflict("dictionary merge source and target must differ");
      this.state.shopItemDictionaryRedirects![parsed.data.sourceId] = parsed.data.targetId;
      await this.ctx.storage.put(STATE_KEY, this.state);
      return jsonResponse({ merged: true });
    }

    if (request.method === "POST" && path === "/intent") {
      const parsed = await parseClientCommand(request);
      const command = expectCommand(parsed, "intent.posted");
      if (command instanceof Response) return command;
      return internalErrorGuard(() => this.postIntent(command));
    }
    if (request.method === "POST" && path === "/store") {
      const parsed = await parseClientCommand(request);
      const command = expectCommand(parsed, "store.registered");
      if (command instanceof Response) return command;
      return internalErrorGuard(() => this.registerStore(command));
    }
    if (request.method === "POST" && path === "/join") {
      const parsed = await parseClientCommand(request);
      const command = expectCommand(parsed, "market.joined");
      if (command instanceof Response) return command;
      return internalErrorGuard(() => this.joinMarket(command));
    }
    if (request.method === "GET" && path === "/members") {
      return jsonResponse({ members: this.state.members });
    }
    if (request.method === "GET" && path === "/stores") {
      return jsonResponse({ stores: this.state.stores });
    }
    if (request.method === "GET" && path === "/vocabulary") {
      return jsonResponse({ items: this.vocabulary() });
    }
    if (request.method === "GET" && path === "/intents") {
      const scoped = url.searchParams.get("shopItemDictionaryIds");
      return this.listOpenIntents(scoped ? scoped.split(",").map((item) => item.trim()).filter(Boolean) : null);
    }
    if (request.method === "GET" && path === "/discovery") {
      return internalErrorGuard(() => this.discover(url, request.headers.get("x-participant-id")));
    }
    if (request.method === "GET" && path.startsWith("/intent/") && path.endsWith("/products")) {
      const intentId = decodeURIComponent(path.slice("/intent/".length, -"/products".length));
      return this.listIntentProducts(intentId);
    }
    if (request.method === "GET" && path.startsWith("/intents/") && path.endsWith("/products")) {
      // Public scope form: /markets/:market/intents/:id/products.
      const intentId = decodeURIComponent(path.slice("/intents/".length, -"/products".length));
      return this.listIntentProducts(intentId);
    }
    if (request.method === "POST" && path === "/intent-product") {
      // ProductDO → MarketDO at offer time: index the product under its intent.
      const parsed = await parseInternal(request, IntentProductRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.indexIntentProduct(parsed.data));
    }
    if (request.method === "GET" && path.startsWith("/intent-media/")) {
      return this.getIntentMedia(
        decodeURIComponent(path.slice("/intent-media/".length)),
        request.headers.get("x-resolved-participant-id"),
        request.headers.get("x-resolved-participant-role"),
      );
    }
    if (request.method === "GET" && path.startsWith("/intent/")) {
      return this.getIntent(path.slice("/intent/".length));
    }
    if (request.method === "GET" && path === "/close-gate") {
      return internalErrorGuard(() => this.closeGate());
    }
    if (request.method === "GET" && path === "/config") {
      return internalErrorGuard(async () => jsonResponse(await this.config()));
    }
    if (request.method === "POST" && path === "/config") {
      const parsed = await parseInternal(request, MarketConfigSchema);
      if (!parsed.ok) return parsed.response;
      // Every write through this route is an ops write (the edge guards it
      // with requireOps): mark it so the dev-stage lazy rollover never
      // touches it — an ops-closed market stays closed.
      this.state.config = { ...parsed.data, opsConfigured: true };
      const headerMarket = request.headers.get("x-market-id");
      if (this.state.marketId === undefined && headerMarket !== null) this.state.marketId = headerMarket;
      await this.ctx.storage.put(STATE_KEY, this.state);
      return jsonResponse(this.state.config);
    }
    return notFound(`MarketDO route not found: ${request.method} ${path}`);
  }

  private async enqueueRematch(command: RematchListingCommand): Promise<Response> {
    if (this.state.marketId && this.state.marketId !== command.market) return conflict("rematch cannot cross Market boundaries");
    this.state.marketId ??= command.market;
    const existing = this.state.rematchOutbox![command.sellerListingId];
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(command)) return conflict("Seller Listing already has a different pending rematch command");
      return jsonResponse({ queued: true, sellerListingId: command.sellerListingId, idempotent: true });
    }
    this.state.rematchOutbox![command.sellerListingId] = command;
    await this.ctx.storage.put(STATE_KEY, this.state);
    return jsonResponse({ queued: true, sellerListingId: command.sellerListingId });
  }

  private async consumeRematches(data: RematchListingRequest): Promise<Response> {
    const commands = Object.values(this.state.rematchOutbox ?? {})
      .filter((command) => !data.sellerListingId || command.sellerListingId === data.sellerListingId)
      .sort((left, right) => left.product.id.localeCompare(right.product.id));
    const results = [];
    for (const command of commands) results.push(await this.consumeRematch(command));
    return jsonResponse({ results });
  }

  private async consumeRematch(command: RematchListingCommand): Promise<Record<string, unknown>> {
    const now = this.now();
    const intent = this.state.intents
      .filter((stored) => stored.expiresAt > now && stored.intent.id !== command.previousIntentId &&
        this.canonicalDictionaryId(stored.intent.shopItemDictionaryId) === this.canonicalDictionaryId(command.product.shopItemDictionaryId))
      .sort((left, right) => left.intent.createdAt - right.intent.createdAt)[0]?.intent;
    if (!intent) {
      return {
        sellerListingId: command.sellerListingId,
        previousProductId: command.previousProductId,
        rematched: false,
        reason: "no-open-intent",
      };
    }

    const previous = command.product;
    const productId = `product:${command.sellerListingId}:recommerce:${command.previousProductId}`;
    const offered = await this.env.PRODUCT_DO.get(this.env.PRODUCT_DO.idFromName(productId)).fetch(internalPost("/offer", {
      productId,
      intentId: intent.id,
      market: command.market,
      shopItem: previous.shopItem,
      shopItemDictionaryId: previous.shopItemDictionaryId,
      quantity: previous.quantity,
      unit: previous.unit,
      priceKobo: previous.priceKobo,
      sellerName: previous.sellerName,
      ...(previous.storeId ? { storeId: previous.storeId } : {}),
      ...(previous.sellerParticipantId ? { sellerParticipantId: previous.sellerParticipantId } : {}),
      sellerListingId: command.sellerListingId,
      ...(previous.bagCategoryId ? { bagCategoryId: previous.bagCategoryId } : {}),
      ...(previous.bagCount ? { bagCount: previous.bagCount } : {}),
      ...(previous.packaging ? { packaging: previous.packaging } : {}),
      ...(previous.fulfillment ? { fulfillment: previous.fulfillment } : {}),
      exchangePoint: previous.exchangePoint,
      ...(previous.photoCaptureRef ? { photoCaptureRef: previous.photoCaptureRef } : {}),
      ...(previous.videoCaptureRef ? { videoCaptureRef: previous.videoCaptureRef } : {}),
    }));
    const raw: unknown = await offered.json();
    if (!offered.ok) {
      return {
        sellerListingId: command.sellerListingId,
        previousProductId: command.previousProductId,
        rematched: false,
        reason: "offer-refused",
        status: offered.status,
        refusal: raw,
      };
    }
    const parsed = ProductOfferedSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        sellerListingId: command.sellerListingId,
        previousProductId: command.previousProductId,
        rematched: false,
        reason: "bad-product-response",
      };
    }
    delete this.state.rematchOutbox![command.sellerListingId];
    await this.ctx.storage.put(STATE_KEY, this.state);
    return {
      sellerListingId: command.sellerListingId,
      previousProductId: command.previousProductId,
      rematched: true,
      productId,
      intentId: intent.id,
      product: parsed.data.product,
    };
  }

  private canonicalDictionaryId(id: string): string {
    let current = id;
    const visited = new Set<string>();
    while (!visited.has(current)) {
      visited.add(current);
      current = this.state.shopItemDictionaryRedirects?.[current] ?? current;
      if (!this.state.shopItemDictionaryRedirects?.[current]) break;
    }
    return current;
  }

  /** Buyer posts an intent. `intentId` is the client idempotency key. */
  private async postIntent(command: IntentPosted): Promise<Response> {
    const now = this.now();
    this.state.marketId ??= command.market;

    const existing = this.state.intents.find((stored) => stored.intent.id === command.intentId);
    if (existing) {
      // Idempotent replay of an already-posted intent.
      return jsonResponse({ type: "intent.recorded", intent: existing.intent } satisfies ServerEvent);
    }

    const shopItemDictionaryId = this.canonicalDictionaryId(command.shopItemDictionaryId);
    const shopItem = this.state.stores.flatMap((store) => store.shopItemRecords)
      .find((item) => item.active && item.dictionaryId === shopItemDictionaryId);
    if (!shopItem) return errorResponse(409, "shop-item-unavailable", "Selected Shop Item is not active and clearance-eligible in this Market");

    if ((command.photoCaptureRef || command.videoCaptureRef) && !command.buyerId) {
      return errorResponse(401, "unauthorized", "intent media requires an identified buyer");
    }
    const invalidMedia = await validateCaptureMedia(this.env, {
      refs: [[command.photoCaptureRef, "image"], [command.videoCaptureRef, "video"]],
      ownerId: command.buyerId,
      purpose: "intent",
    });
    if (invalidMedia) return invalidMedia;

    const intent: Intent = {
      id: command.intentId,
      shopItem: shopItem.name,
      shopItemDictionaryId,
      quantity: command.quantity,
      unit: command.unit,
      priceBand: command.priceBand,
      market: command.market,
      createdAt: now,
      status: "open",
      ...(command.note !== undefined ? { note: command.note } : {}),
      ...(command.photoCaptureRef !== undefined ? { photoCaptureRef: command.photoCaptureRef } : {}),
      ...(command.videoCaptureRef !== undefined ? { videoCaptureRef: command.videoCaptureRef } : {}),
      ...(command.buyerId !== undefined ? { buyerId: command.buyerId } : {}),
    };
    this.state.intents.push({ intent, expiresAt: now + INTENT_TTL_MS });
    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.scheduleAlarm();

    const event: ServerEvent = { type: "intent.recorded", intent };
    broadcast(this.ctx, this.env,event);
    return jsonResponse(event);
  }

  /** Seller registers a store when joining the market. `storeId` is the client idempotency key. */
  private async registerStore(command: StoreRegistered): Promise<Response> {
    this.state.marketId ??= command.market;

    const existing = this.state.stores.find((store) => store.id === command.storeId);
    if (existing) {
      // Idempotent replay of the same registration.
      return jsonResponse({ type: "store.recorded", store: existing } satisfies ServerEvent);
    }

    const registry = coreRegistry(this.env);
    const dictionaryEntries = await Promise.all(command.shopItemDictionaryIds.map((id) => resolveShopItemDictionaryEntry(registry, id)));
    const store: Store = {
      id: command.storeId,
      market: command.market,
      name: command.name,
      sellerParticipantId: command.sellerParticipantId ?? "seller:legacy",
      exchangePoint: command.exchangePoint,
      shopItems: dictionaryEntries.map((entry) => entry.name),
      shopItemRecords: dictionaryEntries.map((entry) => ({
        id: `shop-item:${command.storeId}:${entry.id}`,
        storeId: command.storeId,
        dictionaryId: entry.id,
        name: entry.name,
        normalizedName: entry.normalizedName,
        active: true,
        createdAt: this.now(),
        updatedAt: this.now(),
      })),
      joinedAt: this.now(),
    };
    this.state.stores.push(store);
    await this.ctx.storage.put(STATE_KEY, this.state);

    const event: ServerEvent = { type: "store.recorded", store };
    broadcast(this.ctx, this.env,event);
    return jsonResponse(event);
  }

  /**
   * A participant joins the market (idempotent per participant). Membership
   * also upserts the core market registry so the zone stays discoverable.
   */
  private async joinMarket(command: MarketJoined): Promise<Response> {
    this.state.marketId ??= command.market;
    const now = this.now();
    if (!this.state.members.some((member) => member.participantId === command.participantId)) {
      this.state.members.push({ participantId: command.participantId, role: command.role, joinedAt: now });
      await this.ctx.storage.put(STATE_KEY, this.state);
    }
    await this.upsertMarketsIndex(command.market).catch(() => undefined); // index heals on next join

    const event: ServerEvent = {
      type: "market.member-recorded",
      market: command.market,
      participantId: command.participantId,
      role: command.role,
      joinedAt: now,
    };
    broadcast(this.ctx, this.env,event);
    return jsonResponse(event);
  }

  /** Join heals a missing registry row without overwriting an existing market's schedule. */
  private async upsertMarketsIndex(market: string): Promise<void> {
    const registry = coreRegistry(this.env);
    const exists = (await registry.listMarkets()).some((entry) => entry.id.toLowerCase() === market.toLowerCase());
    if (!exists) await registry.upsertMarket({ id: market, name: market, opensAt: "08:00", closesAt: "18:00" });
  }

  /** Active, clearance-eligible global dictionary entries linked in this Market. */
  private vocabulary(): Array<{ id: string; name: string }> {
    const items = new Map<string, { id: string; name: string }>();
    for (const store of this.state.stores) {
      for (const item of store.shopItemRecords) {
        if (item.active) items.set(item.dictionaryId, { id: item.dictionaryId, name: item.name });
      }
    }
    return [...items.values()].sort((left, right) => left.name.localeCompare(right.name));
  }

  /** Open, unexpired intents — optionally scoped to dictionary entries a store supplies. */
  private listOpenIntents(shopItemDictionaryIds: string[] | null): Response {
    const now = this.now();
    const scope = shopItemDictionaryIds === null ? null : new Set(shopItemDictionaryIds.map((id) => this.canonicalDictionaryId(id)));
    const intents = this.state.intents
      .filter((stored) => stored.expiresAt > now)
      .map((stored) => stored.intent)
      .filter((intent) => scope === null || scope.has(this.canonicalDictionaryId(intent.shopItemDictionaryId)));
    return jsonResponse({ intents });
  }

  /**
   * The filtered discovery read (proto/discovery.ts): open intents scoped to
   * the caller — `?shopItemDictionaryIds=` is the seller scope (the Store's
   * dictionary links, matching /intents — ADR-0006) and `?buyerId=` is the
   * buyer scope, falling back to the forwarded participant identity header
   * (ADR-0015). Both filters apply when both are given. Each intent carries
   * its live products inline, so clients never fan out per intent. A
   * scope-less call returns nothing: discovery is the filtered pathway.
   */
  private async discover(url: URL, headerBuyerId: string | null): Promise<Response> {
    const scoped = url.searchParams.get("shopItemDictionaryIds");
    const shopItemDictionaryIds = scoped === null ? null : scoped.split(",").map((item) => item.trim()).filter(Boolean);
    const buyerId = url.searchParams.get("buyerId") || headerBuyerId;
    if ((shopItemDictionaryIds === null || shopItemDictionaryIds.length === 0) && !buyerId) {
      return jsonResponse({ intents: [] } satisfies DiscoveryResponse);
    }
    const now = this.now();
    const scope = shopItemDictionaryIds === null ? null : new Set(shopItemDictionaryIds.map((id) => this.canonicalDictionaryId(id)));
    const intents = this.state.intents
      .filter((stored) => stored.expiresAt > now)
      .map((stored) => stored.intent)
      .filter(
        (intent) =>
          (scope === null || scope.has(this.canonicalDictionaryId(intent.shopItemDictionaryId))) &&
          (buyerId === null || intent.buyerId === buyerId),
      );
    const entries = await Promise.all(
      intents.map(async (intent) => ({ intent, products: await this.liveProducts(intent.id) })),
    );
    return jsonResponse({ intents: entries } satisfies DiscoveryResponse);
  }

  /**
   * The intent's live products, read fresh from their ProductDOs (statuses
   * stay current; retired products 404 and drop out). Server-side fan-out,
   * bounded by the caller's scope — the client makes the one discovery call.
   */
  private async liveProducts(intentId: string): Promise<Product[]> {
    const ids = this.state.intentProducts[intentId] ?? [];
    const products = await Promise.all(
      ids.map(async (id) => {
        const stub = this.env.PRODUCT_DO.get(this.env.PRODUCT_DO.idFromName(id));
        const result = await fetchInternal(stub, new Request("http://do/"), ProductOfferedSchema).catch(() => null);
        if (result === null || result instanceof Response) return null;
        return result.product;
      }),
    );
    return products.filter((product): product is Product => product !== null);
  }

  private getIntentMedia(intentId: string, participantId: string | null, role: string | null): Response {
    const stored = this.state.intents.find((candidate) => candidate.intent.id === intentId);
    if (!stored || stored.expiresAt <= this.now()) return notFound("intent is expired or unknown");
    if (!participantId) return errorResponse(401, "unauthorized", "a participant identity is required to read intent media");
    const intent = stored.intent;
    const allowed = role === "buyer"
      ? intent.buyerId === participantId
      : role === "seller" && this.state.stores.some((store) =>
        store.sellerParticipantId === participantId && store.shopItemRecords.some((item) =>
          item.active && this.canonicalDictionaryId(item.dictionaryId) === this.canonicalDictionaryId(intent.shopItemDictionaryId)));
    if (!allowed) return errorResponse(403, "forbidden", "intent media is visible only to its buyer and matching sellers");
    return jsonResponse({ intent });
  }

  /** Internal: ProductDO offer lookup — is this intent open, and when does it die? */
  private getIntent(intentId: string): Response {
    const now = this.now();
    const stored = this.state.intents.find((candidate) => candidate.intent.id === intentId);
    if (!stored || stored.expiresAt <= now) {
      return jsonResponse({ found: false } satisfies IntentLookupResponse);
    }
    const body: IntentLookupResponse = { found: true, intent: stored.intent, expiresAt: stored.expiresAt };
    return jsonResponse(body);
  }

  /** ProductDO → MarketDO: index a freshly offered product under its intent. */
  private async indexIntentProduct(data: IntentProductRequest): Promise<Response> {
    const ids = this.state.intentProducts[data.intentId] ?? [];
    if (!ids.includes(data.productId)) ids.push(data.productId);
    this.state.intentProducts[data.intentId] = ids;
    await this.ctx.storage.put(STATE_KEY, this.state);
    return jsonResponse({ indexed: true });
  }

  /** Buyer discovery: the products offered against an open intent. */
  private listIntentProducts(intentId: string): Response {
    const now = this.now();
    const stored = this.state.intents.find((candidate) => candidate.intent.id === intentId);
    if (!stored || stored.expiresAt <= now) {
      return jsonResponse({ productIds: [] } satisfies IntentProductsResponse);
    }
    const productIds = this.state.intentProducts[intentId] ?? [];
    return jsonResponse({ productIds } satisfies IntentProductsResponse);
  }

  /**
   * The checkout close gate (domain marketCloseGateOk): a clear refusal when
   * the market is too close to closing for the estimated trip plus buffer.
   */
  private async closeGate(): Promise<Response> {
    const now = this.now();
    const config = await this.config();
    const ok = marketCloseGateOk(now, config.closeAt, config.estTripMs, config.bufferMs);
    const gate: CloseGateResponse = {
      ok,
      refusal: ok
        ? null
        : `Market ${this.state.marketId ?? "unknown"} closes at ${new Date(config.closeAt).toISOString()}; ` +
          `an estimated trip of ${config.estTripMs} ms plus a ${config.bufferMs} ms buffer cannot finish before close. ` +
          `Checkout is refused until the market reopens.`,
      closeAt: config.closeAt,
      now,
      estTripMs: config.estTripMs,
      bufferMs: config.bufferMs,
    };
    return jsonResponse(gate);
  }

  /** Config precedence: DO state (ops writes), then registry geography and defaults. */
  private async config(): Promise<MarketConfig> {
    if (!this.state.config) {
      const marketId = this.state.marketId;
      const registered = marketId
        ? (await coreRegistry(this.env).listMarkets().catch(() => [])).find((market) => market.id.toLowerCase() === marketId.toLowerCase())
        : undefined;
      if (registered?.geofence) {
        this.state.config = defaultMarketConfig(this.now(), registered.geofence.center);
        this.state.config.geo!.radiusMeters = registered.geofence.radiusMeters;
      } else {
        this.state.config = defaultMarketConfig(this.now());
        // Production never invents an enforcement center for an unknown market.
        if (!headerAuthAllowed(this.env)) delete this.state.config.geo;
      }
      await this.ctx.storage.put(STATE_KEY, this.state);
    }

    // Dev-stage lazy rollover (ADR-0013): an auto-generated config whose
    // closeAt has passed would refuse every checkout forever. For the
    // dev/stage phase, roll it forward by the default open window when the
    // config is next evaluated, persist, and continue as open. Ops-set
    // configs (opsConfigured) never roll — an ops-closed market stays closed.
    if (this.state.config.opsConfigured !== true && this.state.config.closeAt <= this.now()) {
      this.state.config = { ...this.state.config, closeAt: this.now() + MARKET_OPEN_WINDOW_MS };
      await this.ctx.storage.put(STATE_KEY, this.state);
    }
    return this.state.config;
  }

  private async recordRunnerTelemetry(data: RunnerTelemetry, resolvedRunnerId: string | null): Promise<Response> {
    if (resolvedRunnerId !== null && resolvedRunnerId !== data.runnerId) return conflict("runner telemetry may only be written for the authenticated Runner");
    if (this.state.marketId && this.state.marketId !== data.marketId) return conflict("runner telemetry addresses a different Market");
    this.state.marketId ??= data.marketId;
    this.state.runnerTelemetry![data.runnerId] = data;
    await this.ctx.storage.put(STATE_KEY, this.state);
    if (!data.currentRunId) return jsonResponse({ recorded: true, alerts: [] });
    const runStub = this.env.RUN_DO.get(this.env.RUN_DO.idFromName(data.currentRunId));
    const response = await runStub.fetch(internalPost("/telemetry", {
      location: data.location,
      heartbeatAt: data.heartbeatAt,
      batteryLevel: data.batteryLevel,
      batteryObservedAt: data.batteryObservedAt,
    })).catch(() => null);
    if (!response) return jsonResponse({ recorded: true, alerts: [] });
    const body = await response.json() as { alerts?: unknown };
    return jsonResponse({ recorded: true, alerts: body.alerts ?? [] }, response.ok ? 200 : response.status);
  }

  private globalRunnerCoordinator(): DurableObjectStub {
    return this.env.MARKET_DO.get(this.env.MARKET_DO.idFromName("runner-assignments"));
  }

  private async runnerEligibility(runnerId: string, destination: "buyer-location" | "muster-point", forRunId?: string): Promise<Response | {
    runnerId: string;
    runnerKind: "internal" | "gig";
    poolId?: string;
    recipient?: RunRecipientSnapshot;
    operationalStatus: RunnerOperationalStatus;
    telemetry: RunnerTelemetry;
    batteryLevel: number;
  }> {
    const registry = coreRegistry(this.env);
    const participant = await registry.participant(runnerId);
    if (participant && participant.kycStatus !== "verified") return conflict("runner identity is not verified");
    if (!participant && !headerAuthAllowed(this.env)) return conflict("runner participant is unknown");
    const capability = (await registry.participantCapabilities(runnerId)).find((entry) => entry.capability === "runner");
    let runnerKind: "internal" | "gig" | null = capability?.runnerKind ?? null;
    if (capability && (capability.admission !== "admitted" || capability.suspendedAt != null)) {
      return conflict("runner capability is not admitted and active");
    }
    if (!capability && headerAuthAllowed(this.env) && await registry.isInternalRunner(this.state.marketId ?? "", runnerId)) runnerKind = "internal";
    if (runnerId === "runner:internal" && !participant &&
        headerAuthAllowed(this.env) && this.env.EDGE_ENV !== "production") {
      let poolId: string | undefined;
      let recipient: RunRecipientSnapshot | undefined;
      const pool = await registry.activeRunnerPool(this.state.marketId ?? "", runnerId);
      if (pool) {
        if (!pool.approvedBy || !pool.approvedAt || !pool.riderAssociationId ||
            (await registry.riderAssociation(pool.riderAssociationId))?.status !== "contracted") {
          return conflict("legacy demo Runner pool requires approval and a contracted Rider Association");
        }
        const account = await registry.currentPoolSettlementAccount(pool.id);
        if (!account) return conflict("legacy demo Runner pool requires a current Pool Settlement Account");
        poolId = pool.id;
        recipient = { kind: "pool", runnerKind: "internal", runnerId, poolId: pool.id, poolSettlementAccount: account };
      }
      const config = await this.config();
      if (!this.state.marketId || !config.geo?.center) return conflict("legacy demo Runner requires configured Market geography");
      const now = this.now();
      const telemetry = {
        runnerId,
        marketId: this.state.marketId,
        location: { ...config.geo.center, observedAt: now, accuracyMeters: 1 },
        heartbeatAt: now,
        batteryLevel: 100,
        batteryObservedAt: now,
      };
      return {
        runnerId,
        runnerKind: "internal",
        ...(poolId ? { poolId } : {}),
        ...(recipient ? { recipient } : {}),
        operationalStatus: {
          runnerId,
          available: true,
          transportMode: "walking",
          mobilityVerification: "not-required",
          reputationBps: 0,
          completedRunCount: this.state.runnerCompletedRuns?.[runnerId] ?? 0,
          currentWorkload: 0,
        },
        telemetry,
        batteryLevel: telemetry.batteryLevel,
      };
    }
    if (!runnerKind) return conflict("runner capability is not admitted");

    let poolId: string | undefined;
    let recipient: RunRecipientSnapshot | undefined;
    if (runnerKind === "internal") {
      const pool = await approvedInternalRunnerPool(registry, runnerId, this.state.marketId ?? "");
      if (!pool) return conflict("internal Runner requires an approved application, contracted Rider Association, and active approved pool in this Market");
      const account = await registry.currentPoolSettlementAccount(pool.id);
      if (!account) return conflict("internal Runner pool requires a current Pool Settlement Account");
      poolId = pool.id;
      recipient = { kind: "pool", runnerKind, runnerId, poolId: pool.id, poolSettlementAccount: account };
    } else if (destination === "muster-point") {
      const policy = await registry.marketMusterPolicy(this.state.marketId ?? "");
      if (policy?.gigRunnersEligible !== true) return conflict("Gig Muster Point eligibility is disabled for this Market");
    }

    const status = await this.globalRunnerCoordinator().fetch(new Request(`http://do/runner/status?runnerId=${encodeURIComponent(runnerId)}`));
    if (!status.ok) return errorResponse(502, "runner-availability-unresolved", "the exclusive Runner availability read failed");
    const activeRun = (await status.json() as { activeRunId: string | null }).activeRunId ?? undefined;
    const telemetry = this.state.runnerTelemetry?.[runnerId];
    const now = this.now();
    const config = await this.config();
    const checked = runnerNewWorkEligibility({
      now,
      location: telemetry?.location,
      fence: config.geo,
      heartbeatAt: telemetry?.heartbeatAt,
      batteryPercent: telemetry?.batteryLevel,
      activeRunCount: activeRun && activeRun !== forRunId ? 1 : 0,
    });
    const reasons: string[] = [...checked.reasons];
    if (telemetry && (telemetry.batteryObservedAt > now + 5_000 || now - telemetry.batteryObservedAt > PRESENCE_HEARTBEAT_TTL_MS)) {
      reasons.push("battery-not-fresh");
    }
    const mobility = await registry.mobilityVerification(runnerId);
    const transportMode = mobility?.transportMode ?? "walking";
    const transportPolicy = (await registry.transportVerificationPolicies(this.state.marketId ?? ""))
      .find((policy) => policy.transportMode === transportMode);
    const mobilityCurrent = mobility?.status === "approved" && mobility.revalidationDueAt != null && mobility.revalidationDueAt > now;
    if (transportPolicy?.requiresMobilityVerification && !mobilityCurrent) reasons.push("mobility-verification-required");
    if (reasons.length > 0) return errorResponse(409, "runner-not-eligible", "Runner is not eligible for new work", { reasons });
    const currentWorkload = activeRun && activeRun !== forRunId ? 1 : 0;
    return {
      runnerId,
      runnerKind,
      ...(poolId ? { poolId } : {}),
      ...(recipient ? { recipient } : {}),
      operationalStatus: {
        runnerId,
        available: true,
        transportMode,
        mobilityVerification: mobility?.status ?? "not-required",
        reputationBps: 0,
        completedRunCount: this.state.runnerCompletedRuns?.[runnerId] ?? 0,
        currentWorkload,
      },
      telemetry: telemetry!,
      batteryLevel: telemetry!.batteryLevel,
    };
  }

  private async assignRunner(data: { runnerId: string; runId: string; destination: "buyer-location" | "muster-point" }): Promise<Response> {
    this.state = (await this.ctx.storage.get<MarketState>(STATE_KEY)) ?? emptyMarketState();
    this.state.runnerTelemetry ??= {};
    this.state.shopItemDictionaryRedirects ??= {};
    this.state.activeRunnerRuns ??= {};
    this.state.runnerCompletedRuns ??= {};
    this.state.musterFollowUps ??= {};
    const eligible = await this.runnerEligibility(data.runnerId, data.destination, data.runId);
    if (eligible instanceof Response) return eligible;
    const reserved = await this.globalRunnerCoordinator().fetch(internalPost("/runner/reserve", { runnerId: data.runnerId, runId: data.runId }));
    if (!reserved.ok) return reserved;
    this.state.activeRunnerRuns[data.runnerId] = data.runId;
    await this.ctx.storage.put(STATE_KEY, this.state);
    return jsonResponse(eligible);
  }

  private async releaseRunner(runnerId: string, runId: string, completed: boolean): Promise<Response> {
    const released = await this.globalRunnerCoordinator().fetch(internalPost("/runner/global-release", { runnerId, runId }));
    if (!released.ok) return errorResponse(502, "runner-release-failed", "the exclusive Runner reservation could not be released");
    if (this.state.activeRunnerRuns?.[runnerId] === runId) {
      delete this.state.activeRunnerRuns![runnerId];
      if (completed) this.state.runnerCompletedRuns![runnerId] = (this.state.runnerCompletedRuns?.[runnerId] ?? 0) + 1;
      await this.ctx.storage.put(STATE_KEY, this.state);
    }
    return jsonResponse({ released: true });
  }

  private async scheduleMusterFollowUp(data: { runId: string; pointId: string; receivedAt: number }): Promise<Response> {
    const existing = this.state.musterFollowUps![data.runId];
    if (existing && (existing.pointId !== data.pointId || existing.receivedAt !== data.receivedAt)) {
      return conflict("Muster follow-up receipt identity is immutable");
    }
    this.state.musterFollowUps![data.runId] = existing ?? {
      ...data,
      reminderAt: data.receivedAt + 24 * 60 * 60 * 1000,
      escalationAt: data.receivedAt + 72 * 60 * 60 * 1000,
    };
    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.scheduleAlarm();
    return jsonResponse({ followUp: this.state.musterFollowUps![data.runId] });
  }

  private async scheduleAlarm(): Promise<void> {
    const now = this.now();
    const intentExpiry = this.state.intents
      .filter((stored) => stored.expiresAt > now)
      .reduce<number | undefined>(
        (next, stored) => (next === undefined ? stored.expiresAt : Math.min(next, stored.expiresAt)),
        undefined,
      );
    const followUpExpiry = Object.values(this.state.musterFollowUps ?? {}).reduce<number | undefined>((next, followUp) => {
      const due = followUp.reminderMarkedAt === undefined
        ? followUp.reminderAt
        : followUp.escalationMarkedAt === undefined ? followUp.escalationAt : undefined;
      if (due === undefined) return next;
      return next === undefined ? due : Math.min(next, due);
    }, undefined);
    const nextExpiry = intentExpiry === undefined ? followUpExpiry : followUpExpiry === undefined ? intentExpiry : Math.min(intentExpiry, followUpExpiry);
    if (nextExpiry === undefined) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(nextExpiry);
  }

  async alarm(): Promise<void> {
    // Doctrine: load state from storage at the start of the alarm.
    this.state = (await this.ctx.storage.get<MarketState>(STATE_KEY)) ?? emptyMarketState();
    this.state.intentProducts ??= {};
    this.state.stores ??= [];
    this.state.members ??= [];
    this.state.runnerTelemetry ??= {};
    this.state.shopItemDictionaryRedirects ??= {};
    this.state.activeRunnerRuns ??= {};
    this.state.runnerCompletedRuns ??= {};
    this.state.musterFollowUps ??= {};
    const now = this.now();
    const expired = this.state.intents.filter((stored) => stored.expiresAt <= now);
    for (const stored of expired) {
      const event: ServerEvent = {
        type: "intent.expired",
        intentId: stored.intent.id,
        expiredAt: now,
        snapshot: stored.intent,
        ...(this.state.marketId ? { market: this.state.marketId } : {}),
        ...(stored.intent.buyerId ? { buyerId: stored.intent.buyerId } : {}),
      };
      broadcast(this.ctx, this.env, event);
      if (stored.intent.photoCaptureRef || stored.intent.videoCaptureRef) {
        await this.env.ARCHIVE_QUEUE.send(serializeEvent(event));
      }
    }
    this.state.intents = this.state.intents.filter((stored) => stored.expiresAt > now);
    // The discovery index dies with its intent: drop intentProducts entries
    // for every intent that is gone (expired here, or orphaned by state written
    // before pruning existed). Without this the single-blob state grows until
    // the DO value limit throws.
    const liveIntentIds = new Set(this.state.intents.map((stored) => stored.intent.id));
    for (const intentId of Object.keys(this.state.intentProducts)) {
      if (!liveIntentIds.has(intentId)) delete this.state.intentProducts[intentId];
    }

    const registry = coreRegistry(this.env);
    for (const [runId, followUp] of Object.entries(this.state.musterFollowUps)) {
      if (await registry.buyerCollection(runId)) {
        delete this.state.musterFollowUps[runId];
        continue;
      }
      if (followUp.reminderMarkedAt === undefined && now >= followUp.reminderAt) {
        await registry.appendGovernanceAudit({
          id: `muster-collection-reminder:${runId}`,
          actorId: "system:muster-collection",
          entityType: "muster-point",
          entityId: followUp.pointId,
          action: "buyer-collection-reminder-due",
          evidenceRefs: [],
          metadata: { runId, dueAt: followUp.reminderAt },
          occurredAt: now,
        });
        followUp.reminderMarkedAt = now;
      }
      if (followUp.escalationMarkedAt === undefined && now >= followUp.escalationAt) {
        await registry.appendGovernanceAudit({
          id: `muster-collection-escalation:${runId}`,
          actorId: "system:muster-collection",
          entityType: "muster-point",
          entityId: followUp.pointId,
          action: "buyer-collection-ops-escalation-due",
          evidenceRefs: [],
          metadata: { runId, dueAt: followUp.escalationAt },
          occurredAt: now,
        });
        followUp.escalationMarkedAt = now;
      }
    }
    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.scheduleAlarm();
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await handleWebSocketMessage(ws, message, async (heartbeat, demoBypass) => {
      const store = await coreRegistry(this.env).store(heartbeat.storeId);
      if (store?.sellerParticipantId !== heartbeat.participantId || store.market !== heartbeat.marketId) {
        return { code: "forbidden", message: "The connected seller does not own this store in the market." };
      }
      this.state.marketId ??= heartbeat.marketId;
      const config = await this.config();
      const fence = config.geo ? { center: config.geo.center, radiusMeters: config.geo.radiusMeters } : undefined;
      // Explicit header-auth demo only: retain the old synthetic center fix when no GPS exists.
      const location = heartbeat.location ?? (demoBypass && fence ? { ...fence.center, accuracyMeters: 0, observedAt: heartbeat.lastSeenAt } : undefined);
      const checked = validateLocationWithinFence(location, fence, this.now());
      if (!checked.ok) return { code: checked.code, message: checked.message };
      await coreRegistry(this.env).heartbeat({ ...heartbeat, location: location! });
      return null;
    });
    this.telemetry.beat(this.env, this.ctx.id.name ?? "unknown", this.state.marketId, true);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const attachment = ws.deserializeAttachment() as { marketId?: string; participantId?: string; storeId?: string; role?: string } | null;
    if (attachment?.role === "seller" && attachment.marketId && attachment.participantId && attachment.storeId) {
      await coreRegistry(this.env).removePresence(attachment.marketId, attachment.participantId, attachment.storeId).catch(() => undefined);
    }
    handleWebSocketClose(ws, code, reason);
    this.telemetry.beat(this.env, this.ctx.id.name ?? "unknown", this.state.marketId, true);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    handleWebSocketError(ws);
  }
}
