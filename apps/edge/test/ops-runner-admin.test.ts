import { fetchMock, runInDurableObject } from "cloudflare:test";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { auctionFundingRequirement, type Participant } from "@market-runs/proto";
import type { Env } from "../src/config/env.js";
import { requestId } from "../src/app/middleware/request-id.js";
import { opsParticipantCapabilityRoute } from "../src/app/routes/command.js";
import { participantObjectName } from "../src/do/participant-do.js";
import { STATE_KEY } from "../src/do/state.js";
import { internalPost, runStub } from "./helpers.js";
import { developmentDemoPoolAccount, runnerAdminRoutes } from "../src/ops-console/runner-admin.js";
import { runnerOversightRoutes } from "../src/ops-console/runner-oversight.js";
import { coreRegistry } from "../src/registry/index.js";
import { bindings, readJson } from "./helpers.js";

type OpsRole = "viewer" | "operator" | "admin";
const at = Date.now();

function opsApp(role: OpsRole): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", requestId());
  app.use("*", async (c, next) => {
    c.set("opsIdentity", { id: `ops-${role}`, email: `${role}@example.test`, name: role, role, mustChangePassword: false });
    await next();
  });
  app.route("/ops/api", runnerAdminRoutes());
  app.route("/ops/api", runnerOversightRoutes());
  app.route("/ops/api/participant-capabilities", opsParticipantCapabilityRoute());
  return app;
}

