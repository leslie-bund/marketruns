import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { LogisticsDatabase } from "../src/logistics/db.js";
import { buyerCollectionCandidates, type LogisticsNetworkPoint } from "../src/logistics/network-planner.js";
import {
  lawfulControlMissing,
  nextMonthlyVerificationDue,
  operatorVerificationRoutes,
  opsVerificationRoutes,
  pointEligibleForNewRoutes,
  PostgresVerificationStore,
  propertyMediaMatches,
  verificationAlertDedupeKey,
  verificationAlertThreshold,
  type VerificationDocument,
  type VerificationScope,
  type VerificationStore,
} from "../src/logistics/verification.js";
import type { Env } from "../src/config/env.js";

const TOKEN = "test-muster-internal-token-with-32-characters";
const NOW = Date.UTC(2027, 0, 15, 12);
const PDF = new TextEncoder().encode("%PDF-1.4\nproperty evidence").buffer;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).buffer;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]).buffer;
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]).buffer;

function scope(role: VerificationScope["role"] = "owner"): VerificationScope {
  return {
    participantId: "participant:operator", userId: "auth-user:one", memberId: "member:one",
    organizationId: "organization:one", pointId: "point:one", role,
  };
}

function store(overrides: Partial<VerificationStore> = {}): VerificationStore {
  return {
    resolveScope: async () => scope(),
    listDocuments: async () => [],
    listInspections: async () => [],
    createDocument: async () => { throw new Error("not implemented"); },
    createInspection: async () => { throw new Error("not implemented"); },
    reviewDocument: async () => { throw new Error("not implemented"); },
    reviewInspection: async () => { throw new Error("not implemented"); },
    confirmDirectInspection: async () => { throw new Error("not implemented"); },
    verificationQueue: async () => ({ documents: [], inspections: [], points: [] }),
    ...overrides,
  };
}

class PropertyBucket {
  readonly objects = new Map<string, { bytes: ArrayBuffer; options: unknown }>();
  async put(key: string, bytes: ArrayBuffer, options: unknown) { this.objects.set(key, { bytes, options }); return {}; }
  async head(key: string) {
    const object = this.objects.get(key);
    if (!object) return null;
    const options = object.options as { customMetadata?: Record<string, string>; httpMetadata?: unknown };
    return { customMetadata: options.customMetadata, httpMetadata: options.httpMetadata };
  }
  async delete(key: string) { this.objects.delete(key); }
}

function proxyHeaders(extra: Record<string, string> = {}) {
  return {
    authorization: `Bearer ${TOKEN}`,
    "x-muster-user-id": "auth-user:one",
    "x-muster-organization-id": "organization:one",
    "x-muster-point-id": "point:one",
    ...extra,
  };
}

function operatorApp(role: VerificationScope["role"], bucket: PropertyBucket | null, overrides: Partial<VerificationStore> = {}) {
  const verificationStore = store({
    resolveScope: async () => scope(role),
    createDocument: async (actor, input) => ({
      id: input.id, pointId: actor.pointId, organizationId: actor.organizationId, kind: input.kind,
      evidenceRef: input.evidenceRef, submittedByUserId: actor.userId, submittedByParticipantId: actor.participantId,
      submittedAt: input.submittedAt, validUntil: input.validUntil ?? null, status: "pending",
      reviewedBy: null, reviewedAt: null, reviewReason: null, reviewEvidenceRef: null,
    }),
    ...overrides,
  });
  const app = new Hono<{ Bindings: Env & { MUSTER_INTERNAL_TOKEN?: string } }>();
  app.route("/operator/logistics", operatorVerificationRoutes({ store: verificationStore, musterInternalToken: TOKEN, now: () => NOW, newId: () => "fixed-id" }));
  const env = {
    MUSTER_INTERNAL_TOKEN: TOKEN,
    ...(bucket ? { ARCHIVE_BUCKET: bucket as unknown as R2Bucket } : {}),
  } as Env & { MUSTER_INTERNAL_TOKEN?: string };
  return { app, env, verificationStore };
}

function uploadRequest(contentType = "application/pdf", bytes: ArrayBuffer = PDF, roleHeaders: Record<string, string> = {}) {
  return new Request("http://edge/operator/logistics/points/point:one/verification/documents/upload", {
    method: "POST",
    headers: proxyHeaders({ "content-type": contentType, "x-verification-document-kind": "deed", ...roleHeaders }),
    body: bytes,
  });
}

