import { describe, expect, it } from "vitest";
import { verifySessionToken } from "@market-runs/domain";
import { BIOMETRIC_CONSENT_VERSION } from "@market-runs/proto";
import { createIdentityApp } from "../src/app.js";
import { createMemoryStore } from "../src/dev-store.js";
import { StubFaceVerifier } from "../src/face-verifier.js";
import type { Env } from "../src/env.js";

const INTERNAL_TOKEN = "capability-session-internal-token";
const SESSION_SECRET = "capability-session-secret-at-least-32-characters";
const IMAGE = Buffer.alloc(256, 7).toString("base64");
const FRAMES = Array.from({ length: 7 }, (_, index) => Buffer.alloc(32, index + 1).toString("base64"));

function fixture(production = false) {
  const store = createMemoryStore();
  const app = createIdentityApp({ store, faceVerifier: new StubFaceVerifier(), passkeyVerifier: null });
  const env = {
    IDENTITY_ENV: production ? "production" : "development",
    IDENTITY_INTERNAL_TOKEN: INTERNAL_TOKEN,
    IDENTITY_SESSION_SECRET: SESSION_SECRET,
    IDENTITY_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
  } as Env;
  const call = (path: string, body: unknown, token = INTERNAL_TOKEN) => app.fetch(new Request(`http://identity.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-identity-internal": token } : {}) },
    body: JSON.stringify(body),
  }), env);
  return { store, call };
}

async function enroll(call: ReturnType<typeof fixture>["call"], participantId: string) {
  const proof = await call("/auth/enrollment-proof", {
    participantId, role: "buyer", displayName: "Amina", kycStatus: "verified",
  });
  expect(proof.status).toBe(200);
  const enrollmentProof = (await proof.json() as { enrollmentProof: string }).enrollmentProof;
  const response = await call("/auth/face/enroll", {
    participantId, enrollmentProof, image: IMAGE, livenessImages: FRAMES,
    consent: { version: BIOMETRIC_CONSENT_VERSION, granted: true, grantedAt: Date.now() },
  });
  expect(response.status).toBe(200);
}

describe("authorized capability session selection", () => {
  it("uses the server-selected active role for subsequent face login", async () => {
    const { store, call } = fixture();
    await enroll(call, "participant-capability-session");
    const response = await call("/internal/capability-session", { participantId: "participant-capability-session", role: "seller" });
    expect(response.status).toBe(200);
    const body = await response.json() as { session: { token: string } };
    const verified = await verifySessionToken(body.session.token, SESSION_SECRET);
    expect(verified.ok && verified.payload.role).toBe("seller");
    expect(verified.ok && verified.payload.participantId).toBe("participant-capability-session");
    expect(store.participants.get("participant-capability-session")?.role).toBe("seller");

    const login = await call("/auth/face/verify", {
      participantId: "participant-capability-session", image: IMAGE, livenessImages: FRAMES,
      consent: { version: BIOMETRIC_CONSENT_VERSION, granted: true, grantedAt: Date.now() },
    });
    expect(login.status).toBe(200);
    const loginBody = await login.json() as { session: { token: string } };
    const loginToken = await verifySessionToken(loginBody.session.token, SESSION_SECRET);
    expect(loginToken.ok && loginToken.payload.role).toBe("seller");
  });

  it("requires internal authentication and both document and face verification", async () => {
    const { store, call } = fixture();
    await store.putIdentityParticipant({
      participantId: "participant-pending-selection", role: "buyer", displayName: "Pending", verifiedLegalName: null,
      kycStatus: "pending", createdAt: new Date(), updatedAt: new Date(),
    });
    expect((await call("/internal/capability-session", { participantId: "participant-pending-selection", role: "seller" })).status).toBe(403);
    expect((await call("/internal/capability-session", { participantId: "participant-pending-selection", role: "seller" }, "wrong")).status).toBe(403);
    await store.putIdentityParticipant({
      participantId: "participant-document-only", role: "buyer", displayName: "Document Only", verifiedLegalName: "Legal Name",
      kycStatus: "verified", createdAt: new Date(), updatedAt: new Date(),
    });
    expect((await call("/internal/capability-session", { participantId: "participant-document-only", role: "seller" })).status).toBe(403);

    await enroll(call, "participant-verified-selection");
    await store.upsertFaceEnrollment({
      ...store.enrollments.get("participant-verified-selection")!,
      participantId: "participant-verified-selection",
    });
    expect((await call("/internal/capability-session", { participantId: "participant-verified-selection", role: "runner" })).status).toBe(200);
    expect(store.sessions.size).toBe(2);
  });

  it("never issues a production capability session to pending or preverified identity", async () => {
    const { store, call } = fixture(true);
    for (const [participantId, kycStatus] of [["participant-pending-production", "pending"], ["participant-preverified-production", "preverified"]] as const) {
      await store.putIdentityParticipant({
        participantId, role: "buyer", displayName: participantId, verifiedLegalName: null,
        kycStatus, createdAt: new Date(), updatedAt: new Date(),
      });
      const response = await call("/internal/capability-session", { participantId, role: "seller" });
      expect(response.status).toBe(403);
    }
    expect(store.sessions.size).toBe(0);
  });
});
