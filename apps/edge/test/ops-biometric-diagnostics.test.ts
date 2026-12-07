import { fetchMock } from "cloudflare:test";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../src/config/env.js";
import { createApp } from "../src/app/app.js";
import { bindings } from "./helpers.js";
import { biometricDiagnosticRoutes } from "../src/ops-console/biometric-diagnostics.js";

const IDENTITY_ORIGIN = "http://localhost:8789";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const SESSION = {
  id: SESSION_ID, participantId: "participant-test", requestedBy: "local-ops", status: "complete", operation: "sign-in",
  outcome: "face-passed", requestId: "request-test", modelVersion: "arcface-test",
  liveness: { score: 0.9, threshold: 0.8, scoreMinusThreshold: 0.1, outcome: "pass", reason: null },
  faceMatch: { score: 0.7, threshold: 0.6, scoreMinusThreshold: 0.1, outcome: "pass", similarityBucket: "high" },
  error: null, imagesAvailable: true, imagesExpireAt: 1_700_000_600_000,
  createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, expiresAt: 1_700_000_300_000,
  completedAt: 1_700_000_001_000, metadataExpiresAt: 1_700_060_480_000,
};
function env(overrides: Record<string, string | undefined>): Env {
  return new Proxy(bindings, { get: (target, property, receiver) => typeof property === "string" && property in overrides ? overrides[property] : Reflect.get(target, property, receiver) }) as Env;
}
function call(path: string, options: { method?: string; body?: unknown; env?: Env; token?: string } = {}) {
  return createApp().fetch(new Request(`http://edge${path}`, {
    method: options.method ?? "GET", headers: { "content-type": "application/json", ...(options.token ? { "x-ops-token": options.token } : {}) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  }), options.env ?? bindings);
}

describe("ops biometric diagnostic proxies", () => {
  beforeAll(() => { fetchMock.activate(); fetchMock.disableNetConnect(); });
  afterAll(() => { fetchMock.deactivate(); });

  it("lists validated sessions with internal authentication", async () => {
    let internal: string | undefined;
    fetchMock.get(IDENTITY_ORIGIN).intercept({ path: "/internal/biometric-diagnostics", method: "GET" }).reply(200, (options) => {
      internal = (options.headers as Record<string, string>)["x-identity-internal"];
      return JSON.stringify({ sessions: [SESSION] });
    });
    const response = await call("/ops/api/admin/biometric-diagnostics", { env: env({ IDENTITY_INTERNAL_TOKEN: "internal-test" }) });
    expect(response.status).toBe(200); expect(internal).toBe("internal-test");
    expect((await response.json()).sessions[0].id).toBe(SESSION_ID);
  });

  it("adds the authenticated administrator to consent-attested creation", async () => {
    let body: Record<string, unknown> = {};
    fetchMock.get(IDENTITY_ORIGIN).intercept({ path: "/internal/biometric-diagnostics", method: "POST" }).reply(201, (options) => {
      body = JSON.parse(String(options.body)); return JSON.stringify({ session: SESSION });
    });
    const response = await call("/ops/api/admin/biometric-diagnostics", { method: "POST", body: { participantId: "participant-test", consentConfirmed: true } });
    expect(response.status).toBe(201);
    expect(body).toEqual({ participantId: "participant-test", consentConfirmed: true, requestedBy: "local-ops" });
    const invalid = await call("/ops/api/admin/biometric-diagnostics", { method: "POST", body: { participantId: "participant-test", consentConfirmed: false } });
    expect(invalid.status).toBe(400);
  });

  it("returns image-only artifacts with no-store headers", async () => {
    fetchMock.get(IDENTITY_ORIGIN).intercept({ path: `/internal/biometric-diagnostics/${SESSION_ID}/artifacts/enrollment-arcface`, method: "GET" })
      .reply(200, new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
    const response = await call(`/ops/api/admin/biometric-diagnostics/${SESSION_ID}/artifacts/enrollment-arcface`);
    expect(response.status).toBe(200); expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("fails closed on malformed identity responses and production configuration", async () => {
    fetchMock.get(IDENTITY_ORIGIN).intercept({ path: "/internal/biometric-diagnostics", method: "GET" }).reply(200, JSON.stringify({ sessions: [{ bad: true }] }));
    expect((await call("/ops/api/admin/biometric-diagnostics")).status).toBe(502);
    const isolated = new Hono();
    isolated.use("*", async (c, next) => { c.set("opsIdentity", { id: "admin", email: "admin@test", name: "Admin", role: "admin", mustChangePassword: false }); await next(); });
    isolated.route("/ops/api", biometricDiagnosticRoutes());
    const production = await isolated.fetch(new Request("http://edge/ops/api/admin/biometric-diagnostics"), env({ EDGE_ENV: "production" }));
    expect(production.status).toBe(404);
  });

  it("keeps the routes behind the Ops authentication guard", async () => {
    const secured = env({ OPS_TOKEN: "ops-secret" });
    expect((await call("/ops/api/admin/biometric-diagnostics", { env: secured })).status).toBe(403);
    fetchMock.get(IDENTITY_ORIGIN).intercept({ path: "/internal/biometric-diagnostics", method: "GET" }).reply(200, JSON.stringify({ sessions: [] }));
    expect((await call("/ops/api/admin/biometric-diagnostics", { env: secured, token: "ops-secret" })).status).toBe(200);
  });
});
