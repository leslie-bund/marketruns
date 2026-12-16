import { fetchMock } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app/app.js";
import { bindings } from "./helpers.js";

const identityOrigin = "http://localhost:8789";

describe("participant credential auth proxy", () => {
  beforeAll(() => { fetchMock.activate(); fetchMock.disableNetConnect(); });
  afterAll(() => fetchMock.deactivate());

  it("preserves browser cookies and Better Auth session cookies", async () => {
    let cookie: unknown;
    fetchMock.get(identityOrigin).intercept({ path: "/participant-auth/get-session", method: "GET" }).reply(200, (options) => {
      cookie = (options.headers as Record<string, unknown>).cookie;
      return { user: null };
    }, { headers: { "set-cookie": "better-auth.session_token=rotated; HttpOnly; Path=/" } });
    const response = await createApp().fetch(new Request("http://edge/participant-auth/get-session", {
      headers: { cookie: "better-auth.session_token=original" },
    }), bindings);
    expect(response.status).toBe(200);
    expect(cookie).toBe("better-auth.session_token=original");
    expect(response.headers.get("set-cookie")).toContain("rotated");
  });

  it("forwards credential Bearer sessions without treating them as marketplace sessions", async () => {
    let authorization: unknown;
    fetchMock.get(identityOrigin).intercept({ path: "/participant-auth/participant", method: "GET" }).reply(200, (options) => {
      authorization = (options.headers as Record<string, unknown>).authorization;
      return { participantId: "participant-1" };
    });
    const response = await createApp().fetch(new Request("http://edge/participant-auth/participant", {
      headers: { authorization: "Bearer credential-session.signature" },
    }), bindings);
    expect(response.status).toBe(200);
    expect(authorization).toBe("Bearer credential-session.signature");
  });

  it("scopes the internal token to the Participant link command", async () => {
    let internal: unknown;
    fetchMock.get(identityOrigin).intercept({ path: "/participant-auth/internal/link", method: "POST" }).reply(200, (options) => {
      internal = (options.headers as Record<string, unknown>)["x-identity-internal"];
      return { participantId: "participant-1" };
    });
    const env = new Proxy(bindings, { get: (target, property, receiver) => property === "IDENTITY_INTERNAL_TOKEN" ? "internal-test-token" : Reflect.get(target, property, receiver) });
    const response = await createApp().fetch(new Request("http://edge/participant-auth/internal/link", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId: "user-1", participantId: "participant-1" }),
    }), env);
    expect(response.status).toBe(200);
    expect(internal).toBe("internal-test-token");
  });
});
