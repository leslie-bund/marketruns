import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveIntegrationDatabase } from "@market-runs/test-db";
import { BIOMETRIC_CONSENT_VERSION } from "@market-runs/proto";
import { createIdentityApp } from "../src/app.js";
import { createMemoryCaptureStore } from "../src/capture-store.js";
import { createDatabase } from "../src/db.js";
import { createDrizzleStore } from "../src/store.js";
import { StubFaceVerifier } from "../src/face-verifier.js";
import { SmileIdClient, SmileIdFaceVerifier, type SmileIdConfig } from "../src/smileid/index.js";
import { identityAccessProofs } from "../../../infra/drizzle/schema.js";
import worker from "../src/index.js";

const CONFIG: SmileIdConfig = {
  partnerId: "1234", apiKey: "test-api-key", environment: "sandbox", baseUrl: "https://testapi.smileidentity.com",
  callbackUrl: "https://edge.marketruns.test/callbacks/smileid", privacyNoticeUrl: "https://example.com/privacy",
};
const userDetails = { givenNames: "Amina Fatou", lastName: "Clearwater", email: "amina.clearwater@example.com" };
const identityDocument = { country: "NG", idType: "BVN" as const, idNumber: "12345678901" };
const sealedJob = {
  headers: { "smileid-token": "sdk-capture-jwt", "smileid-source-sdk": "react-native", "smileid-source-sdk-version": "12.4.1" },
  encryptedPackage: "ab".repeat(64), packageNonce: "01".repeat(12), packageTag: "23".repeat(16),
  capturedAt: "2026-12-05T10:00:00.000Z",
};
const cleanup = `TRUNCATE identity_access_proofs, biometric_consent_receipts, face_auth_jobs, face_enrollments,
  device_credentials, auth_sessions, face_auth_attempts, device_reset_requests, identity_participants CASCADE`;

let url: string;
beforeAll(async () => {
  url = await resolveIntegrationDatabase({ envVar: "IDENTITY_TEST_DATABASE_URL" });
}, 6 * 60_000);

describe("Identity public API against Docker Postgres", () => {
  let client: ReturnType<typeof createDatabase>["client"];
  beforeAll(() => {
    client = createDatabase({ DATABASE_URL: url }).client;
  });
  afterAll(async () => {
    await client.unsafe(cleanup);
    await client.end();
  });

  it("shares one pending job across concurrent enrollment submissions", async () => {
    const { db } = createDatabase({ DATABASE_URL: url });
    let providerSubmissions = 0;
    const fetchImpl = (async () => {
      providerSubmissions += 1;
      return Response.json({ job_id: `job_${providerSubmissions}`, user_id: "p-1" }, { status: 202 });
    }) as typeof fetch;
    const local = new StubFaceVerifier();
    local.prepareEnrollment = async (image) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { embedding: Array.from({ length: 512 }, () => 0), modelVersion: "local", image };
    };
    const app = createIdentityApp({
      store: createDrizzleStore(db),
      faceVerifier: new SmileIdFaceVerifier(new SmileIdClient(CONFIG, fetchImpl)),
      localFaceVerifier: local,
      captureStore: createMemoryCaptureStore(),
      passkeyVerifier: null,
    });
    const call = (path: string, body: unknown) => app.fetch(new Request(`http://identity.test${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }), {});
    await client.unsafe(cleanup);
    const proofResponse = await call("/auth/enrollment-proof", {
      participantId: "p-1", role: "buyer", displayName: "Amina", kycStatus: "pending",
    });
    const { enrollmentProof } = await proofResponse.json() as { enrollmentProof: string };
    const input = {
      participantId: "p-1", enrollmentProof, image: Buffer.alloc(64, 7).toString("base64"),
      livenessImages: Array.from({ length: 6 }, (_, index) => Buffer.alloc(16, index).toString("base64")),
      consent: { version: BIOMETRIC_CONSENT_VERSION, granted: true, grantedAt: Date.now() },
      userDetails, identityDocument, sealedJob,
    };
    const responses = await Promise.all([call("/auth/face/enroll", input), call("/auth/face/enroll", input)]);
    expect(responses.map((response) => response.status)).toEqual([202, 202]);
    const bodies = await Promise.all(responses.map((response) => response.json() as Promise<{ jobId: string }>));
    expect(bodies[0]?.jobId).toBe(bodies[1]?.jobId);
    expect(providerSubmissions).toBe(1);
    await client.unsafe(cleanup);
  }, 20_000);

  it("retries device registration idempotently without replacing the credential", async () => {
    const { db } = createDatabase({ DATABASE_URL: url });
    const verifier = new StubFaceVerifier();
    const app = createIdentityApp({
      store: createDrizzleStore(db), faceVerifier: verifier, localFaceVerifier: verifier,
      captureStore: createMemoryCaptureStore(), passkeyVerifier: null,
    });
    const call = (path: string, body: unknown, authorization?: string) => app.fetch(new Request(`http://identity.test${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
      body: JSON.stringify(body),
    }), {});
    await client.unsafe(cleanup);
    const proofResponse = await call("/auth/enrollment-proof", {
      participantId: "p-2", role: "buyer", displayName: "Amina", kycStatus: "preverified",
    });
    const { enrollmentProof } = await proofResponse.json() as { enrollmentProof: string };
    const enrolled = await call("/auth/face/enroll", {
      participantId: "p-2", enrollmentProof, image: Buffer.alloc(64, 7).toString("base64"),
      livenessImages: Array.from({ length: 6 }, (_, index) => Buffer.alloc(16, index).toString("base64")),
      consent: { version: BIOMETRIC_CONSENT_VERSION, granted: true, grantedAt: Date.now() },
    });
    const { session } = await enrolled.json() as { session: { token: string } };
    const authorization = `Bearer ${session.token}`;
    const registration = {
      participantId: "p-2", credentialType: "device-key", secret: "device-secret-with-at-least-32-characters", deviceLabel: "Android test",
    };
    const first = await call("/auth/device-key/register", registration, authorization);
    const second = await call("/auth/device-key/register", registration, authorization);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const firstBody = await first.json() as { credentialId: string };
    const secondBody = await second.json() as { credentialId: string };
    expect(secondBody.credentialId).toBe(firstBody.credentialId);
    await client.unsafe(cleanup);
  }, 20_000);

  it("deletes expired access-proof hashes during the scheduled identity sweep", async () => {
    const { db } = createDatabase({ DATABASE_URL: url });
    const verifier = new StubFaceVerifier();
    const app = createIdentityApp({
      store: createDrizzleStore(db), faceVerifier: verifier, localFaceVerifier: verifier,
      captureStore: createMemoryCaptureStore(), passkeyVerifier: null,
    });
    await client.unsafe(cleanup);
    const response = await app.fetch(new Request("http://identity.test/auth/enrollment-proof", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ participantId: "p-3", role: "buyer", displayName: "Amina", kycStatus: "pending" }),
    }), {});
    expect(response.status).toBe(200);
    await db.update(identityAccessProofs).set({ expiresAt: new Date(Date.now() - 1_000) });
    await worker.scheduled({} as ScheduledEvent, { DATABASE_URL: url });
    const remaining = await client.unsafe("SELECT count(*)::int AS count FROM identity_access_proofs");
    expect(remaining[0]?.count).toBe(0);
    await client.unsafe(cleanup);
  }, 20_000);
});
