import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "../app/api/operator/points/route";
import { OperatorPointSchema, OperatorPointsResponseSchema } from "../src/lib/operator-points";
import { fetchOperatorPoints } from "../src/server/operator-points";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const point = {
  id: "point:ikeja",
  name: "Ikeja Sortation",
  kind: "sortation",
  operationalState: "active",
  marketIds: ["market:lagos"],
};

const validSession = {
  user: { id: "user-1", email: "owner@example.test", name: "Owner" },
  session: { activeOrganizationId: "org-1" },
};
const organizations = [{ id: "org-1", name: "Amina Logistics", slug: "amina-logistics" }];
const fullOrganization = {
  id: "org-1",
  name: "Amina Logistics",
  slug: "amina-logistics",
  members: [{ id: "member-1", userId: "user-1", role: "owner" }],
};

type FetchCall = { url: string; init: RequestInit | undefined };

function stubStack(options: {
  session?: unknown;
  sessionStatus?: number;
  organizations?: unknown;
  fullOrganization?: unknown;
  edge?: () => Response | Promise<Response>;
} = {}) {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === "http://identity.test/participant-auth/get-session") {
      return Response.json(options.session ?? null, { status: options.sessionStatus ?? 200 });
    }
    if (url === "http://identity.test/participant-auth/organization/list") {
      return Response.json(options.organizations ?? []);
    }
    if (url.startsWith("http://identity.test/participant-auth/organization/get-full-organization")) {
      return Response.json(options.fullOrganization ?? null);
    }
    if (url === "http://edge.test/operator/logistics/organization/points") {
      return options.edge ? options.edge() : Response.json({ points: [] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, calls };
}

function stubValidConfiguration() {
  vi.stubEnv("IDENTITY_URL", "http://identity.test");
  vi.stubEnv("EDGE_API_URL", "http://edge.test");
  vi.stubEnv("MUSTER_EDGE_SHARED_SECRET", "test-shared-secret-with-32-characters");
}

async function rejection(promise: Promise<unknown>) {
  return promise.then(
    () => { throw new Error("Expected the operation to fail"); },
    (cause: unknown) => cause as { status?: number; message?: string },
  );
}

describe("Muster operator Point contract", () => {
  it("accepts only server-derived mapped Point fields", () => {
    const parsed = OperatorPointsResponseSchema.parse({ points: [point] });
    expect(parsed.points[0]).toMatchObject(point);
    expect(OperatorPointSchema.safeParse({ ...point, kind: "unknown" }).success).toBe(false);
    expect(OperatorPointsResponseSchema.safeParse({ points: [], scope: { organizationId: "org-1" } }).success).toBe(false);
  });
});

describe("edge Organization Point lookup", () => {
  it("calls the organization-scoped edge route without a Point header or Point scope", async () => {
    vi.stubEnv("EDGE_API_URL", "http://edge.test/");
    vi.stubEnv("MUSTER_EDGE_SHARED_SECRET", "test-shared-secret-with-32-characters");
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ points: [point] }));
    vi.stubGlobal("fetch", fetchMock);
    const points = await fetchOperatorPoints("user-1", "org-1");
    expect(points).toEqual([point]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("http://edge.test/operator/logistics/organization/points");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer test-shared-secret-with-32-characters");
    expect(headers.get("x-muster-user-id")).toBe("user-1");
    expect(headers.get("x-muster-organization-id")).toBe("org-1");
    expect(headers.get("x-muster-point-id")).toBeNull();
    expect(init?.cache).toBe("no-store");
  });

  it("fails honestly when edge configuration, network, or contract is invalid", async () => {
    vi.stubEnv("EDGE_API_URL", "");
    vi.stubEnv("MUSTER_EDGE_SHARED_SECRET", "");
    expect((await rejection(fetchOperatorPoints("user-1", "org-1"))).status).toBe(503);

    vi.stubEnv("EDGE_API_URL", "http://edge.test");
    vi.stubEnv("MUSTER_EDGE_SHARED_SECRET", "test-shared-secret-with-32-characters");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not json", { status: 200 })));
    expect((await rejection(fetchOperatorPoints("user-1", "org-1"))).status).toBe(502);

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "forbidden", message: "No mapped Points" }, { status: 403 })));
    expect(await rejection(fetchOperatorPoints("user-1", "org-1"))).toMatchObject({ status: 403, message: "No mapped Points" });

    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network down"); }));
    expect((await rejection(fetchOperatorPoints("user-1", "org-1"))).status).toBe(503);
  });
});

