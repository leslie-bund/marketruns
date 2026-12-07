import type { FaceCaptureConfigResponse } from "@market-runs/proto";
import type { SmileIdConfig } from "./config.js";

/**
 * Smile ID server-to-server v3 HTTP client. All vendor wire shapes live here
 * (ADR-0009 quarantine) — nothing outside apps/identity/src/smileid sees a
 * Smile ID field name.
 *
 * Auth scheme (current docs, verified against
 * https://docs.usesmileid.com/api-reference/authentication.md):
 *   - POST /v3/token with `smileid-partner-id` + `smileid-api-key` headers →
 *     short-lived JWT (15 min TTL), then carried as `SmileID-Token` on all
 *     verification requests, alongside `SmileID-Partner-ID`.
 *   - The historical body-signature scheme (HMAC-SHA256 over
 *     timestamp+partner_id+"sid_request") is GONE for outgoing requests — but
 *     it is EXACTLY the scheme retained for verifying inbound callbacks
 *     (Response-Signature / Response-Timestamp headers, verified per
 *     developer-resources/essentials/verification-webhooks/receive-webhooks/
 *     configure-your-webhook-server.md). We implement it for callbacks only.
 *
 * All jobs are async: submissions answer 202 {job_id, user_id}; results arrive
 * by webhook or by polling GET /v3/status/{jobId}.
 */

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export class SmileIdApiError extends Error {
  constructor(
    readonly httpStatus: number,
    message: string,
  ) {
    super(`Smile ID API ${httpStatus}: ${message}`);
    this.name = "SmileIdApiError";
  }
}

export interface SmileIdAccepted {
  jobId: string;
  userId: string;
}

/** Terminal vendor statuses map to a verdict; "processing"/"not_found" stay pending-ish. */
export type SmileIdJobStatus = "clear" | "block" | "attention" | "error" | "processing" | "not_found";

export interface SmileIdUserDetails {
  givenNames: string;
  lastName: string;
  email?: string | undefined;
  phone?: string | undefined;
}

export interface SmileIdFaceJobInput {
  /** Our participantId — becomes the provider-side user_id the enrollment is keyed by. */
  userId: string;
  selfie: Uint8Array;
  /** Fresh 6–8 frame sequence; never padded or repeated by the client. */
  livenessImages: Uint8Array[];
  userDetails: SmileIdUserDetails;
  consent: { version: string; grantedAt: number };
  /** Legacy registration seam only; hybrid enrollment uses Biometric KYC. */
  allowNewEnroll?: boolean | undefined;
}

export interface SmileIdBiometricKycInput extends SmileIdFaceJobInput {
  /** ISO 3166-1 alpha-2, e.g. "NG". */
  country: string;
  /** e.g. "BVN" | "NIN". */
  idType: string;
  idNumber: string;
}

export interface SmileIdCapturedKycInput {
  selfie: Uint8Array;
  livenessImages: Uint8Array[];
  headers: Record<string, string>;
  encryptedPackage: string;
  packageNonce: string;
  packageTag: string;
}

/** Raw, minimally-validated callback payload (only the fields we consume). */
export interface SmileIdCallbackPayload {
  status: SmileIdJobStatus;
  message: string;
  reason: string | null;
  providerJobId: string;
  userId: string;
  verifiedLegalName: string | null;
}

export const SMILEID_MAX_JOB_PAYLOAD_BYTES = 4_500_000;

const SANDBOX_CAPTURE_IDENTITY = {
  identityDocument: { country: "NG", idType: "BVN", idNumber: "12345678901" },
  userDetails: { givenNames: "Amina Fatou", lastName: "Clearwater", email: "amina.clearwater@example.com" },
};

export interface SmileIdCaptureBinding {
  participantId: string;
  userDetails: SmileIdUserDetails;
  identityDocument: { country: string; idType: string; idNumber: string };
  allowNewEnroll: boolean;
}
export interface SmileIdTokenOptions {
  product?: string | undefined;
  userId?: string;
  allowNewEnroll?: boolean;
  payload?: Record<string, unknown>;
}

