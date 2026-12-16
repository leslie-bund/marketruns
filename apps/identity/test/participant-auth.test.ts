import { signSessionToken } from "@market-runs/domain";
import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../src/dev-store.js";
import { createParticipantAuth } from "../src/participant-auth/auth.js";
import {
  PARTICIPANT_SESSION_SECONDS,
  PARTICIPANT_SESSION_UPDATE_AGE_SECONDS,
  nativeAuthConfig,
  participantSocialProviders,
  trustedParticipantOrigins,
  validateParticipantAuthConfig,
  type ParticipantAuthEnv,
} from "../src/participant-auth/config.js";
import { ParticipantExchangeError, exchangeFreshFaceForParticipantBearer } from "../src/participant-auth/exchange.js";
import { faceProofAuthorization } from "../src/participant-auth/service.js";
import type { ParticipantAuthDatabase } from "../src/participant-auth/links.js";

const env: ParticipantAuthEnv = {
  PARTICIPANT_AUTH_ENABLED: "true",
  PARTICIPANT_AUTH_BASE_URL: "http://localhost:8796",
  PARTICIPANT_AUTH_SECRET: "p".repeat(32),
  DATABASE_URL: "postgres://localhost/market_runs_test",
  IDENTITY_SESSION_SECRET: "s".repeat(32),
};

describe("participant credential configuration", () => {
  it("is additive and keeps the existing identity runtime unchanged when disabled", () => {
    expect(() => validateParticipantAuthConfig({})).not.toThrow();
    expect(() => validateParticipantAuthConfig({ PARTICIPANT_AUTH_ENABLED: "true" })).toThrow(/PARTICIPANT_AUTH_SECRET/);
  });

  it("enables public credential signup, 30-day rotating sessions, and configured OAuth providers", () => {
    const auth = createParticipantAuth({
      ...env,
      PARTICIPANT_AUTH_GOOGLE_CLIENT_ID: "google-id",
      PARTICIPANT_AUTH_GOOGLE_CLIENT_SECRET: "google-secret",
      PARTICIPANT_AUTH_APPLE_CLIENT_ID: "apple-id",
      PARTICIPANT_AUTH_APPLE_CLIENT_SECRET: "apple-secret",
    }, {} as ParticipantAuthDatabase);
    expect(auth.options.emailAndPassword?.enabled).toBe(true);
    expect(auth.options.emailAndPassword?.disableSignUp).toBe(false);
    expect(auth.options.session?.expiresIn).toBe(PARTICIPANT_SESSION_SECONDS);
    expect(auth.options.session?.updateAge).toBe(PARTICIPANT_SESSION_UPDATE_AGE_SECONDS);
    expect(auth.options.plugins?.some((plugin) => plugin.id === "bearer")).toBe(true);
    expect(Object.keys(participantSocialProviders({
      ...env,
      PARTICIPANT_AUTH_GOOGLE_CLIENT_ID: "google-id",
      PARTICIPANT_AUTH_GOOGLE_CLIENT_SECRET: "google-secret",
      PARTICIPANT_AUTH_APPLE_CLIENT_ID: "apple-id",
      PARTICIPANT_AUTH_APPLE_CLIENT_SECRET: "apple-secret",
    }))).toEqual(["google", "apple"]);
  });

  it("fails closed on partial OAuth configuration", () => {
    expect(() => participantSocialProviders({
      ...env,
      PARTICIPANT_AUTH_GOOGLE_CLIENT_ID: "google-id",
    })).toThrow(/must be configured together/);
  });
});

describe("native authorization configuration", () => {
  it("requires HTTPS callbacks and an explicit custom-scheme allowlist", () => {
    const configured = {
      ...env,
      PARTICIPANT_AUTH_NATIVE_CALLBACK_BASE_URL: "https://identity.marketruns.test",
      PARTICIPANT_AUTH_NATIVE_REDIRECT_URIS: "marketruns://auth/callback",
    };
    expect(nativeAuthConfig(configured).redirectUris).toEqual(["marketruns://auth/callback"]);
    expect(trustedParticipantOrigins(configured)).toContain("https://identity.marketruns.test");
    expect(trustedParticipantOrigins(configured)).toContain("marketruns://");
    expect(() => nativeAuthConfig({ ...configured, PARTICIPANT_AUTH_NATIVE_CALLBACK_BASE_URL: "http://localhost:8789" })).toThrow(/HTTPS/);
    expect(() => nativeAuthConfig({ ...configured, PARTICIPANT_AUTH_NATIVE_REDIRECT_URIS: "https://attacker.test/callback" })).toThrow(/custom-scheme/);
    expect(() => validateParticipantAuthConfig({
      ...env,
      PARTICIPANT_AUTH_NATIVE_CALLBACK_BASE_URL: "https://identity.marketruns.test",
    })).toThrow(/NATIVE_REDIRECT_URIS/);
  });
});

