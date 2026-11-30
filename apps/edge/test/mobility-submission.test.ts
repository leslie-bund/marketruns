import { describe, expect, it } from "vitest";
import { signSessionToken } from "@market-runs/domain";
import type { Participant } from "@market-runs/proto";
import { createApp } from "../src/app/app.js";
import type { Env } from "../src/config/env.js";
import { coreRegistry } from "../src/registry/index.js";
import { bindings, readJson } from "./helpers.js";

const SECRET = "mobility-submission-session-secret";

function envWith(overrides: Record<string, unknown>): Env {
  return new Proxy(bindings, {
    get: (target, property, receiver) => typeof property === "string" && property in overrides
      ? overrides[property]
      : Reflect.get(target, property, receiver),
  }) as Env;
}

async function bearer(id: string, role: Participant["role"]): Promise<string> {
  const now = Date.now();
  return signSessionToken({ tokenId: `session:${id}:${role}`, participantId: id, role, iat: now, exp: now + 60_000 }, SECRET);
}

async function post(path: string, body: unknown, options: { token?: string; env?: Env } = {}): Promise<Response> {
  return createApp().fetch(new Request(`http://edge${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    body: JSON.stringify(body),
  }), options.env ?? envWith({ IDENTITY_SESSION_SECRET: SECRET }));
}

describe("participant Mobility Verification evidence and revalidation", () => {
  it("submits only for the authenticated Runner, stays pending for Ops, and deduplicates replay", async () => {
    const suffix = crypto.randomUUID();
    const marketId = `Mobility Market ${suffix}`;
    const participantId = `runner:${suffix}`;
    const now = Date.now();
    const registry = coreRegistry(bindings);
    await registry.upsertMarket({ id: marketId, name: marketId, opensAt: "08:00", closesAt: "18:00" });
    const profile: Participant = {
      id: participantId, role: "runner", displayName: "Runner", kycStatus: "verified", idDocumentType: "nin", idDocumentHash: `hash:${suffix}`,
      consumerPolicyVersion: "consumer-refund-v1", consumerPolicyAcceptedAt: now, markets: [marketId], createdAt: now,
      capabilities: [{ participantId, capability: "runner", admission: "admitted", runnerKind: "gig", createdAt: now, updatedAt: now }],
    };
    await registry.saveParticipant(profile);
    await registry.saveParticipantCapability(profile.capabilities![0]!);
    await registry.saveTransportVerificationPolicy({
      marketId, transportMode: "motorcycle", requiresMobilityVerification: true, updatedBy: "ops:test", updatedAt: now,
    });
    const path = `/command/capabilities/${encodeURIComponent(participantId)}/mobility-verification/evidence`;
    const input = { marketId, transportMode: "motorcycle", evidenceRefs: [`evidence:vehicle:${suffix}`] };
    expect((await post(path, input)).status).toBe(401);
    expect((await post(path, input, { token: await bearer("runner:other", "runner") })).status).toBe(403);
    expect((await post(path, { ...input, status: "approved", reviewedBy: participantId }, { token: await bearer(participantId, "runner") })).status).toBe(400);
    expect((await post(path, { ...input, evidenceRefs: [] }, { token: await bearer(participantId, "runner") })).status).toBe(400);
    expect((await post(path, { ...input, transportMode: "walking" }, { token: await bearer(participantId, "runner") })).status).toBe(409);

    const token = await bearer(participantId, "runner");
    const submitted = await post(path, input, { token });
    expect(submitted.status, await submitted.clone().text()).toBe(200);
    const body = await readJson(submitted);
    expect(body.mobilityVerification).toMatchObject({ participantId, transportMode: "motorcycle", status: "pending" });
    expect(JSON.stringify(body)).not.toContain("evidenceRefs");
    const stored = await registry.mobilityVerification(participantId);
    expect(stored).toMatchObject({
      status: "pending", evidenceRefs: input.evidenceRefs, reviewedBy: null, reviewedAt: null, revalidationDueAt: null,
    });
    const replay = await post(path, input, { token });
    expect(replay.status).toBe(200);
    expect((await readJson(replay)).mobilityVerification).toEqual(body.mobilityVerification);
    expect(await registry.listGovernanceAudit("mobility-verification", participantId)).toHaveLength(1);

    const opsEnv = envWith({ OPS_LEGACY_DEV: "true", OPS_LOCAL_DEV: "true", OPS_TOKEN: undefined });
    const approved = await post(`/ops/api/participant-capabilities/${encodeURIComponent(participantId)}/mobility-verification`, {
      transportMode: "motorcycle", status: "approved", evidenceRefs: input.evidenceRefs, revalidationDueAt: Date.now() + 60_000,
    }, { env: opsEnv });
    expect(approved.status).toBe(200);
    const revalidationPath = `/command/capabilities/${encodeURIComponent(participantId)}/mobility-verification/revalidation`;
    const nextEvidence = [`evidence:vehicle:${suffix}:next`];
    const revalidated = await post(revalidationPath, { ...input, evidenceRefs: nextEvidence }, { token });
    expect(revalidated.status).toBe(200);
    expect(await registry.mobilityVerification(participantId)).toMatchObject({
      status: "pending", evidenceRefs: nextEvidence, reviewedBy: null, reviewedAt: null, revalidationDueAt: null,
    });
    const revalidationReplay = await post(revalidationPath, { ...input, evidenceRefs: nextEvidence }, { token });
    expect(revalidationReplay.status).toBe(200);
    expect(await registry.listGovernanceAudit("mobility-verification", participantId)).toHaveLength(3);
    const history = await createApp().fetch(new Request(`http://edge/command/capabilities/${encodeURIComponent(participantId)}/history`, {
      headers: { authorization: `Bearer ${token}` },
    }), envWith({ IDENTITY_SESSION_SECRET: SECRET }));
    expect(history.status).toBe(200);
    expect(JSON.stringify(await readJson(history))).not.toContain("evidenceRefs");
  });
});
