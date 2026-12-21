import { runInDurableObject } from "cloudflare:test";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { signSessionToken, verifySessionToken } from "@market-runs/domain";
import type { Participant, ParticipantCapability, RunnerReferralCode, TransportMode } from "@market-runs/proto";
import { createApp } from "../src/app/app.js";
import type { Env } from "../src/config/env.js";
import { participant, requireRunnerEligibility } from "../src/app/middleware/participant.js";
import { participantObjectName } from "../src/do/participant-do.js";
import { STATE_KEY } from "../src/do/state.js";
import { internalPost } from "../src/do/transport.js";
import { coreRegistry } from "../src/registry/index.js";
import { bindings, ensureTestDictionaryStore, readJson } from "./helpers.js";

const BASE = "http://edge";
const SESSION_SECRET = "market-runs-dev-session-secret";
let sequence = 0;
const ASSOCIATION_ID = "association:participant-capability-tests";
const POOL_ID = "pool:participant-capability-tests";
const MARKET = "Participant Capability Test Market";

function unique(label: string): string {
  sequence += 1;
  return `participant-capability-${label}-${sequence}`;
}

function envWith(overrides: Record<string, unknown>): Env {
  return new Proxy(bindings, {
    get: (target, property, receiver) => typeof property === "string" && property in overrides
      ? overrides[property]
      : Reflect.get(target, property, receiver),
  }) as Env;
}

const opsEnv = () => envWith({ OPS_LEGACY_DEV: "true", OPS_LOCAL_DEV: "true", OPS_TOKEN: undefined });

function capability(participantId: string, kind: ParticipantCapability["capability"], runnerKind?: "internal" | "gig"): ParticipantCapability {
  const at = Date.now();
  return {
    participantId, capability: kind, admission: "admitted",
    ...(kind === "runner" ? { runnerKind: runnerKind ?? "gig" } : {}), createdAt: at, updatedAt: at,
  };
}

function profile(id: string, role: Participant["role"], capabilities?: ParticipantCapability[]): Participant {
  const at = Date.now();
  return {
    id, role, displayName: "Capability Test", email: "capability@example.com", verifiedLegalName: "Capability Legal Name",
    kycStatus: "verified", idDocumentType: "bvn", idDocumentHash: "ab".repeat(32),
    consumerPolicyAcceptedAt: at, consumerPolicyVersion: "consumer-refund-v1", markets: [MARKET],
    ...(capabilities ? { capabilities } : {}), createdAt: at,
  };
}

async function seed(current: Participant): Promise<void> {
  await coreRegistry(bindings).upsertMarket({ id: MARKET, name: MARKET, opensAt: "08:00", closesAt: "18:00" });
  await coreRegistry(bindings).saveParticipant(current);
  const stub = bindings.PARTICIPANT_DO.get(bindings.PARTICIPANT_DO.idFromName(participantObjectName(current.id)));
  await runInDurableObject(stub, async (_instance, state) => { await state.storage.put(STATE_KEY, current); });
}

