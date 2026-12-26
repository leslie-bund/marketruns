import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
let server;
let api;
let OperationsShell;

before(async () => {
  server = await createServer({ root, logLevel: "silent", server: { middlewareMode: true, hmr: false } });
  api = await server.ssrLoadModule("/src/lib/logistics-api.ts");
  OperationsShell = (await server.ssrLoadModule("/src/components/OperationsShell.tsx")).default;
});

after(async () => {
  await server.close();
});

const user = { id: "operator:1", name: "Ada", email: "ada@marketruns.org", role: "viewer", mustChangePassword: false };
const location = { latitude: 6.45, longitude: 3.39 };
const route = {
  id: "route:1", marketId: "Balogun", active: true,
  legs: [{
    id: "leg:1", leg: "second-mile", origin: { name: "Sort A", location }, destination: { name: "Consolidation B", location: { latitude: 6.46, longitude: 3.4 } },
    geometry: { type: "LineString", coordinates: [[3.39, 6.45], [3.4, 6.46]] }, distanceMeters: 1400, durationMs: 300000,
    channelPreference: "any",
  }],
};
const worksheet = {
  id: "worksheet:1", category: "second-mile", marketId: "Balogun", recipientId: "runner:1", recipientLabel: "Runner A",
  calculation: { sourceFields: [{ label: "Actual distance", value: 12.4, unit: "km" }], formula: "base + distance + weight", calculatedAmountKobo: 250000 },
};
const submission = {
  worksheetId: "worksheet:1", category: "second-mile", calculatedAmountKobo: 250000,
  adjustmentReason: "Reviewed actual weight and distance", approvalReference: "approval:1", approvalEvidenceRef: "evidence:approval",
  externalReference: "transfer:1", externalEvidenceRef: "evidence:transfer",
};

async function withFetch(mock, run) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await run(); } finally { globalThis.fetch = original; }
}

test("the Logistics navigation item is visible to viewer, operator, and admin", () => {
  for (const role of ["viewer", "operator", "admin"]) {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(OperationsShell, { user: { ...user, role }, onSignedOut() {} })));
    assert.match(html, /href="\/logistics"/);
    assert.match(html, />Logistics</);
    assert.match(html, /href="\/runner-contracts"/);
    assert.match(html, />Runner Contracts</);
  }
});

test("App adds one Logistics route while preserving existing routes", async () => {
  const source = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.equal((source.match(/path="logistics"/g) ?? []).length, 1);
  assert.match(source, /const LogisticsPage = lazy\(\(\) => import\("\.\/pages\/LogisticsPage"\)\)/);
  assert.match(source, /const RunnerContractsPage = lazy\(\(\) => import\("\.\/pages\/RunnerContractsPage"\)\)/);
  for (const path of ["runs", "disputes", "settlements", "ledger", "payments", "markets", "stores", "runner-pools", "runner-contracts", "participants", "archive", "events", "telemetry", "access", "roles", "biometric-diagnostics"]) {
    assert.match(source, new RegExp(`path="${path}"`), path);
  }
});

test("network reads use the real endpoint and adapt operational points and flat dispatch policies", async () => {
  const calls = [];
  const result = await withFetch(async (path, init) => {
    calls.push({ path, init });
    return Response.json({
      markets: [{ id: "Balogun", name: "Balogun Market", active: true, location, radiusMeters: 900 }],
      points: [{ id: "point:1", name: "Consolidation B", kind: "consolidation", operationalState: "paused", location, marketIds: ["Balogun"] }],
      dispatchPolicies: [{ marketId: "Balogun", leg: "second-mile", preferredChannel: "internal", advantageWindowMs: 120000, openWindowMs: 480000 }],
    });
  }, () => api.getLogisticsNetwork());
  assert.equal(calls[0].path, "/ops/api/logistics/network");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.equal(result.markets[0].name, "Balogun Market");
  assert.equal(result.facilities[0].active, false);
  assert.equal(result.dispatchPolicies[0].marketName, "Balogun Market");
  assert.equal(result.dispatchPolicies[0].policies[0].legKind, "second-mile");
});

test("route reads accept items envelopes and convert complete GeoJSON geometry without demo fallbacks", async () => {
  const result = await withFetch(async (path) => {
    assert.equal(path, "/ops/api/logistics/routes");
    return Response.json({ items: [route] });
  }, () => api.getLogisticsRoutes());
  assert.equal(result.length, 1);
  assert.equal(result[0].legs[0].kind, "second-mile");
  assert.deepEqual(result[0].legs[0].geometry, [{ latitude: 6.45, longitude: 3.39 }, { latitude: 6.46, longitude: 3.4 }]);
  assert.equal(result[0].legs[0].runnerChannelPreference, null);
  assert.deepEqual(result[0].carts, []);
});

