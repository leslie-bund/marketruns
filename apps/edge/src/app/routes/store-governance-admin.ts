import { Hono } from "hono";
import type { Context } from "hono";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  ParticipantRecordedSchema,
  ProductOfferedSchema,
  ReservedGoodsClearanceSchema,
  ReservedGoodsMappingSchema,
  ReservedGoodsSchema,
  StoreRevisionSchema,
  normalizeShopItemName,
  type ReservedGoodsClearance,
  type Store,
} from "@market-runs/proto";
import { reservedGoodsMappings, shopItems, stores } from "../../../../../infra/drizzle/schema.js";
import type { Env } from "../../config/env.js";
import { errorResponse, jsonResponse } from "../../do/runtime/index.js";
import { internalPost } from "../../do/transport.js";
import { participantObjectName } from "../../do/participant-do.js";
import { correlationHeaders } from "../middleware/request-id.js";
import { coreRegistry } from "../../registry/index.js";
import type { CoreRegistry } from "../../registry/index.js";
import { auditOps } from "../../ops-console/audit.js";
import { requireOpsRole } from "../../ops-console/auth.js";
import {
  ensureShopItemDictionaryEntry,
  mergeShopItemDictionaryEntries,
  renameShopItemDictionaryEntry,
  resolveShopItemDictionaryEntry,
  ShopItemDictionaryError,
} from "../shop-item-dictionary.js";
import {
  appendStoreGovernanceAudit,
  clearanceEligibleShopItems,
  currentClearance,
  sellerStores,
  syncStoreToMarket,
  validatePickupLocation,
} from "./store-governance.js";

const Name = z.string().trim().min(1).max(200);
const Reason = z.string().trim().min(1).max(2000);
const EvidenceRefs = z.array(z.string().trim().min(1).max(2048)).max(100);
const DAY_MS = 24 * 60 * 60 * 1000;

async function body<S extends z.ZodTypeAny>(c: Context<{ Bindings: Env }>, schema: S): Promise<z.output<S> | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success ? parsed.data : errorResponse(400, "invalid-body", "request failed validation", { issues: parsed.error.issues });
}

function dictionaryFailure(error: unknown): Response {
  if (error instanceof ShopItemDictionaryError) return errorResponse(error.status, error.code, error.message);
  throw error;
}

async function allStoreIds(c: Context<{ Bindings: Env }>): Promise<string[]> {
  const db = c.get("opsDb");
  if (db) return (await db.select({ id: stores.id }).from(stores).limit(5000)).map((store) => store.id);
  const ids = new Set<string>();
  for (const market of await coreRegistry(c.env).listMarkets()) {
    const response = await c.env.MARKET_DO.get(c.env.MARKET_DO.idFromName(market.id)).fetch(new Request("http://do/stores"));
    if (!response.ok) continue;
    const parsed = z.object({ stores: z.array(z.object({ id: z.string().min(1) })) }).safeParse(await response.json());
    for (const store of parsed.success ? parsed.data.stores : []) ids.add(store.id);
  }
  return [...ids];
}

async function synchronizeStores(c: Context<{ Bindings: Env }>, storeIds?: string[]): Promise<Response | null> {
  const registry = coreRegistry(c.env);
  for (const storeId of storeIds ?? await allStoreIds(c)) {
    const failed = await syncStoreToMarket(c.env, registry, storeId, correlationHeaders(c));
    if (failed) return failed;
  }
  return null;
}

async function audit(
  c: Context<{ Bindings: Env }>,
  entityType: Parameters<CoreRegistry["appendGovernanceAudit"]>[0]["entityType"],
  entityId: string,
  action: string,
  evidenceRefs: string[] = [],
  metadata: Record<string, unknown> = {},
): Promise<void> {
  const actor = c.get("opsIdentity");
  await appendStoreGovernanceAudit(coreRegistry(c.env), actor.id, entityType, entityId, action, Date.now(), evidenceRefs, metadata);
  await auditOps(c, { action: `${entityType}.${action}`, entityType, entityId, summary: `${action} ${entityType} ${entityId}`, metadata });
}

