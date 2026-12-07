import type { Env } from "../env.js";

/**
 * Smile ID vendor configuration — read ONLY inside this quarantine
 * (ADR-0009). Keys come from the Smile ID Dashboard (Developer Settings),
 * are environment-specific (sandbox keys cannot call production), and live
 * in gitignored infra/.dev.vars locally / wrangler secrets in deploys.
 *
 * Verified against https://docs.usesmileid.com/api-reference/environments.md
 * (sandbox = testapi host; note this differs from older docs/SDKs that used
 * a *.smileidentity.com/v1 style base).
 */
export const SMILEID_BASE_URLS = {
  sandbox: "https://testapi.smileidentity.com",
  production: "https://api.smileidentity.com",
} as const;

export const SMILE_ID_ENV_MODES = ["sandbox", "test", "development"] as const;
export type SmileIdEnvMode = (typeof SMILE_ID_ENV_MODES)[number];

export interface SmileIdConfig {
  partnerId: string;
  apiKey: string;
  environment: "sandbox" | "production";
  identityMode: SmileIdEnvMode | null;
  baseUrl: string;
  /** Per-request callback_url override; undefined → partner dashboard default. */
  callbackUrl?: string | undefined;
  /** HTTPS privacy notice URL forwarded in the consent record of every job. */
  privacyNoticeUrl: string;
}

/** DEV-ONLY placeholder consent notice — clearly labelled, overridden by env in any real deployment. */
export const DEV_PRIVACY_NOTICE_URL = "https://example.com/market-runs-dev-privacy-notice";

export function resolveSmileIdEnvMode(env: Env): SmileIdEnvMode | null {
  const value = env.SMILE_ID_ENV_MODE?.trim();
  if (!value) return null;
  if (!(SMILE_ID_ENV_MODES as readonly string[]).includes(value)) {
    throw new Error("SMILE_ID_ENV_MODE must be sandbox, test, or development");
  }
  if (env.IDENTITY_ENV === "production" || env.SMILEID_ENV === "production") {
    throw new Error("SMILE_ID_ENV_MODE is a non-production sandbox fixture and cannot be used with production identity");
  }
  return value as SmileIdEnvMode;
}

/**
 * Resolve config, or throw with an honest message when FACE_VERIFIER=smileid/hybrid
 * is selected without credentials — a silent fallback to the stub here would
 * be the fake-verify bug class ADR-0022 refuses to repeat.
 */
export function smileIdConfig(env: Env): SmileIdConfig {
  if (!env.SMILEID_PARTNER_ID || !env.SMILEID_API_KEY) {
    throw new Error(
      "FACE_VERIFIER=smileid/hybrid requires SMILEID_PARTNER_ID and SMILEID_API_KEY (Smile ID Dashboard → Developer Settings); no dev default exists — set them in infra/.dev.vars",
    );
  }
  const environment = env.SMILEID_ENV === "production" ? "production" : "sandbox";
  return {
    partnerId: env.SMILEID_PARTNER_ID,
    apiKey: env.SMILEID_API_KEY,
    environment,
    identityMode: resolveSmileIdEnvMode(env),
    baseUrl: SMILEID_BASE_URLS[environment],
    callbackUrl: env.SMILEID_CALLBACK_URL || undefined,
    privacyNoticeUrl: env.SMILEID_PRIVACY_NOTICE_URL || DEV_PRIVACY_NOTICE_URL,
  };
}
