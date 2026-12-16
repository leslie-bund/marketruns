import type { DatabaseEnv } from "../db.js";

export const PARTICIPANT_AUTH_BASE_PATH = "/participant-auth";
export const PARTICIPANT_SESSION_SECONDS = 30 * 24 * 60 * 60;
export const PARTICIPANT_SESSION_UPDATE_AGE_SECONDS = 24 * 60 * 60;
export const FRESH_FACE_EXCHANGE_WINDOW_MS = 2 * 60_000;
export const NATIVE_AUTH_REQUEST_TTL_MS = 5 * 60_000;
export const NATIVE_AUTH_CODE_TTL_MS = 90_000;
export const DEFAULT_NATIVE_REDIRECT_URI = "marketruns://auth/callback";

export interface ParticipantAuthEnv extends DatabaseEnv {
  IDENTITY_ENV?: string;
  IDENTITY_INTERNAL_TOKEN?: string;
  IDENTITY_SESSION_SECRET?: string;
  PARTICIPANT_AUTH_ENABLED?: string;
  PARTICIPANT_AUTH_BASE_URL?: string;
  PARTICIPANT_AUTH_SECRET?: string;
  PARTICIPANT_AUTH_TRUSTED_ORIGINS?: string;
  PARTICIPANT_AUTH_EMAIL_WEBHOOK_URL?: string;
  PARTICIPANT_AUTH_EMAIL_WEBHOOK_TOKEN?: string;
  PARTICIPANT_AUTH_GOOGLE_CLIENT_ID?: string;
  PARTICIPANT_AUTH_GOOGLE_CLIENT_SECRET?: string;
  PARTICIPANT_AUTH_APPLE_CLIENT_ID?: string;
  PARTICIPANT_AUTH_APPLE_CLIENT_SECRET?: string;
  PARTICIPANT_AUTH_NATIVE_CALLBACK_BASE_URL?: string;
  PARTICIPANT_AUTH_NATIVE_REDIRECT_URIS?: string;
}

export function participantAuthEnabled(env: ParticipantAuthEnv): boolean {
  return env.PARTICIPANT_AUTH_ENABLED === "true";
}

export function participantAuthPath(pathname: string): boolean {
  return pathname === PARTICIPANT_AUTH_BASE_PATH || pathname.startsWith(`${PARTICIPANT_AUTH_BASE_PATH}/`);
}

function providerConfig(env: ParticipantAuthEnv, provider: "GOOGLE" | "APPLE") {
  const clientId = env[`PARTICIPANT_AUTH_${provider}_CLIENT_ID`];
  const clientSecret = env[`PARTICIPANT_AUTH_${provider}_CLIENT_SECRET`];
  if (!clientId && !clientSecret) return undefined;
  if (!clientId || !clientSecret) {
    throw new Error(`PARTICIPANT_AUTH_${provider}_CLIENT_ID and PARTICIPANT_AUTH_${provider}_CLIENT_SECRET must be configured together`);
  }
  return { clientId, clientSecret };
}

export function nativeAuthConfig(env: ParticipantAuthEnv): { callbackBaseUrl: URL; redirectUris: string[] } {
  if (!env.PARTICIPANT_AUTH_NATIVE_CALLBACK_BASE_URL || !env.PARTICIPANT_AUTH_NATIVE_REDIRECT_URIS) {
    throw new Error("native Participant auth requires PARTICIPANT_AUTH_NATIVE_CALLBACK_BASE_URL and PARTICIPANT_AUTH_NATIVE_REDIRECT_URIS");
  }
  const callbackBaseUrl = new URL(env.PARTICIPANT_AUTH_NATIVE_CALLBACK_BASE_URL);
  if (callbackBaseUrl.protocol !== "https:" || callbackBaseUrl.username || callbackBaseUrl.password ||
      callbackBaseUrl.search || callbackBaseUrl.hash) {
    throw new Error("PARTICIPANT_AUTH_NATIVE_CALLBACK_BASE_URL must be an HTTPS base URL without credentials, query, or fragment");
  }
  const redirectUris = Array.from(new Set(env.PARTICIPANT_AUTH_NATIVE_REDIRECT_URIS.split(",")
    .map((value) => value.trim()).filter(Boolean).map((value) => {
      const uri = new URL(value);
      if (["http:", "https:"].includes(uri.protocol) || !/^[a-z][a-z0-9+.-]*:$/.test(uri.protocol) ||
          uri.username || uri.password || uri.search || uri.hash) {
        throw new Error("native redirect allowlist entries must be custom-scheme URIs without credentials, query, or fragment");
      }
      return uri.href;
    })));
  if (redirectUris.length === 0) throw new Error("native redirect allowlist cannot be empty");
  return { callbackBaseUrl, redirectUris };
}

export function validateParticipantAuthConfig(env: ParticipantAuthEnv): void {
  if (!participantAuthEnabled(env)) return;
  if (!env.PARTICIPANT_AUTH_SECRET || env.PARTICIPANT_AUTH_SECRET.length < 32) {
    throw new Error("PARTICIPANT_AUTH_SECRET must be a random secret of at least 32 characters");
  }
  if (!env.PARTICIPANT_AUTH_BASE_URL) throw new Error("PARTICIPANT_AUTH_BASE_URL is required");
  const baseUrl = new URL(env.PARTICIPANT_AUTH_BASE_URL);
  if (baseUrl.protocol !== "https:" && !["localhost", "127.0.0.1", "::1"].includes(baseUrl.hostname)) {
    throw new Error("PARTICIPANT_AUTH_BASE_URL must use HTTPS outside loopback development");
  }
  if (!env.DATABASE_URL && !env.HYPERDRIVE?.connectionString) {
    throw new Error("DATABASE_URL or HYPERDRIVE is required for participant credential auth");
  }
  providerConfig(env, "GOOGLE");
  providerConfig(env, "APPLE");
  if (env.PARTICIPANT_AUTH_NATIVE_CALLBACK_BASE_URL || env.PARTICIPANT_AUTH_NATIVE_REDIRECT_URIS) nativeAuthConfig(env);
}

export function participantSocialProviders(env: ParticipantAuthEnv) {
  const google = providerConfig(env, "GOOGLE");
  const apple = providerConfig(env, "APPLE");
  return {
    ...(google ? { google } : {}),
    ...(apple ? { apple } : {}),
  };
}

export function trustedParticipantOrigins(env: ParticipantAuthEnv): string[] {
  const origins = (env.PARTICIPANT_AUTH_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => {
      const parsed = new URL(origin);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : origin;
    });
  origins.push(`${new URL(DEFAULT_NATIVE_REDIRECT_URI).protocol}//`);
  if (env.PARTICIPANT_AUTH_NATIVE_CALLBACK_BASE_URL && env.PARTICIPANT_AUTH_NATIVE_REDIRECT_URIS) {
    origins.push(nativeAuthConfig(env).callbackBaseUrl.origin);
  }
  return Array.from(new Set(origins));
}
