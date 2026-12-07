/**
 * Smile ID vendor quarantine (ADR-0009): the ONLY module — besides the
 * FACE_VERIFIER selector in ../face-verifier.ts — where this vendor's name,
 * endpoints, auth scheme, and payload shapes appear. Domain code speaks in
 * enrollments, verifications, and jobs; it never speaks Smile ID.
 */
import type { Env } from "../env.js";
import { SmileIdClient, type FetchLike } from "./client.js";
import { smileIdConfig } from "./config.js";
import { SmileIdFaceVerifier } from "./verifier.js";

export { SmileIdApiError, SmileIdClient, type FetchLike } from "./client.js";
export { smileIdConfig, resolveSmileIdEnvMode, SMILEID_BASE_URLS, SMILE_ID_ENV_MODES, type SmileIdConfig, type SmileIdEnvMode } from "./config.js";
export { SmileIdFaceVerifier } from "./verifier.js";

export function createSmileIdFaceVerifier(env: Env, fetchImpl?: FetchLike): SmileIdFaceVerifier {
  const timeoutMs = Number(env.SMILEID_TIMEOUT_MS ?? "15000");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("SMILEID_TIMEOUT_MS must be a positive number");
  return new SmileIdFaceVerifier(new SmileIdClient(smileIdConfig(env), fetchImpl, timeoutMs));
}
