import { FACE_EMBEDDING_DIMS, l2Normalize } from "@market-runs/domain";
import type { FaceCaptureConfigResponse, FaceUserDetails, IdentityDocument, SealedFaceJob } from "@market-runs/proto";
import type { Env } from "./env.js";
import { isProduction } from "./env.js";
import { createSmileIdFaceVerifier } from "./smileid/index.js";

export interface FaceAnalysis { embedding: number[]; liveness: { live: boolean; confidence: number }; modelVersion: string }
export interface EnrollmentPreparation { embedding: number[]; modelVersion: string; image: Uint8Array }
export interface FaceInspection {
  embedding: number[]; liveness: (FaceAnalysis["liveness"] & { reason: string | null }) | null; modelVersion: string;
  arcfaceInput: string; livenessInput: string | null; livenessThreshold: number | null;
}
export interface FaceDiagnosticAnalysis { enrollment: FaceInspection; authentication: FaceInspection }
export interface FaceVerifier {
  readonly modelVersion: string;
  embed(image: Uint8Array): Promise<number[]>;
  prepareEnrollment(image: Uint8Array): Promise<EnrollmentPreparation>;
  analyze(image: Uint8Array): Promise<FaceAnalysis>;
  diagnose?(enrollmentImage: Uint8Array, image: Uint8Array): Promise<FaceDiagnosticAnalysis>;
}
export interface FaceCaptureBinding {
  participantId: string;
  userDetails: FaceUserDetails;
  identityDocument: IdentityDocument;
  allowNewEnroll: boolean;
}
export interface AsyncFaceVerifier {
  readonly modelVersion: string; readonly asyncJobs: true; readonly callbackProvider: string;
  captureConfig(binding: FaceCaptureBinding): Promise<FaceCaptureConfigResponse>;
  submitEnrollment(input: FaceJobSubmissionInput): Promise<{ providerJobId: string; providerUserId: string }>;
  pollJob(id: string): Promise<FaceJobVerdict>;
  handleCallback(request: Request): Promise<FaceCallbackVerdict | null>;
}
export interface FaceJobSubmissionInput {
  participantId: string; selfie: Uint8Array; livenessImages: Uint8Array[];
  userDetails: FaceUserDetails; identityDocument?: IdentityDocument | undefined;
  consent: { version: string; grantedAt: number };
  sealedJob: SealedFaceJob;
}
export type FaceJobVerdict =
  | { outcome: "pending" }
  | { outcome: "passed"; userRef: string; verifiedLegalName?: string | null }
  | { outcome: "failed"; userRef: string; reason: string | null };
export interface FaceCallbackVerdict {
  providerJobId: string; userRef: string; passed: boolean; reason: string | null;
  verifiedLegalName?: string | null;
}
export function isAsyncFaceVerifier(v: FaceVerifier | AsyncFaceVerifier): v is AsyncFaceVerifier {
  return (v as AsyncFaceVerifier).asyncJobs === true;
}

/** Development-only deterministic pseudo-biometric. It has zero security value. */
export class StubFaceVerifier implements FaceVerifier {
  readonly modelVersion = "stub-sha512-dev";
  async embed(image: Uint8Array): Promise<number[]> {
    if (!image.length) throw new RangeError("empty image");
    const seed = await crypto.subtle.digest("SHA-512", image as BufferSource); const dims: number[] = [];
    for (let round = 0; round < FACE_EMBEDDING_DIMS / 64; round += 1) {
      const input = new Uint8Array(seed.byteLength + 1); input.set(new Uint8Array(seed)); input[seed.byteLength] = round;
      for (const byte of new Uint8Array(await crypto.subtle.digest("SHA-512", input))) dims.push(byte / 127.5 - 1);
    }
    return l2Normalize(dims);
  }
  async prepareEnrollment(image: Uint8Array): Promise<EnrollmentPreparation> {
    return { embedding: await this.embed(image), modelVersion: this.modelVersion, image };
  }
  async analyze(image: Uint8Array): Promise<FaceAnalysis> {
    return { embedding: await this.embed(image), liveness: { live: true, confidence: 1 }, modelVersion: this.modelVersion };
  }
}

