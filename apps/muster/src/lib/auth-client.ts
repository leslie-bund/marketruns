"use client";

// Browser clients intentionally use cookies. Native clients consume set-auth-token directly
// from identity and keep it in SecureStore; this browser client never persists bearer tokens.
import type { ApiErrorBody } from "./types";

async function authRequest<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/participant-auth${path}`, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    headers: new Headers(body === undefined ? {} : { "content-type": "application/json" }),
    body: body === undefined ? null : JSON.stringify(body),
    redirect: "manual",
  });
  const data = await response.json().catch(() => ({})) as T & ApiErrorBody;
  if (!response.ok) throw new Error(data.message ?? data.error ?? "Authentication could not be completed.");
  return data;
}

export const participantAuthClient = {
  signInEmail: (email: string, password: string, callbackURL = "/dashboard") =>
    authRequest("/sign-in/email", { email, password, callbackURL }),
  signUpEmail: (name: string, email: string, password: string, callbackURL = "/dashboard") =>
    authRequest("/sign-up/email", { name, email, password, callbackURL }),
  magicLink: (email: string, callbackURL = "/dashboard") =>
    authRequest("/sign-in/magic-link", { email, callbackURL }),
  social: (provider: "google" | "apple", callbackURL = "/dashboard") =>
    authRequest("/sign-in/social", { provider, callbackURL }),
  signOut: () => authRequest("/sign-out", {}),
};
