import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const NOW = 1700000000000;
const privateEvidence = "r2://archive/evidence/property/point:one/document.pdf";
const reviewEvidence = "r2://archive/review/evidence.pdf";
let server;
let api;
let utils;
let VerificationPanel;

before(async () => {
  server = await createServer({ root, logLevel: "silent", server: { middlewareMode: true, hmr: false } });
  api = await server.ssrLoadModule("/src/lib/logistics-api.ts");
  utils = await server.ssrLoadModule("/src/components/logistics/verification-utils.ts");
  VerificationPanel = (await server.ssrLoadModule("/src/components/logistics/PropertyVerificationPanel.tsx")).default;
});

after(async () => {
  await server.close();
});

const document = {
  id: "document:one", pointId: "point:one", organizationId: "organization:one", kind: "deed", evidenceRef: privateEvidence,
  submittedByUserId: "user:operator", submittedByParticipantId: "participant:operator", submittedAt: NOW - 1000,
  validUntil: null, status: "pending", reviewedBy: null, reviewedAt: null, reviewReason: null, reviewEvidenceRef: null,
};
const inspection = {
  id: "inspection:one", pointId: "point:one", organizationId: "organization:one", kind: "initial", source: "operator",
  evidenceRefs: [privateEvidence], inspectorUserId: "user:operator", inspectorParticipantId: "participant:operator",
  inspectedAt: NOW - 1000, submittedByUserId: "user:operator", submittedByParticipantId: "participant:operator", submittedAt: NOW,
  nextDueAt: NOW + 1000000, note: "Premises inspected in person", status: "pending", confirmedBy: null, confirmedAt: null,
  reviewReason: null, reviewEvidenceRef: null,
};
const duePoint = {
  pointId: "point:one", organizationId: "organization:one", name: "Point One", operationalState: "active", verification: "pending",
  verifiedAt: null, verificationDueAt: NOW + 1000, overdue: false, eligibleForNewRoutes: false, alertThreshold: "1-day",
};

async function withFetch(mock, run) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await run(); } finally { globalThis.fetch = original; }
}

test("pending/overdue, document, and inspection reads use the exact mounted paths", async () => {
  const calls = [];
  const result = await withFetch(async (path) => {
    calls.push(path);
    if (path.endsWith("/documents")) return Response.json({ documents: [document] });
    if (path.endsWith("/inspections")) return Response.json({ inspections: [inspection] });
    return Response.json({ documents: [document], inspections: [inspection], points: [duePoint] });
  }, async () => ({
    queue: await api.getLogisticsVerificationQueue(),
    documents: await api.getLogisticsVerificationDocuments(),
    inspections: await api.getLogisticsVerificationInspections(),
  }));
  assert.deepEqual(calls, [
    "/ops/api/logistics/verification",
    "/ops/api/logistics/verification/documents",
    "/ops/api/logistics/verification/inspections",
  ]);
  assert.equal(result.queue.points[0].alertThreshold, "1-day");
  assert.equal(result.documents[0].evidenceRef, privateEvidence);
  assert.equal(result.inspections[0].nextDueAt, NOW + 1000000);
});

test("document review sends the exact write-once DTO", async () => {
  const calls = [];
  await withFetch(async (path, init) => {
    calls.push({ path, init });
    return Response.json({ document: { ...document, status: "verified", reviewedBy: "ops:admin", reviewedAt: NOW, reviewReason: "Original checked", reviewEvidenceRef: reviewEvidence } });
  }, () => api.reviewLogisticsVerificationDocument("document:one", { decision: "verified", reason: "Original checked", evidenceRef: reviewEvidence }));
  assert.equal(calls[0].path, "/ops/api/logistics/verification/documents/document%3Aone/review");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), { decision: "verified", reason: "Original checked", evidenceRef: reviewEvidence });
});

test("inspection review sends the exact independent-confirmation DTO", async () => {
  const calls = [];
  await withFetch(async (path, init) => {
    calls.push({ path, init });
    return Response.json({ inspection: { ...inspection, status: "confirmed", confirmedBy: "ops:admin", confirmedAt: NOW, reviewReason: "Evidence independently checked", reviewEvidenceRef: reviewEvidence } });
  }, () => api.reviewLogisticsPremisesInspection("inspection:one", { decision: "confirmed", reason: "Evidence independently checked", evidenceRef: reviewEvidence }));
  assert.equal(calls[0].path, "/ops/api/logistics/verification/inspections/inspection%3Aone/review");
  assert.deepEqual(JSON.parse(calls[0].init.body), { decision: "confirmed", reason: "Evidence independently checked", evidenceRef: reviewEvidence });
});

test("direct initial/monthly inspection sends organization, timestamp, private evidence, and reason", async () => {
  const calls = [];
  await withFetch(async (path, init) => {
    calls.push({ path, init });
    return Response.json({ inspection: { ...inspection, source: "ops", status: "confirmed" } });
  }, () => api.confirmLogisticsPremisesInspection("point:one", {
    organizationId: "organization:one", kind: "monthly", inspectedAt: NOW - 1000, evidenceRefs: [privateEvidence], reason: "Monthly premises inspection",
  }));
  assert.equal(calls[0].path, "/ops/api/logistics/verification/points/point%3Aone/inspections");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    organizationId: "organization:one", kind: "monthly", inspectedAt: NOW - 1000, evidenceRefs: [privateEvidence], reason: "Monthly premises inspection",
  });
});