async function post(path: string, body: unknown, id?: string, role?: Participant["role"], env: Env = bindings): Promise<Response> {
  return createApp().fetch(new Request(`${BASE}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(id && role ? { "x-participant-id": id, "x-participant-role": role } : {}),
    },
    body: JSON.stringify(body),
  }), env);
}

async function get(path: string, id?: string, role?: Participant["role"], env: Env = bindings): Promise<Response> {
  return createApp().fetch(new Request(`${BASE}${path}`, {
    headers: id && role ? { "x-participant-id": id, "x-participant-role": role } : {},
  }), env);
}

async function bearer(id: string, role: Participant["role"]): Promise<string> {
  const at = Date.now();
  return signSessionToken({ tokenId: `session-${id}-${role}`, participantId: id, role, iat: at, exp: at + 60_000 }, SESSION_SECRET);
}

async function seedInternalRunner(id: string, role: "seller" | "runner" = "seller", runnerKind: "internal" | "gig" = "internal") {
  const current = profile(id, role, [capability(id, "buyer"), capability(id, "seller"), capability(id, "runner", runnerKind)]);
  await seed(current);
  if (runnerKind === "internal") {
    const at = Date.now();
    await coreRegistry(bindings).saveRiderAssociation({
      id: ASSOCIATION_ID, legalName: "Contracted Riders", contractRef: "contract:participant-capability-tests", status: "contracted",
      contactName: "Ops Contact", contactPhone: "+2348000000000", createdAt: at, updatedAt: at,
    });
    await coreRegistry(bindings).saveInternalRunnerApplication({
      id: `application:${id}`, participantId: id, riderAssociationId: ASSOCIATION_ID, marketId: MARKET, status: "approved",
      evidenceRefs: ["evidence:application"], submittedAt: at, reviewedBy: "ops:test", reviewedAt: at,
    });
    await coreRegistry(bindings).saveInternalRunnerPool({
      id: POOL_ID, marketId: MARKET, riderAssociationId: ASSOCIATION_ID, name: "Participant Capability Test Pool", active: true,
      approvedBy: "ops:test", approvedAt: at, createdAt: at, updatedAt: at,
    });
    await coreRegistry(bindings).saveRunnerPoolMembership({
      poolId: POOL_ID, marketId: MARKET, runnerId: id, active: true, joinedAt: at,
    });
  }
  return current;
}

function eligibilityApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", participant());
  app.post("/", async (c) => {
    const input = await c.req.json() as { marketId: string; transportMode?: TransportMode };
    const denied = await requireRunnerEligibility(c, input.marketId, input.transportMode);
    return denied ?? c.json({ eligible: true });
  });
  return app;
}

async function eligibility(id: string, transportMode?: TransportMode): Promise<Response> {
  return eligibilityApp().fetch(new Request("http://edge/", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${await bearer(id, "runner")}` },
    body: JSON.stringify({ marketId: MARKET, ...(transportMode ? { transportMode } : {}) }),
  }), envWith({ IDENTITY_SESSION_SECRET: SESSION_SECRET }));
}

