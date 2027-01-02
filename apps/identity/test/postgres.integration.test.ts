import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveIntegrationDatabase } from "@market-runs/test-db";
import { BIOMETRIC_CONSENT_VERSION } from "@market-runs/proto";
import { createIdentityApp } from "../src/app.js";
import { createMemoryCaptureStore } from "../src/capture-store.js";
import { createDatabase } from "../src/db.js";
import { createDrizzleStore } from "../src/store.js";
import { StubFaceVerifier, type FaceVerifier } from "../src/face-verifier.js";
import { SmileIdClient, SmileIdFaceVerifier, type SmileIdConfig } from "../src/smileid/index.js";
import { identityAccessProofs, faceEnrollments } from "../../../infra/drizzle/schema.js";
import { createDrizzleBiometricDiagnostics } from "../src/biometric-diagnostics.js";
import worker from "../src/index.js";

const CONFIG: SmileIdConfig = {
  partnerId: "1234", apiKey: "test-api-key", environment: "sandbox", identityMode: null, baseUrl: "https://testapi.smileidentity.com",
  callbackUrl: "https://edge.marketruns.test/callbacks/smileid", privacyNoticeUrl: "https://example.com/privacy",
};
const userDetails = { givenNames: "Amina Fatou", lastName: "Clearwater", email: "amina.clearwater@example.com" };
const identityDocument = { country: "NG", idType: "BVN" as const, idNumber: "12345678901" };
const sealedJob = {
  headers: { "smileid-token": "sdk-capture-jwt", "smileid-source-sdk": "react-native", "smileid-source-sdk-version": "12.4.1" },
  encryptedPackage: "ab".repeat(64), packageNonce: "01".repeat(12), packageTag: "23".repeat(16),
  capturedAt: "2026-12-05T10:00:00.000Z",
};
const cleanup = `TRUNCATE biometric_diagnostic_sessions, identity_access_proofs, biometric_consent_receipts, face_auth_jobs, face_enrollments,
  device_credentials, auth_sessions, face_auth_attempts, device_reset_requests, identity_participants CASCADE`;

