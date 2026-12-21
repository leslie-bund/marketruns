import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import {
  PickupLocationSchema,
  ReservedGoodsClearanceSchema,
  STORE_PROFILE_REVIEW_DELAY_MS,
  StoreRevisionSchema,
  normalizeShopItemName,
  type GovernanceAuditRecord,
  type ReservedGoodsClearance,
  type ShopItemDictionaryEntry,
  type ShopItemRecord,
  type Store,
  type StoreRegistered,
  type StoreRevision,
} from "@market-runs/proto";
import type { Env } from "../../config/env.js";
import { errorResponse, jsonResponse } from "../../do/runtime/index.js";
import { internalPost } from "../../do/transport.js";
import { correlationHeaders } from "../middleware/request-id.js";
import { requireTransactionRole } from "../middleware/participant.js";
import { coreRegistry, headerAuthAllowed } from "../../registry/index.js";
import type { CoreRegistry } from "../../registry/index.js";
import {
  ensureShopItemDictionaryEntry,
  resolveShopItemDictionaryEntry,
  ShopItemDictionaryError,
} from "../shop-item-dictionary.js";

const Name = z.string().trim().min(1).max(200);

function dictionaryErrorResponse(error: unknown): Response {
  if (error instanceof ShopItemDictionaryError) return errorResponse(error.status, error.code, error.message);
  throw error;
}

const EvidenceRefs = z.array(z.string().trim().min(1).max(2048)).max(100);
const StoreRevisionInput = z.object({ name: Name, pickupLocation: PickupLocationSchema }).strict();

export async function appendStoreGovernanceAudit(
  registry: CoreRegistry,
  actorId: string,
  entityType: GovernanceAuditRecord["entityType"],
  entityId: string,
  action: string,
  occurredAt: number,
  evidenceRefs: string[] = [],
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await registry.appendGovernanceAudit({
    id: `governance:${crypto.randomUUID()}`,
    actorId,
    entityType,
    entityId,
    action,
    evidenceRefs,
    metadata,
    occurredAt,
  });
}

export async function sellerSuspended(registry: CoreRegistry, sellerParticipantId: string): Promise<boolean> {
  const capabilities = await registry.participantCapabilities(sellerParticipantId);
  if (capabilities.some((capability) => capability.capability === "seller" && capability.suspendedAt != null)) return true;
  const participant = await registry.participant(sellerParticipantId);
  return participant?.capabilities?.some((capability) => capability.capability === "seller" && capability.suspendedAt != null) ?? false;
}

export async function currentClearance(
  registry: CoreRegistry,
  sellerParticipantId: string,
  reservedGoodsId: string,
  now: number,
): Promise<ReservedGoodsClearance | null> {
  const clearance = await registry.reservedGoodsClearance(sellerParticipantId, reservedGoodsId);
  if (!clearance || clearance.status !== "approved" || clearance.revalidationDueAt == null) return clearance;
  if (clearance.revalidationDueAt > now) return clearance;
  const expired = ReservedGoodsClearanceSchema.parse({
    ...clearance,
    status: "expired",
    updatedAt: now,
  });
  await registry.saveReservedGoodsClearance(expired);
  await appendStoreGovernanceAudit(
    registry,
    "system:revalidation",
    "reserved-goods-clearance",
    clearance.id,
    "expired",
    now,
    clearance.evidenceRefs,
    { sellerParticipantId, reservedGoodsId, revalidationDueAt: clearance.revalidationDueAt },
  );
  return expired;
}

export async function clearanceIsCurrent(
  registry: CoreRegistry,
  sellerParticipantId: string,
  reservedGoodsId: string,
  now: number,
): Promise<boolean> {
  const clearance = await currentClearance(registry, sellerParticipantId, reservedGoodsId, now);
  return clearance?.status === "approved" && clearance.revalidationDueAt != null && clearance.revalidationDueAt > now;
}

