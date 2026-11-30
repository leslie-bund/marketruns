import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { defaultMarketConfig } from "../src/do/schemas.js";
import type { Env } from "../src/config/env.js";
import { requestId } from "../src/app/middleware/request-id.js";
import { archiveAdminRoutes } from "../src/ops-console/archive-proxy.js";
import { managementRoutes } from "../src/ops-console/management.js";
import { musterAdminRoutes } from "../src/app/routes/muster-admin.js";
import { payableProxyRoutes } from "../src/app/routes/payable-proxy.js";
import { storeGovernanceAdminRoutes } from "../src/app/routes/store-governance-admin.js";
import { coreRegistry } from "../src/registry/index.js";
import { bindings, readJson } from "./helpers.js";

type Role = "viewer" | "operator" | "admin";

function app(role: Role, db?: unknown): Hono<{ Bindings: Env }> {
  const edge = new Hono<{ Bindings: Env }>();
  edge.use("*", requestId());
  edge.use("*", async (c, next) => {
    c.set("opsIdentity", { id: `ops-${role}`, email: `${role}@example.test`, name: role, role, mustChangePassword: false });
    c.set("opsDb", db as never);
    await next();
  });
  edge.route("/ops/api", managementRoutes());
  edge.route("/ops/api", storeGovernanceAdminRoutes());
  edge.route("/ops/api", musterAdminRoutes());
  edge.route("/ops/api", payableProxyRoutes());
  edge.route("/ops/api", archiveAdminRoutes());
  return edge;
}

