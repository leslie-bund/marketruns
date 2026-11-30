import { Hono } from "hono";
import type { Context } from "hono";
import { arrayOverlaps, desc, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { PickupLocationSchema, StoreRevisionSchema, normalizeShopItemName, type Store as CoreStore, type StoreRevision } from "@market-runs/proto";
import { archivedProducts, liveRuns, markets, runnerPoolMemberships, runnerPools, runsArchive, shopItems, stores } from "../../../../infra/drizzle/schema.js";
import type { Env } from "../config/env.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { MarketConfigSchema } from "../do/schemas.js";
import { internalPost } from "../do/transport.js";
import { correlationHeaders } from "../app/middleware/request-id.js";
import { participantObjectName } from "../do/participant-do.js";
import { requireOpsRole } from "./auth.js";
import { auditOps } from "./audit.js";
import { coreRegistry } from "../registry/index.js";
import {
  appendStoreGovernanceAudit,
  syncStoreToMarket,
  validatePickupLocation,
} from "../app/routes/store-governance.js";

const Name = z.string().trim().min(1).max(120);
const MarketName = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/);
const StoreInput = z.object({ marketId: MarketName, sellerId: Name, name: Name, exchangePoint: Name, pickupLocation: PickupLocationSchema.optional() }).strict();
const ShopItemInput = z.object({ name: Name, attributes: z.record(z.unknown()).default({}), active: z.boolean().default(true) }).strict();
const PoolFields = { marketId: MarketName, name: Name, active: z.boolean().default(true) };
const PoolInput = z.object({
  ...PoolFields,
  riderAssociationId: z.string().trim().min(1),
  approvalEvidenceRef: z.string().trim().min(1).max(2048),
  approvalNote: z.string().trim().min(1).max(2000),
}).strict();
const PoolPatchInput = z.object(PoolFields).partial().strict().refine((value) => Object.keys(value).length > 0);

async function body<S extends z.ZodTypeAny>(c: Context<{ Bindings: Env }>, schema: S): Promise<z.output<S> | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success ? parsed.data : errorResponse(400, "invalid-body", "request failed validation", { issues: parsed.error.issues });
}
function noDb(c: Context<{ Bindings: Env }>): Response {
  return errorResponse(503, "ops-database-unavailable", "configure HYPERDRIVE or local DATABASE_URL");
}

