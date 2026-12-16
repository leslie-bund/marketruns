import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

export const PARTICIPANT_CREDENTIAL_KEY = "market-runs.participant-credential";
export const PARTICIPANT_CREDENTIAL_WEB_KEY = "market-runs:participant-credential-INSECURE-dev-web";

export class ParticipantCredentialStorageError extends Error {
  readonly code = "secure-store-unavailable";
}

function normalizedCredential(credential: string): string {
  const normalized = credential.trim();
  if (!normalized || /\s/.test(normalized)) {
    throw new ParticipantCredentialStorageError("The participant credential is invalid.");
  }
  return normalized;
}

function assertWebDevelopment(): void {
  if (process.env.NODE_ENV === "production") {
    throw new ParticipantCredentialStorageError("Participant credential storage requires a native development build; production web has no secure credential store.");
  }
}

export async function getParticipantCredential(): Promise<string | null> {
  if (Platform.OS === "web") {
    if (process.env.NODE_ENV === "production") return null;
    return AsyncStorage.getItem(PARTICIPANT_CREDENTIAL_WEB_KEY).catch(() => null);
  }
  try {
    return await SecureStore.getItemAsync(PARTICIPANT_CREDENTIAL_KEY);
  } catch {
    throw new ParticipantCredentialStorageError("Secure storage is unavailable. Your participant credential was not read.");
  }
}

export async function saveParticipantCredential(credential: string): Promise<void> {
  const normalized = normalizedCredential(credential);
  if (Platform.OS === "web") {
    assertWebDevelopment();
    await AsyncStorage.setItem(PARTICIPANT_CREDENTIAL_WEB_KEY, normalized);
    return;
  }
  try {
    await SecureStore.setItemAsync(PARTICIPANT_CREDENTIAL_KEY, normalized);
  } catch {
    throw new ParticipantCredentialStorageError("Secure storage is unavailable. Your participant credential was not saved.");
  }
}

export async function clearParticipantCredential(): Promise<void> {
  if (Platform.OS === "web") {
    await AsyncStorage.removeItem(PARTICIPANT_CREDENTIAL_WEB_KEY);
    return;
  }
  try {
    await SecureStore.deleteItemAsync(PARTICIPANT_CREDENTIAL_KEY);
  } catch {
    throw new ParticipantCredentialStorageError("Secure storage is unavailable. Your participant credential was not removed.");
  }
}
