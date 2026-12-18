import { describe, expect, it, vi } from "vitest";
import { createNotificationsApp } from "../src/app.js";
import { MemoryNotificationStore } from "../src/memory-store.js";
import type { NotificationProviders } from "../src/provider.js";

const providers: NotificationProviders = {
  websocket: async () => ({ kind: "skipped", error: "test" }),
  email: async () => ({ kind: "skipped", error: "test" }),
};

const magicLink = {
  kind: "magic-link",
  email: "staff@example.com",
  url: "https://muster.marketruns.test/participant-auth/magic-link/verify?token=secret&callbackURL=%2Fdashboard",
};

function request(body: unknown, authorization = "Bearer expected-token"): Request {
  return new Request("http://notifications/internal/participant-auth/email", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe("participant auth email webhook", () => {
  it("requires the shared bearer token and fails closed without configuration", async () => {
    const app = createNotificationsApp(new MemoryNotificationStore(), providers, {
      internalToken: "expected-token",
      resendApiKey: "resend-test-key",
      resendFromEmail: "Market Runs <hello@updates.marketruns.test>",
      fetchImpl: vi.fn(),
    });
    expect((await app.fetch(request(magicLink, ""))).status).toBe(401);
    expect((await app.fetch(request(magicLink, "Bearer forged-token"))).status).toBe(401);

    const unconfigured = createNotificationsApp(new MemoryNotificationStore(), providers);
    expect((await unconfigured.fetch(request(magicLink))).status).toBe(503);
  });

  it("sends magic links through Resend and escapes content", async () => {
    const fetchMock = vi.fn(async () => Response.json({ id: "email-1" }));
    const app = createNotificationsApp(new MemoryNotificationStore(), providers, {
      internalToken: "expected-token",
      resendApiKey: "resend-test-key",
      resendFromEmail: "Market Runs <hello@updates.marketruns.test>",
      fetchImpl: fetchMock,
    });
    const response = await app.fetch(request(magicLink));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, providerRef: "email-1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer resend-test-key");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.from).toBe("Market Runs <hello@updates.marketruns.test>");
    expect(body.to).toEqual(["staff@example.com"]);
    expect(body.subject).toBe("Your Market Runs sign-in link");
    expect(String(body.html)).toContain("token=secret&amp;callbackURL=%2Fdashboard");
  });

  it("renders escaped organization invitations", async () => {
    const fetchMock = vi.fn(async () => Response.json({ id: "email-2" }));
    const app = createNotificationsApp(new MemoryNotificationStore(), providers, {
      internalToken: "expected-token",
      resendApiKey: "resend-test-key",
      resendFromEmail: "Market Runs <hello@updates.marketruns.test>",
      fetchImpl: fetchMock,
    });
    const response = await app.fetch(request({
      kind: "organization-invitation",
      email: "owner@example.com",
      url: "https://muster.marketruns.test/invitations/inv_1",
      role: "owner",
      organization: { id: "org_1", name: "Amina <Logistics>" },
      inviter: { email: "founder@marketruns.org", name: "Founder" },
    }));
    expect(response.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.subject).toContain("Amina <Logistics>");
    expect(String(body.html)).toContain("Amina &lt;Logistics&gt;");
    expect(String(body.text)).toContain("https://muster.marketruns.test/invitations/inv_1");
  });

  it("validates payloads and reports Resend failures", async () => {
    const fetchMock = vi.fn(async () => new Response("unavailable", { status: 503 }));
    const app = createNotificationsApp(new MemoryNotificationStore(), providers, {
      internalToken: "expected-token",
      resendApiKey: "resend-test-key",
      resendFromEmail: "Market Runs <hello@updates.marketruns.test>",
      fetchImpl: fetchMock,
    });
    expect((await app.fetch(request({ kind: "organization-invitation", email: "owner@example.com", url: "https://muster.marketruns.test/invitations/inv_1" }))).status).toBe(400);
    const failed = await app.fetch(request(magicLink));
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ error: "email-delivery-failed" });
  });
});
