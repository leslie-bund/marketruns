import { fetchMock } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app/app.js";
import { bindings } from "./helpers.js";

describe("Ops Muster Organization invitation", () => {
  beforeAll(() => { fetchMock.activate(); fetchMock.disableNetConnect(); });
  afterAll(() => fetchMock.deactivate());

  it("proxies the admin invitation through the scoped identity credential", async () => {
    let body: unknown;
    let internal: unknown;
    fetchMock.get("http://localhost:8789").intercept({ path: "/participant-auth/internal/organizations", method: "POST" }).reply(201, (options) => {
      body = JSON.parse(String(options.body));
      internal = (options.headers as Record<string, unknown>)["x-identity-internal"];
      return { organization: { id: "org-1" }, invitation: { id: "inv-1", status: "pending" } };
    });
    const env = new Proxy(bindings, { get: (target, property, receiver) => property === "IDENTITY_INTERNAL_TOKEN" ? "identity-internal-test" : Reflect.get(target, property, receiver) });
    const response = await createApp().fetch(new Request("http://edge/ops/api/logistics/organizations/invite", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Amina Logistics", slug: "amina-logistics", ownerEmail: "owner@example.com", resend: false }),
    }), env);
    expect(response.status).toBe(201);
    expect(body).toEqual({ name: "Amina Logistics", slug: "amina-logistics", ownerEmail: "owner@example.com", resend: false });
    expect(internal).toBe("identity-internal-test");
  });
});
