import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { opsGovernanceRoutes, type GovernanceStore, type SellerPenaltyEntry } from "../src/logistics/governance.js";
import type { OpsRole } from "../src/ops-console/auth.js";

function app(role: OpsRole, store: GovernanceStore) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("opsIdentity", { id: `ops:${role}`, email: `${role}@example.test`, name: role, role, mustChangePassword: false });
    await next();
  });
  app.route("/ops/api/logistics", opsGovernanceRoutes({ store, now: () => 1_800_000_000_000 }));
  return app;
}

function store(entry: SellerPenaltyEntry): GovernanceStore {
  return {
    recordSellerPenalty: vi.fn(async (value) => ({ ...value, idempotent: false })),
    listSellerPenalties: async () => [entry],
    syncDemurrage: async () => ({ groupsExamined: 0, assessmentsCommitted: 0, assessedKobo: 0 }),
    listDemurrageAssessments: async () => [],
  };
}

const input = {
  id: "penalty:one", sellerId: "seller:one", marketId: "market:one", amountKobo: 5_000,
  reason: "Reviewed packaging discrepancy", evidenceRefs: ["evidence:review"],
};

describe("Seller Penalty Ops routes", () => {
  it("allows finance/admin review and exposes the separate ledger to read-only Ops roles", async () => {
    const entry: SellerPenaltyEntry = { ...input, discrepancyId: null, reviewedBy: "ops:finance", reviewedAt: new Date(1_800_000_000_000), createdAt: new Date(1_800_000_000_000) };
    const ledger = store(entry);
    const response = await app("finance", ledger).fetch(new Request("http://edge/ops/api/logistics/seller-penalties", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
    }));
    expect(response.status).toBe(201);
    expect(ledger.recordSellerPenalty).toHaveBeenCalledWith(entry);
    const list = await app("viewer", ledger).fetch(new Request("http://edge/ops/api/logistics/seller-penalties"));
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ penalties: [{ id: "penalty:one", reviewedBy: "ops:finance" }] });
  });

  it("rejects viewer writes and invalid review evidence before storage", async () => {
    const ledger = store({} as SellerPenaltyEntry);
    const denied = await app("viewer", ledger).fetch(new Request("http://edge/ops/api/logistics/seller-penalties", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
    }));
    expect(denied.status).toBe(403);
    const invalid = await app("admin", ledger).fetch(new Request("http://edge/ops/api/logistics/seller-penalties", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...input, evidenceRefs: [] }),
    }));
    expect(invalid.status).toBe(400);
    expect(ledger.recordSellerPenalty).not.toHaveBeenCalled();
  });
});
