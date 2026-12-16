import { EDGE_URL } from "./config";
import { AuthError } from "./auth";
import {
  getParticipantCredential,
  saveParticipantCredential,
} from "./participant-credential-store";
import {
  createCodeVerifier,
  NATIVE_AUTH_REDIRECT_URI,
  parseNativeAuthCallback,
  sha256Base64Url,
  validatedHttpsUrl,
  type NativeAuthCallback,
} from "./native-auth-core";
import {
  clearPendingNativeAuth,
  loadPendingNativeAuth,
  savePendingNativeAuth,
} from "./participant-native-store";

export { clearParticipantCredential, getParticipantCredential } from "./participant-credential-store";

export type ParticipantCredentialLink = {
  participantId: string;
  linkedAt: number;
  participantBearerRequired: true;
  freshFacePath: "/auth/face/verify";
};

export type ParticipantCredentialExchange = {
  participantId: string;
  session: {
    token: string;
    tokenId: string;
    expiresAt: number;
  };
  trustedDeviceRegistrationPath?: "/auth/device-key/register";
};

type HeaderReader = Pick<Headers, "get">;

type ParticipantAuthResponse = {
  body: Record<string, unknown>;
  headers: Headers;
};

export function participantCredentialHeaders(credential: string): Record<string, string> {
  const normalized = credential.trim();
  if (!normalized || /\s/.test(normalized)) throw new AuthError(400, "invalid-credential", "The participant credential is invalid.");
  return { authorization: `Bearer ${normalized}` };
}

export function parseSetAuthToken(headers: HeaderReader): string {
  const credential = headers.get("set-auth-token")?.trim();
  if (!credential || /\s/.test(credential)) {
    throw new AuthError(502, "missing-participant-credential", "The identity service did not return a usable set-auth-token credential.");
  }
  return credential;
}

