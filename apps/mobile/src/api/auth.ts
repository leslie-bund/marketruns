import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import type { BiometricConsent, FaceCaptureConfigResponse, FaceUserDetails, IdentityDocument, SealedFaceJob } from "@market-runs/proto";
import { EDGE_URL } from "./config";
import { clearParticipantCredential } from "./participant-credential-store";

/**
 * Identity sessions and device credentials — the client side of the identity
 * worker, reached through the edge's /auth/* proxy. Three pieces of device
 * state, each with exactly one home:
 *
 * - Participant email credential (SecureStore `market-runs.participant-credential`):
 *   basic credential access only. It is exchanged with a fresh face bearer before
 *   marketplace use or trusted-device registration; web uses a marked dev-only fallback.
 * - Auth session (AsyncStorage `market-runs:auth-session`): the bearer token
 *   returned by face verify or device-key authenticate. The wire client
 *   attaches it as `Authorization: Bearer` on every request while it's cached
 *   and unexpired — the edge prefers a valid session over the dev participant
 *   headers, which stay attached either way (ADR-0015's seam does not move).
 *   A session the server rejects (401 session-expired / session-invalid) is
 *   cleared here and the listener set drops screens back to "sign in again".
 * - Device credential id (AsyncStorage `market-runs:device-credential`): the
 *   server-issued credentialId from device-key registration. Not secret —
 *   useless without the secret below.
 * - Device secret (expo-secure-store, key `market-runs.device-secret`): the
 *   actual key material. SecureStore only (Keychain / Keystore), NEVER plain
 *   AsyncStorage on a real device. Expo web has no SecureStore backend, so
 *   dev-on-web falls back to AsyncStorage under a key flagged insecure.
 *
 * Errors carry the server's code and full body (`details`) so screens can
 * surface banded results honestly — e.g. face-mismatch ships a
 * similarityBucket, never a raw score.
 */

export class AuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export interface AuthSession {
  token: string;
  tokenId: string;
  /** Server-issued expiry, epoch millis. */
  expiresAt: number;
}

export interface DeviceCredentialRef {
  participantId: string;
  credentialId: string;
}

export interface PendingEnrollment {
  participantId: string;
  enrollmentProof: string;
  userDetails: FaceUserDetails;
  identityDocument?: { country: "NG"; idType: "BVN" | "NIN"; idNumber: string };
  jobId?: string | undefined;
}

let pendingEnrollment: PendingEnrollment | null = null;

export function setPendingEnrollment(input: PendingEnrollment): void {
  pendingEnrollment = {
    ...input,
    userDetails: { ...input.userDetails },
    ...(input.identityDocument ? { identityDocument: { ...input.identityDocument } } : {}),
  };
}

export function getPendingEnrollment(participantId: string): PendingEnrollment | null {
  return pendingEnrollment?.participantId === participantId ? pendingEnrollment : null;
}

export function providerUserDetails(givenNames: string, lastName: string, email: string): FaceUserDetails {
  if (!givenNames.trim()) throw new Error("Given names are required");
  if (!lastName.trim()) throw new Error("Last name is required");
  if (!email.trim()) throw new Error("Email is required");
  return { givenNames: givenNames.trim(), lastName: lastName.trim(), email: email.trim() };
}

export function clearPendingEnrollment(): void {
  pendingEnrollment = null;
}

/* ------------------------------------------------------------------ */
/* Session cache (mirrors the active-participant pattern)              */
/* ------------------------------------------------------------------ */

const SESSION_KEY = "market-runs:auth-session";

let sessionCache: AuthSession | null = null;
let sessionLoaded = false;
const sessionListeners = new Set<(session: AuthSession | null) => void>();

/** The cached session, or null when missing/expired (expiry is honored client-side too). */
export function getSession(): AuthSession | null {
  if (!sessionCache) return null;
  if (sessionCache.expiresAt > Date.now()) return sessionCache;
  sessionCache = null;
  sessionLoaded = true;
  void AsyncStorage.removeItem(SESSION_KEY).catch(() => undefined);
  // getSession is also read during render; notify after the current call stack.
  queueMicrotask(() => { for (const listener of sessionListeners) listener(null); });
  return null;
}

