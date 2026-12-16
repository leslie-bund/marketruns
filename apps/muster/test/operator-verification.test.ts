import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as uploadDocument } from "../app/api/operator/verification/documents/upload/route";
import { POST as uploadPremises } from "../app/api/operator/verification/premises/upload/route";
import { GET, POST } from "../app/api/operator/[...operation]/route";
import type { PremisesInspection, VerificationDocument } from "../src/lib/verification";

const SECRET = "test-shared-secret-with-32-characters";
const NOW = 1_800_000_000_000;

function document(kind: VerificationDocument["kind"] = "lease"): VerificationDocument {
  return {
    id: "verification-document:server", pointId: "point/1", organizationId: "org-1", kind,
    evidenceRef: "r2://archive/evidence/property/point/document.pdf", submittedByUserId: "user-1",
    submittedByParticipantId: "participant-1", submittedAt: NOW,
    validUntil: kind === "lease" ? NOW + 100_000 : null, status: "pending",
    reviewedBy: null, reviewedAt: null, reviewReason: null, reviewEvidenceRef: null,
  };
}

function inspection(): PremisesInspection {
  return {
    id: "premises-inspection:server", pointId: "point/1", organizationId: "org-1", kind: "initial", source: "operator",
    evidenceRefs: ["r2://archive/evidence/property/point/premises/server.png"], inspectorUserId: "user-1",
    inspectorParticipantId: "participant-1", inspectedAt: NOW - 1000, submittedByUserId: "user-1",
    submittedByParticipantId: "participant-1", submittedAt: NOW, nextDueAt: NOW + 2_000_000,
    note: "Inspected premises in person", status: "pending", confirmedBy: null, confirmedAt: null,
    reviewReason: null, reviewEvidenceRef: null,
  };
}

function mockServices(role: string, edge: (url: string, init?: RequestInit) => Response) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const user = { id: "user-1", name: "Manager One", email: "manager@example.test" };
    if (url === "http://identity.test/participant-auth/get-session") {
      return Response.json({ user, session: { activeOrganizationId: "org-1" } });
    }
    if (url === "http://identity.test/participant-auth/organization/list") {
      return Response.json([{ id: "org-1", name: "Operator One", slug: "operator-one" }]);
    }
    if (url.startsWith("http://identity.test/participant-auth/organization/get-full-organization")) {
      return Response.json({ id: "org-1", name: "Operator One", slug: "operator-one", members: [{ id: "member-1", userId: "user-1", role, user }] });
    }
    if (url.startsWith("http://edge.test/operator/logistics/")) return edge(url, init);
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function uploadRequest(target: "documents" | "premises", file: File, kind?: string, validUntil?: number): Request {
  const form = new FormData();
  form.set("organizationId", "org-1"); form.set("pointId", "point/1"); form.set("file", file);
  if (kind) form.set("kind", kind);
  if (validUntil !== undefined) form.set("validUntil", String(validUntil));
  return new Request(`http://muster.test/api/operator/verification/${target}/upload`, { method: "POST", body: form });
}