async function participantAuthRequest(
  path: string,
  init: RequestInit,
  credential?: string,
  faceToken?: string,
): Promise<ParticipantAuthResponse> {
  const response = await fetch(`${EDGE_URL}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      origin: `${new URL(NATIVE_AUTH_REDIRECT_URI).protocol}//`,
      ...(credential ? participantCredentialHeaders(credential) : {}),
      ...(faceToken ? { "x-face-authorization": `Bearer ${faceToken}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    throw new AuthError(
      response.status,
      String(body.error ?? "unknown"),
      String(body.message ?? response.statusText),
      body,
    );
  }
  return { body, headers: response.headers };
}

function parseParticipantLink(body: Record<string, unknown>): ParticipantCredentialLink {
  if (
    typeof body.participantId !== "string" || !body.participantId ||
    typeof body.linkedAt !== "number" || !Number.isFinite(body.linkedAt) ||
    body.participantBearerRequired !== true || body.freshFacePath !== "/auth/face/verify"
  ) {
    throw new AuthError(502, "invalid-participant-link", "The identity service returned an invalid Participant credential link.");
  }
  return {
    participantId: body.participantId,
    linkedAt: body.linkedAt,
    participantBearerRequired: true,
    freshFacePath: "/auth/face/verify",
  };
}

async function storedCredential(explicit?: string): Promise<string> {
  const credential = explicit ?? await getParticipantCredential();
  if (!credential) throw new AuthError(401, "credential-required", "Sign in with your participant email credential first.");
  return credential;
}

export async function resolveParticipantCredential(credential?: string): Promise<ParticipantCredentialLink> {
  const token = await storedCredential(credential);
  const response = await participantAuthRequest("/participant-auth/participant", { method: "GET" }, token);
  return parseParticipantLink(response.body);
}

async function emailCredential(
  path: "/participant-auth/sign-up/email" | "/participant-auth/sign-in/email",
  input: { name?: string; email: string; password: string },
): Promise<ParticipantCredentialLink> {
  const response = await participantAuthRequest(path, {
    method: "POST",
    body: JSON.stringify(input),
  });
  const credential = parseSetAuthToken(response.headers);
  await saveParticipantCredential(credential);
  return resolveParticipantCredential(credential);
}

export function signUpWithEmail(input: {
  name: string;
  email: string;
  password: string;
}): Promise<ParticipantCredentialLink> {
  if (!input.name.trim()) throw new AuthError(400, "name-required", "Enter your display name.");
  return emailCredential("/participant-auth/sign-up/email", input);
}

export function signInWithEmail(input: {
  email: string;
  password: string;
}): Promise<ParticipantCredentialLink> {
  return emailCredential("/participant-auth/sign-in/email", input);
}

export async function exchangeParticipantCredential(input: {
  faceToken?: string;
  credential?: string;
}): Promise<ParticipantCredentialExchange> {
  const credential = await storedCredential(input.credential);
  const response = await participantAuthRequest(
    "/participant-auth/exchange",
    { method: "POST", body: "{}" },
    credential,
    input.faceToken,
  );
  const body = response.body;
  const session = body.session;
  if (
    typeof body.participantId !== "string" || !body.participantId ||
    typeof session !== "object" || session === null ||
    typeof (session as Record<string, unknown>).token !== "string" ||
    typeof (session as Record<string, unknown>).tokenId !== "string" ||
    typeof (session as Record<string, unknown>).expiresAt !== "number"
  ) {
    throw new AuthError(502, "invalid-participant-exchange", "The identity service returned an invalid Participant bearer exchange.");
  }
  const exchanged = session as Record<string, unknown>;
  return {
    participantId: body.participantId,
    session: {
      token: exchanged.token as string,
      tokenId: exchanged.tokenId as string,
      expiresAt: exchanged.expiresAt as number,
    },
    ...(body.trustedDeviceRegistrationPath === "/auth/device-key/register"
      ? { trustedDeviceRegistrationPath: "/auth/device-key/register" as const }
      : {}),
  };
}

export type ParticipantNativeRequest = {
  requestId: string;
  callbackUrl: string;
  redirectUri: typeof NATIVE_AUTH_REDIRECT_URI;
  expiresAt: number;
};

async function createParticipantNativeRequest(
  input: { email: string } | { provider: "google" | "apple" },
): Promise<ParticipantNativeRequest> {
  const verifier = createCodeVerifier();
  const codeChallenge = await sha256Base64Url(verifier);
  const response = await participantAuthRequest("/participant-auth/native/requests", {
    method: "POST",
    body: JSON.stringify({ codeChallenge, ...input, redirectUri: NATIVE_AUTH_REDIRECT_URI }),
  });
  const body = response.body;
  if (
    typeof body.requestId !== "string" || !/^nar_[A-Za-z0-9_-]{20,80}$/.test(body.requestId) ||
    typeof body.callbackUrl !== "string" || body.redirectUri !== NATIVE_AUTH_REDIRECT_URI ||
    typeof body.expiresAt !== "number" || !Number.isFinite(body.expiresAt) || body.expiresAt <= Date.now()
  ) {
    throw new AuthError(502, "invalid-native-request", "The identity service returned an invalid native authorization request.");
  }
  const request: ParticipantNativeRequest = {
    requestId: body.requestId,
    callbackUrl: validatedHttpsUrl(body.callbackUrl, "The native callback"),
    redirectUri: NATIVE_AUTH_REDIRECT_URI,
    expiresAt: body.expiresAt,
  };
  await savePendingNativeAuth({ requestId: request.requestId, verifier, expiresAt: request.expiresAt });
  return request;
}

export async function requestParticipantMagicLink(email: string): Promise<ParticipantNativeRequest> {
  const request = await createParticipantNativeRequest({ email });
  try {
    await participantAuthRequest("/participant-auth/sign-in/magic-link", {
      method: "POST",
      body: JSON.stringify({ email, callbackURL: request.callbackUrl }),
    });
    return request;
  } catch (error) {
    await clearPendingNativeAuth();
    throw error;
  }
}

export async function startParticipantSocialSignIn(
  provider: "google" | "apple",
): Promise<{ url: string; request: ParticipantNativeRequest }> {
  const request = await createParticipantNativeRequest({ provider });
  try {
    const response = await participantAuthRequest("/participant-auth/sign-in/social", {
      method: "POST",
      body: JSON.stringify({ provider, callbackURL: request.callbackUrl }),
    });
    if (typeof response.body.url !== "string") {
      throw new AuthError(502, "native-oauth-unavailable", "The provider did not return an authorization URL; no sign-in was started.");
    }
    return {
      url: validatedHttpsUrl(response.body.url, "The provider authorization URL"),
      request,
    };
  } catch (error) {
    await clearPendingNativeAuth();
    throw error;
  }
}

export async function getParticipantNativeRequestState(): Promise<{ requestId: string; expiresAt: number } | null> {
  const pending = await loadPendingNativeAuth();
  return pending ? { requestId: pending.requestId, expiresAt: pending.expiresAt } : null;
}

export async function cancelParticipantNativeAuth(): Promise<void> {
  await clearPendingNativeAuth();
}

export async function completeParticipantNativeAuth(
  input: string | NativeAuthCallback,
): Promise<ParticipantCredentialLink | null> {
  let callback: NativeAuthCallback | null;
  try {
    callback = typeof input === "string" ? parseNativeAuthCallback(input) : input;
    if (callback && (
      !/^nar_[A-Za-z0-9_-]{20,80}$/.test(callback.requestId) ||
      !/^[A-Za-z0-9_-]{43}$/.test(callback.code)
    )) {
      throw new AuthError(400, "invalid-native-callback", "The app callback contains an invalid request or authorization code.");
    }
  } catch (error) {
    await clearPendingNativeAuth();
    throw error;
  }
  if (!callback) return null;

  const pending = await loadPendingNativeAuth();
  if (!pending) {
    throw new AuthError(409, "native-request-not-pending", "No matching native authorization request is pending. Start sign-in again.");
  }
  try {
    if (pending.expiresAt <= Date.now()) {
      throw new AuthError(410, "native-request-expired", "The native authorization request expired. Start sign-in again.");
    }
    if (callback.requestId !== pending.requestId) {
      throw new AuthError(409, "native-request-mismatch", "The app callback does not match the pending native authorization request. Start again.");
    }
    const response = await participantAuthRequest("/participant-auth/native/exchange", {
      method: "POST",
      body: JSON.stringify({ requestId: pending.requestId, code: callback.code, verifier: pending.verifier }),
    });
    const credential = parseSetAuthToken(response.headers);
    await saveParticipantCredential(credential);
    return await resolveParticipantCredential(credential);
  } finally {
    await clearPendingNativeAuth();
  }
}