describe("verification lawful control and monthly eligibility", () => {
  const verified = (kind: VerificationDocument["kind"], validUntil: number | null = null) => ({ kind, status: "verified" as const, validUntil });

  it("requires deed or valid lease plus land-use and utility-bill evidence", () => {
    expect(lawfulControlMissing([verified("deed"), verified("land-use"), verified("utility-bill")], NOW)).toEqual([]);
    expect(lawfulControlMissing([verified("lease", NOW + 1), verified("land-use"), verified("utility-bill")], NOW)).toEqual([]);
    expect(lawfulControlMissing([verified("lease", NOW), verified("land-use"), verified("utility-bill")], NOW)).toEqual(["deed-or-valid-lease"]);
    expect(lawfulControlMissing([verified("deed")], NOW)).toEqual(["land-use", "utility-bill"]);
    expect(lawfulControlMissing([verified("land-use"), verified("utility-bill")], NOW)).toEqual(["deed-or-valid-lease"]);
  });

  it("uses a calendar month, including month-end clamping", () => {
    expect(nextMonthlyVerificationDue(Date.UTC(2027, 0, 31, 8))).toBe(Date.UTC(2027, 1, 28, 8));
    expect(nextMonthlyVerificationDue(Date.UTC(2027, 0, 15, 12))).toBe(Date.UTC(2027, 1, 15, 12));
  });

  it("excludes overdue Points from existing new-route candidates without deleting them", () => {
    const point: LogisticsNetworkPoint = {
      id: "point:one", kind: "consolidation", marketId: "market:a", operational: true,
      verificationDueAt: NOW - 1, location: { latitude: 6.45, longitude: 3.39 },
    };
    expect(buyerCollectionCandidates([point], NOW)).toEqual([]);
    expect(pointEligibleForNewRoutes({ operationalState: "active", verification: "verified", verificationDueAt: NOW - 1 }, NOW)).toBe(false);
    point.verificationDueAt = NOW + 1;
    expect(buyerCollectionCandidates([point], NOW)).toEqual([point]);
    expect(pointEligibleForNewRoutes({ operationalState: "active", verification: "verified", verificationDueAt: NOW + 1 }, NOW)).toBe(true);
    expect(pointEligibleForNewRoutes({ operationalState: "paused", verification: "verified", verificationDueAt: NOW + 1 }, NOW)).toBe(false);
  });
});

describe("verification alert thresholds and dedupe", () => {
  it("selects 14-day, 7-day, 1-day, and overdue thresholds at their boundaries", () => {
    const day = 24 * 60 * 60 * 1000;
    expect(verificationAlertThreshold(NOW + 14 * day + 1, NOW)).toBeNull();
    expect(verificationAlertThreshold(NOW + 14 * day, NOW)).toBe("14-day");
    expect(verificationAlertThreshold(NOW + 7 * day, NOW)).toBe("7-day");
    expect(verificationAlertThreshold(NOW + day, NOW)).toBe("1-day");
    expect(verificationAlertThreshold(NOW, NOW)).toBe("overdue");
    expect(verificationAlertThreshold(NOW - 1, NOW)).toBe("overdue");
  });

  it("dedupes independently for each due date, threshold, Organization, and Ops recipient", () => {
    const first = verificationAlertDedupeKey("point:one", NOW, "7-day", "operator-organization");
    expect(verificationAlertDedupeKey("point:one", NOW, "7-day", "operator-organization")).toBe(first);
    expect(verificationAlertDedupeKey("point:one", NOW, "7-day", "ops")).not.toBe(first);
    expect(verificationAlertDedupeKey("point:one", NOW, "1-day", "operator-organization")).not.toBe(first);
    expect(verificationAlertDedupeKey("point:one", NOW + 1, "7-day", "operator-organization")).not.toBe(first);
  });
});

