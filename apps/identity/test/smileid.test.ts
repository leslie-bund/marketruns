import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { BIOMETRIC_CONSENT_VERSION } from "@market-runs/proto";
import { createIdentityApp, reconcileCoreKyc as reconcileCoreKycHttp, type CoreKycReconciler } from "../src/app.js";
import { createMemoryStore } from "../src/dev-store.js";
import { StubFaceVerifier, createFaceVerifier, type FaceVerifier } from "../src/face-verifier.js";
import { createMemoryCaptureStore } from "../src/capture-store.js";
import { cleanupExpiredEnrollmentCaptures } from "../src/app.js";
import { sha256CaptureHex } from "../src/crypto.js";
import { SmileIdClient, SmileIdFaceVerifier, smileIdConfig, type SmileIdConfig } from "../src/smileid/index.js";
import type { Env } from "../src/env.js";

const CONFIG: SmileIdConfig = { partnerId: "1234", apiKey: "test-api-key", environment: "sandbox",
  baseUrl: "https://testapi.smileidentity.com", callbackUrl: undefined, privacyNoticeUrl: "https://example.com/privacy" };
const IMAGE_A = Buffer.alloc(256, 7).toString("base64");
const IMAGE_B = Buffer.alloc(256, 9).toString("base64");
const FRAMES = Array.from({ length: 7 }, (_, i) => Buffer.alloc(32, i + 1).toString("base64"));
const consent = { version: BIOMETRIC_CONSENT_VERSION, granted: true as const, grantedAt: Date.now() };
const document = { country: "NG", idType: "BVN" as const, idNumber: "12345678901" };
function signature(timestamp: string) { return createHmac("sha256", CONFIG.apiKey).update(timestamp + CONFIG.partnerId + "sid_request").digest("base64"); }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function fakeApi() {
  const calls: { url: string; init: RequestInit | undefined }[] = []; const board = new Map<string, string>(); let n = 0;
  const fetchImpl = async (input: string | URL, init?: RequestInit) => {
    const url = String(input); calls.push({ url, init });
    if (url.endsWith("/v3/token")) return json(200, { token: "jwt-test" });
    if (url.includes("/v3/biometric_kyc") || url.includes("/v3/authentication")) {
      const id = `job_${++n}`; board.set(id, "processing"); return json(202, { job_id: id, user_id: "p-1" });
    }
    const match = /\/v3\/status\/([^/?]+)$/.exec(url);
    if (match) { const status = board.get(match[1]!) ?? "not_found"; return json(status === "processing" ? 202 : status === "not_found" ? 404 : 200,
      { status, message: status, full_name: "Amina Legal Yusuf" }); }
    return json(500, { message: `unmocked ${url}` });
  };
  return { fetchImpl: fetchImpl as typeof fetch, calls, board };
}
function makeApp(fetchImpl: typeof fetch, env: Partial<Env> = {}, now?: () => Date,
  localFaceVerifier: FaceVerifier = new StubFaceVerifier(), reconcileCoreKyc?: CoreKycReconciler) {
  const store = createMemoryStore(); const captures = createMemoryCaptureStore();
  const verifier = new SmileIdFaceVerifier(new SmileIdClient(CONFIG, fetchImpl));
  const app = createIdentityApp({ store, faceVerifier: verifier, localFaceVerifier, captureStore: captures,
    passkeyVerifier: null, ...(reconcileCoreKyc ? { reconcileCoreKyc } : {}), ...(now ? { now } : {}) });
  type Wire = Omit<Response, "json"> & { json(): Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const call = (path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Wire> => app.fetch(new Request(`http://identity.test${path}`, {
    method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env as Env) as Promise<Wire>;
  return { store, call, captures };
}
const jobProofs = new Map<string, string>();
async function startEnrollment(call: ReturnType<typeof makeApp>["call"], image = IMAGE_A) {
  const enrollmentProof = (await (await call("/auth/enrollment-proof", { participantId: "p-1", role: "seller", displayName: "Amina", kycStatus: "preverified" })).json()).enrollmentProof as string;
  const res = await call("/auth/face/enroll", { participantId: "p-1", enrollmentProof, image, livenessImages: FRAMES, consent, identityDocument: document });
  expect(res.status).toBe(202); const jobId = (await res.json()).jobId as string;
  jobProofs.set(jobId, enrollmentProof); return jobId;
}
function pollJob(call: ReturnType<typeof makeApp>["call"], jobId: string) {
  return call("/auth/face/job", { jobId, participantId: "p-1", enrollmentProof: jobProofs.get(jobId) });
}
async function callback(call: ReturnType<typeof makeApp>["call"], jobId: string, status = "clear", extra: Record<string, unknown> = {}) {
  const timestamp = "2026-03-02T16:24:35.573Z";
  return call("/callbacks/smileid", { status, message: status, partner_params: { job_id: jobId, user_id: "p-1" }, ...extra },
    { "Response-Timestamp": timestamp, "Response-Signature": signature(timestamp) });
}
describe("Smile ID quarantine", () => {
  it("uses token auth, exact frames, versioned consent and Biometric KYC fields", async () => {
    const { fetchImpl, calls } = fakeApi(); const client = new SmileIdClient(CONFIG, fetchImpl);
    await client.verifyIdDocument({ userId: "p-1", selfie: Buffer.alloc(32), livenessImages: FRAMES.map((f) => Buffer.from(f, "base64")),
      userDetails: { givenNames: "Amina", lastName: "Yusuf" }, ...document, consent });
    const submit = calls.find((c) => c.url.includes("biometric_kyc")); const form = submit?.init?.body as FormData;
    expect(form.getAll("liveness_images")).toHaveLength(7); expect(form.get("id_type")).toBe("BVN");
    expect(JSON.parse(String(form.get("consent"))).consent_version).toBe(BIOMETRIC_CONSENT_VERSION);
    expect((submit?.init?.headers as Record<string, string>)["SmileID-Token"]).toBe("jwt-test");
  });
  it("requires production vendor keys and does not silently select stub in production", () => {
    expect(smileIdConfig({ SMILEID_PARTNER_ID: "1", SMILEID_API_KEY: "k", SMILEID_ENV: "production" } as Env).baseUrl).toBe("https://api.smileidentity.com");
    expect(() => createFaceVerifier({ FACE_VERIFIER: "stub", IDENTITY_ENV: "production" } as Env)).toThrow(/forbidden/);
  });
  it("posts authenticated verified KYC to the edge and validates the returned participant", async () => {
    const originalFetch = globalThis.fetch;
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return json(200, { type: "participant.recorded", participant: {
        id: "p-1", role: "seller", displayName: "Amina", verifiedLegalName: "Amina Yusuf", kycStatus: "verified",
        idDocumentType: "bvn", idDocumentHash: "document-hash", markets: ["Balogun"], createdAt: Date.now(),
      } });
    }) as typeof fetch;
    try {
      await reconcileCoreKycHttp({ EDGE_URL: "https://edge.marketruns.test/", IDENTITY_INTERNAL_TOKEN: "secret" },
        { participantId: "p-1", verifiedLegalName: "Amina Yusuf" });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe("https://edge.marketruns.test/internal/identity/kyc");
      expect(calls[0]?.init?.method).toBe("POST");
      expect(calls[0]?.init?.redirect).toBe("manual");
      expect((calls[0]?.init?.headers as Record<string, string>)["x-identity-internal"]).toBe("secret");
      expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ participantId: "p-1", verifiedLegalName: "Amina Yusuf" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
describe("hybrid Biometric KYC enrollment", () => {
  it("issues proof-bound SDK configuration without exposing the API key", async () => {
    const { fetchImpl, calls } = fakeApi(); const { call } = makeApp(fetchImpl);
    const enrollmentProof = (await (await call("/auth/enrollment-proof", {
      participantId: "p-1", role: "buyer", displayName: "Amina", kycStatus: "pending",
    })).json()).enrollmentProof as string;
    const denied = await call("/auth/face/capture-config", { participantId: "p-2", enrollmentProof });
    expect(denied.status).toBe(401);
    const response = await call("/auth/face/capture-config", { participantId: "p-1", enrollmentProof });
    expect(response.status).toBe(200);
    const config = await response.json();
    expect(config).toMatchObject({ token: "jwt-test", partnerId: "1234", useSandbox: true,
      privacyNoticeUrl: "https://example.com/privacy" });
    expect(JSON.stringify(config)).not.toContain(CONFIG.apiKey);
    const tokenRequest = calls.find((entry) => entry.url.endsWith("/v3/token"))!;
    expect((tokenRequest.init?.body as FormData).get("product")).toBe("biometric_kyc");
  });

  it("submits the original SDK selfie to Smile ID and retains the service-normalized copy", async () => {
    const local = new StubFaceVerifier();
    local.prepareEnrollment = async () => ({
      embedding: Array.from({ length: 512 }, () => 0), modelVersion: "private-normalized-v1",
      image: new Uint8Array(Buffer.from(IMAGE_B, "base64")),
    });
    const { fetchImpl, calls } = fakeApi(); const { call, store, captures } = makeApp(fetchImpl, {}, undefined, local);
    const id = await startEnrollment(call);
    const submission = calls.find((entry) => entry.url.includes("biometric_kyc"))!;
    const selfie = (submission.init?.body as FormData).get("selfie_image") as Blob;
    expect(new Uint8Array(await selfie.arrayBuffer())).toEqual(new Uint8Array(Buffer.from(IMAGE_A, "base64")));
    await callback(call, store.jobs.get(id)!.providerJobId);
    const row = store.enrollments.get("p-1")!;
    expect(row.modelVersion).toBe("private-normalized-v1");
    expect(captures.objects.get(row.captureObjectKey!)).toEqual(new Uint8Array(Buffer.from(IMAGE_B, "base64")));
  });

  it("polls only with the participant-bound enrollment proof and keeps job ids out of URLs", async () => {
    const { fetchImpl } = fakeApi(); const { call } = makeApp(fetchImpl);
    const enrollmentProof = (await (await call("/auth/enrollment-proof", {
      participantId: "p-1", role: "seller", displayName: "Amina", kycStatus: "pending",
    })).json()).enrollmentProof as string;
    const submitted = await call("/auth/face/enroll", {
      participantId: "p-1", enrollmentProof, image: IMAGE_A, livenessImages: FRAMES, consent, identityDocument: document,
    });
    expect(submitted.status).toBe(202); const { jobId } = await submitted.json();
    expect((await call("/auth/face/job", { jobId, participantId: "p-1" })).status).toBe(401);
    expect((await call("/auth/face/job", { jobId, participantId: "p-2", enrollmentProof })).status).toBe(401);
    const pending = await call("/auth/face/job", { jobId, participantId: "p-1", enrollmentProof });
    expect(pending.status).toBe(200); expect((await pending.json()).status).toBe("pending");
    expect((await call(`/auth/face/job/${jobId}`)).status).toBe(404);
  });

  it("completes production pending enrollment only after signed KYC and core reconciliation", async () => {
    const { fetchImpl } = fakeApi(); const reconciled: unknown[] = [];
    const env: Partial<Env> = {
      IDENTITY_ENV: "production", IDENTITY_INTERNAL_TOKEN: "i".repeat(32), IDENTITY_SESSION_SECRET: "s".repeat(32),
      IDENTITY_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
    };
    const { call, store } = makeApp(fetchImpl, env, undefined, undefined, async (_env, input) => { reconciled.push(input); });
    const internal = { "x-identity-internal": "i".repeat(32) };
    const proofResponse = await call("/auth/enrollment-proof", {
      participantId: "p-1", role: "seller", displayName: "Amina", kycStatus: "pending",
    }, internal);
    expect(proofResponse.status).toBe(200); const { enrollmentProof } = await proofResponse.json();
    const submitted = await call("/auth/face/enroll", {
      participantId: "p-1", enrollmentProof, image: IMAGE_A, livenessImages: FRAMES, consent, identityDocument: document,
    }, internal);
    expect(submitted.status).toBe(202); const { jobId } = await submitted.json();
    expect(store.sessions.size).toBe(0); expect(store.participants.get("p-1")?.kycStatus).toBe("pending");
    const completed = await callback(call, store.jobs.get(jobId)!.providerJobId, "clear", { first_name: "Amina", last_name: "Yusuf" });
    expect(completed.status).toBe(200);
    expect(reconciled).toEqual([{ participantId: "p-1", verifiedLegalName: "Amina Yusuf" }]);
    const collected = await call("/auth/face/job", { jobId, participantId: "p-1", enrollmentProof });
    expect(collected.status).toBe(200); expect((await collected.json()).session).toBeTruthy();
    expect(store.participants.get("p-1")?.kycStatus).toBe("verified");
  });

  it("finalizes providerRef, encrypted embedding, and exactly one hash-bound device selfie", async () => {
    const { fetchImpl, calls } = fakeApi(); const { call, store, captures } = makeApp(fetchImpl); const id = await startEnrollment(call);
    const providerId = store.jobs.get(id)!.providerJobId;
    const submission = calls.find((entry) => entry.url.includes("biometric_kyc"))!;
    const selfie = (submission.init?.body as FormData).get("selfie_image") as Blob;
    expect(new Uint8Array(await selfie.arrayBuffer())).toEqual(new Uint8Array(Buffer.from(IMAGE_A, "base64")));
    const cb = await callback(call, providerId, "clear", { first_name: "Amina", last_name: "Yusuf" }); expect(cb.status).toBe(200);
    const row = store.enrollments.get("p-1")!; expect(row.providerRef).toBe("p-1"); expect(row.embeddingEncrypted).toBeTruthy();
    expect(row.modelVersion).toBe("stub-sha512-dev"); expect(row.captureConsentVersion).toBe(BIOMETRIC_CONSENT_VERSION);
    expect(row.captureSha256).toBe(await sha256CaptureHex(Buffer.from(IMAGE_A, "base64")));
    expect(captures.objects.size).toBe(1); expect(captures.objects.get(row.captureObjectKey!)).toEqual(new Uint8Array(Buffer.from(IMAGE_A, "base64")));
    expect(store.participants.get("p-1")?.verifiedLegalName).toBe("Amina Yusuf");
    expect(store.participants.get("p-1")?.displayName).toBe("Amina");
    await store.updateDisplayName("p-1", "Mina", new Date()); await store.completeIdentityKyc("p-1", "Different Legal", new Date());
    expect(store.participants.get("p-1")?.verifiedLegalName).toBe("Amina Yusuf"); expect(store.participants.get("p-1")?.displayName).toBe("Mina");
    const completeResponse = await pollJob(call, id); const complete = await completeResponse.json();
    expect(complete.suggestedDisplayName).toBe("Amina Yusuf"); expect(complete.session).toBeTruthy();
    expect(JSON.stringify(complete)).not.toContain(row.captureObjectKey!); expect(JSON.stringify(complete)).not.toContain(IMAGE_A);
  });
  it("uses embedding-only enrollment preparation and never invokes local liveness", async () => {
    const local = new StubFaceVerifier();
    local.analyze = async () => { throw new Error("local liveness must not run during hybrid enrollment"); };
    const { fetchImpl } = fakeApi(); const { call, store, captures } = makeApp(fetchImpl, {}, undefined, local);
    const id = await startEnrollment(call); await callback(call, store.jobs.get(id)!.providerJobId);
    expect(store.enrollments.has("p-1")).toBe(true); expect(captures.objects.size).toBe(1);
  });
  it("ignores callback images and fails instead of substituting one for a missing embedding", async () => {
    const first = makeApp(fakeApi().fetchImpl); const id = await startEnrollment(first.call);
    await callback(first.call, first.store.jobs.get(id)!.providerJobId, "clear", { image: IMAGE_B, selfie_image: IMAGE_B });
    const row = first.store.enrollments.get("p-1")!;
    expect(first.captures.objects.get(row.captureObjectKey!)).toEqual(new Uint8Array(Buffer.from(IMAGE_A, "base64")));
    expect(row.captureSha256).toBe(await sha256CaptureHex(Buffer.from(IMAGE_A, "base64")));

    const second = makeApp(fakeApi().fetchImpl); const secondId = await startEnrollment(second.call);
    const job = second.store.jobs.get(secondId)!;
    Object.assign(job, { pendingEmbeddingEncrypted: null, pendingEmbeddingIv: null, pendingEmbeddingAuthTag: null });
    await callback(second.call, job.providerJobId, "clear", { image: IMAGE_B });
    expect(second.store.enrollments.has("p-1")).toBe(false); expect(second.captures.objects.size).toBe(0);
    expect(JSON.stringify([...second.store.jobs.values()])).not.toContain(IMAGE_A);
  });
  it("deletes pending captures for wrong participants, provider failures, and expired jobs", async () => {
    let clock = new Date("2026-01-01T00:00:00Z"); consent.grantedAt = clock.getTime();
    const { fetchImpl } = fakeApi(); const { call, store, captures } = makeApp(fetchImpl, {}, () => clock);
    const id = await startEnrollment(call); const providerId = store.jobs.get(id)!.providerJobId;
    expect((await call("/callbacks/smileid", {}, { "Response-Timestamp": "x", "Response-Signature": "bad" })).status).toBe(401);
    expect((await callback(call, providerId, "clear", { partner_params: { job_id: providerId, user_id: "attacker" } })).status).toBe(200);
    expect(store.enrollments.has("p-1")).toBe(false); expect(captures.objects.size).toBe(0);
    const failed = await startEnrollment(call); await callback(call, store.jobs.get(failed)!.providerJobId, "block");
    expect(captures.objects.size).toBe(0);
    const second = await startEnrollment(call); clock = new Date(clock.getTime() + 11 * 60_000);
    expect((await pollJob(call, second)).status).toBe(410); expect(captures.objects.size).toBe(0);
    const lateCallback = await callback(call, store.jobs.get(second)!.providerJobId);
    expect(lateCallback.status).toBe(200); expect((await lateCallback.json()).status).toBe("failed");
    expect(store.enrollments.has("p-1")).toBe(false);
    consent.grantedAt = Date.now();
  });
  it("sweeps abandoned expired captures without a client poll", async () => {
    let clock = new Date("2026-01-01T00:00:00Z"); consent.grantedAt = clock.getTime();
    const { fetchImpl } = fakeApi(); const { call, store, captures } = makeApp(fetchImpl, {}, () => clock);
    const id = await startEnrollment(call); clock = new Date(clock.getTime() + 11 * 60_000);
    expect(await cleanupExpiredEnrollmentCaptures(store, captures, clock)).toBe(1);
    expect(store.jobs.get(id)?.status).toBe("failed"); expect(captures.objects.size).toBe(0);
    consent.grantedAt = Date.now();
  });
  it("deletes the replaced selfie only after the new enrollment commits", async () => {
    const { fetchImpl } = fakeApi(); const { call, store, captures } = makeApp(fetchImpl);
    const first = await startEnrollment(call); await callback(call, store.jobs.get(first)!.providerJobId);
    const oldKey = store.enrollments.get("p-1")!.captureObjectKey!;
    const second = await startEnrollment(call, IMAGE_B); await callback(call, store.jobs.get(second)!.providerJobId);
    const row = store.enrollments.get("p-1")!;
    expect(row.captureObjectKey).not.toBe(oldKey); expect(captures.objects.has(oldKey)).toBe(false);
    expect(captures.objects.size).toBe(1); expect(captures.objects.get(row.captureObjectKey!)).toEqual(new Uint8Array(Buffer.from(IMAGE_B, "base64")));
  });
  it("keeps polling pending without leaking temporary provider errors", async () => {
    const api = fakeApi();
    const unavailable = (async (input: string | URL, init?: RequestInit) =>
      String(input).includes("/v3/status/") ? json(503, { message: "private upstream detail" }) : api.fetchImpl(input, init)) as typeof fetch;
    const { call, store, captures } = makeApp(unavailable);
    const id = await startEnrollment(call);
    const response = await pollJob(call, id);
    expect(response.status).toBe(200);
    expect((await response.json()).status).toBe("pending");
    expect(JSON.stringify(store.jobs.get(id))).not.toContain("private upstream detail");
    expect(captures.objects.size).toBe(1);
  });
  it("keeps enrollment pending and retries idempotently when core KYC reconciliation fails", async () => {
    const inputs: unknown[] = [];
    const reconcile: CoreKycReconciler = async (_env, input) => {
      inputs.push(input);
      if (inputs.length === 1) throw new Error("edge temporarily unavailable");
    };
    const { fetchImpl } = fakeApi();
    const { call, store, captures } = makeApp(fetchImpl, {}, undefined, undefined, reconcile);
    const id = await startEnrollment(call); const providerId = store.jobs.get(id)!.providerJobId;
    const legalName = { first_name: "Amina", last_name: "Yusuf" };

    expect((await callback(call, providerId, "clear", legalName)).status).toBe(500);
    expect(store.jobs.get(id)?.status).toBe("pending");
    expect(store.sessions.size).toBe(0);
    expect(store.participants.get("p-1")?.kycStatus).toBe("verified");
    const retainedKey = store.enrollments.get("p-1")!.captureObjectKey!;
    expect(captures.objects.size).toBe(1);

    expect((await callback(call, providerId, "clear", legalName)).status).toBe(200);
    expect(store.jobs.get(id)?.status).toBe("passed");
    expect(store.enrollments.get("p-1")?.captureObjectKey).toBe(retainedKey);
    expect(captures.objects.size).toBe(1);
    expect(inputs).toEqual([
      { participantId: "p-1", verifiedLegalName: "Amina Yusuf" },
      { participantId: "p-1", verifiedLegalName: "Amina Yusuf" },
    ]);
    const complete = await pollJob(call, id);
    expect(complete.status).toBe(200);
    expect((await complete.json()).session).toBeTruthy();
  });
  it("login stays local 1:1 after hybrid enrollment", async () => {
    const { fetchImpl, calls } = fakeApi(); const { call, store } = makeApp(fetchImpl); const id = await startEnrollment(call);
    await callback(call, store.jobs.get(id)!.providerJobId); calls.length = 0;
    const ok = await call("/auth/face/verify", { participantId: "p-1", image: IMAGE_A, livenessImages: FRAMES, consent });
    expect(ok.status).toBe(200); expect(calls).toHaveLength(0);
  });
});