test("discrepancy reads adapt shared expected/observed packaging fields", async () => {
  const result = await withFetch(async (path) => {
    assert.equal(path, "/ops/api/logistics/discrepancies");
    return Response.json({ discrepancies: [{
      id: "discrepancy:1", productId: "product:1",
      expected: { referenceWeightKg: 1.2, bagCount: 2 }, observed: { actualWeightKg: 1.5, bagCount: 2 },
      evidenceRefs: ["evidence:measurement"], financialExposureKobo: 15000,
    }] });
  }, () => api.getLogisticsDiscrepancies());
  assert.equal(result[0].subjectKind, "product");
  assert.equal(result[0].subjectId, "product:1");
  assert.equal(result[0].declared.weightGrams, 1200);
  assert.equal(result[0].sortationActual.weightGrams, 1500);
  assert.equal(result[0].declared.units, 2);
});

test("worksheet reads reject sortation and malformed amounts rather than creating manual obligations", async () => {
  const valid = await withFetch(async () => Response.json({ worksheets: [worksheet] }), () => api.getLogisticsPayoutWorksheets());
  assert.equal(valid[0].calculation.calculatedAmountKobo, 250000);
  await withFetch(async () => Response.json({ worksheets: [{ ...worksheet, category: "sortation" }] }), async () => {
    await assert.rejects(api.getLogisticsPayoutWorksheets(), /Invalid payout worksheets response/);
  });
  await withFetch(async () => Response.json({ worksheets: [{ ...worksheet, calculation: { ...worksheet.calculation, calculatedAmountKobo: 12.5 } }] }), async () => {
    await assert.rejects(api.getLogisticsPayoutWorksheets(), /Invalid payout worksheets response/);
  });
});

test("mutations POST explicit paths and exact validated bodies", async () => {
  const calls = [];
  await withFetch(async (path, init) => {
    calls.push({ path, init });
    return Response.json({ ok: true });
  }, async () => {
    await api.updateRouteRunnerPreference({ routeId: "route:1", legId: "leg:second mile", channel: "gig" });
    await api.updateLogisticsDispatchPolicy({ marketId: "Balogun", legKind: "last-mile", preferredChannel: "internal", advantageWindowMs: 120000, openWindowMs: 480000 });
    await api.submitLogisticsPayoutWorksheet(submission);
  });
  assert.deepEqual(calls.map(({ path, init }) => ({ path, method: init.method, body: JSON.parse(init.body) })), [
    { path: "/ops/api/logistics/routes/route%3A1/legs/leg%3Asecond%20mile/runner-preference", method: "POST", body: { channel: "gig" } },
    { path: "/ops/api/logistics/dispatch-policies", method: "POST", body: { marketId: "Balogun", leg: "last-mile", preferredChannel: "internal", advantageWindowMs: 120000, openWindowMs: 480000 } },
    { path: "/ops/api/logistics/payout-worksheets/worksheet%3A1/submission", method: "POST", body: { category: "second-mile", calculatedAmountKobo: 250000, adjustmentReason: submission.adjustmentReason, approvalReference: "approval:1", approvalEvidenceRef: "evidence:approval", externalReference: "transfer:1", externalEvidenceRef: "evidence:transfer" } },
  ]);
  assert.ok(calls.every(({ init }) => init.credentials === "same-origin"));
});

test("manual submissions validate evidence and calculated amounts before any request", async () => {
  let calls = 0;
  await withFetch(async () => { calls += 1; return Response.json({ ok: true }); }, async () => {
    await assert.rejects(api.submitLogisticsPayoutWorksheet({ ...submission, approvalEvidenceRef: " " }), /Invalid manual payout submission/);
    await assert.rejects(api.submitLogisticsPayoutWorksheet({ ...submission, calculatedAmountKobo: -1 }), /Invalid manual payout submission/);
    await assert.rejects(api.submitLogisticsPayoutWorksheet({ ...submission, category: "sortation" }), /Invalid manual payout submission/);
  });
  assert.equal(calls, 0);
});

test("edge failures propagate and the page only reports success after awaiting mutations", async () => {
  await withFetch(async () => Response.json({ message: "Dispatch policy conflict" }, { status: 409 }), async () => {
    await assert.rejects(
      api.updateLogisticsDispatchPolicy({ marketId: "Balogun", legKind: "last-mile", preferredChannel: "gig", advantageWindowMs: 120000, openWindowMs: 480000 }),
      (error) => error.status === 409 && error.message === "Dispatch policy conflict",
    );
  });
  const source = await readFile(new URL("../src/pages/LogisticsPage.tsx", import.meta.url), "utf8");
  assert.match(source, /await action\(\);[\s\S]*setNotice\(success\);[\s\S]*refresh\(\);/);
  assert.match(source, /setMutationError\(reason instanceof Error/);
  assert.match(source, /const canManage = user\.role === "operator" \|\| user\.role === "admin"/);
  assert.match(source, /readOnly=\{!canManage \|\| Boolean\(busy\)\}/);
  assert.match(source, /disabled=\{!canManage \|\| Boolean\(busy\)\}/);
  assert.doesNotMatch(source, /demo|fixture|Math\.random|setTimeout/);
});
