import { FaceProviderError, type AsyncFaceVerifier, type FaceCallbackVerdict, type FaceCaptureBinding, type FaceJobSubmissionInput, type FaceJobVerdict } from "../face-verifier.js";
import { SmileIdApiError, type SmileIdClient, type SmileIdJobStatus } from "./client.js";

/** Smile ID is quarantined to KYC + providerRef. Login always uses our local 1:1 verifier. */
export class SmileIdFaceVerifier implements AsyncFaceVerifier {
  readonly modelVersion = "smileid-biometric-kyc-v3";
  readonly asyncJobs = true as const;
  readonly callbackProvider = "smileid";
  constructor(private readonly client: SmileIdClient) {}
  async captureConfig(binding: FaceCaptureBinding) {
    try { return await this.client.captureConfig(binding); }
    catch (cause) {
      throw faceProviderError(cause, "capture-config", [binding.participantId, binding.identityDocument.idNumber,
        binding.userDetails.givenNames, binding.userDetails.lastName, binding.userDetails.email, binding.userDetails.phone]);
    }
  }
  async submitEnrollment(input: FaceJobSubmissionInput): Promise<{ providerJobId: string; providerUserId: string }> {
    try {
      const accepted = await this.client.submitCapturedBiometricKyc({
        selfie: input.selfie, livenessImages: input.livenessImages,
        headers: input.sealedJob.headers,
        encryptedPackage: input.sealedJob.encryptedPackage,
        packageNonce: input.sealedJob.packageNonce,
        packageTag: input.sealedJob.packageTag,
      });
      return { providerJobId: accepted.jobId, providerUserId: accepted.userId };
    } catch (cause) {
      throw faceProviderError(cause, "enrollment", [input.participantId, input.identityDocument?.idNumber,
        input.userDetails.givenNames, input.userDetails.lastName, input.userDetails.email, input.userDetails.phone]);
    }
  }
  async pollJob(id: string): Promise<FaceJobVerdict> {
    try {
      const result = await this.client.getJobStatus(id);
      const verifiedLegalName = this.client.usesSandboxIdentityFixture ? null : result.verifiedLegalName;
      return verdictFromStatus(result.status, result.message, result.userId, verifiedLegalName);
    } catch (cause) {
      throw faceProviderError(cause, "status", [id], false);
    }
  }
  async handleCallback(request: Request): Promise<FaceCallbackVerdict | null> {
    const payload = await this.client.parseCallback(request); if (!payload) return null;
    const verdict = verdictFromStatus(payload.status, payload.message, payload.userId, payload.verifiedLegalName);
    return { providerJobId: payload.providerJobId, userRef: payload.userId, passed: verdict.outcome === "passed",
      reason: verdict.outcome === "failed" ? (payload.reason ?? verdict.reason) : null,
      verifiedLegalName: this.client.usesSandboxIdentityFixture ? null : payload.verifiedLegalName };
  }
}
function faceProviderError(
  cause: unknown,
  operation: "capture-config" | "enrollment" | "status",
  sensitiveValues: (string | undefined)[],
  includeMessage = true,
): FaceProviderError {
  if (!(cause instanceof SmileIdApiError)) {
    return new FaceProviderError(operation, 502, null, null, cause instanceof Error ? cause.name : "unknown");
  }
  const raw = cause.message.replace(/^Smile ID API \d+: /, "");
  let body: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
  } catch { body = null; }
  const redact = (value: string) => {
    let result = value;
    const secrets = sensitiveValues.filter((item): item is string => Boolean(item)).sort((a, b) => b.length - a.length);
    for (const secret of secrets) result = result.split(secret).join("<redacted>");
    return result
      .replace(/\b((?:api[_-]?key|token|authorization|id[_-]?number|user[_-]?id|participant[_-]?id)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1<redacted>")
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "<redacted-email>")
      .replace(/\b\d{5,}\b/g, "<redacted-number>")
      .slice(0, 500);
  };
  return new FaceProviderError(
    operation,
    cause.httpStatus,
    typeof body?.status === "string" ? redact(body.status).slice(0, 100) : null,
    includeMessage && typeof body?.message === "string" ? redact(body.message) : null,
  );
}
function verdictFromStatus(status: SmileIdJobStatus, message: string, userId: string | null, verifiedLegalName: string | null = null): FaceJobVerdict {
  if (status === "processing" || status === "not_found") return { outcome: "pending" };
  if (!userId) throw new SmileIdApiError(502, "terminal status response missing user_id");
  if (status === "clear") return { outcome: "passed", userRef: userId, verifiedLegalName };
  return { outcome: "failed", userRef: userId, reason: message || status };
}