describe("Participant verification and direct capability activation", () => {
  it("keeps pending identity without capabilities and derives Buyer plus direct Seller after verified KYC", async () => {
    const id = unique("pending-default");
    const stub = bindings.PARTICIPANT_DO.get(bindings.PARTICIPANT_DO.idFromName(participantObjectName(id)));
    const command = {
      type: "participant.onboarded", participantId: id, role: "seller", displayName: "Pending Seller", email: "pending@example.com",
      consentAt: Date.now(), consentVersion: "kyc-onboarding-v1", consumerPolicyVersion: "consumer-refund-v1",
      idDocumentType: "bvn", idDocument: "12345678901", market: MARKET,
    };
    const response = await runInDurableObject(stub, async (instance) => {
      (instance as unknown as { env: Env }).env = envWith({ EDGE_ENV: "production", ALLOW_HEADER_AUTH: "false", ID_DOCUMENT_HMAC_SECRET: "document-secret" });
      return instance.fetch(internalPost("/onboard", command));
    });
    expect(response.status).toBe(200);
    const pending = (await readJson(response)).participant as Participant;
    expect(pending.kycStatus).toBe("pending");
    expect(pending.capabilities).toBeUndefined();

    const reconciled = await stub.fetch(internalPost("/kyc", { participantId: id, verifiedLegalName: "Verified Seller" }));
    expect(reconciled.status).toBe(200);
    const verified = (await readJson(reconciled)).participant as Participant;
    expect(verified.capabilities).toEqual(expect.arrayContaining([
      expect.objectContaining({ capability: "buyer", admission: "admitted" }),
      expect.objectContaining({ capability: "seller", admission: "admitted" }),
    ]));
  });

  it("activates Seller directly and idempotently without pool membership", async () => {
    const id = unique("direct-seller");
    await seed(profile(id, "buyer", [capability(id, "buyer")]));
    const input = { participantId: id, capability: "seller", marketId: MARKET };
    const first = await post("/command/capabilities/activate", input, id, "buyer");
    expect(first.status).toBe(200);
    const selected = (await readJson(first)).participant as Participant;
    expect(selected.role).toBe("seller");
    expect(selected.capabilities).toEqual(expect.arrayContaining([
      expect.objectContaining({ capability: "buyer" }), expect.objectContaining({ capability: "seller" }),
    ]));
    expect(JSON.stringify(selected)).not.toContain("poolSettlementAccount");
    expect((await post("/command/capabilities/activate", input, id, "seller")).status).toBe(200);
    expect(await coreRegistry(bindings).activeRunnerPool(MARKET, id)).toBeNull();
    const history = await coreRegistry(bindings).participantCapabilityHistory(id);
    expect(history.filter((entry) => entry.capability === "seller" && entry.action === "admitted")).toHaveLength(1);
  });

  it("rejects forged and stale session roles against the durable active capability", async () => {
    const id = unique("stale-role");
    await seed(profile(id, "buyer", [capability(id, "buyer")]));
    const token = await bearer(id, "seller");
    const entry = await ensureTestDictionaryStore(MARKET);
    const forgedWithSession = await createApp().fetch(new Request(`${BASE}/command`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ type: "store.registered", market: MARKET, storeId: `store:${id}`, name: "Forged", exchangePoint: "Stall 1", shopItemDictionaryIds: [entry.id] }),
    }), envWith({ IDENTITY_SESSION_SECRET: SESSION_SECRET }));
    expect(forgedWithSession.status).toBe(403);

    expect((await post("/command/capabilities/activate", { participantId: id, capability: "seller", marketId: MARKET }, id, "buyer")).status).toBe(200);
    const entry = await ensureTestDictionaryStore(MARKET);
    const stale = await createApp().fetch(new Request(`${BASE}/command`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${await bearer(id, "buyer")}` },
      body: JSON.stringify({
        type: "intent.posted", intentId: `intent:${id}`, market: MARKET, shopItemDictionaryId: entry.id, quantity: 1, unit: "kg",
        priceBand: { minKobo: 100_000, maxKobo: 120_000 },
      }),
    }), envWith({ IDENTITY_SESSION_SECRET: SESSION_SECRET }));
    expect(stale.status).toBe(403);
  });

  it("returns an identity-issued session for the authorized active capability", async () => {
    const id = unique("selected-session");
    await seed(profile(id, "buyer", [capability(id, "buyer")]));
    const token = await bearer(id, "seller");
    let request: { participantId?: string; role?: string; internalToken?: string } = {};
    const env = envWith({
      IDENTITY_SESSION_SECRET: SESSION_SECRET,
      IDENTITY_INTERNAL_TOKEN: "internal-capability-token",
      IDENTITY_SERVICE: {
        fetch: async (input: Request | URL, init?: RequestInit) => {
          request = JSON.parse(String(init?.body));
          request.internalToken = new Headers(init?.headers).get("x-identity-internal") ?? undefined;
          return Response.json({ session: { token, tokenId: `selected-${id}`, expiresAt: Date.now() + 60_000 } });
        },
      },
    });
    const response = await createApp().fetch(new Request(`${BASE}/command/capabilities/activate`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await bearer(id, "buyer")}` },
      body: JSON.stringify({ participantId: id, capability: "seller", marketId: MARKET }),
    }), env);
    expect(response.status).toBe(200);
    expect(request).toMatchObject({ participantId: id, role: "seller", internalToken: "internal-capability-token" });
    const session = (await readJson(response)).session as { token: string };
    const verified = await verifySessionToken(session.token, SESSION_SECRET);
    expect(verified.ok && verified.payload.role).toBe("seller");
  });
});

