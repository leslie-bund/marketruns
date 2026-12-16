import type { NativeAuthCallback } from "./native-auth-core";

let handoff: NativeAuthCallback | null = null;

export function rememberNativeAuthCallback(callback: NativeAuthCallback): void {
  handoff = callback;
}

export function takeNativeAuthCallback(): NativeAuthCallback | null {
  const current = handoff;
  handoff = null;
  return current;
}
