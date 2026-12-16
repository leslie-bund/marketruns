import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/config/env.js";
import { operatorCaptureRoutes } from "../src/logistics/operator-captures.js";
import { bindings } from "./helpers.js";

const token = "operator-capture-internal-token-with-32-characters";
const env = new Proxy(bindings, { get: (target, property, receiver) => property === "MUSTER_INTERNAL_TOKEN" ? token : Reflect.get(target, property, receiver) }) as Env;
const headers = {
  authorization: `Bearer ${token}`,
  "x-muster-user-id": "auth-user:operator",
  "x-muster-organization-id": "organization:one",
  "x-muster-point-id": "point:one",
};

describe("operator custody capture", () => {
  it("stores server-timestamped private evidence and returns a reference", async () => {
    const app = new Hono<{ Bindings: Env }>();
    app.route("/operator/logistics", operatorCaptureRoutes({ resolveScope: async () => ({ role: "receiver" }) }));
    const response = await app.fetch(new Request("http://edge/operator/logistics/captures", {
      method: "POST", headers: { ...headers, "content-type": "image/jpeg" }, body: new Uint8Array([1, 2, 3]),
    }), env);
    expect(response.status).toBe(201);
    const body = await response.json() as { ref: string; capturedAt: number };
    expect(body.ref).toMatch(/^r2:\/\/archive\/evidence\/runs\/logistics\//);
    const key = body.ref.slice("r2://archive/".length);
    const stored = await bindings.ARCHIVE_BUCKET.get(key);
    expect(stored).not.toBeNull();
    expect(stored?.customMetadata).toMatchObject({ capturedByUserId: "auth-user:operator", logisticsPointId: "point:one", capturedAt: String(body.capturedAt) });
    await bindings.ARCHIVE_BUCKET.delete(key);
  });

  it("denies viewers and rejects non-image uploads", async () => {
    const app = new Hono<{ Bindings: Env }>();
    app.route("/operator/logistics", operatorCaptureRoutes({ resolveScope: async () => ({ role: "viewer" }) }));
    const denied = await app.fetch(new Request("http://edge/operator/logistics/captures", {
      method: "POST", headers: { ...headers, "content-type": "image/png" }, body: new Uint8Array([1]),
    }), env);
    expect(denied.status).toBe(403);
    const invalid = await app.fetch(new Request("http://edge/operator/logistics/captures", {
      method: "POST", headers: { ...headers, "content-type": "text/plain" }, body: "not a photo",
    }), env);
    expect(invalid.status).toBe(415);
  });
});
