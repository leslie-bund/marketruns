import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/operator/[...operation]/route";
import { proxyOperatorContract } from "../src/server/edge";
import { operatorContracts } from "../src/server/operator-contracts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("operator BFF request handling", () => {
  it("accepts Trip dispatch input with JSON scope before authentication", async () => {
    vi.stubEnv("IDENTITY_URL", "http://127.0.0.1:1");
    const response = await POST(new Request("http://muster.test/api/operator/dispatch-offers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: "org-1", pointId: "point-1", tripId: "trip-1", runnerId: "runner-1" }),
    }), { params: Promise.resolve({ operation: ["dispatch-offers"] }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "identity-unavailable" });
  });

  it("accepts canonical challenge JSON instead of multipart Run custody", async () => {
    vi.stubEnv("IDENTITY_URL", "http://127.0.0.1:1");
    const response = await POST(new Request("http://muster.test/api/operator/custody-challenge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: "org-1", pointId: "point-1", action: "sortation-receipt", subjects: { cartIds: ["cart-1"] }, tripId: "trip-1" }),
    }), { params: Promise.resolve({ operation: ["custody-challenge"] }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "identity-unavailable" });

    const form = new FormData();
    form.set("organizationId", "org-1"); form.set("pointId", "point-1"); form.set("runId", "run-1");
    const legacy = await POST(new Request("http://muster.test/api/operator/custody-receipt", { method: "POST", body: form }), {
      params: Promise.resolve({ operation: ["custody-receipt"] }),
    });
    expect(legacy.status).toBe(404);
  });

  it("accepts canonical Second-Mile seal JSON", async () => {
    vi.stubEnv("IDENTITY_URL", "http://127.0.0.1:1");
    const body = {
      organizationId: "org-1", pointId: "point-1", loadId: "load-1",
      evidence: [{ ref: "r2://archive/evidence/seal.jpg", capturedAt: 1000 }], discrepancies: [],
    };
    const response = await POST(new Request("http://muster.test/api/operator/second-mile-load-seal", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ operation: ["second-mile-load-seal"] }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "identity-unavailable" });
  });

  it("accepts per-Cart measurement JSON without client operator identity", async () => {
    vi.stubEnv("IDENTITY_URL", "http://127.0.0.1:1");
    const body = {
      organizationId: "org-1", pointId: "point-1", cartId: "cart-1", actualWeightKg: 12.5, actualVolumeCm3: 2400,
      evidence: [{ ref: "r2://archive/evidence/measurement.jpg", capturedAt: 1000 }],
    };
    const response = await POST(new Request("http://muster.test/api/operator/sortation-cart-measurement", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ operation: ["sortation-cart-measurement"] }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "identity-unavailable" });
  });

  it("accepts linked capture creation without client evidence fields", async () => {
    vi.stubEnv("IDENTITY_URL", "http://127.0.0.1:1");
    const response = await POST(new Request("http://muster.test/api/operator/linked-capture-create", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: "org-1", pointId: "point-1", subjectKind: "cart", subjectId: "cart-1" }),
    }), { params: Promise.resolve({ operation: ["linked-capture-create"] }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "identity-unavailable" });
  });

  it("rejects a missing operating scope before making identity or edge calls", async () => {
    const response = await POST(new Request("http://muster.test/api/operator/dispatch-offers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tripId: "trip-1", runnerId: "runner-1" }),
    }), { params: Promise.resolve({ operation: ["dispatch-offers"] }) });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid-request" });
  });

  it("fails honestly when the edge connection is not configured", async () => {
    vi.stubEnv("EDGE_API_URL", "");
    vi.stubEnv("MUSTER_EDGE_SHARED_SECRET", "");
    const response = await proxyOperatorContract({
      contract: operatorContracts.dashboard,
      scope: { organizationId: "org-1", pointId: "point-1" },
      headers: new Headers(),
      userId: "user-1",
      role: "viewer",
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "edge-proxy-not-configured" });
  });

  it("forwards canonical scope and idempotency headers without masking edge errors", async () => {
    vi.stubEnv("EDGE_API_URL", "http://edge.test/");
    vi.stubEnv("MUSTER_EDGE_SHARED_SECRET", "test-shared-secret-with-32-characters");
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ error: "group-not-ready", message: "Every Cart must be ready" }, { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyOperatorContract({
      contract: operatorContracts["dispatch-offers"],
      scope: { organizationId: "org-1", pointId: "point/1" },
      headers: new Headers({ "idempotency-key": "request-1", "x-request-id": "correlation-1" }),
      body: JSON.stringify({ tripId: "trip-1", runnerId: "runner-1", idempotencyKey: "request-1" }),
      contentType: "application/json",
      userId: "user-1",
      role: "dispatcher",
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "group-not-ready", message: "Every Cart must be ready" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("http://edge.test/operator/logistics/points/point%2F1/dispatch/offers?organizationId=org-1");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer test-shared-secret-with-32-characters");
    expect(headers.get("x-muster-organization-id")).toBe("org-1");
    expect(headers.get("x-muster-point-id")).toBe("point/1");
    expect(headers.get("x-muster-user-id")).toBe("user-1");
    expect(headers.get("idempotency-key")).toBe("request-1");
    expect(init?.body).toBe(JSON.stringify({ tripId: "trip-1", runnerId: "runner-1", idempotencyKey: "request-1" }));
  });
});