describe("Muster points BFF route", () => {
  it("loads Points for the signed-in Organization through the identity session", async () => {
    stubValidConfiguration();
    const { calls } = stubStack({
      session: validSession,
      organizations,
      fullOrganization,
      edge: () => Response.json({ points: [point] }),
    });
    const response = await GET(new Request("http://muster.test/api/operator/points?organizationId=org-1", {
      headers: { cookie: "session=abc" },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ points: [point] });
    expect(response.headers.get("cache-control")).toBe("no-store");
    const edgeCall = calls.find((call) => call.url.startsWith("http://edge.test"));
    expect(edgeCall?.url).toBe("http://edge.test/operator/logistics/organization/points");
    const edgeHeaders = new Headers(edgeCall?.init?.headers);
    expect(edgeHeaders.get("authorization")).toBe("Bearer test-shared-secret-with-32-characters");
    expect(edgeHeaders.get("x-muster-user-id")).toBe("user-1");
    expect(edgeHeaders.get("x-muster-organization-id")).toBe("org-1");
    expect(edgeHeaders.get("x-muster-point-id")).toBeNull();
    const identityCall = calls.find((call) => call.url === "http://identity.test/participant-auth/get-session");
    expect(new Headers(identityCall?.init?.headers).get("cookie")).toBe("session=abc");
  });

  it("rejects unauthenticated callers before contacting the edge", async () => {
    stubValidConfiguration();
    const { fetchMock } = stubStack({ sessionStatus: 401 });
    const response = await GET(new Request("http://muster.test/api/operator/points"));
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "unauthenticated" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("http://identity.test/participant-auth/get-session");
  });

  it("returns no Points without an accepted Organization invitation", async () => {
    stubValidConfiguration();
    const { calls } = stubStack({ session: { ...validSession, session: { activeOrganizationId: null } }, organizations: [] });
    const response = await GET(new Request("http://muster.test/api/operator/points"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ points: [] });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(calls.some((call) => call.url.startsWith("http://edge.test"))).toBe(false);
  });

  it("rejects a requested Organization the user does not belong to", async () => {
    stubValidConfiguration();
    const { calls } = stubStack({
      session: validSession,
      organizations,
      fullOrganization,
    });
    const response = await GET(new Request("http://muster.test/api/operator/points?organizationId=org-other"));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "forbidden" });
    expect(calls.some((call) => call.url.startsWith("http://edge.test"))).toBe(false);
  });

  it("surfaces an edge refusal without falling back to browser-supplied scope", async () => {
    stubValidConfiguration();
    stubStack({
      session: validSession,
      organizations,
      fullOrganization,
      edge: () => Response.json({ error: "forbidden", message: "No mapped Points for this Organization" }, { status: 403 }),
    });
    const response = await GET(new Request("http://muster.test/api/operator/points?organizationId=org-1"));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden", message: "No mapped Points for this Organization" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("Muster operator Point UI", () => {
  it("derives selectable Points from the server and renders no raw Point ID input", async () => {
    const [context, shell, live] = await Promise.all([
      readFile(new URL("../components/operator-context.tsx", import.meta.url), "utf8"),
      readFile(new URL("../components/operator-shell.tsx", import.meta.url), "utf8"),
      readFile(new URL("../components/use-live-resource.tsx", import.meta.url), "utf8"),
    ]);
    expect(context).toContain("fetch(`/api/operator/points?organizationId=${encodeURIComponent(organizationId)}`");
    expect(context).toMatch(/nextPoints\.some\(\(point\) => point\.id === candidate\)/);
    expect(context).toContain("window.localStorage.setItem(\"muster.point\", next)");
    expect(shell).toContain("<select value={pointId}");
    expect(shell).toContain("No fallback Point ID entry is offered.");
    expect(shell).not.toMatch(/<input[^>]*(?:point|scope)/i);
    expect(live).not.toContain("enter its edge-issued Muster Point ID");
  });
});