describe("Runner admission, switching, and mobility", () => {
  it("admits Gig Runner without association or pool and requires mobility only for classified transport", async () => {
    const id = unique("gig-runner");
    await seed(profile(id, "buyer", [capability(id, "buyer")]));
    const activated = await post("/command/capabilities/activate", {
      participantId: id, capability: "runner", runnerKind: "gig", transportMode: "walking", marketId: MARKET,
    }, id, "buyer");
    expect(activated.status).toBe(200);
    expect(await coreRegistry(bindings).activeRunnerPool(MARKET, id)).toBeNull();
    expect((await coreRegistry(bindings).mobilityVerification(id))?.status).toBe("not-required");
    expect((await eligibility(id, "walking")).status).toBe(200);

    await coreRegistry(bindings).saveTransportVerificationPolicy({
      marketId: MARKET, transportMode: "walking", requiresMobilityVerification: true, updatedBy: "ops:test", updatedAt: Date.now(),
    });
    const requiredDespiteNotRequired = await eligibility(id, "walking");
    expect(requiredDespiteNotRequired.status).toBe(403);
    expect((await readJson(requiredDespiteNotRequired)).error).toBe("mobility-verification-required");
    await coreRegistry(bindings).saveTransportVerificationPolicy({
      marketId: MARKET, transportMode: "walking", requiresMobilityVerification: false, updatedBy: "ops:test", updatedAt: Date.now(),
    });

    await coreRegistry(bindings).saveTransportVerificationPolicy({
      marketId: MARKET, transportMode: "motorcycle", requiresMobilityVerification: true, updatedBy: "ops:test", updatedAt: Date.now(),
    });
    expect((await post("/command/capabilities/activate", {
      participantId: id, capability: "runner", runnerKind: "gig", transportMode: "motorcycle", marketId: MARKET,
    }, id, "runner")).status).toBe(200);
    expect((await coreRegistry(bindings).mobilityVerification(id))?.status).toBe("pending");
    expect((await eligibility(id, "motorcycle")).status).toBe(403);
    expect((await readJson(await eligibility(id, "motorcycle"))).error).toBe("mobility-verification-required");

    const approved = await post(`/ops/api/participant-capabilities/${id}/mobility-verification`, {
      transportMode: "motorcycle", status: "approved", evidenceRefs: ["evidence:vehicle"], revalidationDueAt: Date.now() + 60_000,
    }, undefined, undefined, opsEnv());
    expect(approved.status).toBe(200);
    expect((await eligibility(id, "motorcycle")).status).toBe(200);

    const current = await coreRegistry(bindings).mobilityVerification(id);
    await coreRegistry(bindings).saveMobilityVerification({ ...current!, revalidationDueAt: Date.now() - 1, updatedAt: Date.now() });
    const expired = await eligibility(id, "motorcycle");
    expect(expired.status).toBe(403);
    expect((await readJson(expired)).error).toBe("mobility-revalidation-required");
  });

  it("requires reviewed Internal admission and restricts Seller to Runner switching to the exact active pool", async () => {
    const gig = unique("gig-no-switch");
    await seedInternalRunner(gig, "seller", "gig");
    const denied = await post("/command/capabilities/switch", {
      participantId: gig, from: "seller", to: "runner", marketId: MARKET, internalRunnerPoolId: POOL_ID,
    }, gig, "seller");
    expect(denied.status).toBe(403);
    expect((await coreRegistry(bindings).participant(gig))?.role).toBe("seller");

    const internal = unique("internal-switch");
    await seedInternalRunner(internal);
    const wrongPool = await post("/command/capabilities/switch", {
      participantId: internal, from: "seller", to: "runner", marketId: MARKET, internalRunnerPoolId: "pool:other",
    }, internal, "seller");
    expect(wrongPool.status).toBe(403);
    const switched = await post("/command/capabilities/switch", {
      participantId: internal, from: "seller", to: "runner", marketId: MARKET, internalRunnerPoolId: POOL_ID,
    }, internal, "seller");
    expect(switched.status).toBe(200);
    expect((await readJson(switched)).participant.role).toBe("runner");
    const back = await post("/command/capabilities/switch", {
      participantId: internal, from: "runner", to: "seller", marketId: MARKET, internalRunnerPoolId: POOL_ID,
    }, internal, "runner");
    expect(back.status).toBe(200);
    expect((await coreRegistry(bindings).participant(internal))?.role).toBe("seller");
  });

  it("does not let direct activation bypass Internal Runner admission", async () => {
    const id = unique("internal-unapproved");
    await seed(profile(id, "buyer", [capability(id, "buyer")]));
    const response = await post("/command/capabilities/activate", {
      participantId: id, capability: "runner", runnerKind: "internal", transportMode: "walking", marketId: MARKET,
    }, id, "buyer");
    expect(response.status).toBe(403);
    expect((await readJson(response)).error).toBe("internal-runner-admission-required");
    expect((await coreRegistry(bindings).participant(id))?.capabilities?.some((entry) => entry.capability === "runner")).toBe(false);
  });
});