function memoryR2() {
  const objects = new Map<string, Uint8Array>();
  const bucket = {
    async get(key: string) {
      const value = objects.get(key); if (!value) return null;
      return { arrayBuffer: async () => value.slice().buffer, body: new Response(value.slice() as BodyInit).body };
    },
    async put(key: string, value: Uint8Array) { objects.set(key, new Uint8Array(value)); },
    async delete(input: string | string[]) { for (const key of Array.isArray(input) ? input : [input]) objects.delete(key); },
  } as unknown as R2Bucket;
  return { bucket, objects };
}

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

  it("captures one-attempt biometric diagnostics through sign-in, failure, and recovery", async () => {
    const { db } = createDatabase({ DATABASE_URL: url }); const { bucket, objects } = memoryR2();
    let clock = new Date(); let live = true;
    const diagnostics = createDrizzleBiometricDiagnostics(db, bucket, () => clock);
    const verifier = new StubFaceVerifier() as StubFaceVerifier & FaceVerifier;
    verifier.diagnose = async (enrollmentImage, image) => {
      const enrollmentEmbedding = await verifier.embed(enrollmentImage); const authenticationEmbedding = await verifier.embed(image);
      return {
        enrollment: { embedding: enrollmentEmbedding, liveness: null, modelVersion: verifier.modelVersion,
          arcfaceInput: Buffer.from(enrollmentImage).toString("base64"), livenessInput: null, livenessThreshold: null },
        authentication: { embedding: authenticationEmbedding,
          liveness: { live, confidence: live ? 0.99 : 0.2, reason: live ? null : "anti-spoof-threshold" }, modelVersion: verifier.modelVersion,
          arcfaceInput: Buffer.from(image).toString("base64"), livenessInput: Buffer.from(image).toString("base64"), livenessThreshold: 0.8 },
      };
    };
    const app = createIdentityApp({ store: createDrizzleStore(db), faceVerifier: verifier, localFaceVerifier: verifier,
      captureStore: createMemoryCaptureStore(), passkeyVerifier: null, diagnostics });
    const call = (path: string, body?: unknown, method?: string) => app.fetch(new Request(`http://identity.test${path}`, {
      method: method ?? (body === undefined ? "GET" : "POST"), headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), {});
    await client.unsafe(cleanup);
    const participantId = "p-diag"; const imageA = Buffer.alloc(64, 7).toString("base64"); const imageB = Buffer.alloc(64, 9).toString("base64");
    const proofResponse = await call("/auth/enrollment-proof", { participantId, role: "buyer", displayName: "Diagnostic", kycStatus: "preverified" });
    const { enrollmentProof } = await proofResponse.json() as { enrollmentProof: string };
    const enrolled = await call("/auth/face/enroll", { participantId, enrollmentProof, image: imageA,
      livenessImages: Array.from({ length: 6 }, (_, index) => Buffer.alloc(16, index).toString("base64")),
      consent: { version: BIOMETRIC_CONSENT_VERSION, granted: true, grantedAt: Date.now() } });
    expect(enrolled.status).toBe(200);
    const enrollmentKey = "enrollments/diagnostic-test.jpg";
    await db.update(faceEnrollments).set({ captureObjectKey: enrollmentKey }).where(eq(faceEnrollments.participantId, participantId));
    objects.set(enrollmentKey, Buffer.from(imageA, "base64"));
    const start = async () => {
      const response = await call("/internal/biometric-diagnostics", { participantId, requestedBy: "admin-1", consentConfirmed: true });
      expect(response.status).toBe(201); return ((await response.json()) as { session: { id: string } }).session.id;
    };
    const read = async (id: string) => ((await (await call(`/internal/biometric-diagnostics/${id}`)).json()) as { session: any }).session; // eslint-disable-line @typescript-eslint/no-explicit-any
    const consent = { version: BIOMETRIC_CONSENT_VERSION, granted: true, grantedAt: Date.now() };

    const passedId = await start();
    expect((await call("/auth/face/verify", { participantId, image: imageA, consent })).status).toBe(200);
    const passed = await read(passedId);
    expect(passed).toMatchObject({ status: "complete", operation: "sign-in", outcome: "face-passed", imagesAvailable: true });
    expect(passed.liveness).toMatchObject({ score: 0.99, threshold: 0.8, outcome: "pass" });
    expect(passed.faceMatch).toMatchObject({ score: 1, threshold: 0.45, outcome: "pass" });
    expect(JSON.stringify(passed)).not.toContain("embedding"); expect(JSON.stringify(passed)).not.toContain(enrollmentKey);
    const imageResponse = await call(`/internal/biometric-diagnostics/${passedId}/artifacts/enrollment-source`);
    expect(imageResponse.status).toBe(200); expect(imageResponse.headers.get("content-type")).toBe("image/jpeg");

    const mismatchId = await start();
    expect((await call("/auth/face/verify", { participantId, image: imageB, consent })).status).toBe(401);
    expect(await read(mismatchId)).toMatchObject({ outcome: "face-mismatch", status: "complete" });

    live = false; const livenessId = await start();
    expect((await call("/auth/face/verify", { participantId, image: imageA, consent })).status).toBe(422);
    const livenessFailed = await read(livenessId);
    expect(livenessFailed).toMatchObject({ outcome: "liveness-failed", faceMatch: null, status: "complete" });

    live = true; const recoveryId = await start();
    expect((await call("/auth/recovery", { participantId, image: imageA, consent, credentialType: "device-key", secret: "n".repeat(32) })).status).toBe(200);
    expect(await read(recoveryId)).toMatchObject({ operation: "recovery", outcome: "face-passed" });

    expect(await diagnostics.deleteArtifacts(passedId)).toBe(true);
    expect(await diagnostics.readArtifact(passedId, "enrollment-source")).toBeNull();
    expect(objects.has(enrollmentKey)).toBe(true);
    clock = new Date(clock.getTime() + 11 * 60_000); await diagnostics.cleanup();
    expect(objects.has(enrollmentKey)).toBe(true);
    clock = new Date(clock.getTime() + 8 * 24 * 60 * 60_000); await diagnostics.cleanup();
    expect(await diagnostics.list()).toHaveLength(0); expect(objects.has(enrollmentKey)).toBe(true);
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