describe("native and browser face-proof headers", () => {
  it("requires the dedicated face header when Authorization carries a native credential", () => {
    const headers = new Headers({ authorization: "Bearer credential" });
    expect(faceProofAuthorization(headers)).toBeNull();
    headers.set("x-face-authorization", "Bearer face-proof");
    expect(faceProofAuthorization(headers)).toBe("Bearer face-proof");
  });

  it("retains the browser-cookie Authorization fallback and prefers the dedicated header", () => {
    const headers = new Headers({ cookie: "session=browser", authorization: "Bearer browser-face" });
    expect(faceProofAuthorization(headers)).toBe("Bearer browser-face");
    headers.set("x-face-authorization", "Bearer dedicated-face");
    expect(faceProofAuthorization(headers)).toBe("Bearer dedicated-face");
  });
});

describe("fresh-face trusted-device exchange", () => {
  async function fixture(now = new Date()) {
    const store = createMemoryStore();
    const tokenId = crypto.randomUUID();
    const token = await signSessionToken({
      tokenId,
      participantId: "participant-1",
      role: "buyer",
      iat: now.getTime(),
      exp: now.getTime() + 15 * 60_000,
    }, env.IDENTITY_SESSION_SECRET!);
    await store.insertAuthSession({ tokenId, participantId: "participant-1", issuedAt: now, expiresAt: new Date(now.getTime() + 15 * 60_000), revokedAt: null });
    await store.upsertFaceEnrollment({
      participantId: "participant-1",
      role: "buyer",
      embeddingEncrypted: new Uint8Array([1]),
      iv: new Uint8Array([2]),
      authTag: new Uint8Array([3]),
      modelVersion: "test",
      providerRef: null,
      captureObjectKey: null,
      captureSha256: null,
      captureConsentVersion: null,
      captureConsentGrantedAt: null,
      captureRetainedAt: null,
      createdAt: now,
      lastVerifiedAt: now,
    });
    return {
      store,
      token,
      tokenId,
      now,
      deps: {
        store,
        now: () => now,
        findLink: async () => ({ userId: "user-1", participantId: "participant-1", linkedAt: now }),
      },
    };
  }

  it("rejects a credential cookie without a fresh face proof", async () => {
    const { token, deps } = await fixture();
    await expect(exchangeFreshFaceForParticipantBearer(env, null, `Bearer ${token}`, deps)).rejects.toMatchObject({ code: "credential-session-required" });
    await expect(exchangeFreshFaceForParticipantBearer(env, { user: { id: "user-1" } }, null, deps)).rejects.toMatchObject({ code: "fresh-face-required" });
  });

  it("returns the existing short Participant bearer only after fresh face verification", async () => {
    const { token, tokenId, now, deps } = await fixture();
    const result = await exchangeFreshFaceForParticipantBearer(env, { user: { id: "user-1" } }, `Bearer ${token}`, deps);
    expect(result).toEqual({
      participantId: "participant-1",
      session: { token, tokenId, expiresAt: now.getTime() + 15 * 60_000 },
    });
  });

  it("does not let an old device-key or face session substitute for fresh liveness", async () => {
    const issuedAt = new Date();
    const { token, store, deps } = await fixture(issuedAt);
    await store.markFaceVerified("participant-1", new Date(issuedAt.getTime() - 3 * 60_000));
    await expect(exchangeFreshFaceForParticipantBearer(env, { user: { id: "user-1" } }, `Bearer ${token}`, deps))
      .rejects.toEqual(new ParticipantExchangeError(403, "fresh-face-required", "face verification must be completed within the last two minutes"));
  });
});