async function clearanceById(registry: CoreRegistry, id: string): Promise<ReservedGoodsClearance | null> {
  return (await registry.listReservedGoodsClearances()).find((clearance) => clearance.id === id) ?? null;
}

async function saveClearanceAlerts(registry: CoreRegistry, clearance: ReservedGoodsClearance, now: number): Promise<void> {
  if (clearance.status !== "approved" || clearance.revalidationDueAt == null) return;
  const remaining = clearance.revalidationDueAt - now;
  const thresholds = [
    ...(remaining <= 30 * DAY_MS ? ["30-days" as const] : []),
    ...(remaining <= 7 * DAY_MS ? ["7-days" as const] : []),
    ...(remaining <= DAY_MS ? ["1-day" as const] : []),
    ...(remaining <= 0 ? ["overdue" as const] : []),
  ];
  for (const threshold of thresholds) {
    for (const recipientId of [clearance.sellerParticipantId, "ops"]) {
      await registry.saveRevalidationAlert({
        id: `revalidation:${clearance.id}:${threshold}:${recipientId}`,
        subjectType: "reserved-goods-clearance",
        subjectId: clearance.id,
        threshold,
        recipientId,
        occurredAt: now,
      });
    }
  }
}

async function retireUnacceptedSellerProducts(c: Context<{ Bindings: Env }>, ownedStores: Store[]): Promise<{ retired: string[]; preservedAccepted: string[] }> {
  const retired = new Set<string>();
  const preservedAccepted = new Set<string>();
  const storeIds = new Set(ownedStores.map((store) => store.id));
  for (const market of new Set(ownedStores.map((store) => store.market))) {
    const marketStub = c.env.MARKET_DO.get(c.env.MARKET_DO.idFromName(market));
    const intentsResponse = await marketStub.fetch(new Request("http://do/intents", { headers: correlationHeaders(c) }));
    if (!intentsResponse.ok) throw new Error(`Seller suspension could not enumerate Market intents (${intentsResponse.status})`);
    const intents = z.object({ intents: z.array(z.object({ id: z.string().min(1) })) }).parse(await intentsResponse.json()).intents;
    for (const intent of intents) {
      const productsResponse = await marketStub.fetch(new Request(`http://do/intent/${encodeURIComponent(intent.id)}/products`, { headers: correlationHeaders(c) }));
      if (!productsResponse.ok) throw new Error(`Seller suspension could not enumerate Intent Products (${productsResponse.status})`);
      const productIds = z.object({ productIds: z.array(z.string().min(1)) }).parse(await productsResponse.json()).productIds;
      for (const productId of productIds) {
        if (retired.has(productId) || preservedAccepted.has(productId)) continue;
        const productStub = c.env.PRODUCT_DO.get(c.env.PRODUCT_DO.idFromName(productId));
        const offered = await productStub.fetch(new Request("http://do/", { headers: correlationHeaders(c) }));
        if (offered.status === 404) continue;
        if (!offered.ok) throw new Error(`Seller suspension could not read Product ${productId} (${offered.status})`);
        const parsed = ProductOfferedSchema.safeParse(await offered.json());
        if (!parsed.success) throw new Error(`Seller suspension received an invalid Product projection for ${productId}`);
        const product = parsed.data.product;
        if (product.sellerParticipantId !== (c.req.param("participant") ?? "") && !storeIds.has(product.storeId ?? "")) continue;
        if (product.status === "accepted") {
          preservedAccepted.add(productId);
          continue;
        }
        const response = await productStub.fetch(internalPost("/retire-unaccepted", {}, correlationHeaders(c)));
        if (!response.ok) throw new Error(`Seller suspension could not retire Product ${productId} (${response.status})`);
        retired.add(productId);
      }
    }
  }
  return { retired: [...retired], preservedAccepted: [...preservedAccepted] };
}