describe("operator verification role guards and raw uploads", () => {
  it.each(["viewer", "receiver", "dispatcher"] as const)("denies %s property submission before writing R2", async (role) => {
    const bucket = new PropertyBucket();
    const { app, env } = operatorApp(role, bucket);
    const response = await app.fetch(uploadRequest(), env);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "verification-submit-forbidden" });
    expect(bucket.objects.size).toBe(0);
  });

  it.each(["owner", "manager"] as const)("allows %s raw PDF upload and creates only a pending record", async (role) => {
    const bucket = new PropertyBucket();
    const { app, env } = operatorApp(role, bucket);
    const response = await app.fetch(uploadRequest(), env);
    expect(response.status).toBe(201);
    const result = await response.json() as { document: VerificationDocument; submittedAt: number };
    expect(result.document).toMatchObject({ kind: "deed", status: "pending", reviewedBy: null, submittedAt: NOW });
    expect(result.submittedAt).toBe(NOW);
    expect(bucket.objects.size).toBe(1);
    const object = [...bucket.objects.values()][0]!;
    expect(object.options).toMatchObject({
      httpMetadata: { contentType: "application/pdf" },
      customMetadata: { mediaPurpose: "property-verification", logisticsPointId: "point:one", organizationId: "organization:one", capturedByUserId: "auth-user:one", submittedAt: String(NOW) },
    });
  });

  it("validates media type, signatures, and declared size", async () => {
    expect(propertyMediaMatches(PDF, "application/pdf")).toBe(true);
    expect(propertyMediaMatches(PNG, "image/png")).toBe(true);
    expect(propertyMediaMatches(JPEG, "image/jpeg")).toBe(true);
    expect(propertyMediaMatches(WEBP, "image/webp")).toBe(true);
    expect(propertyMediaMatches(new TextEncoder().encode("not a pdf").buffer, "application/pdf")).toBe(false);
    const bucket = new PropertyBucket();
    const { app, env } = operatorApp("owner", bucket);
    expect((await app.fetch(uploadRequest("text/plain"), env)).status).toBe(415);
    expect((await app.fetch(uploadRequest("application/pdf", new TextEncoder().encode("fake").buffer), env)).status).toBe(415);
    const oversized = new Request("http://edge/operator/logistics/points/point:one/verification/documents/upload", {
      method: "POST",
      headers: proxyHeaders({ "content-type": "application/pdf", "x-verification-document-kind": "deed", "content-length": String(10 * 1024 * 1024 + 1) }),
      body: PDF,
    });
    expect((await app.fetch(oversized, env)).status).toBe(413);
    expect(bucket.objects.size).toBe(0);
  });

  it("returns 503 when private R2 is unavailable", async () => {
    const { app, env } = operatorApp("owner", null);
    const response = await app.fetch(uploadRequest(), env);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "verification-storage-unconfigured" });
  });

  it("offers no operator self-verification route", async () => {
    const { app, env } = operatorApp("owner", new PropertyBucket());
    const response = await app.fetch(new Request("http://edge/operator/logistics/points/point:one/verification/documents/document:one/review", {
      method: "POST", headers: proxyHeaders({ "content-type": "application/json" }), body: JSON.stringify({ decision: "verified" }),
    }), env);
    expect(response.status).toBe(404);
  });
});

describe("Ops verification review and self-review prevention", () => {
  it("rejects self-review in the actual store before any update", async () => {
    const documentRow = {
      id: "document:one", point_id: "point:one", organization_id: "organization:one", kind: "deed",
      evidence_ref: "r2://archive/evidence/property/document.pdf", submitted_by_user_id: "auth-user:one",
      submitted_by_participant_id: "participant:operator", submitted_at: new Date(NOW - 1000), valid_until: null,
      status: "pending", reviewed_by: null, reviewed_at: null, review_reason: null, review_evidence_ref: null,
    };
    const execute = vi.fn(async () => [documentRow]);
    const db = { transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({ execute }) } as unknown as LogisticsDatabase;
    const verificationStore = new PostgresVerificationStore(db);
    await expect(verificationStore.reviewDocument({ id: "auth-user:one" }, "document:one", {
      decision: "verified", reason: "Reviewed", evidenceRef: "r2://archive/review/evidence.pdf",
    }, NOW)).rejects.toMatchObject({ status: 403, code: "self-verification-forbidden" });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("keeps Ops review admin-only and passes server Ops identity, reason, and evidence", async () => {
    const reviewDocument = vi.fn(async (_actor, documentId) => ({
      id: documentId, pointId: "point:one", organizationId: "organization:one", kind: "deed" as const,
      evidenceRef: "r2://archive/evidence/property/document.pdf", submittedByUserId: "auth-user:one",
      submittedByParticipantId: "participant:operator", submittedAt: NOW - 1000, validUntil: null,
      status: "verified" as const, reviewedBy: "ops:admin", reviewedAt: NOW, reviewReason: "Inspected original", reviewEvidenceRef: "r2://archive/review/evidence.pdf",
    }));
    const app = new Hono<{ Bindings: Env }>();
    app.use("*", async (c, next) => {
      c.set("opsIdentity", { id: "ops:admin", email: "admin@example.test", name: "Admin", role: "admin", mustChangePassword: false });
      await next();
    });
    app.route("/ops/api/logistics", opsVerificationRoutes({ store: store({ reviewDocument }), now: () => NOW }));
    const response = await app.fetch(new Request("http://edge/ops/api/logistics/verification/documents/document:one/review", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "verified", reason: "Inspected original", evidenceRef: "r2://archive/review/evidence.pdf" }),
    }), {} as Env);
    expect(response.status).toBe(200);
    expect(reviewDocument).toHaveBeenCalledWith({ id: "ops:admin" }, "document:one", {
      decision: "verified", reason: "Inspected original", evidenceRef: "r2://archive/review/evidence.pdf",
    }, NOW);
  });
});