export class SmileIdClient {
  constructor(
    private readonly config: SmileIdConfig,
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
    private readonly timeoutMs = 15_000,
  ) {}

  get usesSandboxIdentityFixture(): boolean {
    return this.config.environment === "sandbox" && this.config.identityMode !== null;
  }

  private async request(input: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("provider timeout")), this.timeoutMs);
    try {
      return await this.fetchImpl(input, { ...init, signal: controller.signal });
    } catch (cause) {
      if (controller.signal.aborted) {
        throw new SmileIdApiError(408, JSON.stringify({ status: "timeout", message: "The provider request timed out." }));
      }
      throw cause;
    } finally {
      clearTimeout(timer);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Auth: short-lived JWT                                               */
  /* ------------------------------------------------------------------ */

  /** Mint a fresh v3 access token, optionally binding participant and identity fields. */
  async getToken(options: SmileIdTokenOptions = {}): Promise<string> {
    const form = new FormData();
    if (options.product) form.append("product", options.product);
    if (options.userId) form.append("user_id", options.userId);
    if (options.allowNewEnroll) form.append("allow_new_enroll", "true");
    if (options.payload) form.append("payload", JSON.stringify(options.payload));
    const res = await this.request(`${this.config.baseUrl}/v3/token`, {
      method: "POST",
      headers: {
        "smileid-partner-id": this.config.partnerId,
        "smileid-api-key": this.config.apiKey,
      },
      body: form,
    });
    if (!res.ok) throw new SmileIdApiError(res.status, await res.text());
    const body = (await res.json()) as { token?: string };
    if (!body.token) throw new SmileIdApiError(res.status, "token response missing `token`");
    return body.token;
  }

  async captureConfig(binding: SmileIdCaptureBinding): Promise<FaceCaptureConfigResponse> {
    const providerBinding = this.usesSandboxIdentityFixture ? {
      ...binding,
      identityDocument: { ...SANDBOX_CAPTURE_IDENTITY.identityDocument },
      userDetails: { ...SANDBOX_CAPTURE_IDENTITY.userDetails },
    } : binding;
    const payload: Record<string, unknown> = {
      country: providerBinding.identityDocument.country,
      id_type: providerBinding.identityDocument.idType,
      id_number: providerBinding.identityDocument.idNumber,
      given_names: providerBinding.userDetails.givenNames,
      last_name: providerBinding.userDetails.lastName,
      ...(providerBinding.userDetails.email ? { email: providerBinding.userDetails.email } : {}),
      ...(providerBinding.userDetails.phone ? { phone_number: providerBinding.userDetails.phone } : {}),
      ...(this.config.callbackUrl ? { callback_url: this.config.callbackUrl } : {}),
    };
    return {
      token: await this.getToken({ product: "biometric_kyc", userId: binding.participantId, allowNewEnroll: binding.allowNewEnroll, payload }),
      partnerId: this.config.partnerId,
      useSandbox: this.config.environment === "sandbox",
      ...(this.config.callbackUrl ? { callbackUrl: this.config.callbackUrl } : {}),
      privacyNoticeUrl: this.config.privacyNoticeUrl,
    };
  }

  private async authedHeaders(product?: string): Promise<Record<string, string>> {
    return {
      "SmileID-Partner-ID": this.config.partnerId,
      "SmileID-Token": await this.getToken({ product }),
    };
  }

  /* ------------------------------------------------------------------ */
  /* Job submission (multipart/form-data, async — 202 Accepted)          */
  /* ------------------------------------------------------------------ */

  /** SmartSelfie™ Registration — POST /v3/registration. */
  async submitRegistration(input: SmileIdFaceJobInput): Promise<SmileIdAccepted> {
    return this.submitFaceJob("/v3/registration", "smart_selfie_registration", input);
  }

  /** SmartSelfie™ Authentication — POST /v3/authentication. */
  async submitAuthentication(input: SmileIdFaceJobInput): Promise<SmileIdAccepted> {
    return this.submitFaceJob("/v3/authentication", "smart_selfie_authentication", input);
  }

  /** Raw server-to-server Biometric KYC. Native v12 uses the sealed method below. */
  async verifyIdDocument(input: SmileIdBiometricKycInput): Promise<SmileIdAccepted> {
    const form = this.faceJobForm(input);
    form.append("country", input.country);
    form.append("id_type", input.idType);
    form.append("id_number", input.idNumber);
    return this.post(form, "/v3/biometric_kyc", "biometric_kyc");
  }

  /** Native v12 sealed capture: the fresh token binds PII; images and package remain unchanged. */
  async submitCapturedBiometricKyc(input: SmileIdCapturedKycInput): Promise<SmileIdAccepted> {
    if (input.livenessImages.length < 6 || input.livenessImages.length > 8) throw new SmileIdApiError(400, "6-8 fresh liveness frames required");
    const form = new FormData();
    form.append("selfie_image", new Blob([input.selfie as BlobPart], { type: "image/jpeg" }), "selfie.jpg");
    for (let i = 0; i < input.livenessImages.length; i += 1) {
      form.append("liveness_images", new Blob([input.livenessImages[i] as BlobPart], { type: "image/jpeg" }), `liveness_${i}.jpg`);
    }
    form.append("encrypted_package", input.encryptedPackage);
    form.append("package_nonce", input.packageNonce);
    form.append("package_tag", input.packageTag);
    return this.postWithHeaders(form, "/v3/biometric_kyc", {
      ...input.headers,
      "SmileID-Partner-ID": this.config.partnerId,
    });
  }

  private faceJobForm(input: SmileIdFaceJobInput): FormData {
    const form = new FormData();
    form.append("user_id", input.userId);
    form.append("selfie_image", new Blob([input.selfie as BlobPart], { type: "image/jpeg" }), "selfie.jpg");
    if (input.livenessImages.length < 6 || input.livenessImages.length > 8) throw new SmileIdApiError(400, "6-8 fresh liveness frames required");
    for (let i = 0; i < input.livenessImages.length; i += 1) {
      form.append("liveness_images", new Blob([input.livenessImages[i] as BlobPart], { type: "image/jpeg" }), `liveness_${i}.jpg`);
    }
    form.append("consent", JSON.stringify({
      granted: true,
      granted_at: new Date(input.consent.grantedAt).toISOString(),
      consent_version: input.consent.version,
      notice_language: "EN",
      notice_privacy_policy_url: this.config.privacyNoticeUrl,
    }));
    form.append(
      "user_details",
      JSON.stringify({
        given_names: input.userDetails.givenNames,
        last_name: input.userDetails.lastName,
        email: input.userDetails.email ?? null,
        phone_number: input.userDetails.phone ?? null,
      }),
    );
    if (input.allowNewEnroll !== undefined) form.append("allow_new_enroll", String(input.allowNewEnroll));
    if (this.config.callbackUrl) form.append("callback_url", this.config.callbackUrl);
    return form;
  }

  private async submitFaceJob(
    path: "/v3/registration" | "/v3/authentication",
    product: string,
    input: SmileIdFaceJobInput,
  ): Promise<SmileIdAccepted> {
    return this.post(this.faceJobForm(input), path, product);
  }

  private async post(form: FormData, path: string, product: string): Promise<SmileIdAccepted> {
    return this.postWithHeaders(form, path, await this.authedHeaders(product));
  }

  private async postWithHeaders(form: FormData, path: string, headers: Record<string, string>): Promise<SmileIdAccepted> {
    const payloadBytes = (await new Response(form).arrayBuffer()).byteLength;
    if (payloadBytes > SMILEID_MAX_JOB_PAYLOAD_BYTES) {
      throw new SmileIdApiError(413, JSON.stringify({ status: "payload_too_large", message: "The request payload exceeds the maximum allowed size of 4.5MB." }));
    }
    const res = await this.request(`${this.config.baseUrl}${path}`, { method: "POST", headers, body: form });
    if (res.status !== 202) throw new SmileIdApiError(res.status, await res.text());
    const body = (await res.json()) as { job_id?: string; user_id?: string };
    if (!body.job_id || !body.user_id) throw new SmileIdApiError(res.status, "accepted response missing job_id/user_id");
    return { jobId: body.job_id, userId: body.user_id };
  }

  /* ------------------------------------------------------------------ */
  /* Polling: GET /v3/status/{jobId}                                     */
  /* ------------------------------------------------------------------ */

  /**
   * Poll a job. HTTP 200 = terminal (clear/block/attention/error),
   * 202 = processing, 404 = not_found (treated as still-pending upstream:
   * a just-submitted job may not be visible to the status endpoint yet).
   */
  async getJobStatus(jobId: string): Promise<{ status: SmileIdJobStatus; message: string; verifiedLegalName: string | null; userId: string | null }> {
    const res = await this.request(`${this.config.baseUrl}/v3/status/${encodeURIComponent(jobId)}`, {
      method: "GET", headers: await this.authedHeaders(),
    });
    if (!res.ok && res.status !== 202 && res.status !== 404) throw new SmileIdApiError(res.status, await res.text());
    const body = (await res.json()) as Record<string, unknown>;
    return { status: (body.status as SmileIdJobStatus | undefined) ?? (res.status === 202 ? "processing" : "not_found"),
      message: typeof body.message === "string" ? body.message : "", verifiedLegalName: callbackLegalName(body),
      userId: typeof body.user_id === "string" ? body.user_id : null };
  }

  /* ------------------------------------------------------------------ */
  /* Callback verification (inbound webhooks)                            */
  /* ------------------------------------------------------------------ */

  /**
   * Outbound-callback signature, per the current docs:
   *   Response-Signature = base64(HMAC-SHA256(
   *     key = api_key,
   *     message = Response-Timestamp + partner_id + "sid_request"
   *   ))
   * Computed over the RAW header values, compared timing-safely.
   */
  async computeCallbackSignature(timestamp: string): Promise<string> {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(this.config.apiKey),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(timestamp + this.config.partnerId + "sid_request"),
    );
    return bytesToBase64(new Uint8Array(signature));
  }

  async verifyCallbackSignature(timestamp: string | null, signature: string | null): Promise<boolean> {
    if (!timestamp || !signature) return false;
    const expected = await this.computeCallbackSignature(timestamp);
    return timingSafeEqual(expected, signature);
  }

  /**
   * Verify + parse a callback Request. Returns null when the signature is
   * missing/invalid; throws SmileIdApiError(400) on a well-signed but
   * malformed payload.
   */
  async parseCallback(request: Request): Promise<SmileIdCallbackPayload | null> {
    const valid = await this.verifyCallbackSignature(
      request.headers.get("Response-Timestamp"),
      request.headers.get("Response-Signature"),
    );
    if (!valid) return null;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const partnerParams = (body?.partner_params ?? null) as Record<string, unknown> | null;
    const status = body?.status;
    const jobId = partnerParams?.job_id;
    const userId = partnerParams?.user_id;
    if (
      typeof status !== "string" ||
      typeof jobId !== "string" ||
      typeof userId !== "string" ||
      !["clear", "block", "attention", "error", "processing", "not_found"].includes(status)
    ) {
      throw new SmileIdApiError(400, "well-signed callback with an unparseable payload");
    }
    return {
      status: status as SmileIdJobStatus,
      message: typeof body?.message === "string" ? body.message : "",
      reason: typeof body?.reason === "string" ? body.reason : null,
      providerJobId: jobId,
      userId,
      verifiedLegalName: callbackLegalName(body ?? {}),
    };
  }
}

function callbackLegalName(body: Record<string, unknown>): string | null {
  const personal = (body.id_fields ?? body.personal_info ?? body.PersonalInfo ?? body.user_details ?? {}) as Record<string, unknown>;
  const value = (...keys: string[]) => keys.map((key) => body[key] ?? personal[key]).find((v) => typeof v === "string" && v.trim()) as string | undefined;
  const full = value("full_name", "FullName", "fullName", "name");
  if (full) return full.trim();
  const first = value("first_name", "FirstName", "given_names"); const last = value("last_name", "LastName", "surname");
  return [first, last].filter(Boolean).join(" ").trim() || null;
}
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Constant-time string comparison (length-checked first). */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