export async function changeSellerSuspension(
  c: Context<{ Bindings: Env }>,
  participantId: string,
  suspended: boolean,
  reason?: string,
): Promise<Response> {
  const registry = coreRegistry(c.env);
  const participant = await registry.participant(participantId);
  const capabilities = [...(participant?.capabilities ?? await registry.participantCapabilities(participantId))];
  const existing = capabilities.find((capability) => capability.capability === "seller");
  if (!participant || (!existing && participant.role !== "seller")) return errorResponse(404, "unknown-seller", "Seller Participant is unknown");
  const now = Date.now();
  const changed = (existing?.suspendedAt != null) !== suspended;
  const capability = {
    ...(existing ?? {
      participantId,
      capability: "seller" as const,
      admission: "admitted" as const,
      createdAt: participant.createdAt,
    }),
    updatedAt: changed ? now : existing?.updatedAt ?? now,
    ...(suspended ? {
      suspendedAt: existing?.suspendedAt ?? now,
      suspendedBy: existing?.suspendedBy ?? c.get("opsIdentity").id,
      suspensionReason: existing?.suspensionReason ?? reason ?? "Seller suspension",
    } : { suspendedAt: null, suspendedBy: null, suspensionReason: null }),
  };
  const index = capabilities.findIndex((entry) => entry.capability === "seller");
  if (index >= 0) capabilities[index] = capability;
  else capabilities.push(capability);
  const recorded = await c.env.PARTICIPANT_DO.get(c.env.PARTICIPANT_DO.idFromName(participantObjectName(participantId)))
    .fetch(internalPost("/capabilities", {
      participantId, role: participant.role, capabilities, allowSuspendedActiveRole: true as const,
    }, correlationHeaders(c)));
  if (!recorded.ok) return recorded;
  const projection = ParticipantRecordedSchema.safeParse(await recorded.json());
  if (!projection.success) return errorResponse(502, "bad-participant-response", "ParticipantDO returned an invalid Seller suspension projection");
  await registry.saveParticipant(projection.data.participant);

  const ownedStores = await sellerStores(registry, participantId);
  const failed = await synchronizeStores(c, ownedStores.map((store) => store.id));
  if (failed) return failed;
  const products = suspended ? await retireUnacceptedSellerProducts(c, ownedStores) : { retired: [], preservedAccepted: [] };
  if (changed) {
    await registry.appendParticipantCapabilityHistory({
      id: `capability-history:${crypto.randomUUID()}`,
      participantId,
      capability: "seller",
      action: suspended ? "suspended" : "restored",
      actorId: c.get("opsIdentity").id,
      ...(reason ? { reason } : {}),
      occurredAt: now,
    });
    await audit(c, "participant-capability", `${participantId}:seller`, suspended ? "suspended" : "restored", [], {
      reason: reason ?? null,
      stores: ownedStores.map((store) => store.id),
      ...products,
    });
  }
  return jsonResponse({ capability, stores: ownedStores.map((store) => store.id), ...products });
}

async function suspendSeller(c: Context<{ Bindings: Env }>, suspended: boolean): Promise<Response> {
  const participantId = decodeURIComponent(c.req.param("participant") ?? "");
  const input = suspended ? await body(c, z.object({ reason: Reason }).strict()) : { reason: undefined };
  if (input instanceof Response) return input;
  return changeSellerSuspension(c, participantId, suspended, input.reason);
}