/** Real server-to-server adapter. The private service key is never available to mobile. */
export class NodeBiometricFaceVerifier implements FaceVerifier {
  readonly modelVersion = "node-onnx";
  constructor(private readonly baseUrl: string, private readonly token: string, private readonly timeoutMs = 15_000,
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init), private readonly warmupTimeoutMs = 60_000,
    private readonly requestId?: string) {}
  async embed(image: Uint8Array): Promise<number[]> {
    const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/v1/face/embed`, {
      method: "POST", headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json",
          ...(this.requestId ? { "x-request-id": this.requestId } : {}) },
      body: JSON.stringify({ image: bytesToBase64(image) }),
    });
    const body = await res.json().catch(() => ({})) as { embedding?: unknown };
    if (!res.ok || !validEmbedding(body.embedding)) throw new BiometricServiceError(res.status, "bad-identity-response");
    return body.embedding;
  }
  async prepareEnrollment(image: Uint8Array): Promise<EnrollmentPreparation> {
    await this.ready();
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/v1/face/embed`, {
        method: "POST", headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json",
          ...(this.requestId ? { "x-request-id": this.requestId } : {}) },
        body: JSON.stringify({ image: bytesToBase64(image) }), signal: controller.signal,
      });
      const body = await res.json().catch(() => ({})) as { embedding?: unknown; modelVersion?: string; image?: string };
      const normalized = typeof body.image === "string" ? decodeBase64(body.image) : null;
      if (!res.ok || !validEmbedding(body.embedding) || !body.modelVersion || !normalized?.length || normalized.length > 8 * 1024 * 1024) {
        throw new BiometricServiceError(res.status, "bad-identity-response", "invalid enrollment preparation response");
      }
      return { embedding: body.embedding, modelVersion: body.modelVersion, image: normalized };
    } finally { clearTimeout(timer); }
  }
  async diagnose(enrollmentImage: Uint8Array, image: Uint8Array): Promise<FaceDiagnosticAnalysis> {
    await this.ready();
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), this.timeoutMs * 2);
    try {
      const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/v1/face/diagnostics`, {
        method: "POST", headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json",
          ...(this.requestId ? { "x-request-id": this.requestId } : {}) },
        body: JSON.stringify({ enrollmentImage: bytesToBase64(enrollmentImage), authenticationImage: bytesToBase64(image) }), signal: controller.signal,
      });
      const body = await res.json().catch(() => ({})) as Partial<FaceDiagnosticAnalysis> & { error?: string; reason?: string };
      const valid = (side: FaceInspection | undefined, authentication: boolean) => side && validEmbedding(side.embedding) && side.modelVersion &&
        typeof side.arcfaceInput === "string" && side.arcfaceInput.length > 0 &&
        (!authentication || (side.liveness && typeof side.liveness.live === "boolean" && Number.isFinite(side.liveness.confidence) && Number.isFinite(side.livenessThreshold) && typeof side.livenessInput === "string" && side.livenessInput.length > 0));
      if (!res.ok) throw new BiometricServiceError(res.status, body.error ?? "identity-unavailable", body.reason);
      if (!valid(body.enrollment, false) || !valid(body.authentication, true)) {
        throw new BiometricServiceError(502, "bad-identity-response", "invalid biometric diagnostic response");
      }
      return body as FaceDiagnosticAnalysis;
    } finally { clearTimeout(timer); }
  }
  async analyze(image: Uint8Array): Promise<FaceAnalysis> { await this.ready(); return this.request(image); }
  private async ready(): Promise<void> {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), this.warmupTimeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/healthz`, {
        signal: controller.signal, ...(this.requestId ? { headers: { "x-request-id": this.requestId } } : {}),
      });
      const body = await res.json().catch(() => ({})) as { ok?: boolean; service?: string };
      if (!res.ok || body.ok !== true || body.service !== "market-runs-biometrics") {
        throw new BiometricServiceError(503, "identity-unavailable", "biometric service is not ready");
      }
    } catch (cause) {
      if (cause instanceof BiometricServiceError) throw cause;
      throw new BiometricServiceError(503, "identity-unavailable", "biometric service is not ready");
    } finally { clearTimeout(timer); }
  }
  private async request(image: Uint8Array): Promise<FaceAnalysis> {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/v1/face/analyze`, {
        method: "POST", headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json",
          ...(this.requestId ? { "x-request-id": this.requestId } : {}) },
        body: JSON.stringify({ image: bytesToBase64(image) }), signal: controller.signal,
      });
      const body = await res.json().catch(() => ({})) as Partial<FaceAnalysis> & { error?: string; reason?: string };
      if (!res.ok) throw new BiometricServiceError(res.status, body.error ?? "identity-unavailable", body.reason);
      if (!validEmbedding(body.embedding) || !body.liveness?.live || !body.modelVersion) {
        throw new BiometricServiceError(502, "bad-identity-response", "invalid biometric service response");
      }
      return body as FaceAnalysis;
    } finally { clearTimeout(timer); }
  }
}
export class BiometricServiceError extends Error {
  constructor(readonly status: number, readonly code: string, readonly reason?: string) { super(reason ?? code); }
}
export class FaceProviderError extends Error {
  constructor(
    readonly operation: "capture-config" | "enrollment" | "status",
    readonly httpStatus: number,
    readonly providerStatus: string | null,
    readonly providerMessage: string | null,
    readonly errorType: string | null = null,
  ) { super("face provider operation failed"); this.name = "FaceProviderError"; }
  get retryable(): boolean { return this.httpStatus === 408 || this.httpStatus === 429 || this.httpStatus >= 500; }
}
function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary);
}
function decodeBase64(value: string): Uint8Array | null {
  try { return Uint8Array.from(atob(value), (char) => char.charCodeAt(0)); } catch { return null; }
}
function validEmbedding(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === FACE_EMBEDDING_DIMS && value.every((item) => typeof item === "number" && Number.isFinite(item));
}
export function createFaceVerifier(env: Env): FaceVerifier | AsyncFaceVerifier {
  const selector = env.FACE_VERIFIER ?? (isProduction(env) ? "hybrid" : "stub");
  if (selector === "stub") {
    if (isProduction(env)) throw new Error("stub face verifier is forbidden in production");
    return new StubFaceVerifier();
  }
  if (selector === "smileid" || selector === "hybrid") return createSmileIdFaceVerifier(env);
  if (selector === "node") return createLocalFaceVerifier(env);
  throw new Error(`FACE_VERIFIER=${selector} is not implemented`);
}
export function createLocalFaceVerifier(env: Env, requestId?: string): FaceVerifier {
  if (env.FACE_VERIFIER === "stub" || (!env.FACE_VERIFIER && !isProduction(env))) return new StubFaceVerifier();
  const url = env.BIOMETRICS_SERVICE_URL; const token = env.BIOMETRICS_SERVICE_TOKEN;
  if (!url || !token) throw new Error("BIOMETRICS_SERVICE_URL and BIOMETRICS_SERVICE_TOKEN are required for hybrid/node mode");
  return new NodeBiometricFaceVerifier(url, token, Number(env.BIOMETRICS_TIMEOUT_MS ?? "15000"), undefined,
    Number(env.BIOMETRICS_WARMUP_TIMEOUT_MS ?? "60000"), requestId);
}