async function request(
  app: Hono<{ Bindings: Env }>,
  path: string,
  options: { method?: string; body?: unknown; env?: Env } = {},
): Promise<Response> {
  return app.fetch(new Request(`http://edge${path}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: options.body === undefined ? {} : { "content-type": "application/json" },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  }), options.env ?? bindings);
}

function participant(id: string, role: Participant["role"], capabilities?: Participant["capabilities"]): Participant {
  return {
    id, role, displayName: id, kycStatus: "verified", idDocumentType: "nin", idDocumentHash: `hash:${id}`,
    consumerPolicyVersion: "consumer-refund-v1", consumerPolicyAcceptedAt: at, markets: ["Governance Market"],
    ...(capabilities ? { capabilities } : {}), createdAt: at,
  };
}

async function seedParticipant(value: Participant): Promise<void> {
  await coreRegistry(bindings).saveParticipant(value);
  const stub = bindings.PARTICIPANT_DO.get(bindings.PARTICIPANT_DO.idFromName(participantObjectName(value.id)));
  await runInDurableObject(stub, async (_instance, state) => { await state.storage.put(STATE_KEY, value); });
}

describe("Ops Runner governance authorization and replay", () => {
  it("keeps Rider Association writes operator-only, retains history, and deduplicates replay", async () => {
    const suffix = crypto.randomUUID();
    const input = {
      id: `rider-association:${suffix}`,
      legalName: `Riders ${suffix}`, contractRef: `contract:${suffix}`, contactName: "Coordinator",
      contactPhone: "+2348000000000", contactEmail: "riders@example.test", status: "contracted",
    };
    expect((await request(opsApp("viewer"), "/ops/api/rider-associations", { body: input })).status).toBe(403);
    const created = await request(opsApp("operator"), "/ops/api/rider-associations", { body: input });
    expect(created.status).toBe(201);
    const association = (await readJson(created)).association as { id: string; status: string };
    expect((await request(opsApp("operator"), "/ops/api/rider-associations", { body: input })).status).toBe(200);
    expect((await request(opsApp("operator"), "/ops/api/rider-associations", { body: { ...input, legalName: "Changed" } })).status).toBe(409);
    const path = `/ops/api/rider-associations/${encodeURIComponent(association.id)}`;
    expect((await request(opsApp("viewer"), path)).status).toBe(200);
    const unchanged = await request(opsApp("operator"), path, { method: "PATCH", body: { legalName: input.legalName } });
    expect(unchanged.status).toBe(200);
    expect(await coreRegistry(bindings).listGovernanceAudit("rider-association", association.id)).toHaveLength(1);
    expect((await request(opsApp("operator"), path, { method: "PATCH", body: { status: "suspended" } })).status).toBe(200);
    expect((await request(opsApp("operator"), path, { method: "DELETE" })).status).toBe(200);
    expect((await request(opsApp("operator"), path, { method: "DELETE" })).status).toBe(200);
    const ended = await coreRegistry(bindings).riderAssociation(association.id);
    expect(ended?.status).toBe("ended");
    expect(await coreRegistry(bindings).listGovernanceAudit("rider-association", association.id)).toHaveLength(3);
  });

  it("reviews applications once and never turns application approval into self-admission", async () => {
    const suffix = crypto.randomUUID();
    const marketId = `Governance Market ${suffix}`;
    const registry = coreRegistry(bindings);
    await registry.upsertMarket({ id: marketId, name: marketId, opensAt: "08:00", closesAt: "18:00" });
    const participantId = `runner:${suffix}`;
    await seedParticipant({ ...participant(participantId, "runner"), markets: [marketId] });
    await registry.saveRiderAssociation({
      id: `association:${suffix}`, legalName: "Contracted Riders", contractRef: `contract:${suffix}`, status: "contracted",
      contactName: "Coordinator", contactPhone: "+2348000000000", createdAt: at, updatedAt: at,
    });
    const applicationId = `application:${suffix}`;
    await registry.saveInternalRunnerApplication({
      id: applicationId, participantId, riderAssociationId: `association:${suffix}`, marketId, status: "pending",
      evidenceRefs: [`evidence:${suffix}`], submittedAt: at,
    });
    const path = `/ops/api/internal-runner-applications/${encodeURIComponent(applicationId)}/review`;
    expect((await request(opsApp("viewer"), path, { body: { status: "approved" } })).status).toBe(403);
    const reviewed = await request(opsApp("operator"), path, { body: { status: "approved", reviewNote: "Evidence checked" } });
    expect(reviewed.status).toBe(200);
    expect((await readJson(reviewed)).application).toMatchObject({ status: "approved", reviewedBy: "ops-operator" });
    expect((await request(opsApp("operator"), path, { body: { status: "approved", reviewNote: "Evidence checked" } })).status).toBe(200);
    expect((await request(opsApp("operator"), path, { body: { status: "rejected" } })).status).toBe(409);
    expect(await registry.listGovernanceAudit("internal-runner-application", applicationId)).toHaveLength(1);
    expect((await registry.listInternalRunnerApplications(marketId))[0]?.status).toBe("approved");
    expect(await registry.participantCapabilities(participantId)).toEqual([]);
  });

  it("requires Internal prerequisites for capability admission and preserves replay/history", async () => {
    const suffix = crypto.randomUUID();
    const marketId = `Governance Market ${suffix}`;
    const participantId = `seller:${suffix}`;
    const registry = coreRegistry(bindings);
    await registry.upsertMarket({ id: marketId, name: marketId, opensAt: "08:00", closesAt: "18:00" });
    await seedParticipant(participant(participantId, "seller", [
      { participantId, capability: "seller", admission: "admitted", createdAt: at, updatedAt: at },
      { participantId, capability: "runner", admission: "pending", runnerKind: "internal", createdAt: at, updatedAt: at },
    ]));
    await registry.saveRiderAssociation({
      id: `association:${suffix}`, legalName: "Contracted Riders", contractRef: `contract:${suffix}`, status: "contracted",
      contactName: "Coordinator", contactPhone: "+2348000000000", createdAt: at, updatedAt: at,
    });
    await registry.saveInternalRunnerApplication({
      id: `application:${suffix}`, participantId, riderAssociationId: `association:${suffix}`, marketId, status: "approved",
      evidenceRefs: [`evidence:${suffix}`], submittedAt: at, reviewedBy: "ops:reviewer", reviewedAt: at,
    });
    await registry.saveInternalRunnerPool({
      id: `pool:${suffix}`, marketId, riderAssociationId: `association:${suffix}`, name: "Pool", active: true,
      approvedBy: "ops:admin", approvedAt: at, createdAt: at, updatedAt: at,
    });
    await registry.saveRunnerPoolMembership({ poolId: `pool:${suffix}`, marketId, runnerId: participantId, active: true, joinedAt: at });
    const path = `/ops/api/participant-capabilities/${encodeURIComponent(participantId)}/capabilities/runner/admission`;
    expect((await request(opsApp("viewer"), path, { body: { admission: "admitted", marketId } })).status).toBe(403);
    expect((await request(opsApp("operator"), path, { body: { admission: "admitted" } })).status).toBe(400);
    const admitted = await request(opsApp("operator"), path, { body: { admission: "admitted", marketId, reason: "Reviewed" } });
    expect(admitted.status, await admitted.clone().text()).toBe(200);
    expect((await request(opsApp("operator"), path, { body: { admission: "admitted", marketId, reason: "Reviewed" } })).status).toBe(200);
    expect((await registry.participantCapabilityHistory(participantId)).filter((entry) => entry.action === "admitted")).toHaveLength(1);
    expect((await request(opsApp("operator"), path, { body: { admission: "rejected", marketId } })).status).toBe(409);
    expect((await registry.participant(participantId))?.capabilities?.find((entry) => entry.capability === "runner")?.admission).toBe("admitted");
  });

  it("manages transport policy with validation and idempotent replay", async () => {
    const suffix = crypto.randomUUID();
    const marketId = `Governance Market ${suffix}`;
    await coreRegistry(bindings).upsertMarket({ id: marketId, name: marketId, opensAt: "08:00", closesAt: "18:00" });
    const path = `/ops/api/transport-verification-policies/${encodeURIComponent(marketId)}/motorcycle`;
    expect((await request(opsApp("viewer"), path, { method: "PUT", body: { requiresMobilityVerification: true } })).status).toBe(403);
    const updated = await request(opsApp("operator"), path, { method: "PUT", body: { requiresMobilityVerification: true } });
    expect(updated.status).toBe(200);
    const policy = (await readJson(updated)).policy as { updatedAt: number; updatedBy: string };
    expect(policy.updatedBy).toBe("ops-operator");
    const replay = await request(opsApp("operator"), path, { method: "PUT", body: { requiresMobilityVerification: true } });
    expect((await readJson(replay)).policy).toEqual(policy);
    const listed = await readJson(await request(opsApp("viewer"), `/ops/api/transport-verification-policies?marketId=${encodeURIComponent(marketId)}`));
    expect(listed.items).toEqual([policy]);
  });
});

describe("Pool Settlement Account privacy and provider resolution", () => {
  it("masks reads, rejects client account names, resolves nonparticipant pools, and replays without a duplicate", async () => {
    const suffix = crypto.randomUUID();
    const poolId = `pool:${suffix}`;
    const accountNumber = "0123456789";
    await coreRegistry(bindings).saveInternalRunnerPool({
      id: poolId, marketId: `Governance Market ${suffix}`, name: "Pool", active: true,
      approvedBy: "ops:admin", approvedAt: at, createdAt: at, updatedAt: at,
    });
    let providerCalls = 0;
    let providerHeaders = new Headers();
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => {
        if (property === "PAYMENTS_INTERNAL_TOKEN") return "pool-test-token";
        if (property === "PAYMENTS_SERVICE") return {
          fetch: async (_input: Request | URL, init?: RequestInit) => {
            providerCalls += 1;
            providerHeaders = new Headers(init?.headers);
            return Response.json({ bankCode: "044", accountNumber, accountName: "Resolved Pool Name" });
          },
        } as Fetcher;
        return Reflect.get(target, property, receiver);
      },
    }) as Env;
    const base = `/ops/api/runner-pools/${encodeURIComponent(poolId)}/settlement-account`;
    expect((await request(opsApp("operator"), `${base}/resolve`, { body: { bankCode: "044", accountNumber }, env })).status).toBe(403);
    const resolved = await request(opsApp("admin"), `${base}/resolve`, { body: { bankCode: "044", accountNumber }, env });
    expect(resolved.status).toBe(200);
    const resolution = await readJson(resolved);
    expect(resolution.resolution).toEqual({ bankCode: "044", accountNumber: "******6789", accountName: "Resolved Pool Name" });
    expect(JSON.stringify(resolution)).not.toContain(accountNumber);
    expect(providerHeaders.get("x-payments-internal")).toBe("pool-test-token");
    expect(providerHeaders.get("x-ops-role")).toBe("admin");
    expect(providerHeaders.get("x-participant-id")).toBe(poolId);
    expect(await coreRegistry(bindings).currentPoolSettlementAccount(poolId)).toBeNull();
    expect((await request(opsApp("admin"), base, { method: "PUT", body: { bankCode: "044", accountNumber, accountName: "Forged" }, env })).status).toBe(400);
    const saved = await request(opsApp("admin"), base, { method: "PUT", body: { bankCode: "044", accountNumber }, env });
    expect(saved.status, await saved.clone().text()).toBe(201);
    const account = (await readJson(saved)).account as { id: string; accountNumber: string; accountName: string };
    expect(account).toMatchObject({ accountNumber: "******6789", accountName: "Resolved Pool Name" });
    expect((await coreRegistry(bindings).currentPoolSettlementAccount(poolId))?.accountNumber).toBe(accountNumber);
    const replay = await request(opsApp("admin"), base, { method: "PUT", body: { bankCode: "044", accountNumber }, env });
    expect(replay.status).toBe(200);
    expect((await readJson(replay)).account).toEqual(account);
    expect(providerCalls).toBe(2);
    const viewed = await request(opsApp("viewer"), base);
    expect(JSON.stringify(await readJson(viewed))).not.toContain(accountNumber);
    expect(await coreRegistry(bindings).listGovernanceAudit("pool-settlement-account", account.id)).toHaveLength(1);
  });

  it("uses native global fetch with its proper receiver when no service binding exists", async () => {
    const suffix = crypto.randomUUID();
    const poolId = `pool:${suffix}`;
    await coreRegistry(bindings).saveInternalRunnerPool({
      id: poolId, marketId: `Governance Market ${suffix}`, name: "Pool", active: true,
      approvedBy: "ops:admin", approvedAt: at, createdAt: at, updatedAt: at,
    });
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => {
        if (property === "PAYMENTS_SERVICE") return undefined;
        if (property === "PAYMENTS_INTERNAL_TOKEN") return "native-fetch-token";
        if (property === "PAYMENTS_URL") return "http://localhost:8790";
        return Reflect.get(target, property, receiver);
      },
    }) as Env;
    let seenHeaders: Record<string, unknown> = {};
    let seenBody: Record<string, unknown> = {};
    fetchMock.activate();
    fetchMock.disableNetConnect();
    try {
      fetchMock.get("http://localhost:8790").intercept({ path: "/payments/payout-accounts/resolve", method: "POST" })
        .reply(200, (options) => {
          seenHeaders = options.headers as Record<string, unknown>;
          seenBody = JSON.parse(String(options.body)) as Record<string, unknown>;
          return JSON.stringify({ bankCode: "044", accountNumber: "0123456789", accountName: "Native Fetch Pool" });
        }, { headers: { "content-type": "application/json" } });
      const response = await request(opsApp("admin"), `/ops/api/runner-pools/${encodeURIComponent(poolId)}/settlement-account/resolve`, {
        body: { bankCode: "044", accountNumber: "0123456789" }, env,
      });
      expect(response.status, await response.clone().text()).toBe(200);
      const body = await readJson(response);
      expect(body.resolution).toEqual({ bankCode: "044", accountNumber: "******6789", accountName: "Native Fetch Pool" });
      expect(JSON.stringify(body)).not.toContain("0123456789");
      expect(seenHeaders["x-payments-internal"]).toBe("native-fetch-token");
      expect(seenHeaders["x-ops-role"]).toBe("admin");
      expect(seenBody).toEqual({ bankCode: "044", accountNumber: "0123456789" });
    } finally {
      fetchMock.deactivate();
    }
  });

  it("resolves and re-resolves only the exact demo account through the explicit local stub fallback", async () => {
    const suffix = crypto.randomUUID();
    const poolId = `pool:${suffix}`;
    await coreRegistry(bindings).saveInternalRunnerPool({
      id: poolId, marketId: `Governance Market ${suffix}`, name: "Pool", active: true,
      approvedBy: "ops:admin", approvedAt: at, createdAt: at, updatedAt: at,
    });
    let providerCalls = 0;
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => {
        if (property === "ALLOW_HEADER_AUTH") return "true";
        if (property === "EDGE_ENV") return undefined;
        if (property === "PAYMENTS_SERVICE") return {
          fetch: async () => {
            providerCalls += 1;
            return Response.json({ error: "collection-unavailable", message: "no collection provider is configured on this worker" }, { status: 503 });
          },
        } as Fetcher;
        return Reflect.get(target, property, receiver);
      },
    }) as Env;
    const base = `/ops/api/runner-pools/${encodeURIComponent(poolId)}/settlement-account`;
    const input = { bankCode: "044", accountNumber: "0690000033" };
    const resolved = await request(opsApp("admin"), `${base}/resolve`, { body: input, env });
    expect(resolved.status).toBe(200);
    expect(await readJson(resolved)).toEqual({
      resolution: { bankCode: "044", accountNumber: "******0033", accountName: "TEST — platform" },
    });
    const saved = await request(opsApp("admin"), base, { method: "PUT", body: input, env });
    expect(saved.status, await saved.clone().text()).toBe(201);
    expect(providerCalls).toBe(2);
    expect(await coreRegistry(bindings).currentPoolSettlementAccount(poolId)).toMatchObject({
      bankCode: "044", accountNumber: "0690000033", accountName: "TEST — platform",
    });
    expect(JSON.stringify(await readJson(saved))).not.toContain("0690000033");
  });

  it("requires explicit header auth for the demo account gate", () => {
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => property === "ALLOW_HEADER_AUTH" ? "false" : Reflect.get(target, property, receiver),
    }) as Env;
    expect(developmentDemoPoolAccount(env, { bankCode: "044", accountNumber: "0690000033" })).toBeNull();
  });

  it.each([
    ["staging", "true", "staging", "0690000033"],
    ["production", "true", "production", "0690000033"],
    ["another deployed environment", "true", "preview", "0690000033"],
    ["an arbitrary account", "true", undefined, "0690000032"],
  ])("refuses the demo fallback with %s", async (_label, allowHeader, edgeEnv, accountNumber) => {
    const suffix = crypto.randomUUID();
    const poolId = `pool:${suffix}`;
    await coreRegistry(bindings).saveInternalRunnerPool({
      id: poolId, marketId: `Governance Market ${suffix}`, name: "Pool", active: false, createdAt: at, updatedAt: at,
    });
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => {
        if (property === "ALLOW_HEADER_AUTH") return allowHeader;
        if (property === "EDGE_ENV") return edgeEnv;
        if (property === "PAYMENTS_INTERNAL_TOKEN") return "pool-fallback-test-token";
        if (property === "PAYMENTS_SERVICE") return {
          fetch: async () => Response.json({ error: "collection-unavailable" }, { status: 503 }),
        } as Fetcher;
        return Reflect.get(target, property, receiver);
      },
    }) as Env;
    const response = await request(opsApp("admin"), `/ops/api/runner-pools/${encodeURIComponent(poolId)}/settlement-account`, {
      method: "PUT", body: { bankCode: "044", accountNumber }, env,
    });
    expect(response.status).toBe(503);
    expect(await coreRegistry(bindings).currentPoolSettlementAccount(poolId)).toBeNull();
  });

  it("fails closed on a mismatched provider resolution", async () => {
    const suffix = crypto.randomUUID();
    const poolId = `pool:${suffix}`;
    await coreRegistry(bindings).saveInternalRunnerPool({
      id: poolId, marketId: `Governance Market ${suffix}`, name: "Pool", active: true,
      approvedBy: "ops:admin", approvedAt: at, createdAt: at, updatedAt: at,
    });
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => property === "PAYMENTS_SERVICE" ? {
        fetch: async () => Response.json({ bankCode: "044", accountNumber: "9999999999", accountName: "Wrong Account" }),
      } as Fetcher : Reflect.get(target, property, receiver),
    }) as Env;
    const response = await request(opsApp("admin"), `/ops/api/runner-pools/${encodeURIComponent(poolId)}/settlement-account`, {
      method: "PUT", body: { bankCode: "044", accountNumber: "0123456789" }, env,
    });
    expect(response.status).toBe(502);
    expect(await coreRegistry(bindings).currentPoolSettlementAccount(poolId)).toBeNull();
  });
});

describe("Ops auction and Runner Contribution reads", () => {
  it("returns all offers to Ops without recipient banking and exposes only the operational snapshot", async () => {
    const suffix = crypto.randomUUID();
    const runId = `run:${suffix}`;
    const runnerId = `runner:${suffix}`;
    const otherRunnerId = `runner:other:${suffix}`;
    const accountNumber = "0690000031";
    const status = (id: string) => ({
      runnerId: id, available: true, transportMode: "walking" as const, mobilityVerification: "not-required" as const,
      reputationBps: 8_000, completedRunCount: 3, currentWorkload: 0,
    });
    const seeded = await runStub(runId).fetch(internalPost("/seed", {
      run: {
        id: runId, market: "Governance Market", status: "assigned", kind: "buyer-location", floorRateKobo: 100_000,
        auctionExpiresAt: at + 600_000, delivery: { kind: "plus-code", plusCode: "6FR5+8X Lagos" },
        stops: [], handoffs: [], buyerId: `buyer:${suffix}`, runnerId, runnerKind: "gig",
      },
      legs: [{ sellerId: `seller:${suffix}`, amountKobo: 80_000 }], settlement: { goodsCommissionBps: 1_000, deliveryMarginKobo: 10_000 },
      buyerId: `buyer:${suffix}`, runnerId,
    }));
    expect(seeded.status).toBe(200);
    const registry = coreRegistry(bindings);
    for (const [id, runner] of [[`offer:${suffix}`, runnerId], [`offer:other:${suffix}`, otherRunnerId]] as const) {
      await registry.saveTripAuctionOffer({
        id, runId, runnerId: runner, runnerKind: "gig", deliveryPriceKobo: 100_000,
        operationalStatus: status(runner), status: "open", createdAt: at, expiresAt: at + 120_000,
      }, at + 600_000);
    }
    await registry.saveTripAuctionSelection({
      runId, offerId: `offer:${suffix}`, buyerId: `buyer:${suffix}`, runnerId, runnerKind: "gig", deliveryPriceKobo: 100_000,
      funding: auctionFundingRequirement(100_000, 100_000),
      recipient: {
        kind: "participant", runnerKind: "gig", runnerId,
        payoutAccount: { bankCode: "044", accountNumber, accountName: "Runner", verifiedAt: at },
      },
      selectedAt: at + 1_000,
    });
    const auction = await request(opsApp("viewer"), `/ops/api/runs/${encodeURIComponent(runId)}/auction`);
    expect(auction.status, await auction.clone().text()).toBe(200);
    const body = await readJson(auction);
    expect(body.offers).toHaveLength(2);
    expect(body.selection).toMatchObject({ runnerId, offerId: `offer:${suffix}` });
    expect(JSON.stringify(body)).not.toContain(accountNumber);
    expect(JSON.stringify(body)).not.toContain("payoutAccount");
    const operational = await readJson(await request(opsApp("viewer"), `/ops/api/runs/${encodeURIComponent(runId)}/runners/${encodeURIComponent(runnerId)}/operational-status`));
    expect(operational.operationalStatus).toEqual(status(runnerId));
    expect(JSON.stringify(operational)).not.toMatch(/battery|location|accountNumber/);
    expect((await request(opsApp("viewer"), `/ops/api/runs/${encodeURIComponent(runId)}/offers/offer:unknown`)).status).toBe(404);
  });

  it("proxies only Runner Contributions with service auth and pool filtering", async () => {
    const suffix = crypto.randomUUID();
    let seen = new URL("http://unused");
    let token: string | null = null;
    const contribution = {
      runId: `run:${suffix}`, poolId: `pool:${suffix}`, runnerId: `runner:${suffix}`, amountKobo: 90_000,
      settlementRecordId: `settlement:${suffix}`, dispatchStatus: "completed", platformDeliveryPayableId: null,
      platformDeliveryPayableStatus: null, closedAt: at,
    };
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => {
        if (property === "OPS_ARCHIVE_URL") return "https://archive.example.test";
        if (property === "ARCHIVE_INTERNAL_TOKEN") return "contribution-token";
        if (property === "ARCHIVE_SERVICE") return {
          fetch: async (input: Request | URL, init?: RequestInit) => {
            seen = new URL(input instanceof Request ? input.url : input);
            token = input instanceof Request ? input.headers.get("x-archive-internal") : new Headers(init?.headers).get("x-archive-internal");
            return Response.json({ carts: [], sales: [], runs: [], runnerContributions: [contribution, { ...contribution, runId: `run:other:${suffix}`, poolId: "pool:other" }] });
          },
        } as Fetcher;
        return Reflect.get(target, property, receiver);
      },
    }) as Env;
    expect((await request(opsApp("viewer"), "/ops/api/runner-contributions", { env })).status).toBe(400);
    const response = await request(opsApp("viewer"), `/ops/api/runner-contributions?runnerId=${encodeURIComponent(`runner:${suffix}`)}&poolId=${encodeURIComponent(`pool:${suffix}`)}`, { env });
    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({ items: [contribution], total: 1 });
    expect(seen.pathname).toBe("/participant/history");
    expect(seen.searchParams.get("role")).toBe("runner");
    expect(token).toBe("contribution-token");
  });
});
