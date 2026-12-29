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
  id: "contract:one", runnerId: "runner:one", leg: "second-mile", channel: "internal", active: true, enabled: true,
  effectiveFrom: 1800000000000, effectiveTo: null, rate: { amountKobo: 10000, weightAmount: 100, weightUnitKg: 100, distanceKm: 1 }, weightCapacityKg: 30, volumeCapacityCm3: 100000,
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

test("Runner Contract create, update, and retirement preserve exact ids and commercial terms", async () => {
  const calls = [];
  await withFetch(async (path, init) => {
    calls.push({ path, init });
    if (init.method === "DELETE") return Response.json({ contractId: contract.id, active: false });
    return Response.json(contract, { status: 201 });
  }, async () => {
    await api.saveRunnerContractConfiguration(contract);
    await api.updateRunnerContractConfiguration(contract.id, contract);
    await api.retireRunnerContractConfiguration(contract.id);
  });
  assert.deepEqual(calls.map(({ path, init }) => ({ path, method: init.method, body: init.body ? JSON.parse(init.body) : null })), [
    { path: "/ops/api/logistics/runner-contracts", method: "POST", body: contract },
    { path: "/ops/api/logistics/runner-contracts/contract%3Aone", method: "PUT", body: contract },
    { path: "/ops/api/logistics/runner-contracts/contract%3Aone", method: "DELETE", body: null },
  ]);
  await withFetch(async () => { throw new Error("fetch must not run"); }, async () => {
    await assert.rejects(api.saveRunnerContractConfiguration({ ...contract, rate: undefined }), /normalized rate/);
    await assert.rejects(api.saveRunnerContractConfiguration({ ...contract, weightCapacityKg: undefined }), /weight and volume capacities/);
    await assert.rejects(api.saveRunnerContractConfiguration({ ...contract, volumeCapacityCm3: undefined }), /weight and volume capacities/);
    await assert.rejects(api.saveRunnerContractConfiguration({ ...contract, bagCapacity: 5 }), /not bag capacity/);
    await assert.rejects(api.updateRunnerContractConfiguration("contract:other", contract), /id cannot change/);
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

test("Route Restriction create and retirement preserve exact endpoints and ids", async () => {
  const restriction = {
    originPointId: "point:a", destinationPointId: "point:b", reason: "No transfer vehicle", effectiveFrom: 1800000000000, active: true,
  };
  await withFetch(async (path, init) => {
    assert.equal(path, "/ops/api/logistics/route-restrictions");
    assert.deepEqual(JSON.parse(init.body), restriction);
    return Response.json({ ...restriction, id: "restriction:one" }, { status: 201 });
  }, () => api.saveRouteRestriction(restriction));
  await withFetch(async (path, init) => {
    assert.equal(path, "/ops/api/logistics/route-restrictions/restriction%3Aone");
    assert.equal(init.method, "DELETE");
    return Response.json({ restrictionId: "restriction:one", active: false });
  }, () => api.retireRouteRestriction("restriction:one"));
  await assert.rejects(api.saveRouteRestriction({ ...restriction, destinationPointId: "point:a" }), /endpoints must differ/);
});

test("Market Pallet policy writes use exact capacity limits", async () => {
  const policy = { marketId: "Balogun", maxWeightKg: 500, maxVolumeCm3: 100000, maxCartCount: 10, maxBagCount: 20 };
  await withFetch(async (path, init) => {
    assert.equal(path, "/ops/api/logistics/markets/Balogun/pallet-policy");
    assert.deepEqual(JSON.parse(init.body), policy);
    return Response.json(policy);
  }, () => api.saveMarketPalletPolicy(policy));
  await assert.rejects(api.saveMarketPalletPolicy({ ...policy, maxWeightKg: 0 }), /greater than 0/);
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

test("long option lists render a searchable five-item page with navigation", async () => {
  const PagedOptionField = (await server.ssrLoadModule("/src/components/PagedOptionField.tsx")).default;
  const html = renderToStaticMarkup(createElement(PagedOptionField, {
    label: "Global Shop Item",
    options: Array.from({ length: 12 }, (_, index) => ({ value: `item:${index + 1}`, label: `Item ${index + 1}` })),
    value: "",
    onChange() {},
  }));
  assert.match(html, /Search Global Shop Item/);
  assert.equal((html.match(/class="paged-option"/g) ?? []).length, 5);
  assert.match(html, /Item 1/);
  assert.doesNotMatch(html, /Item 6/);
  assert.match(html, /aria-label="Next page"/);
  assert.ok(html.indexOf("<svg") < html.indexOf('type="search"'));
  const styles = await readFile(new URL("../src/index.css", import.meta.url), "utf8");
  assert.match(styles, /label\.search-field \{ flex-direction: row; align-items: center;/);
  assert.match(styles, /\.search-field > svg \{ flex: none; align-self: center;/);
});

test("interactive map selections normalize coordinates to four decimals", async () => {
  const { roundMapCoordinate } = await server.ssrLoadModule("/src/lib/geo.ts");
  assert.equal(roundMapCoordinate(6.4541999), 6.4542);
  assert.equal(roundMapCoordinate(3.394755), 3.3948);
  const [map, onboarding, point] = await Promise.all([
    readFile(new URL("../src/components/MarketLocationMap.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/MarketOnboardingDialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/logistics/PointConfigurationForm.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(map, /onLocationChange\(roundMapCoordinate\(event\.latlng\.lat\), roundMapCoordinate\(event\.latlng\.lng\)\)/);
  assert.match(map, /onLocationChange\(roundMapCoordinate\(next\.lat\), roundMapCoordinate\(next\.lng\)\)/);
  assert.match(onboarding, /nextLatitude\.toFixed\(4\)/);
  assert.match(onboarding, /nextLongitude\.toFixed\(4\)/);
  assert.match(point, /<PointLocationMap/);
  assert.match(point, /label="Network Point location map"/);
});

test("configuration forms expose leg-specific fields and disable non-authorized roles", async () => {
  const panel = (await server.ssrLoadModule("/src/components/logistics/OperationalConfigurationPanel.tsx")).default;
  const html = renderToStaticMarkup(createElement(panel, {
    markets: [], facilities: [], discrepancies: [], restrictions: [], palletPolicies: [], canManage: false, canFinance: false, busy: false,
    categoryCount: 0, penaltyCount: 0,
    onSaveBagCategory: async () => {}, onSavePoint: async () => {},
    onSaveRestriction: async () => {}, onRetireRestriction: async () => {}, onSavePalletPolicy: async () => {}, onReviewSellerPenalty: async () => {},
  }));
  for (const label of ["Bag Categories", "Network Points", "Route Restrictions", "Market Pallet limits", "Seller Penalty review"]) assert.match(html, new RegExp(label));
  assert.match(html, /Save Bag Category/);
  assert.match(html, /Record Seller Penalty/);
  assert.match(html, /never deducts Settlement/);
  assert.match(html, /Search Seller Participant/);
  assert.match(html, /Search Market/);
  assert.match(html, /Search Packaging discrepancy \(optional\)/);
  assert.doesNotMatch(html, /Bag Category id|Contract id|Runner Participant id|Point id|Review id|Seller Participant id|Market id/);
  for (const label of ["Save Bag Category", "Create Point", "Create Route Restriction", "Save Market Pallet limits", "Record Seller Penalty"]) assert.match(html, new RegExp(label));
  const [source, styles, routeForm] = await Promise.all([
    readFile(new URL("../src/pages/LogisticsPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/pages/LogisticsPage.css", import.meta.url), "utf8"),
    readFile(new URL("../src/components/logistics/RouteRestrictionConfigurationForm.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(routeForm, /PagedOptionField/);
  assert.match(routeForm, /Create Route Restriction/);
  assert.doesNotMatch(routeForm, /preview|GeoJSON LineString<textarea|OSRM distance \(meters\)|OSRM duration \(milliseconds\)/);
  assert.match(styles, /\.record-panel > \.form-stack \{ padding: 18px; \}/);
  assert.match(source, /id: "configuration"/);
  assert.match(source, /canManage=\{user\.role === "admin"\}/);
  assert.match(source, /await saveBagCategoryConfiguration\(value\)/);
  assert.match(source, /await reviewSellerPenalty\(value\)/);
  assert.match(source, /await saveRouteRestriction\(value\)/);
  assert.match(source, /await saveMarketPalletPolicy\(value\)/);
});


test("dedicated Runner Contracts page supports operational review and editing", async () => {
  const pageModule = await server.ssrLoadModule("/src/lib/runner-contracts.ts");
  assert.equal(pageModule.runnerContractStatus({ ...contract, effectiveFrom: 2000, effectiveTo: null }, 1000), "scheduled");
  assert.equal(pageModule.runnerContractStatus({ ...contract, effectiveFrom: 1000, effectiveTo: 2000 }, 2000), "expired");
  assert.equal(pageModule.runnerContractStatus({ ...contract, enabled: false, effectiveFrom: 2000 }, 1000), "inactive");
  assert.equal(pageModule.runnerContractStatus(contract, 1800000000000), "active");
  assert.equal(pageModule.normalizedSecondMileRate(contract), 1);

  const form = (await server.ssrLoadModule("/src/components/logistics/RunnerContractConfigurationForm.tsx")).default;
  const html = renderToStaticMarkup(createElement(form, {
    runners: [{ id: contract.runnerId, poolId: "pool:one", poolName: "Internal Pool", marketId: "Balogun" }],
    disabled: false,
    contract,
    duplicate: false,
    onSubmit: async () => {},
  }));
  assert.match(html, /Update Runner Contract/);
  assert.match(html, /Enabled contract/);
  assert.match(html, /Weight unit \(kg\)/);
  assert.match(html, /Maximum actual load weight \(kg\)/);

  const [page, panel] = await Promise.all([
    readFile(new URL("../src/pages/RunnerContractsPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/logistics/OperationalConfigurationPanel.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(page, /Maximum actual load weight/);
  for (const label of ["Contract register", "Contract inspector", "Create contract", "Edit contract", "Duplicate contract", "Retire contract", "Commercial alignment alerts"]) {
    assert.match(page, new RegExp(label));
  }
  for (const action of ["saveRunnerContractConfiguration", "updateRunnerContractConfiguration", "retireRunnerContractConfiguration"]) assert.match(page, new RegExp(action));
  assert.doesNotMatch(panel, /RunnerContractConfigurationForm|onSaveRunnerContract|contractCount/);
});