describe("participant Internal Runner Applications", () => {
  it("creates and submits only the authenticated Participant's application into the existing Ops review queue", async () => {
    const id = unique("internal-application");
    const other = unique("internal-application-other");
    await seed(profile(id, "buyer", [capability(id, "buyer")]));
    await seed(profile(other, "buyer", [capability(other, "buyer")]));
    const registry = coreRegistry(bindings);
    const associationId = `association:${id}`;
    await registry.saveRiderAssociation({
      id: associationId, legalName: "Applicant Riders", contractRef: `contract:${id}`, status: "contracted",
      contactName: "Coordinator", contactPhone: "+2348000000000", createdAt: Date.now(), updatedAt: Date.now(),
    });
    const applicationId = `application:${id}`;
    const input = { applicationId, marketId: MARKET, riderAssociationId: associationId, evidenceRefs: [`evidence:${id}`] };
    const path = `/command/capabilities/${encodeURIComponent(id)}/internal-runner-applications`;
    const submit = (body: unknown, participantId?: string) => createApp().fetch(new Request(`${BASE}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(participantId ? { authorization: `Bearer ${participantId}` } : {}),
      },
      body: JSON.stringify(body),
    }), envWith({ IDENTITY_SESSION_SECRET: SESSION_SECRET }));

    expect((await submit(input)).status).toBe(401);
    expect((await submit(input, await bearer(other, "buyer"))).status).toBe(403);
    const created = await submit(input, await bearer(id, "buyer"));
    expect(created.status, await created.clone().text()).toBe(201);
    expect((await readJson(created)).application).toMatchObject({
      id: applicationId, participantId: id, marketId: MARKET, riderAssociationId: associationId, status: "pending",
    });
    expect((await submit(input, await bearer(id, "buyer"))).status).toBe(200);
    expect((await submit({ ...input, evidenceRefs: ["evidence:replacement"] }, await bearer(id, "buyer"))).status).toBe(409);

    const queue = await createApp().fetch(new Request(`${BASE}/ops/api/internal-runner-applications?marketId=${encodeURIComponent(MARKET)}&status=pending`), opsEnv());
    expect(queue.status).toBe(200);
    expect((await readJson(queue)).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: applicationId, participantId: id, status: "pending" }),
    ]));
    expect(await registry.listGovernanceAudit("internal-runner-application", applicationId)).toHaveLength(1);
  });
});

describe("referral, suspension, and private history", () => {
  it("issues and reads one self-only code per eligible Internal Runner, then refuses suspended Runners", async () => {
    const referrer = unique("code-issuer");
    await seedInternalRunner(referrer, "runner");
    const other = unique("code-wrong-owner");
    await seed(profile(other, "buyer", [capability(other, "buyer")]));
    const path = `/command/capabilities/${referrer}/referral-code`;
    expect((await get(`${path}?marketId=${encodeURIComponent(MARKET)}`, referrer, "runner")).status).toBe(404);
    expect((await get(`${path}?marketId=${encodeURIComponent(MARKET)}`)).status).toBe(401);
    expect((await get(`${path}?marketId=${encodeURIComponent(MARKET)}`, other, "buyer")).status).toBe(403);
    expect((await post(path, { marketId: MARKET }, other, "buyer")).status).toBe(403);

    const issuedResponse = await post(path, { marketId: MARKET }, referrer, "runner");
    expect(issuedResponse.status).toBe(200);
    const issued = (await readJson(issuedResponse)).referralCode as RunnerReferralCode;
    expect(issued.code).toMatch(/^MR-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{20}$/);
    expect(issued.runnerId).toBe(referrer);
    const replay = await post(path, { marketId: MARKET }, referrer, "runner");
    expect((await readJson(replay)).referralCode).toEqual(issued);
    const own = await get(`${path}?marketId=${encodeURIComponent(MARKET)}`, referrer, "runner");
    expect((await readJson(own)).referralCode).toEqual(issued);

    const gig = unique("gig-code");
    await seedInternalRunner(gig, "runner", "gig");
    expect((await post(`/command/capabilities/${gig}/referral-code`, { marketId: MARKET }, gig, "runner")).status).toBe(403);
    expect((await post(`/ops/api/participant-capabilities/${referrer}/capabilities/runner/suspension`, { reason: "review" }, undefined, undefined, opsEnv())).status).toBe(200);
    expect((await get(`${path}?marketId=${encodeURIComponent(MARKET)}`, referrer, "runner")).status).toBe(403);
    expect((await post(path, { marketId: MARKET }, referrer, "runner")).status).toBe(403);

    const seller = unique("suspended-referrer-seller");
    await seed(profile(seller, "buyer", [capability(seller, "buyer")]));
    const refused = await post("/command/capabilities/activate", {
      participantId: seller, capability: "seller", marketId: MARKET, referralCode: issued.code, referrerRunnerId: referrer,
    }, seller, "buyer");
    expect(refused.status).toBe(400);
    expect((await readJson(refused)).error).toBe("invalid-referral");
    expect(await coreRegistry(bindings).sellerReferral(seller)).toBeNull();
  });

  it("attributes Seller onboarding only to the issued code owner and preserves write-once replay", async () => {
    const referrer = unique("referrer");
    await seedInternalRunner(referrer, "runner");
    const otherReferrer = unique("other-referrer");
    await seedInternalRunner(otherReferrer, "runner");
    const issued = (await readJson(await post(`/command/capabilities/${referrer}/referral-code`, { marketId: MARKET }, referrer, "runner"))).referralCode as RunnerReferralCode;
    const otherIssued = (await readJson(await post(`/command/capabilities/${otherReferrer}/referral-code`, { marketId: MARKET }, otherReferrer, "runner"))).referralCode as RunnerReferralCode;
    const at = Date.now();
    await coreRegistry(bindings).savePoolSettlementAccount({
      id: `account:${referrer}`, poolId: POOL_ID, bankCode: "001", accountNumber: "0123456789",
      accountName: "Pool Only", resolvedAt: at, createdBy: "ops:test", createdAt: at,
    });
    const seller = unique("referred-seller");
    await seed(profile(seller, "buyer", [capability(seller, "buyer")]));
    const arbitrary = await post("/command/capabilities/activate", {
      participantId: seller, capability: "seller", marketId: MARKET, referralCode: `REF:${referrer}`, referrerRunnerId: referrer,
    }, seller, "buyer");
    expect(arbitrary.status).toBe(400);
    const unissued = await post("/command/capabilities/activate", {
      participantId: seller, capability: "seller", marketId: MARKET, referralCode: "MR-ABCDEFGHJKLMNPQRSTUV", referrerRunnerId: referrer,
    }, seller, "buyer");
    expect(unissued.status).toBe(400);
    expect((await readJson(unissued)).error).toBe("invalid-referral");
    const wrongOwner = await post("/command/capabilities/activate", {
      participantId: seller, capability: "seller", marketId: MARKET, referralCode: issued.code, referrerRunnerId: otherReferrer,
    }, seller, "buyer");
    expect(wrongOwner.status).toBe(400);
    expect(await coreRegistry(bindings).sellerReferral(seller)).toBeNull();

    const input = { participantId: seller, capability: "seller", marketId: MARKET, referralCode: issued.code, referrerRunnerId: referrer };
    const response = await post("/command/capabilities/activate", input, seller, "buyer");
    expect(response.status).toBe(200);
    expect(JSON.stringify(await readJson(response))).not.toContain("0123456789");
    expect(await coreRegistry(bindings).sellerReferral(seller)).toMatchObject({ referrerRunnerId: referrer, referralCode: issued.code });
    expect((await post("/command/capabilities/activate", input, seller, "seller")).status).toBe(200);
    const changed = await post("/command/capabilities/activate", {
      ...input, referralCode: otherIssued.code, referrerRunnerId: otherReferrer,
    }, seller, "seller");
    expect(changed.status).toBe(409);

    const self = unique("self-referral");
    await seed(profile(self, "buyer", [capability(self, "buyer")]));
    expect((await post("/command/capabilities/activate", {
      participantId: self, capability: "seller", marketId: MARKET, referralCode: "MR-ABCDEFGHJKLMNPQRSTUV", referrerRunnerId: self,
    }, self, "buyer")).status).toBe(409);
  });

  it("suspends capabilities independently, records append-only history, and keeps reads self-only", async () => {
    const id = unique("independent-suspension");
    await seed(profile(id, "buyer", [capability(id, "buyer"), capability(id, "seller")]));
    const suspended = await post(`/ops/api/participant-capabilities/${id}/capabilities/seller/suspension`, { reason: "review" }, undefined, undefined, opsEnv());
    expect(suspended.status).toBe(200);
    const capabilities = await coreRegistry(bindings).participantCapabilities(id);
    expect(capabilities.find((entry) => entry.capability === "seller")?.suspendedAt).toBeDefined();
    expect(capabilities.find((entry) => entry.capability === "buyer")?.suspendedAt == null).toBe(true);
    expect((await post(`/ops/api/participant-capabilities/${id}/capabilities/seller/suspension`, { reason: "different retry" }, undefined, undefined, opsEnv())).status).toBe(200);
    expect((await coreRegistry(bindings).participantCapabilityHistory(id)).filter((entry) => entry.action === "suspended")).toHaveLength(1);

    const own = await createApp().fetch(new Request(`${BASE}/command/capabilities/${id}/history`, {
      headers: { "x-participant-id": id, "x-participant-role": "buyer" },
    }), bindings);
    expect(own.status).toBe(200);
    expect(JSON.stringify(await readJson(own))).not.toContain("evidenceRefs");
    const other = await createApp().fetch(new Request(`${BASE}/command/capabilities/${id}/history`, {
      headers: { "x-participant-id": unique("other"), "x-participant-role": "buyer" },
    }), bindings);
    expect(other.status).toBe(403);

    const restored = await post(`/ops/api/participant-capabilities/${id}/capabilities/seller/restoration`, {}, undefined, undefined, opsEnv());
    expect(restored.status).toBe(200);
    expect((await coreRegistry(bindings).participantCapabilityHistory(id)).some((entry) => entry.action === "restored")).toBe(true);
  });

  it("rejects a live Bearer session immediately when its active capability is suspended", async () => {
    const id = unique("suspended-session");
    await seed(profile(id, "seller", [capability(id, "buyer"), capability(id, "seller")]));
    expect((await post(`/ops/api/participant-capabilities/${id}/capabilities/seller/suspension`, { reason: "fraud review" }, undefined, undefined, opsEnv())).status).toBe(200);
    const entry = await ensureTestDictionaryStore(MARKET);
    const response = await createApp().fetch(new Request(`${BASE}/command`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await bearer(id, "seller")}` },
      body: JSON.stringify({
        type: "store.registered", market: MARKET, storeId: `store:${id}`, name: "Suspended", exchangePoint: "Stall 1", shopItemDictionaryIds: [entry.id],
      }),
    }), envWith({ IDENTITY_SESSION_SECRET: SESSION_SECRET }));
    expect(response.status).toBe(403);
    expect((await readJson(response)).error).toBe("capability-suspended");
  });
});
