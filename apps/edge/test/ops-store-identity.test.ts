import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { STORE_PROFILE_REVIEW_DELAY_MS } from "@market-runs/proto";
import type { Env } from "../src/config/env.js";
import { managementRoutes } from "../src/ops-console/management.js";
import { coreRegistry } from "../src/registry/index.js";
import { bindings, readJson } from "./helpers.js";

describe("Ops Store identity", () => {
  it("keeps owner/market immutable and submits profile edits without changing the current Store", async () => {
    const registry = coreRegistry(bindings);
    const suffix = crypto.randomUUID();
    const storeId = `store:ops-immutable:${suffix}`;
    const marketId = `Ops Immutable ${suffix}`;
    const sellerId = `seller:original:${suffix}`;
    await registry.upsertMarket({
      id: marketId,
      name: marketId,
      opensAt: "08:00",
      closesAt: "18:00",
      geofence: { center: { latitude: 6.4541, longitude: 3.3947 }, radiusMeters: 750 },
    });
    await registry.saveStore({
      id: storeId,
      sellerParticipantId: sellerId,
      market: marketId,
      name: "Original Store",
      exchangePoint: "Original Point",
      pickupLocation: { address: "Original Point", location: { latitude: 6.4541, longitude: 3.3947 } },
      shopItems: [],
      shopItemRecords: [],
      joinedAt: Date.now(),
    });
    const app = new Hono<{ Bindings: Env }>();
    app.use("*", async (c, next) => {
      c.set("opsIdentity", {
        id: "ops:admin",
        email: "admin@example.test",
        name: "Admin",
        role: "admin",
        mustChangePassword: false,
      });
      c.set("opsDb", { insert: () => ({ values: async () => undefined }) } as never);
      await next();
    });
    app.route("/ops/api", managementRoutes());
    const patch = (body: Record<string, unknown>) => app.fetch(new Request(`http://edge/ops/api/stores/${encodeURIComponent(storeId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }), bindings);

    const renamed = await patch({
      sellerId,
      marketId,
      name: "Renamed Store",
      exchangePoint: "Original Point",
    });
    expect(renamed.status).toBe(200);
    const pending = await readJson(renamed);
    expect(pending.store).toMatchObject({ id: storeId, sellerParticipantId: sellerId, market: marketId, name: "Original Store" });
    expect(pending.revision).toMatchObject({ storeId, name: "Renamed Store", status: "pending" });
    const revision = pending.revision as { submittedAt: number; eligibleAt: number };
    expect(revision.eligibleAt - revision.submittedAt).toBe(STORE_PROFILE_REVIEW_DELAY_MS);
    expect((await registry.store(storeId))?.name).toBe("Original Store");

    for (const reassignment of [
      { sellerId: "seller:other" },
      { marketId: "other-market" },
    ]) {
      const refused = await patch(reassignment);
      expect(refused.status).toBe(409);
      expect((await readJson(refused)).error).toBe("store-identity-immutable");
    }
    expect(await registry.listStoreRevisions(storeId)).toHaveLength(1);
    expect((await registry.store(storeId))?.name).toBe("Original Store");
  });
});
