import { and, eq, isNull, lt } from "drizzle-orm";
import { makeSignature } from "better-auth/crypto";
import { z } from "zod";
import {
  participantAuthNativeGrants,
  participantAuthNativeRequests,
  participantAuthSessions,
} from "../../../../infra/drizzle/participant-auth.js";
import {
  DEFAULT_NATIVE_REDIRECT_URI,
  NATIVE_AUTH_CODE_TTL_MS,
  NATIVE_AUTH_REQUEST_TTL_MS,
  PARTICIPANT_AUTH_BASE_PATH,
  PARTICIPANT_SESSION_SECONDS,
  nativeAuthConfig,
  type ParticipantAuthEnv,
} from "./config.js";
import type { ParticipantAuthDatabase } from "./links.js";

const NativeRequestIdSchema = z.string().regex(/^nar_[A-Za-z0-9_-]{20,80}$/);
export const NativeAuthRequestSchema = z.object({
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  email: z.string().trim().email().max(254).optional(),
  provider: z.enum(["google", "apple"]).optional(),
  redirectUri: z.string().max(512).optional(),
}).strict().superRefine((input, context) => {
  if (input.email && input.provider) context.addIssue({ code: z.ZodIssueCode.custom, message: "email and provider are mutually exclusive" });
});
export const NativeAuthExchangeSchema = z.object({
  requestId: NativeRequestIdSchema,
  code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  verifier: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
}).strict();

export class NativeAuthError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 503, readonly code: string, message: string) {
    super(message);
  }
}