async function itemHasCurrentClearance(
  registry: CoreRegistry,
  sellerParticipantId: string,
  normalizedName: string,
  now: number,
): Promise<boolean> {
  const mappings = await registry.listReservedGoodsMappings(normalizedName);
  for (const mapping of mappings) {
    const goods = await registry.reservedGoods(mapping.reservedGoodsId);
    if (!goods?.active) return false;
    if (!(await clearanceIsCurrent(registry, sellerParticipantId, goods.id, now))) return false;
  }
  return true;
}

export async function clearanceEligibleShopItemRecords(
  registry: CoreRegistry,
  store: Store,
  now = Date.now(),
): Promise<ShopItemRecord[]> {
  const records = store.shopItemRecords;
  const eligible: ShopItemRecord[] = [];
  for (const item of records.filter((record) => record.active)) {
    const dictionaryEntry = await registry.shopItemDictionaryEntry(item.dictionaryId);
    if (!dictionaryEntry?.active || dictionaryEntry.mergedIntoId) continue;
    if (await itemHasCurrentClearance(registry, store.sellerParticipantId, item.normalizedName, now)) eligible.push(item);
  }
  return eligible;
}

export async function clearanceEligibleShopItems(
  registry: CoreRegistry,
  store: Store,
  now = Date.now(),
): Promise<string[]> {
  return (await clearanceEligibleShopItemRecords(registry, store, now)).map((item) => item.name);
}

