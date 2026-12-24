import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
let server;
let api;

before(async () => {
  server = await createServer({ root, logLevel: "silent", server: { middlewareMode: true, hmr: false } });
  api = await server.ssrLoadModule("/src/lib/logistics-configuration-api.ts");
});

after(async () => { await server.close(); });

async function withFetch(mock, run) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await run(); } finally { globalThis.fetch = original; }
}

const category = {
  id: "bag:standard", version: 1, name: "Standard", lengthCm: 40, widthCm: 30, heightCm: 20,
  maxWeightKg: 20, referenceWeightKg: 10, svgRef: "bag-standard-v1.svg", active: true,
};
const contract = {
  id: "contract:one", runnerId: "runner:one", leg: "second-mile", channel: "internal", active: true,
  effectiveFrom: 1800000000000, rate: { amountKobo: 10000, weightAmount: 100, weightUnitKg: 100, distanceKm: 1 },
};
const point = {
  id: "point:one", kind: "consolidation", name: "Consolidation One", location: { latitude: 6.45, longitude: 3.39 },
  operationalState: "active", bagCapacity: 100, usableVolumeCm3: 1000000, dailyRentKobo: 10000,
  minimumStorageKobo: 100, storageMargin: { fixedKobo: 10, bps: 100 }, verification: "pending", marketIds: ["Balogun"],
};
const route = {
  id: "route:one", version: 1, leg: "second-mile", originPointId: "point:a", destinationPointId: "point:b",
  geometry: { type: "LineString", coordinates: [[3.39, 6.45], [3.4, 6.46]] }, distanceMeters: 1400,
  durationMs: 300000,
  stops: [
    { id: "stop:one", sequence: 1, kind: "sortation", pointId: "point:a", location: { latitude: 6.45, longitude: 3.39 } },
    { id: "stop:two", sequence: 2, kind: "consolidation", pointId: "point:b", location: { latitude: 6.46, longitude: 3.4 } },
  ],
  active: true, marketIds: ["Balogun"],
};
const penalty = {
  id: "penalty:one", sellerId: "seller:one", marketId: "Balogun", amountKobo: 5000,
  reason: "Reviewed evidence", evidenceRefs: ["evidence:one"],
};

test("Bag Category writes use the exact versioned contract and reject invalid reference weight", async () => {
  const calls = [];
  await withFetch(async (path, init) => {
    calls.push({ path, init });
    return Response.json(category, { status: 201 });
  }, () => api.saveBagCategoryConfiguration(category));
  assert.equal(calls[0].path, "/ops/api/logistics/bag-categories");
  assert.deepEqual(JSON.parse(calls[0].init.body), category);
  await withFetch(async () => { throw new Error("fetch must not run"); }, async () => {
    await assert.rejects(api.saveBagCategoryConfiguration({ ...category, referenceWeightKg: 30 }), /Reference weight/);
  });
});

test("Runner Contract writes preserve the normalized Second-Mile rate and validate leg requirements", async () => {
  const calls = [];
  await withFetch(async (path, init) => {
    calls.push({ path, init });
    return Response.json({ ...contract, effectiveFrom: undefined, active: false }, { status: 201 });
  }, () => api.saveRunnerContractConfiguration(contract));
  assert.deepEqual(JSON.parse(calls[0].init.body), contract);
  await withFetch(async () => { throw new Error("fetch must not run"); }, async () => {
    await assert.rejects(api.saveRunnerContractConfiguration({ ...contract, rate: undefined }), /normalized rate/);
  });
});

test("Point writes include storage inputs and require the same returned Point id", async () => {
  await withFetch(async (path, init) => {
    assert.equal(path, "/ops/api/logistics/points");
    assert.deepEqual(JSON.parse(init.body), point);
    return Response.json(point, { status: 201 });
  }, () => api.saveLogisticsPointConfiguration(point));
  await withFetch(async () => Response.json({ ...point, id: "point:other" }, { status: 201 }), async () => {
    await assert.rejects(api.saveLogisticsPointConfiguration(point), /different Point id/);
  });
});

test("Directed Route writes preserve complete OSRM geometry and exact ids", async () => {
  await withFetch(async (path, init) => {
    assert.equal(path, "/ops/api/logistics/routes");
    assert.deepEqual(JSON.parse(init.body), route);
    return Response.json({ id: "route:one:1" }, { status: 201 });
  }, () => api.saveDirectedRouteConfiguration(route));
  await withFetch(async () => Response.json({ id: "route:other:1" }, { status: 201 }), async () => {
    await assert.rejects(api.saveDirectedRouteConfiguration(route), /different Directed Route id/);
  });
});

test("Seller Penalty review posts exact evidence and parses the separate ledger", async () => {
  const stored = { ...penalty, discrepancyId: null, idempotent: false, reviewedBy: "ops:finance", reviewedAt: new Date().toISOString(), createdAt: new Date().toISOString() };
  await withFetch(async (path, init) => {
    assert.equal(path, "/ops/api/logistics/seller-penalties");
    assert.deepEqual(JSON.parse(init.body), penalty);
    return Response.json(stored, { status: 201 });
  }, () => api.reviewSellerPenalty(penalty));
  const list = await withFetch(async () => Response.json({ penalties: [stored] }), () => api.getSellerPenaltyRecords());
  assert.equal(list[0].id, "penalty:one");
  await withFetch(async () => { throw new Error("fetch must not run"); }, async () => {
    await assert.rejects(api.reviewSellerPenalty({ ...penalty, evidenceRefs: [] }), /expected array/);
  });
});

test("configuration forms expose leg-specific fields and disable non-authorized roles", async () => {
  const panel = (await server.ssrLoadModule("/src/components/logistics/OperationalConfigurationPanel.tsx")).default;
  const html = renderToStaticMarkup(createElement(panel, {
    markets: [], facilities: [], discrepancies: [], canManage: false, canFinance: false, busy: false,
    categoryCount: 0, contractCount: 0, penaltyCount: 0,
    onSaveBagCategory: async () => {}, onSaveRunnerContract: async () => {}, onSavePoint: async () => {},
    onSaveRoute: async () => {}, onReviewSellerPenalty: async () => {},
  }));
  for (const label of ["Bag Categories", "Runner Contracts", "Network Points", "Directed Routes", "Seller Penalty review"]) assert.match(html, new RegExp(label));
  assert.match(html, /Save Bag Category/);
  assert.match(html, /Save Runner Contract/);
  assert.match(html, /Record Seller Penalty/);
  assert.match(html, /never deducts Settlement/);
  assert.match(html, /Runner Participant<select/);
  assert.match(html, /Seller Participant<select/);
  assert.match(html, /Market<select/);
  assert.match(html, /Packaging discrepancy \(optional\)<select/);
  assert.doesNotMatch(html, /Bag Category id|Contract id|Runner Participant id|Point id|Directed Route id|Review id|Seller Participant id|Market id/);
  assert.equal((html.match(/<button[^>]*disabled=""/g) ?? []).length, 5);
  const [source, styles] = await Promise.all([
    readFile(new URL("../src/pages/LogisticsPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/pages/LogisticsPage.css", import.meta.url), "utf8"),
  ]);
  assert.match(styles, /\.record-panel > \.form-stack \{ padding: 18px; \}/);
  assert.match(source, /id: "configuration"/);
  assert.match(source, /canManage=\{user\.role === "admin"\}/);
  assert.match(source, /await saveBagCategoryConfiguration\(value\)/);
  assert.match(source, /await reviewSellerPenalty\(value\)/);
});
