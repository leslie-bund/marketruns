import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";
import { ParticipantSelfSchema, type ParticipantSelf } from "@market-runs/proto";
import { clearSession } from "./auth";

/**
 * The device's minimized self-profile (ADR-0004/0015). The edge's single auth
 * seam (resolveParticipant) prefers the live session; matching identity headers
 * remain only for the explicit header-auth development posture. Document hashes,
 * capture references, and consent receipts are never cached here.
 */

const STORAGE_KEY = "market-runs:active-participant";

let cache: ParticipantSelf | null = null;
let loaded = false;
const listeners = new Set<(participant: ParticipantSelf | null) => void>();

export function getActiveParticipant(): ParticipantSelf | null {
  return cache;
}

/** The auth seam on the client: identity headers for every request. */
export function participantHeaders(): Record<string, string> {
  const participant = cache;
  if (!participant) return {};
  return { "x-participant-id": participant.id, "x-participant-role": participant.role };
}

export async function loadActiveParticipant(): Promise<ParticipantSelf | null> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY).catch(() => null);
  let stored: unknown = null;
  try { stored = raw ? JSON.parse(raw) : null; } catch { stored = null; }
  const parsed = ParticipantSelfSchema.safeParse(stored);
  cache = parsed.success ? parsed.data : null;
  loaded = true;
  if (cache) await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(cache)).catch(() => undefined);
  else if (raw) await AsyncStorage.removeItem(STORAGE_KEY).catch(() => undefined);
  return cache;
}

export async function setActiveParticipant(participant: ParticipantSelf | null): Promise<void> {
  const minimized = participant ? ParticipantSelfSchema.parse(participant) : null;
  if (cache?.id !== minimized?.id) await clearSession();
  cache = minimized;
  loaded = true;
  if (minimized) await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(minimized)).catch(() => undefined);
  else await AsyncStorage.removeItem(STORAGE_KEY).catch(() => undefined);
  for (const listener of listeners) listener(minimized);
}

export function useActiveParticipant(): { participant: ParticipantSelf | null; loading: boolean } {
  const [participant, setParticipant] = useState<ParticipantSelf | null>(cache);
  const [loading, setLoading] = useState(!loaded);

  useEffect(() => {
    void loadActiveParticipant().then((next) => {
      setParticipant(next);
      setLoading(false);
    });
    const listener = (next: ParticipantSelf | null) => setParticipant(next);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  return { participant, loading };
}