async function request(
  edge: Hono<{ Bindings: Env }>,
  path: string,
  options: { method?: string; body?: unknown; env?: Env } = {},
): Promise<Response> {
  return edge.fetch(new Request(`http://edge${path}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: options.body === undefined ? {} : { "content-type": "application/json" },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  }), options.env ?? bindings);
}

describe("authenticated viewer oversight", () => {
  it("allows read-only Market, Store, Pool, Muster, Settlement, and payable GETs but not mutations", async () => {
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => {
        if (property === "OPS_ARCHIVE_URL") return "https://archive.example.test";
        if (property === "ARCHIVE_SERVICE") return { fetch: async () => Response.json({ items: [], total: 0, limit: 50, offset: 0 }) } as Fetcher;
        return Reflect.get(target, property, receiver);
      },
    }) as Env;
    const viewer = app("viewer");
    for (const path of [
      "/ops/api/markets",
      "/ops/api/stores",
      "/ops/api/runner-pools",
      "/ops/api/admin/store-revisions",
      "/ops/api/admin/muster/points",
      "/ops/api/admin/settlements",
      "/ops/api/admin/platform-delivery-payables",
    ]) {
      const response = await request(viewer, path, { env });
      expect(response.status, `${path}: ${await response.clone().text()}`).toBe(200);
    }

    for (const [path, body] of [
      ["/ops/api/markets", { name: `Viewer Market ${crypto.randomUUID()}` }],
      ["/ops/api/admin/muster/points", {}],
      ["/ops/api/admin/platform-delivery-payables/payable:unknown/resolution", { externalReference: "x", evidenceRef: "x", note: "x" }],
    ] as const) {
      const response = await request(viewer, path, { body, env });
      expect(response.status, `${path}: ${await response.clone().text()}`).toBe(403);
    }
  });
});

describe("recoverable Ops Market and Pool writes", () => {
  it("persists geofence columns on Market create and config update", async () => {
    const suffix = crypto.randomUUID();
    const marketId = `Geofence Market ${suffix}`;
    let exists = false;
    const inserted: unknown[] = [];
    const updated: unknown[] = [];
    const db = {
      select: () => ({ from: () => ({ where: async () => exists ? [{ id: marketId }] : [] }) }),
      insert: () => ({ values: async (value: unknown) => { inserted.push(value); } }),
      update: () => ({ set: (value: unknown) => {
        updated.push(value);
        return { where: async () => undefined };
      } }),
    };
    const admin = app("admin", db);
    const config = defaultMarketConfig(Date.now());
    const created = await request(admin, "/ops/api/markets", { body: { name: marketId, ...config } });
    expect(created.status, await created.clone().text()).toBe(201);
    exists = true;
    const changed = { ...config, geo: { ...config.geo!, radiusMeters: 1_250 } };
    const response = await request(admin, `/ops/api/markets/${encodeURIComponent(marketId)}/config`, { body: changed });
    expect(response.status, await response.clone().text()).toBe(200);

    expect(inserted).toEqual(expect.arrayContaining([expect.objectContaining({
      id: marketId,
      centerLatitude: config.geo!.center.latitude,
      centerLongitude: config.geo!.center.longitude,
      geofenceRadiusMeters: config.geo!.radiusMeters,
    })]));
    expect(updated).toEqual(expect.arrayContaining([expect.objectContaining({
      centerLatitude: changed.geo.center.latitude,
      centerLongitude: changed.geo.center.longitude,
      geofenceRadiusMeters: 1_250,
    })]));
  });

  it("requires audited association approval and routes membership through one-active-pool checks", async () => {
    const suffix = crypto.randomUUID();
    const registry = coreRegistry(bindings);
    const marketId = `Pool Market ${suffix}`;
    const associationId = `association:${suffix}`;
    const runnerId = `runner:${suffix}`;
    await registry.upsertMarket({ id: marketId, name: marketId, opensAt: "08:00", closesAt: "18:00" });
    await registry.saveRiderAssociation({
      id: associationId, legalName: "Contracted Pool Riders", contractRef: `contract:${suffix}`, status: "contracted",
      contactName: "Coordinator", contactPhone: "+2348000000000", createdAt: Date.now(), updatedAt: Date.now(),
    });
    const operator = app("operator", { insert: () => ({ values: async () => undefined }) });
    const path = "/ops/api/runner-pools";
    expect((await request(operator, path, { body: { marketId, name: "Missing Association", active: true, approvalEvidenceRef: "evidence:pool", approvalNote: "Reviewed" } })).status).toBe(400);
    const input = {
      marketId, name: "Primary Pool", active: true, riderAssociationId: associationId,
      approvalEvidenceRef: `evidence:pool:${suffix}`, approvalNote: "Contract and operating plan reviewed",
    };
    const created = await request(operator, path, { body: input });
    expect(created.status, await created.clone().text()).toBe(201);
    const primary = (await readJson(created)).pool as { id: string; riderAssociationId: string; approvedBy: string; approvedAt: number };
    expect(primary).toMatchObject({ marketId, riderAssociationId: associationId, approvedBy: "ops-operator" });
    expect(primary.approvedAt).toBeTypeOf("number");
    const audits = await registry.listGovernanceAudit("internal-runner-pool", primary.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: "ops-operator", evidenceRefs: [input.approvalEvidenceRef],
      metadata: { riderAssociationId: associationId, approvalNote: input.approvalNote },
    });

    const secondaryInput = { ...input, name: "Secondary Pool" };
    expect((await request(operator, path, { body: secondaryInput })).status).toBe(409);
    const secondaryResponse = await request(operator, path, { body: { ...secondaryInput, active: false } });
    expect(secondaryResponse.status).toBe(201);
    const secondary = (await readJson(secondaryResponse)).pool as { id: string };

    const primaryMember = `/ops/api/runner-pools/${encodeURIComponent(primary.id)}/members/${encodeURIComponent(runnerId)}`;
    const secondaryMember = `/ops/api/runner-pools/${encodeURIComponent(secondary.id)}/members/${encodeURIComponent(runnerId)}`;
    expect((await request(operator, primaryMember, { method: "PUT", body: {} })).status).toBe(200);
    expect((await request(operator, secondaryMember, { method: "PUT", body: {} })).status).toBe(409);
    expect((await registry.activeRunnerPool(marketId, runnerId))?.id).toBe(primary.id);
    expect((await request(operator, primaryMember, { method: "DELETE" })).status).toBe(200);
    expect((await request(operator, secondaryMember, { method: "PUT", body: {} })).status).toBe(200);
    expect((await registry.runnerPoolMembership(primary.id, runnerId))?.active).toBe(false);
    expect((await registry.runnerPoolMembership(secondary.id, runnerId))?.active).toBe(true);
    expect((await request(operator, primaryMember, { method: "PUT", body: {} })).status).toBe(409);
  });
});