export async function marketShopItemDictionaryEntries(
  registry: CoreRegistry,
  marketId: string,
  now = Date.now(),
): Promise<ShopItemDictionaryEntry[]> {
  const entries = new Map<string, ShopItemDictionaryEntry>();
  for (const store of await registry.listStores(marketId)) {
    for (const item of await clearanceEligibleShopItemRecords(registry, store, now)) {
      if (!item.dictionaryId || entries.has(item.dictionaryId)) continue;
      const entry = await registry.shopItemDictionaryEntry(item.dictionaryId);
      if (entry?.active && !entry.mergedIntoId) entries.set(entry.id, entry);
    }
  }
  return [...entries.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export async function syncStoreToMarket(
  env: Env,
  registry: CoreRegistry,
  storeId: string,
  headers?: Headers,
): Promise<Response | null> {
  const store = await registry.store(storeId);
  if (!store) return null;
  const shopItemRecords = await sellerSuspended(registry, store.sellerParticipantId)
    ? []
    : await clearanceEligibleShopItemRecords(registry, store);
  const response = await env.MARKET_DO.get(env.MARKET_DO.idFromName(store.market)).fetch(internalPost("/ops/store", {
    store: {
      id: store.id,
      market: store.market,
      name: store.name,
      sellerParticipantId: store.sellerParticipantId,
      exchangePoint: store.exchangePoint,
      shopItems: shopItemRecords.map((item) => item.name),
      shopItemRecords,
    },
  }, headers));
  if (!response.ok) return errorResponse(502, "market-store-sync-failed", `MarketDO refused Store synchronization (${response.status})`);
  return null;
}

function distanceMeters(
  left: { latitude: number; longitude: number },
  right: { latitude: number; longitude: number },
): number {
  const radians = (value: number) => value * Math.PI / 180;
  const latitude = radians(right.latitude - left.latitude);
  const longitude = radians(right.longitude - left.longitude);
  const h = Math.sin(latitude / 2) ** 2 + Math.cos(radians(left.latitude)) * Math.cos(radians(right.latitude)) * Math.sin(longitude / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export async function validatePickupLocation(
  registry: CoreRegistry,
  marketId: string,
  pickupLocation: z.infer<typeof PickupLocationSchema>,
  requireRegisteredMarket: boolean,
): Promise<Response | null> {
  const market = (await registry.listMarkets()).find((entry) => entry.id.toLowerCase() === marketId.toLowerCase());
  if (!market) return requireRegisteredMarket ? errorResponse(404, "unknown-market", `market ${marketId} is not registered`) : null;
  if (!market.geofence) {
    return requireRegisteredMarket
      ? errorResponse(409, "market-geofence-required", "a structured Pickup Location requires the Market geofence")
      : null;
  }
  if (distanceMeters(market.geofence.center, pickupLocation.location) > market.geofence.radiusMeters) {
    return errorResponse(400, "pickup-location-outside-market", "Pickup Location must be inside the Store's Market");
  }
  return null;
}

export async function checkProductStoreEligibility(
  env: Env,
  input: { market: string; shopItem: string; shopItemDictionaryId?: string; storeId?: string | undefined; sellerParticipantId?: string | undefined },
  now: number,
): Promise<{ store: Store } | Response | null> {
  if (!input.storeId && headerAuthAllowed(env)) return null;
  if (!input.storeId || !input.sellerParticipantId) {
    return errorResponse(403, "store-identity-required", "Product creation requires a canonical Store and Seller identity");
  }
  const registry = coreRegistry(env);
  const store = await registry.store(input.storeId);
  if (!store) {
    if (headerAuthAllowed(env)) return null;
    return errorResponse(403, "unknown-store", "Product creation requires a registered Store");
  }
  if (store.sellerParticipantId !== input.sellerParticipantId || store.market.toLowerCase() !== input.market.toLowerCase()) {
    return errorResponse(403, "forbidden", "Seller does not own this Store in the Intent's Market");
  }
  if (await sellerSuspended(registry, store.sellerParticipantId)) {
    return errorResponse(403, "seller-suspended", "Seller suspension blocks new Product creation");
  }
  if (!input.shopItemDictionaryId) return errorResponse(400, "shop-item-selection-required", "Product creation requires the Intent's global Shop Item dictionary entry");
  const item = store.shopItemRecords.find((record) => record.dictionaryId === input.shopItemDictionaryId);
  if (!item?.active) {
    return errorResponse(403, "shop-item-inactive", "an active Shop Item registered to this Store is required");
  }
  if (!(await itemHasCurrentClearance(registry, store.sellerParticipantId, item.normalizedName, now))) {
    return errorResponse(403, "reserved-goods-clearance-required", "current Reserved Goods Clearance is required for this Shop Item");
  }
  return { store };
}

async function ensureClearanceRecords(
  registry: CoreRegistry,
  sellerParticipantId: string,
  itemNames: string[],
  now: number,
): Promise<void> {
  if (!(await registry.participant(sellerParticipantId))) return;
  for (const normalizedName of new Set(itemNames.map(normalizeShopItemName))) {
    for (const mapping of await registry.listReservedGoodsMappings(normalizedName)) {
      if (await registry.reservedGoodsClearance(sellerParticipantId, mapping.reservedGoodsId)) continue;
      const clearance = ReservedGoodsClearanceSchema.parse({
        id: `clearance:${sellerParticipantId}:${mapping.reservedGoodsId}`,
        sellerParticipantId,
        reservedGoodsId: mapping.reservedGoodsId,
        status: "pending",
        evidenceRefs: [],
        submittedAt: now,
        updatedAt: now,
      });
      await registry.saveReservedGoodsClearance(clearance);
      await appendStoreGovernanceAudit(
        registry,
        sellerParticipantId,
        "reserved-goods-clearance",
        clearance.id,
        "requested-by-shop-item",
        now,
        [],
        { normalizedName },
      );
    }
  }
}

async function sellerStore(c: Context<{ Bindings: Env }>, allowSuspendedRead = false): Promise<Store | Response> {
  const denied = await requireTransactionRole(c, "seller");
  if (denied) return denied;
  const who = c.get("participant");
  if (who.source === "anonymous" || who.source === "unauthenticated") {
    return errorResponse(401, "unauthorized", "an identified Seller is required");
  }
  const market = decodeURIComponent(c.req.param("market") ?? "");
  const store = await coreRegistry(c.env).storeForSeller(market, who.id);
  if (!store) return errorResponse(404, "store-not-found", "no owned Store in this Market");
  if (!allowSuspendedRead && await sellerSuspended(coreRegistry(c.env), who.id)) {
    return errorResponse(403, "seller-suspended", "Seller suspension blocks new Store and Shop Item work");
  }
  return store;
}

function samePickup(left: Store["pickupLocation"], right: Store["pickupLocation"]): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

export async function recordStoreRegistration(
  c: Context<{ Bindings: Env }>,
  command: StoreRegistered,
): Promise<Response> {
  const registry = coreRegistry(c.env);
  const who = c.get("participant");
  if ((who.source === "session" || who.source === "header") && command.sellerParticipantId !== who.id) {
    return errorResponse(403, "forbidden", "Store owner must match the resolved Seller");
  }
  const sellerParticipantId = command.sellerParticipantId ?? "seller:legacy";
  const existing = await registry.store(command.storeId);
  if (existing) {
    const activeIds = existing.shopItemRecords.filter((item) => item.active).map((item) => item.dictionaryId);
    const sameItems = [...activeIds].sort().join("\u0000") === [...command.shopItemDictionaryIds].sort().join("\u0000");
    if (existing.sellerParticipantId !== sellerParticipantId || existing.market.toLowerCase() !== command.market.toLowerCase() ||
        existing.name !== command.name || existing.exchangePoint !== command.exchangePoint || !sameItems ||
        !samePickup(existing.pickupLocation, command.pickupLocation)) {
      return errorResponse(409, "store-registration-conflict", "storeId is already registered with a different Store");
    }
    return jsonResponse({ type: "store.recorded", store: existing });
  }
  if (await registry.storeForSeller(command.market, sellerParticipantId)) {
    return errorResponse(409, "seller-store-cardinality", "Seller already has exactly one Store in this Market");
  }
  if (who.source === "session") {
    const participant = await registry.participant(who.id);
    if (!participant || participant.role !== "seller" || sellerParticipantId !== who.id ||
        !participant.markets.some((market) => market.toLowerCase() === command.market.toLowerCase())) {
      return errorResponse(403, "store-membership-required", "Seller must join the Market before registering its Store");
    }
    if (!command.pickupLocation) return errorResponse(400, "pickup-location-required", "authenticated Store registration requires a structured Pickup Location");
  }
  if (await sellerSuspended(registry, sellerParticipantId)) {
    return errorResponse(403, "seller-suspended", "Seller suspension blocks Store registration");
  }
  if (command.pickupLocation) {
    const invalid = await validatePickupLocation(registry, command.market, command.pickupLocation, who.source === "session");
    if (invalid) return invalid;
  }
  const now = Date.now();
  const dictionaryEntries: ShopItemDictionaryEntry[] = [];
  try {
    for (const dictionaryId of command.shopItemDictionaryIds) {
      const entry = await resolveShopItemDictionaryEntry(registry, dictionaryId);
      if (!dictionaryEntries.some((candidate) => candidate.id === entry.id)) dictionaryEntries.push(entry);
    }
  } catch (error) {
    return dictionaryErrorResponse(error);
  }
  const store: Store = {
    id: command.storeId,
    market: command.market,
    name: command.name,
    sellerParticipantId,
    exchangePoint: command.exchangePoint,
    ...(command.pickupLocation ? { pickupLocation: command.pickupLocation } : {}),
    shopItems: dictionaryEntries.map((entry) => entry.name),
    shopItemRecords: dictionaryEntries.map((entry) => ({
      id: `shop-item:${command.storeId}:${entry.id}`,
      storeId: command.storeId,
      dictionaryId: entry.id,
      name: entry.name,
      normalizedName: entry.normalizedName,
      active: true,
      createdAt: now,
      updatedAt: now,
    })),
    joinedAt: now,
  };
  await registry.saveStore(store);
  await ensureClearanceRecords(registry, sellerParticipantId, dictionaryEntries.map((entry) => entry.name), now);
  const syncFailed = await syncStoreToMarket(c.env, registry, store.id, correlationHeaders(c));
  if (syncFailed) return syncFailed;
  return jsonResponse({ type: "store.recorded", store: await registry.store(store.id) });
}

export async function sellerStores(registry: CoreRegistry, sellerParticipantId: string): Promise<Store[]> {
  const participant = await registry.participant(sellerParticipantId);
  if (!participant) return [];
  const stores: Store[] = [];
  for (const market of participant.markets) {
    const store = await registry.storeForSeller(market, sellerParticipantId);
    if (store) stores.push(store);
  }
  return stores;
}

export function storeGovernanceRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.get("/:market/store/items", async (c) => {
    const store = await sellerStore(c, true);
    if (store instanceof Response) return store;
    return jsonResponse({ items: await coreRegistry(c.env).listShopItems(store.id, true) });
  });

  app.get("/:market/store/dictionary", async (c) => {
    const denied = await requireTransactionRole(c, "seller");
    if (denied) return denied;
    const query = normalizeShopItemName(c.req.query("search") ?? "");
    const items = (await coreRegistry(c.env).listShopItemDictionary()).filter((entry) =>
      entry.active && !entry.mergedIntoId && (!query || entry.normalizedName.includes(query)));
    return jsonResponse({ items });
  });

  app.post("/:market/store/dictionary", async (c) => {
    const denied = await requireTransactionRole(c, "seller");
    if (denied) return denied;
    const parsed = z.object({ name: Name }).strict().safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-body", "Shop Item name is required", { issues: parsed.error.issues });
    const registry = coreRegistry(c.env);
    const actorId = c.get("participant").id;
    const now = Date.now();
    try {
      const entry = await ensureShopItemDictionaryEntry(registry, parsed.data.name, actorId, now);
      await appendStoreGovernanceAudit(registry, actorId, "shop-item", entry.id, "dictionary-selected", now, [], { normalizedName: entry.normalizedName });
      return jsonResponse({ entry });
    } catch (error) {
      return dictionaryErrorResponse(error);
    }
  });

  app.post("/:market/store/items", async (c) => {
    const store = await sellerStore(c);
    if (store instanceof Response) return store;
    const parsed = z.object({ dictionaryId: z.string().trim().min(1) }).strict().safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-body", "Select a global Shop Item dictionary entry", { issues: parsed.error.issues });
    const registry = coreRegistry(c.env);
    const now = Date.now();
    try {
      const entry = await resolveShopItemDictionaryEntry(registry, parsed.data.dictionaryId);
      const existing = (await registry.listShopItems(store.id, true)).find((item) => item.dictionaryId === entry.id);
      if (existing?.active) return errorResponse(409, "shop-item-exists", "Shop Item dictionary entry already exists in this Store");
      const item: ShopItemRecord = {
        id: existing?.id ?? `shop-item:${store.id}:${crypto.randomUUID()}`,
        storeId: store.id,
        dictionaryId: entry.id,
        name: entry.name,
        normalizedName: entry.normalizedName,
        active: true,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      await registry.saveShopItem(item);
      await ensureClearanceRecords(registry, store.sellerParticipantId, [item.name], now);
      await appendStoreGovernanceAudit(registry, store.sellerParticipantId, "shop-item", item.id, existing ? "reactivated" : "created", now, [], { dictionaryId: entry.id });
      const syncFailed = await syncStoreToMarket(c.env, registry, store.id, correlationHeaders(c));
      if (syncFailed) return syncFailed;
      return jsonResponse({ item, dictionaryEntry: entry }, existing ? 200 : 201);
    } catch (error) {
      return dictionaryErrorResponse(error);
    }
  });

  app.delete("/:market/store/items/:itemId", async (c) => {
    const store = await sellerStore(c);
    if (store instanceof Response) return store;
    const registry = coreRegistry(c.env);
    const item = await registry.shopItem(decodeURIComponent(c.req.param("itemId")));
    if (!item || item.storeId !== store.id) return errorResponse(404, "unknown-shop-item", "Shop Item is unknown");
    const now = Date.now();
    const deactivated = { ...item, active: false, updatedAt: now };
    await registry.saveShopItem(deactivated);
    await appendStoreGovernanceAudit(registry, store.sellerParticipantId, "shop-item", item.id, "deactivated", now);
    const syncFailed = await syncStoreToMarket(c.env, registry, store.id, correlationHeaders(c));
    if (syncFailed) return syncFailed;
    return jsonResponse({ item: deactivated, deactivated: true });
  });

  app.get("/:market/store/revisions", async (c) => {
    const store = await sellerStore(c, true);
    if (store instanceof Response) return store;
    return jsonResponse({ items: await coreRegistry(c.env).listStoreRevisions(store.id) });
  });

  app.post("/:market/store/revisions", async (c) => {
    const store = await sellerStore(c);
    if (store instanceof Response) return store;
    const parsed = StoreRevisionInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-body", "Store Revision failed validation", { issues: parsed.error.issues });
    const registry = coreRegistry(c.env);
    const invalidLocation = await validatePickupLocation(registry, store.market, parsed.data.pickupLocation, true);
    if (invalidLocation) return invalidLocation;
    const now = Date.now();
    const pending = (await registry.listStoreRevisions(store.id)).find((revision) => revision.status === "pending");
    const revision: StoreRevision = StoreRevisionSchema.parse({
      id: pending?.id ?? `store-revision:${store.id}:${crypto.randomUUID()}`,
      storeId: store.id,
      name: parsed.data.name,
      pickupLocation: parsed.data.pickupLocation,
      status: "pending",
      submittedAt: now,
      eligibleAt: now + STORE_PROFILE_REVIEW_DELAY_MS,
      reviewedBy: null,
      reviewedAt: null,
      reviewNote: null,
    });
    await registry.saveStoreRevision(revision);
    await appendStoreGovernanceAudit(registry, store.sellerParticipantId, "store-revision", revision.id, pending ? "resubmitted" : "submitted", now);
    return jsonResponse({ revision, store: await registry.store(store.id) }, pending ? 200 : 201);
  });

  app.get("/:market/store/clearances", async (c) => {
    const store = await sellerStore(c, true);
    if (store instanceof Response) return store;
    const registry = coreRegistry(c.env);
    const clearances = await registry.listReservedGoodsClearances(store.sellerParticipantId);
    const current = [] as ReservedGoodsClearance[];
    for (const clearance of clearances) {
      const value = await currentClearance(registry, store.sellerParticipantId, clearance.reservedGoodsId, Date.now());
      if (value) current.push(value);
    }
    return jsonResponse({ items: current });
  });

  app.post("/:market/store/clearances/:reservedGoodsId/evidence", async (c) => {
    const store = await sellerStore(c);
    if (store instanceof Response) return store;
    const parsed = z.object({ evidenceRefs: EvidenceRefs.min(1) }).strict().safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-body", "clearance evidence references are required", { issues: parsed.error.issues });
    const registry = coreRegistry(c.env);
    const reservedGoodsId = decodeURIComponent(c.req.param("reservedGoodsId"));
    const goods = await registry.reservedGoods(reservedGoodsId);
    if (!goods?.active) return errorResponse(404, "unknown-reserved-goods", "Reserved Goods class is unknown or inactive");
    const existing = await registry.reservedGoodsClearance(store.sellerParticipantId, reservedGoodsId);
    const records = store.shopItemRecords;
    const mappedHere = existing || await (async () => {
      for (const item of records) {
        if ((await registry.listReservedGoodsMappings(item.normalizedName)).some((mapping) => mapping.reservedGoodsId === reservedGoodsId)) return true;
      }
      return false;
    })();
    if (!mappedHere) return errorResponse(409, "clearance-not-triggered", "onboard a mapped Shop Item before submitting clearance evidence");
    const now = Date.now();
    const clearance = ReservedGoodsClearanceSchema.parse({
      id: existing?.id ?? `clearance:${store.sellerParticipantId}:${reservedGoodsId}`,
      sellerParticipantId: store.sellerParticipantId,
      reservedGoodsId,
      status: "pending",
      evidenceRefs: [...new Set(parsed.data.evidenceRefs)],
      submittedAt: now,
      reviewedBy: null,
      reviewedAt: null,
      revalidationDueAt: null,
      updatedAt: now,
    });
    await registry.saveReservedGoodsClearance(clearance);
    await appendStoreGovernanceAudit(registry, store.sellerParticipantId, "reserved-goods-clearance", clearance.id, existing ? "revalidation-submitted" : "evidence-submitted", now, clearance.evidenceRefs);
    for (const marketStore of await sellerStores(registry, store.sellerParticipantId)) {
      const syncFailed = await syncStoreToMarket(c.env, registry, marketStore.id, correlationHeaders(c));
      if (syncFailed) return syncFailed;
    }
    return jsonResponse({ clearance });
  });

  return app;
}
