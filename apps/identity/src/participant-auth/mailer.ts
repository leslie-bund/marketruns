import type { ParticipantAuthEnv } from "./config.js";

export interface ParticipantAuthEmail {
  kind: "magic-link" | "organization-invitation";
  email: string;
  url: string;
  organization?: { id: string; name: string };
  inviter?: { email: string; name: string };
  role?: string;
}

export type ParticipantAuthEmailSender = (message: ParticipantAuthEmail) => Promise<void>;

export function createWebhookEmailSender(
  env: ParticipantAuthEnv,
  fetchImpl: typeof fetch = fetch,
): ParticipantAuthEmailSender {
  return async (message) => {
    if (!env.PARTICIPANT_AUTH_EMAIL_WEBHOOK_URL) {
      throw new Error("participant auth email delivery is not configured");
    }
    const headers = new Headers({ "content-type": "application/json" });
    if (env.PARTICIPANT_AUTH_EMAIL_WEBHOOK_TOKEN) {
      headers.set("authorization", `Bearer ${env.PARTICIPANT_AUTH_EMAIL_WEBHOOK_TOKEN}`);
    }
    const response = await fetchImpl(env.PARTICIPANT_AUTH_EMAIL_WEBHOOK_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      redirect: "manual",
    });
    if (!response.ok) throw new Error(`participant auth email delivery failed with status ${response.status}`);
  };
}