export function storeGovernanceAdminRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("/admin/*", async (c, next) => {
    if (c.req.method === "GET") return next();
    return requireOpsRole("operator")(c, next);
  });

  app.get("/admin/store-revisions", async (c) => {
    const storeId = c.req.query("storeId");
    return jsonResponse({ items: await coreRegistry(c.env).listStoreRevisions(storeId || undefined) });
  });

  app.post("/admin/store-revisions/:revisionId/approve", async (c) => {
    const registry = coreRegistry(c.env);
    const revision = await registry.storeRevision(decodeURIComponent(c.req.param("revisionId")));
    if (!revision) return errorResponse(404, "unknown-store-revision", "Store Revision is unknown");
    if (revision.status === "rejected") return errorResponse(409, "store-revision-closed", "a rejected Store Revision cannot be approved");
    const now = Date.now();
    if (revision.status === "pending" && now < revision.eligibleAt) {
      return errorResponse(409, "store-review-cooling-off", "Store approval is not permitted before exactly 120 elapsed hours", { eligibleAt: revision.eligibleAt });
    }
    const store = await registry.store(revision.storeId);
    if (!store) return errorResponse(404, "unknown-store", "Store is unknown");
    const input = await body(c, z.object({ note: Reason.optional() }).strict());
    if (input instanceof Response) return input;
    const approved = revision.status === "approved" ? revision : StoreRevisionSchema.parse({
      ...revision,
      status: "approved",
      reviewedBy: c.get("opsIdentity").id,
      reviewedAt: now,
      reviewNote: input.note ?? null,
    });
    if (revision.status === "pending") await registry.saveStoreRevision(approved);
    await registry.saveStore({
      ...store,
      name: revision.name,
      exchangePoint: revision.pickupLocation.address,
      pickupLocation: revision.pickupLocation,
      shopItems: await clearanceEligibleShopItems(registry, store, now),
    });
    const failed = await syncStoreToMarket(c.env, registry, store.id, correlationHeaders(c));
    if (failed) return failed;
    const priorAudits = await registry.listGovernanceAudit("store-revision", revision.id);
    if (!priorAudits.some((entry) => entry.action === "approved")) {
      await audit(c, "store-revision", revision.id, "approved", [], { storeId: store.id });
    }
    return jsonResponse({ revision: approved, store: await registry.store(store.id) });
  });

  app.post("/admin/store-revisions/:revisionId/reject", async (c) => {
    const registry = coreRegistry(c.env);
    const revision = await registry.storeRevision(decodeURIComponent(c.req.param("revisionId")));
    if (!revision) return errorResponse(404, "unknown-store-revision", "Store Revision is unknown");
    if (revision.status !== "pending") return errorResponse(409, "store-revision-closed", "only a pending Store Revision can be rejected");
    const input = await body(c, z.object({ note: Reason }).strict());
    if (input instanceof Response) return input;
    const rejected = StoreRevisionSchema.parse({
      ...revision,
      status: "rejected",
      reviewedBy: c.get("opsIdentity").id,
      reviewedAt: Date.now(),
      reviewNote: input.note,
    });
    await registry.saveStoreRevision(rejected);
    await audit(c, "store-revision", revision.id, "rejected", [], { storeId: revision.storeId, note: input.note });
    return jsonResponse({ revision: rejected });
  });

  app.get("/admin/shop-item-dictionary", async (c) => {
    const parsed = z.object({
      search: z.string().trim().max(200).optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      offset: z.coerce.number().int().nonnegative().optional(),
    }).strict().safeParse(c.req.query());
    if (!parsed.success) return errorResponse(400, "invalid-query", "Dictionary search and pagination parameters are invalid");
    const items = await coreRegistry(c.env).listShopItemDictionary();
    const search = parsed.data.search?.toLowerCase();
    const filtered = search ? items.filter((entry) => [entry.id, entry.name, entry.normalizedName].some((value) => value.toLowerCase().includes(search))) : items;
    if (parsed.data.search !== undefined || parsed.data.limit !== undefined || parsed.data.offset !== undefined) {
      const offset = parsed.data.offset ?? 0;
      return jsonResponse({ items: filtered.slice(offset, offset + (parsed.data.limit ?? 50)), total: filtered.length });
    }
    return jsonResponse({ items, total: items.length, alerts: items.filter((entry) => entry.reviewedAt == null) });
  });

  app.post("/admin/shop-item-dictionary", async (c) => {
    const input = await body(c, z.object({ name: Name }).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const actorId = c.get("opsIdentity").id;
    const now = Date.now();
    try {
      const entry = await ensureShopItemDictionaryEntry(registry, input.name, actorId, now);
      const reviewed = { ...entry, reviewedBy: actorId, reviewedAt: now, updatedAt: now };
      await registry.saveShopItemDictionaryEntry(reviewed);
      await audit(c, "shop-item", reviewed.id, "dictionary-created", [], { normalizedName: reviewed.normalizedName });
      return jsonResponse({ entry: reviewed }, 201);
    } catch (error) {
      return dictionaryFailure(error);
    }
  });

  app.patch("/admin/shop-item-dictionary/:entryId", async (c) => {
    const input = await body(c, z.object({
      name: Name.optional(),
      active: z.boolean().optional(),
      reviewed: z.boolean().optional(),
    }).strict().refine((value) => Object.keys(value).length > 0));
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const id = decodeURIComponent(c.req.param("entryId"));
    const actorId = c.get("opsIdentity").id;
    const now = Date.now();
    try {
      let entry = input.name
        ? await renameShopItemDictionaryEntry(registry, id, input.name, actorId, now)
        : await registry.shopItemDictionaryEntry(id);
      if (!entry) return errorResponse(404, "shop-item-dictionary-not-found", "Shop Item dictionary entry not found");
      if (input.active !== undefined || input.reviewed !== undefined) {
        entry = {
          ...entry,
          ...(input.active !== undefined ? { active: input.active } : {}),
          ...(input.reviewed !== undefined ? { reviewedBy: input.reviewed ? actorId : null, reviewedAt: input.reviewed ? now : null } : {}),
          updatedAt: now,
        };
        await registry.saveShopItemDictionaryEntry(entry);
      }
      const failed = await synchronizeStores(c);
      if (failed) return failed;
      await audit(c, "shop-item", entry.id, "dictionary-updated", [], { before: { id }, after: entry });
      return jsonResponse({ entry });
    } catch (error) {
      return dictionaryFailure(error);
    }
  });

  app.post("/admin/shop-item-dictionary/:entryId/merge", async (c) => {
    const input = await body(c, z.object({ targetId: z.string().min(1) }).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const sourceId = decodeURIComponent(c.req.param("entryId"));
    const actorId = c.get("opsIdentity").id;
    try {
      const result = await mergeShopItemDictionaryEntries(registry, sourceId, input.targetId, actorId, Date.now());
      for (const market of await registry.listMarkets()) {
        const response = await c.env.MARKET_DO.get(c.env.MARKET_DO.idFromName(market.id)).fetch(internalPost("/ops/dictionary-merge", {
          sourceId: result.source.id,
          targetId: result.target.id,
        }, correlationHeaders(c)));
        if (!response.ok) return errorResponse(502, "shop-item-dictionary-sync-failed", `MarketDO refused the dictionary merge (${response.status})`);
      }
      const failed = await synchronizeStores(c);
      if (failed) return failed;
      await audit(c, "shop-item", sourceId, "dictionary-merged", [], result);
      return jsonResponse(result);
    } catch (error) {
      return dictionaryFailure(error);
    }
  });

  app.get("/admin/reserved-goods", async (c) => {
    return jsonResponse({ items: await coreRegistry(c.env).listReservedGoods() });
  });

  app.post("/admin/reserved-goods", async (c) => {
    const input = await body(c, z.object({
      name: Name,
      description: z.string().trim().min(1).max(2000),
      evidenceRequirements: z.array(z.string().trim().min(1).max(500)).max(100).default([]),
    }).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    if ((await registry.listReservedGoods()).some((goods) => goods.name.toLowerCase() === input.name.toLowerCase())) {
      return errorResponse(409, "reserved-goods-exists", "Reserved Goods class name already exists");
    }
    const now = Date.now();
    const goods = ReservedGoodsSchema.parse({ id: `reserved-goods:${crypto.randomUUID()}`, ...input, active: true, createdAt: now, updatedAt: now });
    await registry.saveReservedGoods(goods);
    await audit(c, "reserved-goods", goods.id, "created");
    return jsonResponse({ goods }, 201);
  });

  app.patch("/admin/reserved-goods/:goodsId", async (c) => {
    const input = await body(c, z.object({
      name: Name.optional(),
      description: z.string().trim().min(1).max(2000).optional(),
      evidenceRequirements: z.array(z.string().trim().min(1).max(500)).max(100).optional(),
      active: z.boolean().optional(),
    }).strict().refine((value) => Object.keys(value).length > 0));
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const goods = await registry.reservedGoods(decodeURIComponent(c.req.param("goodsId")));
    if (!goods) return errorResponse(404, "unknown-reserved-goods", "Reserved Goods class is unknown");
    const updated = ReservedGoodsSchema.parse({ ...goods, ...input, updatedAt: Date.now() });
    await registry.saveReservedGoods(updated);
    const failed = await synchronizeStores(c);
    if (failed) return failed;
    await audit(c, "reserved-goods", goods.id, input.active === false ? "deactivated" : "updated");
    return jsonResponse({ goods: updated });
  });

  app.delete("/admin/reserved-goods/:goodsId", async (c) => {
    const registry = coreRegistry(c.env);
    const goods = await registry.reservedGoods(decodeURIComponent(c.req.param("goodsId")));
    if (!goods) return errorResponse(404, "unknown-reserved-goods", "Reserved Goods class is unknown");
    const updated = { ...goods, active: false, updatedAt: Date.now() };
    await registry.saveReservedGoods(updated);
    const failed = await synchronizeStores(c);
    if (failed) return failed;
    await audit(c, "reserved-goods", goods.id, "deactivated");
    return jsonResponse({ goods: updated, deactivated: true });
  });

  app.get("/admin/reserved-goods-mappings", async (c) => {
    const normalizedName = c.req.query("name");
    return jsonResponse({ items: await coreRegistry(c.env).listReservedGoodsMappings(normalizedName ? normalizeShopItemName(normalizedName) : undefined) });
  });

  app.post("/admin/reserved-goods-mappings", async (c) => {
    const input = await body(c, z.object({ reservedGoodsId: z.string().min(1), dictionaryId: z.string().min(1) }).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    if (!(await registry.reservedGoods(input.reservedGoodsId))?.active) return errorResponse(404, "unknown-reserved-goods", "active Reserved Goods class is required");
    try {
      const entry = await resolveShopItemDictionaryEntry(registry, input.dictionaryId);
      const existing = (await registry.listReservedGoodsMappings(entry.normalizedName)).find((mapping) => mapping.reservedGoodsId === input.reservedGoodsId);
      if (existing) return jsonResponse({ mapping: existing });
      const mapping = ReservedGoodsMappingSchema.parse({
        id: `reserved-goods-mapping:${crypto.randomUUID()}`,
        reservedGoodsId: input.reservedGoodsId,
        normalizedName: entry.normalizedName,
        createdBy: c.get("opsIdentity").id,
        createdAt: Date.now(),
      });
      await registry.saveReservedGoodsMapping(mapping);
      const failed = await synchronizeStores(c);
      if (failed) return failed;
      await audit(c, "reserved-goods-mapping", mapping.id, "created", [], { dictionaryId: entry.id, normalizedName: entry.normalizedName, reservedGoodsId: mapping.reservedGoodsId });
      return jsonResponse({ mapping }, 201);
    } catch (error) {
      return dictionaryFailure(error);
    }
  });

  app.patch("/admin/reserved-goods-mappings/:mappingId", async (c) => {
    const input = await body(c, z.object({ reservedGoodsId: z.string().min(1).optional(), dictionaryId: z.string().min(1).optional() }).strict().refine((value) => Object.keys(value).length > 0));
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const mapping = (await registry.listReservedGoodsMappings()).find((entry) => entry.id === decodeURIComponent(c.req.param("mappingId")));
    if (!mapping) return errorResponse(404, "unknown-reserved-goods-mapping", "Reserved Goods mapping is unknown");
    const reservedGoodsId = input.reservedGoodsId ?? mapping.reservedGoodsId;
    if (!(await registry.reservedGoods(reservedGoodsId))?.active) return errorResponse(404, "unknown-reserved-goods", "active Reserved Goods class is required");
    try {
      const entry = input.dictionaryId ? await resolveShopItemDictionaryEntry(registry, input.dictionaryId) : null;
      const normalizedName = entry?.normalizedName ?? mapping.normalizedName;
      const duplicate = (await registry.listReservedGoodsMappings(normalizedName)).find((candidate) => candidate.id !== mapping.id && candidate.reservedGoodsId === reservedGoodsId);
      if (duplicate) return errorResponse(409, "reserved-goods-mapping-exists", "class and global Shop Item mapping already exists");
      const updated = { ...mapping, reservedGoodsId, normalizedName };
      await registry.saveReservedGoodsMapping(updated);
      const failed = await synchronizeStores(c);
      if (failed) return failed;
      await audit(c, "reserved-goods-mapping", mapping.id, "updated", [], { before: mapping, after: updated });
      return jsonResponse({ mapping: updated });
    } catch (error) {
      return dictionaryFailure(error);
    }
  });

  app.delete("/admin/reserved-goods-mappings/:mappingId", async (c) => {
    const db = c.get("opsDb");
    if (!db) return errorResponse(503, "registry-capability-unavailable", "mapping deletion requires the Postgres registry adapter");
    const registry = coreRegistry(c.env);
    const mapping = (await registry.listReservedGoodsMappings()).find((entry) => entry.id === decodeURIComponent(c.req.param("mappingId")));
    if (!mapping) return errorResponse(404, "unknown-reserved-goods-mapping", "Reserved Goods mapping is unknown");
    await db.delete(reservedGoodsMappings).where(and(eq(reservedGoodsMappings.id, mapping.id), eq(reservedGoodsMappings.reservedGoodsId, mapping.reservedGoodsId)));
    const failed = await synchronizeStores(c);
    if (failed) return failed;
    await audit(c, "reserved-goods-mapping", mapping.id, "deleted", [], { mapping });
    return jsonResponse({ deleted: true, mapping });
  });

  app.get("/admin/reserved-goods-clearances", async (c) => {
    const registry = coreRegistry(c.env);
    const sellerParticipantId = c.req.query("sellerParticipantId");
    const clearances = await registry.listReservedGoodsClearances(sellerParticipantId || undefined);
    const now = Date.now();
    const items = [];
    for (const entry of clearances) {
      const clearance = await currentClearance(registry, entry.sellerParticipantId, entry.reservedGoodsId, now);
      if (clearance) {
        await saveClearanceAlerts(registry, clearance, now);
        items.push(clearance);
      }
    }
    return jsonResponse({ items });
  });

  app.post("/admin/reserved-goods-clearances/:clearanceId/review", async (c) => {
    const input = await body(c, z.object({
      status: z.enum(["approved", "rejected"]),
      revalidationDueAt: z.number().int().nonnegative().optional(),
      note: Reason.optional(),
    }).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const existing = await clearanceById(registry, decodeURIComponent(c.req.param("clearanceId")));
    if (!existing) return errorResponse(404, "unknown-clearance", "Reserved Goods Clearance is unknown");
    if (existing.status === "revoked") return errorResponse(409, "clearance-revoked", "submit new evidence after revocation instead of editing the review");
    const goods = await registry.reservedGoods(existing.reservedGoodsId);
    if (!goods?.active) return errorResponse(409, "reserved-goods-inactive", "active Reserved Goods class is required");
    const now = Date.now();
    if (input.status === "approved") {
      if (input.revalidationDueAt == null || input.revalidationDueAt <= now) {
        return errorResponse(400, "invalid-revalidation-deadline", "approval requires a future revalidation deadline");
      }
      if (existing.evidenceRefs.length < goods.evidenceRequirements.length) {
        return errorResponse(409, "clearance-evidence-required", "every required evidence item must be supplied before approval");
      }
    }
    const clearance = ReservedGoodsClearanceSchema.parse({
      ...existing,
      status: input.status,
      reviewedBy: c.get("opsIdentity").id,
      reviewedAt: now,
      revalidationDueAt: input.status === "approved" ? input.revalidationDueAt : null,
      updatedAt: now,
    });
    await registry.saveReservedGoodsClearance(clearance);
    await saveClearanceAlerts(registry, clearance, now);
    const failed = await synchronizeStores(c, (await sellerStores(registry, clearance.sellerParticipantId)).map((store) => store.id));
    if (failed) return failed;
    await audit(c, "reserved-goods-clearance", clearance.id, input.status, clearance.evidenceRefs, { note: input.note ?? null, revalidationDueAt: clearance.revalidationDueAt ?? null });
    return jsonResponse({ clearance });
  });

  app.post("/admin/reserved-goods-clearances/:clearanceId/revalidation", async (c) => {
    const input = await body(c, z.object({ revalidationDueAt: z.number().int().nonnegative() }).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const existing = await clearanceById(registry, decodeURIComponent(c.req.param("clearanceId")));
    if (!existing || existing.status !== "approved") return errorResponse(409, "clearance-not-approved", "only current approved clearance can be revalidated");
    const now = Date.now();
    if (input.revalidationDueAt <= now) return errorResponse(400, "invalid-revalidation-deadline", "revalidation deadline must be in the future");
    const clearance = ReservedGoodsClearanceSchema.parse({
      ...existing,
      reviewedBy: c.get("opsIdentity").id,
      reviewedAt: now,
      revalidationDueAt: input.revalidationDueAt,
      updatedAt: now,
    });
    await registry.saveReservedGoodsClearance(clearance);
    await saveClearanceAlerts(registry, clearance, now);
    const failed = await synchronizeStores(c, (await sellerStores(registry, clearance.sellerParticipantId)).map((store) => store.id));
    if (failed) return failed;
    await audit(c, "reserved-goods-clearance", clearance.id, "revalidated", clearance.evidenceRefs, { revalidationDueAt: input.revalidationDueAt });
    return jsonResponse({ clearance });
  });

  app.post("/admin/reserved-goods-clearances/:clearanceId/revoke", requireOpsRole("admin"), async (c) => {
    const input = await body(c, z.object({ reason: Reason }).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const existing = await clearanceById(registry, decodeURIComponent(c.req.param("clearanceId")));
    if (!existing) return errorResponse(404, "unknown-clearance", "Reserved Goods Clearance is unknown");
    const now = Date.now();
    const clearance = ReservedGoodsClearanceSchema.parse({
      ...existing,
      status: "revoked",
      reviewedBy: c.get("opsIdentity").id,
      reviewedAt: now,
      revalidationDueAt: null,
      updatedAt: now,
    });
    await registry.saveReservedGoodsClearance(clearance);
    const failed = await synchronizeStores(c, (await sellerStores(registry, clearance.sellerParticipantId)).map((store) => store.id));
    if (failed) return failed;
    await audit(c, "reserved-goods-clearance", clearance.id, "revoked", clearance.evidenceRefs, { reason: input.reason });
    return jsonResponse({ clearance });
  });

  app.get("/admin/governance-audit/:entityType/:entityId", async (c) => {
    return jsonResponse({ items: await coreRegistry(c.env).listGovernanceAudit(c.req.param("entityType"), decodeURIComponent(c.req.param("entityId"))) });
  });

  app.post("/admin/sellers/:participant/suspension", requireOpsRole("admin"), (c) => suspendSeller(c, true));
  app.delete("/admin/sellers/:participant/suspension", requireOpsRole("admin"), (c) => suspendSeller(c, false));

  return app;
}
