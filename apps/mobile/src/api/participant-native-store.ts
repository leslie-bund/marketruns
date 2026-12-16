import * as SecureStore from "expo-secure-store";

export const PENDING_NATIVE_AUTH_KEY = "market-runs.participant-auth-native-pending";

export type PendingNativeAuth = {
  requestId: string;
  verifier: string;
  expiresAt: number;
};

function validatePending(value: unknown): PendingNativeAuth | null {
  if (typeof value !== "object" || value === null) return null;
  const pending = value as Record<string, unknown>;
  if (
    typeof pending.requestId !== "string" || !/^nar_[A-Za-z0-9_-]{20,80}$/.test(pending.requestId) ||
    typeof pending.verifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(pending.verifier) ||
    typeof pending.expiresAt !== "number" || !Number.isFinite(pending.expiresAt)
  ) return null;
  return {
    requestId: pending.requestId,
    verifier: pending.verifier,
    expiresAt: pending.expiresAt,
  };
}

export async function savePendingNativeAuth(pending: PendingNativeAuth): Promise<void> {
  const validated = validatePending(pending);
  if (!validated) throw new Error("Invalid pending native authorization state.");
  try {
    await SecureStore.setItemAsync(PENDING_NATIVE_AUTH_KEY, JSON.stringify(validated));
  } catch {
    throw new Error("Secure storage is unavailable; the PKCE verifier was not persisted.");
  }
}

export async function loadPendingNativeAuth(): Promise<PendingNativeAuth | null> {
  let raw: string | null;
  try {
    raw = await SecureStore.getItemAsync(PENDING_NATIVE_AUTH_KEY);
  } catch {
    throw new Error("Secure storage is unavailable; the pending PKCE verifier could not be read.");
  }
  if (!raw) return null;
  try {
    const pending = validatePending(JSON.parse(raw));
    if (pending) return pending;
  } catch {
  }
  await clearPendingNativeAuth();
  return null;
}

export async function clearPendingNativeAuth(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(PENDING_NATIVE_AUTH_KEY);
  } catch {
    throw new Error("Secure storage is unavailable; the pending PKCE verifier could not be removed.");
  }
}