export async function loadSession(): Promise<AuthSession | null> {
  const raw = await AsyncStorage.getItem(SESSION_KEY).catch(() => null);
  sessionCache = raw ? (JSON.parse(raw) as AuthSession) : null;
  sessionLoaded = true;
  return getSession();
}

async function setSessionCache(session: AuthSession | null): Promise<void> {
  sessionCache = session;
  sessionLoaded = true;
  if (session) await AsyncStorage.setItem(SESSION_KEY, JSON.stringify(session)).catch(() => undefined);
  else await AsyncStorage.removeItem(SESSION_KEY).catch(() => undefined);
  const live = getSession();
  for (const listener of sessionListeners) listener(live);
}

/** Adopt only the server-issued session returned for an already-selected capability. */
export async function replaceAuthSession(session: AuthSession): Promise<void> {
  if (!session.token || !session.tokenId || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= Date.now()) {
    throw new AuthError(502, "invalid-session", "The selected capability returned an invalid session. Sign in again before continuing.");
  }
  await setSessionCache(session);
}

/** Sign-out / session death: drop the cached token and notify screens. */
export async function clearSession(): Promise<void> {
  await setSessionCache(null);
}

/** The auth header for the wire client — empty when there's no live session. */
export function sessionHeaders(): Record<string, string> {
  const session = getSession();
  return session ? { authorization: `Bearer ${session.token}` } : {};
}

/** Reactive read for screens: re-renders when a session lands or dies. */
export function useAuthSession(): { session: AuthSession | null; loading: boolean } {
  const [session, setSession] = useState<AuthSession | null>(getSession());
  const [loading, setLoading] = useState(!sessionLoaded);

  useEffect(() => {
    void loadSession().then((next) => {
      setSession(next);
      setLoading(false);
    });
    const listener = (next: AuthSession | null) => setSession(next);
    sessionListeners.add(listener);
    return () => {
      sessionListeners.delete(listener);
    };
  }, []);

  return { session, loading };
}

/* ------------------------------------------------------------------ */
/* Device credential: cached id (AsyncStorage) + secret (SecureStore)  */
/* ------------------------------------------------------------------ */

const CREDENTIAL_KEY = "market-runs:device-credential";
// SecureStore keys allow only letters, digits, ".", "-", "_" — no ":".
const SECRET_KEY = "market-runs.device-secret";
const SECRET_FALLBACK_KEY = "market-runs:device-secret-INSECURE-dev-web";

let credentialCache: DeviceCredentialRef | null = null;
let credentialLoaded = false;
const credentialListeners = new Set<() => void>();

export function getCachedDeviceCredential(): DeviceCredentialRef | null {
  return credentialCache;
}

export async function loadDeviceCredential(): Promise<DeviceCredentialRef | null> {
  const raw = await AsyncStorage.getItem(CREDENTIAL_KEY).catch(() => null);
  credentialCache = raw ? (JSON.parse(raw) as DeviceCredentialRef) : null;
  credentialLoaded = true;
  return credentialCache;
}

async function setCredentialCache(credential: DeviceCredentialRef | null): Promise<void> {
  credentialCache = credential;
  credentialLoaded = true;
  if (credential) await AsyncStorage.setItem(CREDENTIAL_KEY, JSON.stringify(credential)).catch(() => undefined);
  else await AsyncStorage.removeItem(CREDENTIAL_KEY).catch(() => undefined);
  for (const listener of credentialListeners) listener();
}

/**
 * Dev identity reset drops the cached credentialId — the SecureStore secret
 * deliberately stays: clearing it would orphan the server-side credential row
 * (a dev server with upsert disabled would then answer 409 credential-exists
 * on re-register, with no way back but a device reset). Note the server row
 * may linger after reset; revoke it server-side if that matters.
 */
export async function clearDeviceCredentialCache(): Promise<void> {
  await setCredentialCache(null);
}

