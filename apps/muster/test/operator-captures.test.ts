import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/operator/captures/route";

const SECRET = "test-shared-secret-with-32-characters";

function mockServices(role: string, capture: (init?: RequestInit) => Response) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const user = { id: "user-1", name: "Receiver One", email: "receiver@example.test" };
    if (url === "http://identity.test/participant-auth/get-session") {
      return Response.json({ user, session: { activeOrganizationId: "org-1" } });
    }
    if (url === "http://identity.test/participant-auth/organization/list") {
      return Response.json([{ id: "org-1", name: "Operator One", slug: "operator-one" }]);
    }
    if (url.startsWith("http://identity.test/participant-auth/organization/get-full-organization")) {
      return Response.json({ id: "org-1", name: "Operator One", slug: "operator-one", members: [{ id: "member-1", userId: "user-1", role, user }] });
    }
    if (url === "http://edge.test/operator/logistics/captures") return capture(init);
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function request(photo: File): Request {
  const form = new FormData();
  form.set("organizationId", "org-1");
  form.set("pointId", "point/1");
  form.set("photo", photo);
  form.set("ref", "client-supplied-fake-ref");
  form.set("capturedAt", "1");
  return new Request("http://muster.test/api/operator/captures", {
    method: "POST",
    headers: { cookie: "better-auth.session_token=signed-session" },
    body: form,
  });
}

beforeEach(() => {
  vi.stubEnv("IDENTITY_URL", "http://identity.test");
  vi.stubEnv("EDGE_API_URL", "http://edge.test");
  vi.stubEnv("MUSTER_EDGE_SHARED_SECRET", SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("operator capture BFF", () => {
  it("forwards exact bytes, type, authenticated scope, and only accepts the edge reference", async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0x42]);
    const fetchMock = mockServices("receiver", () => Response.json({
      ref: "r2://archive/evidence/runs/logistics/point%2F1/server-generated.jpg",
      capturedAt: 1_800_000_000_123,
    }, { status: 201 }));
    const response = await POST(request(new File([bytes], "handoff.jpg", { type: "image/jpeg" })));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      ref: "r2://archive/evidence/runs/logistics/point%2F1/server-generated.jpg",
      capturedAt: 1_800_000_000_123,
    });
    const edgeCall = fetchMock.mock.calls.find(([url]) => String(url) === "http://edge.test/operator/logistics/captures")!;
    const headers = new Headers(edgeCall[1]?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(headers.get("content-type")).toBe("image/jpeg");
    expect(headers.get("content-length")).toBe(String(bytes.length));
    expect(headers.get("x-muster-user-id")).toBe("user-1");
    expect(headers.get("x-muster-organization-id")).toBe("org-1");
    expect(headers.get("x-muster-point-id")).toBe("point/1");
    expect(headers.get("x-muster-role")).toBe("receiver");
    expect(new Uint8Array(edgeCall[1]?.body as ArrayBuffer)).toEqual(bytes);
    const sessionCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/get-session"))!;
    expect(new Headers(sessionCall[1]?.headers).get("cookie")).toBe("better-auth.session_token=signed-session");
  });

  it("propagates the edge Point Role denial instead of trusting the asserted role", async () => {
    const fetchMock = mockServices("viewer", () => Response.json({
      error: "forbidden",
      message: "Point Role cannot capture custody evidence",
    }, { status: 403 }));
    const response = await POST(request(new File([new Uint8Array([1, 2, 3])], "handoff.png", { type: "image/png" })));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden", message: "Point Role cannot capture custody evidence" });
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "http://edge.test/operator/logistics/captures")).toBe(true);
  });

  it("rejects unsupported files before identity or edge calls", async () => {
    const fetchMock = mockServices("receiver", () => Response.json({}, { status: 201 }));
    const response = await POST(request(new File([new Uint8Array([1])], "handoff.gif", { type: "image/gif" })));
    expect(response.status).toBe(415);
    expect(await response.json()).toMatchObject({ error: "invalid-capture-type" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 502 instead of accepting an invalid edge capture response", async () => {
    mockServices("receiver", () => Response.json({ ref: "", capturedAt: "client-time" }, { status: 201 }));
    const response = await POST(request(new File([new Uint8Array([1])], "handoff.webp", { type: "image/webp" })));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: "invalid-edge-response" });
  });
});
