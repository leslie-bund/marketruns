import { fetchMock } from "cloudflare:test";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app/app.js";
import type { Env } from "../src/config/env.js";
import { LogisticsError } from "../src/logistics/repository.js";
import { musterOrganizationRoutes } from "../src/ops-console/muster-organizations.js";
import { bindings } from "./helpers.js";

const routeEnv = {
  IDENTITY_URL: "http://localhost:8789",
  IDENTITY_INTERNAL_TOKEN: "identity-internal-test",
} as unknown as Env;

function adminInviteApp(bindPoint?: (input: { pointId: string; organizationId: string; actorId: string }) => Promise<unknown>) {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", async (c, next) => {
    c.set("opsIdentity", { id: "ops:admin-1", email: "admin@example.test", name: "Admin", role: "admin", mustChangePassword: false });
    await next();
  });
  app.route("/api/logistics", musterOrganizationRoutes(bindPoint ? { bindPoint } : {}));
  return app;
}

function inviteRequest(body: Record<string, unknown>) {
  return new Request("http://edge/api/logistics/organizations/invite", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Ops Muster Organization invitation", () => {
  beforeAll(() => { fetchMock.activate(); fetchMock.disableNetConnect(); });
  afterAll(() => { fetchMock.deactivate(); });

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

  it("strips pointId from the identity contract and binds the Point after provisioning", async () => {
    let identityBody: unknown;
    fetchMock.get("http://localhost:8789").intercept({ path: "/participant-auth/internal/organizations", method: "POST" }).reply(201, (options) => {
      identityBody = JSON.parse(String(options.body));
      return {
        organization: { id: "organization:amina" },
        invitation: { id: "invitation:one", status: "pending" },
        delivery: { status: "sent" },
      };
    });
    const bindPoint = vi.fn(async (input: { pointId: string; organizationId: string; actorId: string }) => ({
      pointId: input.pointId,
      organizationId: input.organizationId,
      name: "Ikeja Sortation",
      kind: "sortation",
      alreadyBound: false,
    }));
    const response = await adminInviteApp(bindPoint).fetch(inviteRequest({
      name: "Amina Logistics",
      slug: "amina-logistics",
      ownerEmail: "owner@example.com",
      resend: false,
      pointId: "point:ikeja",
    }), routeEnv);
    expect(response.status).toBe(201);
    expect(identityBody).toEqual({ name: "Amina Logistics", slug: "amina-logistics", ownerEmail: "owner@example.com", resend: false });
    expect(bindPoint).toHaveBeenCalledWith({
      pointId: "point:ikeja",
      organizationId: "organization:amina",
      actorId: "ops:admin-1",
    });
    expect(await response.json()).toMatchObject({
      organization: { id: "organization:amina" },
      invitation: { id: "invitation:one" },
      point: { pointId: "point:ikeja", organizationId: "organization:amina", alreadyBound: false },
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("reports a post-provision binding conflict without hiding or rolling back the invitation", async () => {
    fetchMock.get("http://localhost:8789").intercept({ path: "/participant-auth/internal/organizations", method: "POST" }).reply(201, {
      organization: { id: "organization:amina" },
      invitation: { id: "invitation:one", status: "pending" },
      delivery: { status: "sent" },
    });
    const bindPoint = vi.fn(async () => {
      throw new LogisticsError(409, "point-organization-conflict", "The Logistics Point is already mapped to another Organization");
    });
    const response = await adminInviteApp(bindPoint).fetch(inviteRequest({
      name: "Amina Logistics",
      slug: "amina-logistics",
      ownerEmail: "owner@example.com",
      resend: false,
      pointId: "point:ikeja",
    }), routeEnv);
    expect(response.status).toBe(409);
    const body = await response.json() as { error: string; message: string; organization?: unknown; invitation?: unknown; pointId?: string };
    expect(body).toMatchObject({
      error: "point-organization-conflict",
      organization: { id: "organization:amina" },
      invitation: { id: "invitation:one" },
      pointId: "point:ikeja",
    });
    expect(body.message).toContain("The Logistics Point is already mapped to another Organization");
    expect(body.message).toContain("The Organization invitation was created; retry with resend=true or map the Point in Logistics configuration.");
  });

  it("does not bind a Point when identity rejects the invitation", async () => {
    fetchMock.get("http://localhost:8789").intercept({ path: "/participant-auth/internal/organizations", method: "POST" }).reply(409, {
      error: "slug-conflict",
      message: "Slug is already used by another Organization",
    });
    const bindPoint = vi.fn(async () => ({ pointId: "point:ikeja" }));
    const response = await adminInviteApp(bindPoint).fetch(inviteRequest({
      name: "Amina Logistics",
      slug: "amina-logistics",
      ownerEmail: "owner@example.com",
      resend: false,
      pointId: "point:ikeja",
    }), routeEnv);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "slug-conflict", message: "Slug is already used by another Organization" });
    expect(bindPoint).not.toHaveBeenCalled();
  });

  it("validates pointId as a non-empty scoped identifier before provisioning", async () => {
    const bindPoint = vi.fn(async () => ({ pointId: "unused" }));
    const response = await adminInviteApp(bindPoint).fetch(inviteRequest({
      name: "Amina Logistics",
      slug: "amina-logistics",
      ownerEmail: "owner@example.com",
      resend: false,
      pointId: "   ",
    }), routeEnv);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid-request" });
    expect(bindPoint).not.toHaveBeenCalled();
  });

  it("refuses a binding when the logistics database is not configured", async () => {
    fetchMock.get("http://localhost:8789").intercept({ path: "/participant-auth/internal/organizations", method: "POST" }).reply(201, {
      organization: { id: "organization:amina" },
      invitation: { id: "invitation:one", status: "pending" },
      delivery: { status: "sent" },
    });
    const response = await adminInviteApp().fetch(inviteRequest({
      name: "Amina Logistics",
      slug: "amina-logistics",
      ownerEmail: "owner@example.com",
      resend: false,
      pointId: "point:ikeja",
    }), { IDENTITY_URL: "http://localhost:8789", DATABASE_URL: "", HYPERDRIVE: undefined } as unknown as Env);
    expect(response.status).toBe(503);
    const body = await response.json() as { error: string; message: string };
    expect(body.error).toBe("logistics-database-unconfigured");
    expect(body.message).toContain("The Organization invitation was created; retry with resend=true or map the Point in Logistics configuration.");
  });
});