beforeEach(() => {
  vi.stubEnv("IDENTITY_URL", "http://identity.test");
  vi.stubEnv("EDGE_API_URL", "http://edge.test");
  vi.stubEnv("MUSTER_EDGE_SHARED_SECRET", SECRET);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("operator verification BFF", () => {
  it("forwards exact document bytes, lease headers, and authenticated scope", async () => {
    const bytes = new TextEncoder().encode("%PDF-1.4\nlease evidence");
    const fetchMock = mockServices("manager", () => Response.json({
      document: document(), ref: "r2://archive/evidence/property/point/document.pdf", bytes: bytes.length, submittedAt: NOW,
    }, { status: 201 }));
    const response = await uploadDocument(uploadRequest("documents", new File([bytes], "lease.pdf", { type: "application/pdf" }), "lease", NOW + 100_000));
    expect(response.status).toBe(201);
    expect((await response.json()).document).toMatchObject({ kind: "lease", status: "pending", reviewedBy: null });
    const edgeCall = fetchMock.mock.calls.find(([url]) => String(url).includes("/verification/documents/upload"))!;
    expect(String(edgeCall[0])).toBe("http://edge.test/operator/logistics/points/point%2F1/verification/documents/upload?organizationId=org-1");
    const headers = new Headers(edgeCall[1]?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(headers.get("content-type")).toBe("application/pdf");
    expect(headers.get("content-length")).toBe(String(bytes.length));
    expect(headers.get("x-verification-document-kind")).toBe("lease");
    expect(headers.get("x-lease-valid-until")).toBe(String(NOW + 100_000));
    expect(headers.get("x-muster-user-id")).toBe("user-1");
    expect(headers.get("x-muster-organization-id")).toBe("org-1");
    expect(headers.get("x-muster-point-id")).toBe("point/1");
    expect(headers.get("x-muster-role")).toBe("manager");
    expect(new Uint8Array(edgeCall[1]?.body as ArrayBuffer)).toEqual(bytes);
  });

  it("forwards premises bytes without document or review fields", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const fetchMock = mockServices("owner", () => Response.json({
      ref: "r2://archive/evidence/property/point/premises/server.png", bytes: bytes.length, submittedAt: NOW,
    }, { status: 201 }));
    const response = await uploadPremises(uploadRequest("premises", new File([bytes], "premises.png", { type: "image/png" })));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ ref: "r2://archive/evidence/property/point/premises/server.png", submittedAt: NOW });
    const edgeCall = fetchMock.mock.calls.find(([url]) => String(url).includes("/verification/premises/upload"))!;
    const headers = new Headers(edgeCall[1]?.headers);
    expect(String(edgeCall[0])).toBe("http://edge.test/operator/logistics/points/point%2F1/verification/premises/upload?organizationId=org-1");
    expect(headers.get("content-type")).toBe("image/png");
    expect(headers.get("x-verification-document-kind")).toBeNull();
    expect(headers.get("x-lease-valid-until")).toBeNull();
    expect(new Uint8Array(edgeCall[1]?.body as ArrayBuffer)).toEqual(bytes);
  });

  it("propagates read-only role denial from the edge", async () => {
    const fetchMock = mockServices("viewer", () => Response.json({
      error: "verification-submit-forbidden", message: "Only Organization owners and managers may submit verification evidence",
    }, { status: 403 }));
    const response = await uploadDocument(uploadRequest("documents", new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], "deed.pdf", { type: "application/pdf" }), "deed"));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "verification-submit-forbidden" });
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/verification/documents/upload"))).toBe(true);
  });

  it("uses canonical JSON list/create paths and strips BFF scope from create bodies", async () => {
    const fetchMock = mockServices("owner", (url, init) => {
      if (url.includes("/verification/documents") && init?.method === "GET") return Response.json({ documents: [document("deed")] });
      if (url.includes("/verification/premises") && init?.method === "POST") return Response.json({ inspection: inspection() }, { status: 201 });
      throw new Error(`Unexpected edge call: ${init?.method} ${url}`);
    });
    const listed = await GET(new Request("http://muster.test/api/operator/verification-documents?organizationId=org-1&pointId=point%2F1"), {
      params: Promise.resolve({ operation: ["verification-documents"] }),
    });
    expect(listed.status).toBe(200);
    expect((await listed.json()).documents[0]).toMatchObject({ kind: "deed", status: "pending" });
    const created = await POST(new Request("http://muster.test/api/operator/verification-premises-create", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        organizationId: "org-1", pointId: "point/1", kind: "initial", inspectedAt: NOW - 1000,
        evidenceRefs: ["r2://archive/evidence/property/point/premises/server.png"], note: "Inspected premises in person",
      }),
    }), { params: Promise.resolve({ operation: ["verification-premises-create"] }) });
    expect(created.status).toBe(201);
    expect((await created.json()).inspection).toMatchObject({ status: "pending", nextDueAt: NOW + 2_000_000, confirmedBy: null });
    const createCall = fetchMock.mock.calls.find(([url, init]) => String(url).includes("/verification/premises?") && init?.method === "POST")!;
    expect(JSON.parse(String(createCall[1]?.body))).toEqual({
      kind: "initial", inspectedAt: NOW - 1000,
      evidenceRefs: ["r2://archive/evidence/property/point/premises/server.png"], note: "Inspected premises in person",
    });
  });
});