test("required reason and private evidence are enforced before every mutation", async () => {
  let calls = 0;
  await withFetch(async () => { calls += 1; return Response.json({}); }, async () => {
    await assert.rejects(api.reviewLogisticsVerificationDocument("document:one", { decision: "verified", reason: " ", evidenceRef: reviewEvidence }), /Invalid document review/);
    await assert.rejects(api.reviewLogisticsVerificationDocument("document:one", { decision: "verified", reason: "Checked", evidenceRef: "https://public.example/doc.pdf" }), /Invalid document review/);
    await assert.rejects(api.reviewLogisticsPremisesInspection("inspection:one", { decision: "confirmed", reason: "Checked", evidenceRef: "https://public.example/evidence.pdf" }), /Invalid inspection review/);
    await assert.rejects(api.confirmLogisticsPremisesInspection("point:one", { organizationId: "organization:one", kind: "initial", inspectedAt: NOW, evidenceRefs: [], reason: "Checked" }), /Invalid direct premises inspection/);
    await assert.rejects(api.confirmLogisticsPremisesInspection("point:one", { organizationId: "organization:one", kind: "initial", inspectedAt: NOW, evidenceRefs: [privateEvidence], reason: "" }), /Invalid direct premises inspection/);
  });
  assert.equal(calls, 0);
});

test("admin authorization failures propagate without local verification", async () => {
  await withFetch(async () => Response.json({ message: "Admin role required" }, { status: 403 }), async () => {
    await assert.rejects(
      api.reviewLogisticsPremisesInspection("inspection:one", { decision: "confirmed", reason: "Checked", evidenceRef: reviewEvidence }),
      (error) => error.status === 403 && error.message === "Admin role required",
    );
  });
});

test("monthly due labels preserve exact 14/7/1/overdue boundaries", () => {
  const day = 24 * 60 * 60 * 1000;
  assert.equal(utils.verificationAlertThreshold(NOW + 14 * day + 1, NOW), null);
  assert.equal(utils.verificationAlertThreshold(NOW + 14 * day, NOW), "14-day");
  assert.equal(utils.verificationAlertThreshold(NOW + 7 * day, NOW), "7-day");
  assert.equal(utils.verificationAlertThreshold(NOW + day, NOW), "1-day");
  assert.equal(utils.verificationAlertThreshold(NOW, NOW), "overdue");
  assert.equal(utils.verificationDueLabel(NOW, NOW), "Overdue");
});

test("lawful control requires deed-or-valid-lease plus land-use and utility-bill", () => {
  assert.deepEqual(utils.missingLawfulControlRequirements("point:one", "organization:one", [], NOW), ["deed-or-valid-lease", "land-use", "utility-bill"]);
  const documents = [
    { ...document, status: "verified" },
    { ...document, id: "document:land", kind: "land-use", status: "verified" },
    { ...document, id: "document:utility", kind: "utility-bill", status: "verified" },
  ];
  assert.deepEqual(utils.missingLawfulControlRequirements("point:one", "organization:one", documents, NOW), []);
  const leaseSet = [{ ...documents[0], kind: "lease", validUntil: NOW - 1 }];
  assert.ok(utils.missingLawfulControlRequirements("point:one", "organization:one", leaseSet, NOW).includes("deed-or-valid-lease"));
});

test("viewer/operator/finance are read-only while admin receives required review and inspection controls", async () => {
  const readOnly = renderToStaticMarkup(createElement(VerificationPanel, { isAdmin: false }));
  const admin = renderToStaticMarkup(createElement(VerificationPanel, { isAdmin: true }));
  assert.match(readOnly, /Read-only/);
  assert.doesNotMatch(readOnly, /<form|Submit document review|Submit inspection review|Submit in-person inspection/);
  assert.match(admin, /Record initial or monthly in-person inspection/);
  assert.match(admin, /Initial in-person inspection/);
  assert.match(admin, /Monthly in-person inspection/);
  assert.match(admin, /Inspection reason/);
  assert.match(admin, /Private inspection evidence references/);
  assert.match(admin, /type="datetime-local"/);
  const source = await readFile(new URL("../src/components/logistics/PropertyVerificationPanel.tsx", import.meta.url), "utf8");
  assert.match(source, /isAdmin && <details[\s\S]*DocumentReviewForm/);
  assert.match(source, /isAdmin && <details[\s\S]*InspectionReviewForm/);
  assert.match(source, /assertReviewEvidence\(reason, evidenceRef\)/);
});

test("verification tab has loading/error/empty states and never renders public document links", async () => {
  const html = renderToStaticMarkup(createElement(VerificationPanel, { isAdmin: false }));
  assert.match(html, /Loading pending and overdue verification/);
  assert.match(html, /Loading verification documents/);
  assert.match(html, /Loading premises inspections/);
  assert.match(html, /deed or valid verified lease, plus verified land-use and utility-bill evidence/);
  assert.match(html, /no public document URLs are exposed/);
  const [page, panel] = await Promise.all([
    readFile(new URL("../src/pages/LogisticsPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/logistics/PropertyVerificationPanel.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(page, /\{ id: "verification", label: "Property verification" \}/);
  assert.match(page, /PropertyVerificationPanel isAdmin=\{user\.role === "admin"\}/);
  for (const empty of ["No points due within 14 days", "No pending document reviews", "No pending inspection reviews", "No verification documents", "No premises inspections"]) assert.match(panel, new RegExp(empty));
  assert.match(panel, /ErrorState title="Verification queue unavailable"/);
  assert.match(panel, /ErrorState title="Verification documents unavailable"/);
  assert.match(panel, /ErrorState title="Premises inspections unavailable"/);
  assert.doesNotMatch(panel, /<a\s|EvidenceList|captureUrl|https?:\/\//);
  assert.match(panel, /await confirmLogisticsPremisesInspection[\s\S]*onSaved\(`Premises inspection/);
});