function randomBase64Url(bytes = 32): string {
  const value = new Uint8Array(bytes);
  crypto.getRandomValues(value);
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256(value: string, encoding: "hex" | "base64url"): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  if (encoding === "base64url") {
    let binary = "";
    for (const byte of digest) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function cleanupExpiredNativeAuthRequests(db: ParticipantAuthDatabase, now = new Date()): Promise<number> {
  return (await db.delete(participantAuthNativeRequests).where(lt(participantAuthNativeRequests.expiresAt, now))
    .returning({ id: participantAuthNativeRequests.id })).length;
}

export async function createNativeAuthRequest(
  db: ParticipantAuthDatabase,
  env: ParticipantAuthEnv,
  input: z.infer<typeof NativeAuthRequestSchema>,
) {
  const config = nativeAuthConfig(env);
  const redirectUri = input.redirectUri ?? DEFAULT_NATIVE_REDIRECT_URI;
  if (!config.redirectUris.includes(redirectUri)) {
    throw new NativeAuthError(400, "redirect-uri-not-allowed", "native redirect URI is not allowlisted");
  }
  await cleanupExpiredNativeAuthRequests(db);
  const now = new Date();
  const id = `nar_${randomBase64Url(24)}`;
  const expiresAt = new Date(now.getTime() + NATIVE_AUTH_REQUEST_TTL_MS);
  const method = input.provider ?? (input.email ? "magic-link" : "unspecified");
  await db.insert(participantAuthNativeRequests).values({
    id,
    codeChallenge: input.codeChallenge,
    method,
    callbackMode: "app",
    redirectUri,
    expiresAt,
    createdAt: now,
  });
  const callbackUrl = new URL(`${PARTICIPANT_AUTH_BASE_PATH}/native/callback`, config.callbackBaseUrl);
  callbackUrl.searchParams.set("request", id);
  return { requestId: id, callbackUrl: callbackUrl.href, redirectUri, expiresAt };
}

export async function completeNativeAuthRequest(
  db: ParticipantAuthDatabase,
  requestId: string,
  userId: string,
): Promise<string> {
  if (!NativeRequestIdSchema.safeParse(requestId).success) {
    throw new NativeAuthError(404, "native-request-not-found", "native authorization request was not found");
  }
  const code = randomBase64Url();
  const codeHash = await sha256(code, "hex");
  return db.transaction(async (tx) => {
    const nativeRequest = (await tx.select().from(participantAuthNativeRequests)
      .where(eq(participantAuthNativeRequests.id, requestId)).limit(1).for("update"))[0];
    if (!nativeRequest) throw new NativeAuthError(404, "native-request-not-found", "native authorization request was not found");
    if (nativeRequest.expiresAt <= new Date()) {
      throw new NativeAuthError(410, "native-request-expired", "native authorization request expired");
    }
    const existing = (await tx.select({ requestId: participantAuthNativeGrants.requestId })
      .from(participantAuthNativeGrants).where(eq(participantAuthNativeGrants.requestId, requestId)).limit(1))[0];
    if (existing) throw new NativeAuthError(409, "native-request-already-authorized", "native authorization request was already completed");
    const now = new Date();
    await tx.insert(participantAuthNativeGrants).values({
      requestId,
      userId,
      codeHash,
      expiresAt: new Date(now.getTime() + NATIVE_AUTH_CODE_TTL_MS),
      consumedAt: null,
      createdAt: now,
    });
    const redirect = new URL(nativeRequest.redirectUri);
    redirect.searchParams.set("request", requestId);
    redirect.searchParams.set("code", code);
    return redirect.href;
  });
}

export async function exchangeNativeAuthCode(
  db: ParticipantAuthDatabase,
  env: Pick<ParticipantAuthEnv, "PARTICIPANT_AUTH_SECRET">,
  input: z.infer<typeof NativeAuthExchangeSchema>,
) {
  if (!env.PARTICIPANT_AUTH_SECRET) throw new NativeAuthError(503, "native-auth-unavailable", "credential signing is unavailable");
  const codeHash = await sha256(input.code, "hex");
  const verifierChallenge = await sha256(input.verifier, "base64url");
  const sessionToken = randomBase64Url();
  const credential = `${sessionToken}.${await makeSignature(sessionToken, env.PARTICIPANT_AUTH_SECRET)}`;
  const expiresAt = await db.transaction(async (tx) => {
    const nativeRequest = (await tx.select().from(participantAuthNativeRequests)
      .where(eq(participantAuthNativeRequests.id, input.requestId)).limit(1).for("update"))[0];
    const grant = (await tx.select().from(participantAuthNativeGrants)
      .where(eq(participantAuthNativeGrants.requestId, input.requestId)).limit(1).for("update"))[0];
    if (!nativeRequest || !grant) {
      throw new NativeAuthError(404, "native-request-not-found", "native authorization request was not found");
    }
    if (grant.consumedAt) throw new NativeAuthError(409, "authorization-code-already-used", "authorization code was already used");
    if (nativeRequest.expiresAt <= new Date() || grant.expiresAt <= new Date()) {
      throw new NativeAuthError(410, "authorization-code-expired", "native authorization request or code expired");
    }
    if (grant.codeHash !== codeHash) {
      throw new NativeAuthError(401, "authorization-code-invalid", "authorization code is invalid");
    }
    if (nativeRequest.codeChallenge !== verifierChallenge) {
      throw new NativeAuthError(403, "verifier-mismatch", "code verifier does not match the native request");
    }
    const now = new Date();
    const consumed = await tx.update(participantAuthNativeGrants).set({ consumedAt: now }).where(and(
      eq(participantAuthNativeGrants.requestId, input.requestId),
      isNull(participantAuthNativeGrants.consumedAt),
    )).returning({ requestId: participantAuthNativeGrants.requestId });
    if (consumed.length !== 1) {
      throw new NativeAuthError(409, "authorization-code-already-used", "authorization code was already used");
    }
    const sessionExpiresAt = new Date(now.getTime() + PARTICIPANT_SESSION_SECONDS * 1000);
    await tx.insert(participantAuthSessions).values({
      id: crypto.randomUUID(),
      token: sessionToken,
      userId: grant.userId,
      expiresAt: sessionExpiresAt,
      ipAddress: null,
      userAgent: null,
      activeOrganizationId: null,
      createdAt: now,
      updatedAt: now,
    });
    return sessionExpiresAt;
  });
  return { credential, expiresAt };
}
