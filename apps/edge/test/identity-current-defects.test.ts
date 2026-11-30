import { describe, expect, it, vi } from "vitest";
import { signSessionToken } from "@market-runs/domain";
import type { Participant } from "@market-runs/proto";
import { createApp } from "../src/app/app.js";
import type { Env } from "../src/config/env.js";
import { participantObjectName } from "../src/do/participant-do.js";
import { STATE_KEY } from "../src/do/state.js";
import { internalPost } from "../src/do/transport.js";
import { MemoryCoreRegistry } from "../src/registry/memory.js";
import { coreRegistry } from "../src/registry/index.js";
import { bindings, readJson } from "./helpers.js";
import { runInDurableObject } from "cloudflare:test";

const SESSION_SECRET = "market-runs-dev-session-secret";

function profile(id: string, role: Participant["role"] = "buyer"): Participant {
  return {
    id,
    role,
    displayName: "Private Profile",
    email: "private@example.com",
    verifiedLegalName: "Private Legal Name",
    kycStatus: "verified",
    idDocumentType: "bvn",
    idDocumentHash: "ab".repeat(32),
    facialCaptureRef: "r2://archive/captures/private.jpg",
    consentAt: 1_761_000_000_000,
    consentVersion: "kyc-onboarding-v1",
    markets: ["Balogun"],
    createdAt: 1_761_000_000_000,
  };
}

async function bearer(participantId: string, role: Participant["role"] = "buyer"): Promise<string> {
  const at = Date.now();
  return signSessionToken({ tokenId: `session-${participantId}`, participantId, role, iat: at, exp: at + 60_000 }, SESSION_SECRET);
}

describe("participant self-profile authorization and minimization", () => {
  it("requires self identity even in explicit header-auth development and omits document/capture secrets", async () => {
    const current = profile("participant-self-minimized");
    await coreRegistry(bindings).saveParticipant(current);

    expect((await createApp().fetch(new Request("http://edge/participants/participant-self-minimized"), bindings)).status).toBe(401);
    const wrong = await createApp().fetch(new Request("http://edge/participants/participant-self-minimized", {
      headers: { "x-participant-id": "participant-other", "x-participant-role": "buyer" },
    }), bindings);
    expect(wrong.status).toBe(403);

    const own = await createApp().fetch(new Request("http://edge/participants/participant-self-minimized", {
      headers: { "x-participant-id": current.id, "x-participant-role": "buyer" },
    }), bindings);
    expect(own.status).toBe(200);
    const participant = (await readJson(own)).participant as Record<string, unknown>;
    expect(participant).toMatchObject({ id: current.id, displayName: current.displayName, kycStatus: "verified" });
    expect(participant.idDocumentHash).toBeUndefined();
    expect(participant.facialCaptureRef).toBeUndefined();
    expect(participant.consentAt).toBeUndefined();
    expect(participant.consentVersion).toBeUndefined();
  });

  it("rejects another participant's Bearer session without exposing whether the profile exists", async () => {
    const current = profile("participant-session-self");
    await coreRegistry(bindings).saveParticipant(current);
    const response = await createApp().fetch(new Request(`http://edge/participants/${current.id}`, {
      headers: { authorization: `Bearer ${await bearer("participant-session-other")}` },
    }), { ...bindings, IDENTITY_SESSION_SECRET: SESSION_SECRET } as Env);
    expect(response.status).toBe(403);
    expect(JSON.stringify(await readJson(response))).not.toContain(current.idDocumentHash);
  });
});

describe("runner pool and legal-name invariants", () => {
  it("does not automatically admit a runner to an internal pool when joining a market", async () => {
    const runner = profile("participant-no-automatic-pool", "runner");
    await coreRegistry(bindings).saveParticipant(runner);
    const joinInternalRunner = vi.spyOn(MemoryCoreRegistry.prototype, "joinInternalRunner");
    try {
      const response = await createApp().fetch(new Request("http://edge/command", {
        method: "POST",
        headers: { "content-type": "application/json", "x-participant-id": runner.id, "x-participant-role": "runner" },
        body: JSON.stringify({ type: "market.joined", market: "Computer Village", participantId: runner.id, role: "runner" }),
      }), bindings);
      expect(response.status).toBe(200);
      expect(joinInternalRunner).not.toHaveBeenCalled();
      expect(await coreRegistry(bindings).isInternalRunner("Computer Village", runner.id)).toBe(false);
    } finally {
      joinInternalRunner.mockRestore();
    }
  });

  it("converges display-name edits without changing legal name or KYC status", async () => {
    const current = profile("participant-display-name-convergence");
    await coreRegistry(bindings).saveParticipant(current);
    const stub = bindings.PARTICIPANT_DO.get(bindings.PARTICIPANT_DO.idFromName(participantObjectName(current.id)));
    await runInDurableObject(stub, async (_instance, state) => { await state.storage.put(STATE_KEY, current); });
    const env = { ...bindings, IDENTITY_INTERNAL_TOKEN: "profile-internal-token" } as Env;
    const response = await createApp().fetch(new Request("http://edge/internal/identity/profile", {
      method: "POST",
      headers: { "content-type": "application/json", "x-identity-internal": "profile-internal-token" },
      body: JSON.stringify({ participantId: current.id, displayName: "Chosen Display Name" }),
    }), env);
    expect(response.status).toBe(200);
    const recorded = (await readJson(response)).participant as Participant;
    expect(recorded.displayName).toBe("Chosen Display Name");
    expect(recorded.verifiedLegalName).toBe(current.verifiedLegalName);
    expect(recorded.kycStatus).toBe("verified");
    expect((await coreRegistry(bindings).participant(current.id))?.displayName).toBe("Chosen Display Name");
  });

  it("never replaces a verified legal name during idempotent KYC reconciliation", async () => {
    const participantId = "participant-write-once-legal-name";
    const stub = bindings.PARTICIPANT_DO.get(bindings.PARTICIPANT_DO.idFromName(participantObjectName(participantId)));
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.put(STATE_KEY, { ...profile(participantId), kycStatus: "pending", verifiedLegalName: undefined });
    });
    expect((await stub.fetch(internalPost("/kyc", { participantId, verifiedLegalName: "Original Legal Name" }))).status).toBe(200);
    const changed = await stub.fetch(internalPost("/kyc", { participantId, verifiedLegalName: "Replacement Legal Name" }));
    expect(changed.status).toBe(200);
    expect(((await readJson(changed)).participant as Participant).verifiedLegalName).toBe("Original Legal Name");
  });
});
