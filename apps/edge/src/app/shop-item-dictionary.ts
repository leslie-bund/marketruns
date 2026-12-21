import { normalizeShopItemName, type ReservedGoodsMapping, type ShopItemDictionaryEntry } from "@market-runs/proto";
import type { CoreRegistry } from "../registry/index.js";

export class ShopItemDictionaryError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export async function resolveShopItemDictionaryEntry(
  registry: CoreRegistry,
  id: string,
): Promise<ShopItemDictionaryEntry> {
  const visited = new Set<string>();
  let currentId = id;
  for (let depth = 0; depth < 20; depth += 1) {
    if (visited.has(currentId)) throw new ShopItemDictionaryError(409, "shop-item-dictionary-merge-cycle", "Shop Item dictionary merge chain is invalid");
    visited.add(currentId);
    const entry = await registry.shopItemDictionaryEntry(currentId);
    if (!entry) throw new ShopItemDictionaryError(404, "shop-item-dictionary-not-found", "Shop Item dictionary entry not found");
    if (entry.mergedIntoId) {
      currentId = entry.mergedIntoId;
      continue;
    }
    if (!entry.active) throw new ShopItemDictionaryError(409, "shop-item-dictionary-inactive", "Shop Item dictionary entry is inactive");
    return entry;
  }
  throw new ShopItemDictionaryError(409, "shop-item-dictionary-merge-cycle", "Shop Item dictionary merge chain is too long");
}

export async function ensureShopItemDictionaryEntry(
  registry: CoreRegistry,
  name: string,
  actorId: string,
  now: number,
  allowCreate = true,
): Promise<ShopItemDictionaryEntry> {
  const normalizedName = normalizeShopItemName(name);
  const existing = await registry.shopItemDictionaryEntryByName(normalizedName);
  if (existing) return resolveShopItemDictionaryEntry(registry, existing.id);
  if (!allowCreate) throw new ShopItemDictionaryError(409, "shop-item-dictionary-entry-required", "Select an existing global Shop Item dictionary entry");
  const entry: ShopItemDictionaryEntry = {
    id: `shop-item-dictionary:${crypto.randomUUID()}`,
    name: name.trim(),
    normalizedName,
    active: true,
    mergedIntoId: null,
    createdBy: actorId,
    createdAt: now,
    updatedAt: now,
    reviewedBy: null,
    reviewedAt: null,
  };
  await registry.saveShopItemDictionaryEntry(entry);
  return entry;
}

async function copyReservedGoodsMappings(
  registry: CoreRegistry,
  sourceNormalizedName: string,
  targetNormalizedName: string,
  actorId: string,
  now: number,
): Promise<void> {
  const sourceMappings = await registry.listReservedGoodsMappings(sourceNormalizedName);
  const targetMappings = await registry.listReservedGoodsMappings(targetNormalizedName);
  for (const mapping of sourceMappings) {
    if (targetMappings.some((target) => target.reservedGoodsId === mapping.reservedGoodsId)) continue;
    const copy: ReservedGoodsMapping = {
      id: `reserved-goods-mapping:${crypto.randomUUID()}`,
      reservedGoodsId: mapping.reservedGoodsId,
      normalizedName: targetNormalizedName,
      createdBy: actorId,
      createdAt: now,
    };
    await registry.saveReservedGoodsMapping(copy);
  }
}

export async function renameShopItemDictionaryEntry(
  registry: CoreRegistry,
  id: string,
  name: string,
  actorId: string,
  now: number,
): Promise<ShopItemDictionaryEntry> {
  const source = await resolveShopItemDictionaryEntry(registry, id);
  const normalizedName = normalizeShopItemName(name);
  const duplicate = await registry.shopItemDictionaryEntryByName(normalizedName);
  if (duplicate && duplicate.id !== source.id) throw new ShopItemDictionaryError(409, "shop-item-dictionary-exists", "Normalized Shop Item already exists in the global dictionary");
  const updated: ShopItemDictionaryEntry = {
    ...source,
    name: name.trim(),
    normalizedName,
    updatedAt: now,
  };
  await registry.saveShopItemDictionaryEntry(updated);
  for (const item of await registry.listMarketShopItems()) {
    if (item.dictionaryId === source.id) await registry.saveShopItem({ ...item, name: updated.name, normalizedName, updatedAt: now });
  }
  await copyReservedGoodsMappings(registry, source.normalizedName, normalizedName, actorId, now);
  return updated;
}

export async function mergeShopItemDictionaryEntries(
  registry: CoreRegistry,
  sourceId: string,
  targetId: string,
  actorId: string,
  now: number,
): Promise<{ source: ShopItemDictionaryEntry; target: ShopItemDictionaryEntry }> {
  if (sourceId === targetId) throw new ShopItemDictionaryError(409, "shop-item-dictionary-merge-self", "A Shop Item dictionary entry cannot merge into itself");
  const source = await resolveShopItemDictionaryEntry(registry, sourceId);
  const target = await resolveShopItemDictionaryEntry(registry, targetId);
  const items = await registry.listMarketShopItems();
  for (const item of items.filter((entry) => entry.dictionaryId === source.id)) {
    const duplicate = items.find((entry) => entry.storeId === item.storeId && entry.dictionaryId === target.id && entry.id !== item.id);
    if (duplicate) {
      await registry.saveShopItem({ ...duplicate, active: duplicate.active || item.active, updatedAt: now });
      await registry.saveShopItem({ ...item, active: false, updatedAt: now });
    } else {
      await registry.saveShopItem({
        ...item,
        dictionaryId: target.id,
        name: target.name,
        normalizedName: target.normalizedName,
        updatedAt: now,
      });
    }
  }
  const merged: ShopItemDictionaryEntry = {
    ...source,
    active: false,
    mergedIntoId: target.id,
    updatedAt: now,
  };
  await registry.saveShopItemDictionaryEntry(merged);
  await copyReservedGoodsMappings(registry, source.normalizedName, target.normalizedName, actorId, now);
  return { source: merged, target };
}