/**
 * Normal local sign-out: remove the participant credential, this device's key,
 * and bearer session without resetting the onboarded participant or inventing
 * a server revocation call.
 * Native SecureStore failure aborts before any auth state is cleared.
 */
export async function signOut(): Promise<void> {
  if (Platform.OS === "web") {
    await clearParticipantCredential();
    await AsyncStorage.removeItem(SECRET_FALLBACK_KEY).catch(() => undefined);
    await SecureStore.deleteItemAsync(SECRET_KEY).catch(() => undefined);
  } else {
    try {
      await clearParticipantCredential();
      await SecureStore.deleteItemAsync(SECRET_KEY);
    } catch {
      throw new AuthError(500, "secure-store-unavailable", "Sign out could not remove your secure credentials. You are still signed in; check device security settings and try again.");
    }
  }
  await clearDeviceCredentialCache();
  await clearSession();
}

export function useDeviceCredential(): { credential: DeviceCredentialRef | null; loading: boolean } {
  const [credential, setCredential] = useState<DeviceCredentialRef | null>(credentialCache);
  const [loading, setLoading] = useState(!credentialLoaded);

  useEffect(() => {
    void loadDeviceCredential().then((next) => {
      setCredential(next);
      setLoading(false);
    });
    const listener = () => setCredential(credentialCache);
    credentialListeners.add(listener);
    return () => {
      credentialListeners.delete(listener);
    };
  }, []);

  return { credential, loading };
}