export function managementRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  for (const path of ["/markets", "/markets/*", "/stores", "/stores/*", "/runner-pools", "/runner-pools/*"]) {
    app.use(path, async (c, next) => {
      if (c.req.method === "GET") return next();
      return requireOpsRole("operator")(c, next);
    });
  }

  app.get("/markets", async (c) => {
    const db = c.get("opsDb");
    if (!db) return c.json({ markets: [] });
    const market = c.req.query("market")?.trim();
    const rows = market
      ? await db.select().from(markets).where(eq(markets.id, market))
      : await db.select().from(markets).orderBy(markets.name).limit(500);
    return jsonResponse({ markets: rows.map((row) => ({ ...row, id: row.id, config: MarketConfigSchema.safeParse(row.config).success ? row.config : null })) });
  });
  app.post("/markets", async (c) => {
    const input = await body(c, MarketConfigSchema.extend({ name: MarketName })); if (input instanceof Response) return input;
    const db = c.get("opsDb"); if (!db) return noDb(c);
    const { name, ...config } = input;
    const existing = await db.select({ id: markets.id }).from(markets).where(eq(markets.name, name));
    if (existing.length) return errorResponse(409, "market-exists", `market ${name} already exists`);
    const written = await writeMarketConfig(c, name, config); if (written instanceof Response) return written;
    await db.insert(markets).values({
      id: name, name, opensAt: "08:00", closesAt: "18:00", config: written,
      centerLatitude: written.geo?.center.latitude ?? null,
      centerLongitude: written.geo?.center.longitude ?? null,
      geofenceRadiusMeters: written.geo?.radiusMeters ?? 750,
    });
    await auditOps(c, { action: "market.create", entityType: "market", entityId: name, summary: `Created market ${name}` });
    return jsonResponse({ market: { id: name, name }, config: written, indexed: true }, 201);
  });
  app.patch("/markets/:market", async (c) => {
    const id = decodeURIComponent(c.req.param("market"));
    const input = await body(c, z.object({ name: MarketName.optional(), active: z.boolean().optional() }).refine((v) => Object.keys(v).length > 0)); if (input instanceof Response) return input;
    const db = c.get("opsDb"); if (!db) return noDb(c);
    const updated = await db.update(markets).set({ ...input, updatedAt: new Date() }).where(eq(markets.id, id)).returning();
    if (!updated[0]) return errorResponse(404, "unknown-market", `market ${id} is unknown`);
    await auditOps(c, { action: "market.update", entityType: "market", entityId: id, summary: `${input.active === false ? "Deactivated" : "Updated"} market ${id}`, metadata: input });
    return jsonResponse({ market: updated[0] });
  });
  app.delete("/markets/:market", async (c) => {
    const id = decodeURIComponent(c.req.param("market")); const db = c.get("opsDb"); if (!db) return noDb(c);
    const updated = await db.update(markets).set({ active: false, updatedAt: new Date() }).where(eq(markets.id, id)).returning({ id: markets.id });
    if (!updated[0]) return errorResponse(404, "unknown-market", `market ${id} is unknown`);
    await auditOps(c, { action: "market.deactivate", entityType: "market", entityId: id, summary: `Deactivated market ${id}; durable history retained` });
    return jsonResponse({ market: { id, active: false } });
  });
  app.post("/markets/:market/config", requireOpsRole("admin"), async (c) => {
    const id = decodeURIComponent(c.req.param("market")); const input = await body(c, MarketConfigSchema); if (input instanceof Response) return input;
    const db = c.get("opsDb"); if (!db) return noDb(c);
    const exists = await db.select({ id: markets.id }).from(markets).where(eq(markets.id, id));
    if (!exists.length) return errorResponse(404, "unknown-market", `market ${id} is unknown`);
    const written = await writeMarketConfig(c, id, input); if (written instanceof Response) return written;
    await db.update(markets).set({
      config: written,
      centerLatitude: written.geo?.center.latitude ?? null,
      centerLongitude: written.geo?.center.longitude ?? null,
      geofenceRadiusMeters: written.geo?.radiusMeters ?? 750,
      updatedAt: new Date(),
    }).where(eq(markets.id, id));
    await auditOps(c, { action: "market.config", entityType: "market", entityId: id, summary: `Changed operational configuration for ${id}` });
    return jsonResponse({ market: { id }, config: written });
  });
  app.get("/markets/:market/vocabulary", async (c) => {
    const id = decodeURIComponent(c.req.param("market")); const db = c.get("opsDb"); if (!db) return noDb(c);
    const registry = coreRegistry(c.env);
    const storeRows = await db.select({ id: stores.id }).from(stores).where(eq(stores.marketId, id));
    const rows: Array<{ name: string; storeId: string; store: string }> = [];
    for (const row of storeRows) {
      const store = await registry.store(row.id);
      for (const item of store?.shopItemRecords?.filter((entry) => entry.active) ?? []) {
        rows.push({ name: item.name, storeId: row.id, store: store!.name });
      }
    }
    return jsonResponse({ market: id, vocabulary: [...new Set(rows.map((row) => row.name))].sort(), stores: rows });
  });
  app.post("/markets/:market/vocabulary", async (c) => {
    const id = decodeURIComponent(c.req.param("market"));
    const input = await body(c, z.discriminatedUnion("action", [
      z.object({ action: z.literal("remove"), item: Name }).strict(),
      z.object({ action: z.literal("rename"), from: Name, to: Name }).strict(),
      z.object({ action: z.literal("merge"), from: Name, into: Name }).strict(),
    ])); if (input instanceof Response) return input;
    const db = c.get("opsDb"); if (!db) return noDb(c);
    const registry = coreRegistry(c.env);
    const source = normalizeShopItemName(input.action === "remove" ? input.item : input.from);
    const target = input.action === "remove" ? null : normalizeShopItemName(input.action === "merge" ? input.into : input.to);
    const storeRows = await db.select({ id: stores.id }).from(stores).where(eq(stores.marketId, id));
    const affectedStores: Array<{ id: string; name: string }> = [];
    const now = Date.now();
    for (const row of storeRows) {
      const store = await registry.store(row.id);
      if (!store) continue;
      const records = await registry.listShopItems(store.id, true);
      let changed = false;
      for (const item of records.filter((entry) => entry.normalizedName === source)) {
        if (input.action === "remove") {
          await registry.saveShopItem({ ...item, active: false, updatedAt: now });
          changed = true;
          continue;
        }
        const destinationName = input.action === "merge" ? input.into : input.to;
        const destination = records.find((entry) => entry.normalizedName === target && entry.id !== item.id);
        if (destination) {
          await registry.saveShopItem({ ...destination, name: destinationName, active: destination.active || item.active, updatedAt: now });
          await registry.saveShopItem({ ...item, active: false, updatedAt: now });
        } else {
          await registry.saveShopItem({ ...item, name: destinationName, normalizedName: target!, updatedAt: now });
        }
        changed = true;
        await appendStoreGovernanceAudit(registry, c.get("opsIdentity").id, "shop-item", item.id, input.action, now, [], { market: id, from: item.normalizedName, to: target });
      }
      if (!changed) continue;
      affectedStores.push({ id: store.id, name: store.name });
      await syncStore(c, store.id);
    }
    const syncedStores = [] as CoreStore[];
    for (const row of storeRows) {
      const store = await registry.store(row.id);
      if (store) syncedStores.push(store);
    }
    const vocabulary = [...new Set(syncedStores.flatMap((store) => store.shopItemRecords?.filter((item) => item.active).map((item) => item.name) ?? []))].sort();
    await auditOps(c, { action: `vocabulary.${input.action}`, entityType: "market", entityId: id, summary: `Applied ${input.action} to ${source} in ${id}` });
    return jsonResponse({ market: id, moderated: true, vocabulary, affectedStores });
  });

  app.get("/stores", async (c) => {
    const db = c.get("opsDb"); if (!db) return c.json({ items: [] });
    const market = c.req.query("market");
    const rows = market ? await db.select().from(stores).where(eq(stores.marketId, market)).limit(500) : await db.select().from(stores).orderBy(desc(stores.updatedAt)).limit(500);
    const registry = coreRegistry(c.env);
    const items = [];
    for (const row of rows) {
      const store = await registry.store(row.id);
      items.push({
        ...row,
        ...(store ? { name: store.name, exchangePoint: store.exchangePoint, pickupLocation: store.pickupLocation ?? null, pendingRevision: store.pendingRevision ?? null } : {}),
        shopItems: store?.shopItemRecords ?? [],
      });
    }
    return jsonResponse({ items });
  });
  app.post("/stores", async (c) => {
    const input = await body(c, StoreInput); if (input instanceof Response) return input;
    const db = c.get("opsDb"); if (!db) return noDb(c);
    const registry = coreRegistry(c.env);
    const seller = await registry.participant(input.sellerId);
    if (!seller || seller.role !== "seller" || !seller.markets.some((market) => market.toLowerCase() === input.marketId.toLowerCase())) {
      return errorResponse(409, "store-membership-required", "Seller must have joined the Market before Store creation");
    }
    if (await registry.storeForSeller(input.marketId, input.sellerId)) {
      return errorResponse(409, "seller-store-cardinality", "Seller already has a Store in this Market");
    }
    if (input.pickupLocation) {
      const invalid = await validatePickupLocation(registry, input.marketId, input.pickupLocation, true);
      if (invalid) return invalid;
    }
    const id = `store:${crypto.randomUUID()}`;
    const now = Date.now();
    const store: CoreStore = {
      id,
      market: input.marketId,
      name: input.name,
      sellerParticipantId: input.sellerId,
      exchangePoint: input.exchangePoint,
      ...(input.pickupLocation ? { pickupLocation: input.pickupLocation } : {}),
      shopItems: [],
      joinedAt: now,
    };
    await registry.saveStore(store);
    await syncStore(c, id);
    await auditOps(c, { action: "store.create", entityType: "store", entityId: id, summary: `Created store ${input.name} in ${input.marketId}` });
    return jsonResponse({ store: await registry.store(id) }, 201);
  });
  app.patch("/stores/:store", async (c) => {
    const id = decodeURIComponent(c.req.param("store")); const input = await body(c, StoreInput.partial()); if (input instanceof Response) return input;
    const db = c.get("opsDb"); if (!db) return noDb(c);
    const registry = coreRegistry(c.env);
    const existing = await registry.store(id);
    if (!existing) return errorResponse(404, "unknown-store", "store is unknown");
    if ((input.sellerId !== undefined && input.sellerId !== existing.sellerParticipantId) ||
        (input.marketId !== undefined && input.marketId !== existing.market)) {
      return errorResponse(409, "store-identity-immutable", "store owner and market are immutable");
    }
    const pickupLocation = input.pickupLocation ?? existing.pickupLocation;
    if (!pickupLocation) return errorResponse(400, "pickup-location-required", "Store profile revisions require a structured Pickup Location");
    const invalid = await validatePickupLocation(registry, existing.market, pickupLocation, true);
    if (invalid) return invalid;
    const now = Date.now();
    const pending = (await registry.listStoreRevisions(id)).find((revision) => revision.status === "pending");
    const revision: StoreRevision = StoreRevisionSchema.parse({
      id: pending?.id ?? `store-revision:${id}:${crypto.randomUUID()}`,
      storeId: id,
      name: input.name ?? existing.name,
      pickupLocation: { ...pickupLocation, address: input.exchangePoint ?? pickupLocation.address },
      status: "pending",
      submittedAt: now,
      eligibleAt: now + 120 * 60 * 60 * 1000,
      reviewedBy: null,
      reviewedAt: null,
      reviewNote: null,
    });
    await registry.saveStoreRevision(revision);
    await appendStoreGovernanceAudit(registry, c.get("opsIdentity").id, "store-revision", revision.id, pending ? "resubmitted" : "submitted", now);
    await auditOps(c, { action: "store.revision-submit", entityType: "store", entityId: id, summary: `Submitted a pending revision for ${existing.name}` });
    return jsonResponse({ store: await registry.store(id), revision });
  });
  app.delete("/stores/:store", async (c) => {
    const id = decodeURIComponent(c.req.param("store")); const db = c.get("opsDb"); if (!db) return noDb(c);
    const registry = coreRegistry(c.env);
    const existing = await registry.store(id);
    if (!existing) return errorResponse(404, "unknown-store", "store is unknown");
    const now = Date.now();
    for (const item of await registry.listShopItems(id, true)) {
      if (item.active) await registry.saveShopItem({ ...item, active: false, updatedAt: now });
    }
    await syncStore(c, id);
    await auditOps(c, { action: "store.deactivate", entityType: "store", entityId: id, summary: `Deactivated all Shop Items for ${id}; Store and history retained` });
    return jsonResponse({ deleted: true, deactivated: true, store: await registry.store(id) });
  });
  app.post("/stores/:store/items", async (c) => {
    const storeId = decodeURIComponent(c.req.param("store")); const input = await body(c, ShopItemInput); if (input instanceof Response) return input;
    const db = c.get("opsDb"); if (!db) return noDb(c);
    if (Object.keys(input.attributes).length > 0) return errorResponse(400, "shop-item-attributes-unsupported", "Shop Items carry normalized names; variants belong to Products");
    const registry = coreRegistry(c.env);
    if (!(await registry.store(storeId))) return errorResponse(404, "unknown-store", "store is unknown");
    const normalizedName = normalizeShopItemName(input.name);
    const records = await registry.listShopItems(storeId, true);
    if (records.some((item) => item.normalizedName === normalizedName)) return errorResponse(409, "shop-item-exists", "normalized Shop Item already exists in Store");
    const now = Date.now();
    const item = { id: `shop-item:${crypto.randomUUID()}`, storeId, name: input.name, normalizedName, active: input.active, createdAt: now, updatedAt: now };
    await registry.saveShopItem(item); await syncStore(c, storeId);
    await appendStoreGovernanceAudit(registry, c.get("opsIdentity").id, "shop-item", item.id, "created", now);
    await auditOps(c, { action: "shop-item.create", entityType: "shop-item", entityId: item.id, summary: `Added ${input.name} to ${storeId}` });
    return jsonResponse({ item }, 201);
  });
  app.patch("/stores/:store/items/:item", async (c) => {
    const storeId = decodeURIComponent(c.req.param("store")); const id = decodeURIComponent(c.req.param("item"));
    const input = await body(c, ShopItemInput.partial()); if (input instanceof Response) return input; const db = c.get("opsDb"); if (!db) return noDb(c);
    if (input.attributes && Object.keys(input.attributes).length > 0) return errorResponse(400, "shop-item-attributes-unsupported", "Shop Items carry normalized names; variants belong to Products");
    const registry = coreRegistry(c.env);
    const existing = await registry.shopItem(id);
    if (!existing || existing.storeId !== storeId) return errorResponse(404, "unknown-shop-item", "shop item is unknown");
    const normalizedName = input.name ? normalizeShopItemName(input.name) : existing.normalizedName;
    if ((await registry.listShopItems(storeId, true)).some((item) => item.id !== id && item.normalizedName === normalizedName)) {
      return errorResponse(409, "shop-item-exists", "normalized Shop Item already exists in Store; use merge");
    }
    const item = { ...existing, name: input.name ?? existing.name, normalizedName, active: input.active ?? existing.active, updatedAt: Date.now() };
    await registry.saveShopItem(item); await syncStore(c, storeId);
    await appendStoreGovernanceAudit(registry, c.get("opsIdentity").id, "shop-item", id, input.active === false ? "deactivated" : "updated", item.updatedAt);
    await auditOps(c, { action: "shop-item.update", entityType: "shop-item", entityId: id, summary: `Updated shop item ${item.name}`, metadata: input }); return jsonResponse({ item });
  });
  app.delete("/stores/:store/items/:item", async (c) => {
    const storeId = decodeURIComponent(c.req.param("store")); const id = decodeURIComponent(c.req.param("item")); const db = c.get("opsDb"); if (!db) return noDb(c);
    const registry = coreRegistry(c.env);
    const existing = await registry.shopItem(id);
    if (!existing || existing.storeId !== storeId) return errorResponse(404, "unknown-shop-item", "shop item is unknown");
    const item = { ...existing, active: false, updatedAt: Date.now() };
    await registry.saveShopItem(item);
    await syncStore(c, storeId);
    await appendStoreGovernanceAudit(registry, c.get("opsIdentity").id, "shop-item", id, "deactivated", item.updatedAt);
    await auditOps(c, { action: "shop-item.deactivate", entityType: "shop-item", entityId: id, summary: `Deactivated shop item ${id} from ${storeId}` }); return jsonResponse({ deleted: true, deactivated: true, item });
  });

  app.get("/runner-pools", async (c) => {
    const db = c.get("opsDb");
    const registry = coreRegistry(c.env);
    const pools = await registry.listInternalRunnerPools(c.req.query("market") || undefined);
    const members = db ? await db.select().from(runnerPoolMemberships).limit(5000) : [];
    return jsonResponse({ items: pools.map((pool) => ({ ...pool, members: members.filter((member) => member.poolId === pool.id) })) });
  });
  app.post("/runner-pools", async (c) => {
    const input = await body(c, PoolInput); if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    if (!(await registry.listMarkets()).some((market) => market.id.toLowerCase() === input.marketId.toLowerCase())) {
      return errorResponse(404, "unknown-market", "runner pool Market is unknown");
    }
    if ((await registry.riderAssociation(input.riderAssociationId))?.status !== "contracted") {
      return errorResponse(409, "rider-association-not-contracted", "runner pool approval requires a contracted Rider Association");
    }
    const id = `pool:${crypto.randomUUID()}`;
    const now = Date.now();
    const actor = c.get("opsIdentity").id;
    const pool = {
      id, marketId: input.marketId, riderAssociationId: input.riderAssociationId, name: input.name, active: input.active,
      approvedBy: actor, approvedAt: now, createdAt: now, updatedAt: now,
    };
    try { await registry.saveInternalRunnerPool(pool); }
    catch (error) { return errorResponse(409, "runner-pool-conflict", error instanceof Error ? error.message : String(error)); }
    await appendStoreGovernanceAudit(registry, actor, "internal-runner-pool", id, "created-approved", now, [input.approvalEvidenceRef], {
      marketId: input.marketId, riderAssociationId: input.riderAssociationId, approvedBy: actor, approvedAt: now,
      approvalNote: input.approvalNote,
    });
    await auditOps(c, { action: "runner-pool.create", entityType: "runner-pool", entityId: id, summary: `Created runner pool ${input.name}` });
    return jsonResponse({ pool }, 201);
  });
  app.patch("/runner-pools/:pool", async (c) => {
    const id = decodeURIComponent(c.req.param("pool")); const input = await body(c, PoolPatchInput); if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const existing = await registry.internalRunnerPool(id);
    if (!existing) return errorResponse(404, "unknown-runner-pool", "runner pool is unknown");
    const pool = {
      ...existing,
      marketId: input.marketId ?? existing.marketId,
      name: input.name ?? existing.name,
      active: input.active ?? existing.active,
      updatedAt: Date.now(),
    };
    try { await registry.saveInternalRunnerPool(pool); }
    catch (error) { return errorResponse(409, "runner-pool-conflict", error instanceof Error ? error.message : String(error)); }
    await auditOps(c, { action: "runner-pool.update", entityType: "runner-pool", entityId: id, summary: `Updated runner pool ${pool.name}`, metadata: input });
    return jsonResponse({ pool });
  });
  app.delete("/runner-pools/:pool", async (c) => {
    const id = decodeURIComponent(c.req.param("pool")); const db = c.get("opsDb"); if (!db) return noDb(c); const rows = await db.delete(runnerPools).where(eq(runnerPools.id, id)).returning({ id: runnerPools.id }); if (!rows[0]) return errorResponse(404, "unknown-runner-pool", "runner pool is unknown");
    await auditOps(c, { action: "runner-pool.delete", entityType: "runner-pool", entityId: id, summary: `Deleted runner pool ${id}` }); return jsonResponse({ deleted: true });
  });
  app.put("/runner-pools/:pool/members/:runner", async (c) => {
    const poolId = decodeURIComponent(c.req.param("pool")); const runnerId = decodeURIComponent(c.req.param("runner"));
    const registry = coreRegistry(c.env);
    const pool = await registry.internalRunnerPool(poolId);
    if (!pool) return errorResponse(404, "unknown-runner-pool", "runner pool is unknown");
    if (!pool.approvedBy || !pool.approvedAt || (await registry.riderAssociation(pool.riderAssociationId ?? ""))?.status !== "contracted") {
      return errorResponse(409, "runner-pool-not-approved", "pool membership requires an approved pool and contracted Rider Association");
    }
    const active = await registry.activeRunnerPool(pool.marketId, runnerId);
    if (active && active.id !== poolId) return errorResponse(409, "runner-active-pool-exists", "Runner already has an active Internal Runner Pool in this Market");
    const existing = await registry.runnerPoolMembership(poolId, runnerId);
    if (existing?.active) return jsonResponse({ poolId, runnerId, active: true });
    try {
      await registry.saveRunnerPoolMembership({
        poolId, marketId: pool.marketId, runnerId, active: true, joinedAt: existing?.joinedAt ?? Date.now(), endedAt: null,
      });
    } catch (error) {
      return errorResponse(409, "runner-active-pool-exists", error instanceof Error ? error.message : String(error));
    }
    await auditOps(c, { action: "runner-pool.member-add", entityType: "runner-pool", entityId: poolId, summary: `Added ${runnerId} to pool ${poolId}` });
    return jsonResponse({ poolId, runnerId, active: true });
  });
  app.delete("/runner-pools/:pool/members/:runner", async (c) => {
    const poolId = decodeURIComponent(c.req.param("pool")); const runnerId = decodeURIComponent(c.req.param("runner"));
    const registry = coreRegistry(c.env);
    const existing = await registry.runnerPoolMembership(poolId, runnerId);
    if (existing?.active) {
      await registry.saveRunnerPoolMembership({ ...existing, active: false, endedAt: Date.now() });
      await auditOps(c, { action: "runner-pool.member-remove", entityType: "runner-pool", entityId: poolId, summary: `Removed ${runnerId} from pool ${poolId}` });
    }
    return jsonResponse({ poolId, runnerId, active: false });
  });

  app.get("/participants/:participant", async (c) => {
    const id = decodeURIComponent(c.req.param("participant")); const db = c.get("opsDb");
    const stub = c.env.PARTICIPANT_DO.get(c.env.PARTICIPANT_DO.idFromName(participantObjectName(id)));
    const response = await stub.fetch(new Request(`http://do/participant/${encodeURIComponent(id)}`, { headers: correlationHeaders(c) }));
    const participant = response.ok ? await response.json() : null;
    if (!db) return jsonResponse({ participant, involvements: null });
    const ownedStores = await db.select().from(stores).where(eq(stores.sellerParticipantId, id)).limit(200);
    // Store ids are canonical; names retain visibility into legacy archive rows.
    const storeRefs = [...new Set(ownedStores.flatMap((store) => [store.id, store.name]))];
    const sellerProducts = or(
      eq(archivedProducts.sellerParticipantId, id),
      ...(storeRefs.length > 0 ? [inArray(archivedProducts.storeId, storeRefs)] : []),
    );
    const [pools, live, historical, products] = await Promise.all([
      db.select({ pool: runnerPools, membership: runnerPoolMemberships }).from(runnerPoolMemberships).innerJoin(runnerPools, eq(runnerPoolMemberships.poolId, runnerPools.id)).where(eq(runnerPoolMemberships.runnerId, id)).limit(200),
      db.select().from(liveRuns).where(or(
        eq(liveRuns.buyerId, id),
        eq(liveRuns.runnerId, id),
        ...(storeRefs.length > 0 ? [arrayOverlaps(liveRuns.storeIds, storeRefs)] : []),
      )).limit(200),
      db.select({ id: runsArchive.id, marketId: runsArchive.marketId, status: runsArchive.status, closedAt: runsArchive.closedAt }).from(runsArchive).where(or(
        eq(runsArchive.buyerId, id),
        eq(runsArchive.runnerId, id),
        inArray(runsArchive.cartId, db.select({ cartId: archivedProducts.cartId }).from(archivedProducts).where(sellerProducts)),
      )).orderBy(desc(runsArchive.closedAt)).limit(200),
      db.select({ id: archivedProducts.id, intentId: archivedProducts.intentId, cartId: archivedProducts.cartId }).from(archivedProducts).where(or(eq(archivedProducts.buyerId, id), sellerProducts)).orderBy(desc(archivedProducts.retiredAt)).limit(200),
    ]);
    return jsonResponse({ participant, involvements: { stores: ownedStores, pools, markets: (participant as { participant?: { markets?: string[] } } | null)?.participant?.markets ?? [], runs: { live, historical }, rooms: products } });
  });
  return app;
}

async function writeMarketConfig(c: Context<{ Bindings: Env }>, market: string, config: z.infer<typeof MarketConfigSchema>) {
  const stub = c.env.MARKET_DO.get(c.env.MARKET_DO.idFromName(market));
  const response = await stub.fetch(internalPost("/config", config, correlationHeaders(c, { "x-market-id": market })));
  if (!response.ok) return errorResponse(502, "market-config-rejected", `MarketDO refused config (${response.status})`);
  const parsed = MarketConfigSchema.safeParse(await response.json()); return parsed.success ? parsed.data : errorResponse(502, "bad-internal-response", "MarketDO config shape was invalid");
}
async function syncStore(c: Context<{ Bindings: Env }>, storeId: string): Promise<void> {
  const failed = await syncStoreToMarket(c.env, coreRegistry(c.env), storeId, correlationHeaders(c));
  if (failed) throw new Error(await failed.text());
}