function randomSecret(): string {
  const bytes = new Uint8Array(32);
  const cryptoApi = (globalThis as { crypto?: { getRandomValues?: (array: Uint8Array) => void } }).crypto;
  if (cryptoApi?.getRandomValues) {
    cryptoApi.getRandomValues(bytes);
  } else {
    // Dev-grade fallback — Hermes and web both ship getRandomValues in practice.
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Read the device secret, generating and storing it on first use. */
async function getOrCreateDeviceSecret(): Promise<string> {
  try {
    const existing = await SecureStore.getItemAsync(SECRET_KEY);
    if (existing) return existing;
    const secret = randomSecret();
    await SecureStore.setItemAsync(SECRET_KEY, secret);
    return secret;
  } catch {
    if (Platform.OS !== "web") {
      throw new AuthError(500, "secure-store-unavailable", "Secure storage is unavailable on this device. Your device key was not stored; try again after checking device security settings.");
    }
    // Expo web has no SecureStore backend — dev-only fallback, flagged in the key.
    const existing = await AsyncStorage.getItem(SECRET_FALLBACK_KEY).catch(() => null);
    if (existing) return existing;
    const secret = randomSecret();
    await AsyncStorage.setItem(SECRET_FALLBACK_KEY, secret).catch(() => undefined);
    return secret;
  }
}

async function readDeviceSecret(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(SECRET_KEY);
  } catch {
    if (Platform.OS !== "web") {
      throw new AuthError(500, "secure-store-unavailable", "Secure storage is unavailable on this device. Your device key could not be read; try again after checking device security settings.");
    }
    return AsyncStorage.getItem(SECRET_FALLBACK_KEY).catch(() => null);
  }
}

/* ------------------------------------------------------------------ */
/* /auth/* wire calls (raw fetch — the wire client imports this module */
/* for session headers, so going through client.ts would be a cycle)   */
/* ------------------------------------------------------------------ */

async function authRequest<T>(path: string, body: unknown, method = "POST", timeoutMs = 20_000): Promise<T> {
  const authorization = sessionHeaders();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${EDGE_URL}${path}`, {
      method,
      headers: { "content-type": "application/json", ...authorization },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const parsed = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      if (response.status === 401 && authorization.authorization) void clearSession();
      throw new AuthError(response.status, String(parsed.error ?? "unknown"), String(parsed.message ?? response.statusText), parsed);
    }
    return parsed as T;
  } catch (cause) {
    if (controller.signal.aborted) throw new AuthError(408, "identity-timeout", "The identity request timed out. Check your connection and retry.");
    throw cause;
  } finally {
    clearTimeout(timer);
  }
}

export interface FaceEnrollResponse {
  participantId: string;
  enrolled: boolean;
  modelVersion: string;
  enrolledAt: number;
  session?: AuthSession;
}

/**
 * Async hybrid enrollment answers 202 with a job handle; the participant-bound
 * proof authorizes POST /auth/face/job polling. Routine verify and recovery stay
 * synchronous, private liveness + participant 1:1 with no vendor job.
 */
export interface FaceJobPending {
  participantId: string;
  kind: "enrollment" | "authentication";
  status: "pending";
  jobId: string;
  submittedAt: number;
}

/** Discriminator: a 202 body carries jobId + status "pending"; sync bodies don't. */
export function isFaceJobPending(body: unknown): body is FaceJobPending {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as Record<string, unknown>).status === "pending" &&
    typeof (body as Record<string, unknown>).jobId === "string"
  );
}

/**
 * Start proof-bound hybrid enrollment while the participant is pending or
 * already verified. `image` and `livenessImages` are the original base64 JPEG
 * bytes returned by the Smile ID SDK, and `consent` comes from its consent CTA.
 * `userDetails` carries the identity-document names and contact email collected at onboarding.
 * Async mode resolves to a 202 job handle; the caller polls awaitFaceJob with
 * the same participant-bound proof.
 */
export const BIOMETRIC_CONSENT_VERSION = "biometric-capture-v2";
export function freshBiometricConsent() {
  return { version: BIOMETRIC_CONSENT_VERSION, granted: true as const, grantedAt: Date.now() };
}
export interface FaceCaptureInput { image: string; livenessImages: string[]; sealedJob: SealedFaceJob }
export type FaceCaptureConfig = FaceCaptureConfigResponse;
export async function getFaceCaptureConfig(input: {
  participantId: string; enrollmentProof: string; userDetails: FaceUserDetails; identityDocument: IdentityDocument;
}): Promise<FaceCaptureConfig> {
  return authRequest<FaceCaptureConfig>("/auth/face/capture-config", input);
}
export async function enrollFace(input: FaceCaptureInput & {
  participantId: string; enrollmentProof: string; consent: BiometricConsent;
  userDetails?: FaceUserDetails;
  identityDocument?: IdentityDocument;
}): Promise<FaceEnrollResponse | FaceJobPending> {
  const body = await authRequest<FaceEnrollResponse | FaceJobPending>("/auth/face/enroll", input, "POST", 90_000);
  if (!isFaceJobPending(body) && body.session) await setSessionCache(body.session);
  return body;
}

export interface FaceVerifyResponse {
  participantId: string;
  verified: boolean;
  session: AuthSession;
}

/** Face sign-in: verify one fresh frame against the enrolled template and adopt the session. */
export async function verifyFace(input: { image: string; participantId: string }): Promise<FaceVerifyResponse | FaceJobPending> {
  const body = await authRequest<FaceVerifyResponse | FaceJobPending>("/auth/face/verify", { ...input, consent: freshBiometricConsent() }, "POST", 90_000);
  // Routine verification is local and synchronous; the union keeps compatibility
  // with older dev deployments while async enrollment uses awaitFaceJob.
  if (!isFaceJobPending(body)) await setSessionCache(body.session);
  return body;
}

/** One poll of an async face job. Pending is a 200; failure is a thrown 401 face-mismatch. */
export interface FaceJobPollPending {
  jobId: string;
  participantId: string;
  kind: "enrollment" | "authentication";
  status: "pending";
  completedAt: null;
}

export interface FaceJobComplete {
  jobId: string;
  participantId: string;
  kind: "enrollment" | "authentication";
  status: "complete";
  completedAt: number | null;
  /** Issued at collection so the participant can confirm the prefilled display name. */
  session?: AuthSession;
  suggestedDisplayName?: string;
  verifiedLegalName?: string;
}

export interface FaceJobPollInput {
  jobId: string;
  participantId: string;
  enrollmentProof?: string;
}

export async function pollFaceJob(input: FaceJobPollInput): Promise<FaceJobPollPending | FaceJobComplete> {
  return authRequest<FaceJobPollPending | FaceJobComplete>("/auth/face/job", input);
}

const FACE_JOB_INTERVAL_MS = 2_000;
const FACE_JOB_TIMEOUT_MS = 10 * 60_000;

/**
 * Poll an async face job to its verdict at the server's ten-minute expiry. A completed
 * authentication job's session is cached here — screens just await. Failure
 * throws AuthError(401, "face-mismatch"), exactly like the sync path, so
 * screens reuse one error handler. Timeout throws AuthError(408,
 * "face-job-timeout") and retains the in-memory job handle for an explicit resume.
 */
export async function awaitFaceJob(input: FaceJobPollInput): Promise<FaceJobComplete> {
  const deadline = Date.now() + FACE_JOB_TIMEOUT_MS;
  for (;;) {
    const status = await pollFaceJob(input);
    if (status.status === "complete") {
      if (status.session) await setSessionCache(status.session);
      return status;
    }
    if (Date.now() >= deadline) {
      throw new AuthError(408, "face-job-timeout", "Verification is taking too long — check your connection and try again.");
    }
    await new Promise((resolve) => setTimeout(resolve, FACE_JOB_INTERVAL_MS));
  }
}

export interface DeviceKeyRegisterResponse {
  credentialId: string;
  [key: string]: unknown;
}

/**
 * Register this device's key after enrollment. The secret is generated once,
 * lives in SecureStore, and never leaves the device again — the server stores
 * its hash. 409 credential-exists means the server has upsert disabled and a
 * credential already exists; the caller surfaces that honestly and offers the
 * device-reset path.
 */
export async function registerDeviceKey(input: { participantId: string; deviceLabel?: string; enrollmentProof?: string }): Promise<DeviceKeyRegisterResponse> {
  const secret = await getOrCreateDeviceSecret();
  const body = await authRequest<DeviceKeyRegisterResponse>("/auth/device-key/register", {
    participantId: input.participantId,
    credentialType: "device-key",
    secret,
    ...(input.enrollmentProof ? { enrollmentProof: input.enrollmentProof } : {}),
    ...(input.deviceLabel ? { deviceLabel: input.deviceLabel } : {}),
  });
  await setCredentialCache({ participantId: input.participantId, credentialId: body.credentialId });
  return body;
}

export interface DeviceKeyAuthResponse {
  participantId: string;
  session: AuthSession;
  [key: string]: unknown;
}

/**
 * Device-key sign-in: cached credentialId + the SecureStore secret. Throws
 * AuthError(400, "no-credential") locally when this device never registered
 * (or the cache was reset) — same code the server uses, so screens handle
 * both paths identically.
 */
export async function authenticateDeviceKey(participantId: string): Promise<DeviceKeyAuthResponse> {
  const credential = credentialCache ?? (await loadDeviceCredential());
  const secret = await readDeviceSecret();
  if (!credential || credential.participantId !== participantId || !secret) {
    throw new AuthError(400, "no-credential", "This device has no registered key — sign in with your face or request a device reset.");
  }
  const body = await authRequest<DeviceKeyAuthResponse>("/auth/device-key/authenticate", {
    participantId,
    credentialId: credential.credentialId,
    secret,
  });
  await setSessionCache(body.session);
  return body;
}

export interface DeviceRecoveryResponse { participantId: string; recovered: true; credentialId: string; session: AuthSession }
/** Lost-device recovery requires one fresh frame and a participant-specific 1:1 match. */
export async function recoverDevice(input: { image: string; participantId: string; deviceLabel?: string }): Promise<DeviceRecoveryResponse> {
  const secret = await getOrCreateDeviceSecret();
  const body = await authRequest<DeviceRecoveryResponse>("/auth/recovery", {
    ...input, consent: freshBiometricConsent(), credentialType: "device-key", secret,
  }, "POST", 90_000);
  await setCredentialCache({ participantId: input.participantId, credentialId: body.credentialId });
  await setSessionCache(body.session);
  return body;
}
export async function confirmDisplayName(participantId: string, displayName: string): Promise<void> {
  await authRequest(`/auth/identity/${encodeURIComponent(participantId)}/display-name`, { displayName }, "PATCH");
}
