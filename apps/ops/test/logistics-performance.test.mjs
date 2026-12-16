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
let utils;
let PointPerformancePanel;
let LastMileSavingsPanel;

before(async () => {
  server = await createServer({ root, logLevel: "silent", server: { middlewareMode: true, hmr: false } });
  [api, utils] = await Promise.all([
    server.ssrLoadModule("/src/lib/logistics-performance-api.ts"),
    server.ssrLoadModule("/src/components/logistics/performance-utils.ts"),
  ]);
  PointPerformancePanel = (await server.ssrLoadModule("/src/components/logistics/PointPerformancePanel.tsx")).default;
  LastMileSavingsPanel = (await server.ssrLoadModule("/src/components/logistics/LastMileSavingsPanel.tsx")).default;
});

after(async () => {
  await server.close();
});

const location = { latitude: 6.45, longitude: 3.39 };
const market = {
  id: "market:balogun", name: "Balogun", kind: "market", marketIds: ["market:balogun"], location,
  operationalState: "active", overdue: false, capacity: null, verificationStatus: null,
};
const sortA = {
  id: "point:sort-a", name: "Sort A", kind: "sortation", marketIds: ["market:balogun"],
  location: { latitude: 6.46, longitude: 3.4 }, operationalState: "paused", overdue: true,
  capacity: { used: 8, limit: 10, unit: "carts" }, verificationStatus: "pending",
};
const sortB = {
  ...sortA, id: "point:sort-b", name: "Sort B", location: { latitude: 6.47, longitude: 3.41 },
  operationalState: "active", overdue: false, verificationStatus: "verified",
};
const consolidation = {
  ...sortA, id: "point:consolidation", name: "Consolidation C", kind: "consolidation",
  location: { latitude: 6.48, longitude: 3.42 }, operationalState: "closed", overdue: false,
};
const multiHopRoute = {
  id: "route:transfer", kind: "sortation-transfer", label: "Sortation balancing transfer",
  originPointId: sortA.id, destinationPointId: sortB.id,
  geometry: [
    { latitude: 6.46, longitude: 3.4 },
    { latitude: 6.462, longitude: 3.402 },
    { latitude: 6.465, longitude: 3.406 },
    { latitude: 6.47, longitude: 3.41 },
  ],
  operationalState: "active", overdue: true, capacity: { used: 4, limit: 4, unit: "pallets" },
  distanceMeters: 1600, durationMs: 480000, cutoffAt: null,
};
const secondMileRoute = {
  ...multiHopRoute, id: "route:second", kind: "second-mile", label: null,
  originPointId: sortB.id, destinationPointId: consolidation.id,
  geometry: [sortB.location, consolidation.location], operationalState: "paused", overdue: false,
  capacity: null, distanceMeters: null, durationMs: null,
};
const nullMetrics = {
  pointId: sortA.id,
  inboundCarts: null, outboundCarts: null, inboundBags: null, outboundBags: null,
  averageDwellMinutes: { value: null, sampleCount: 0 },
  p95DwellMinutes: { value: null, sampleCount: 1 },
  onTimeDispatchPct: { value: null, sampleCount: 0 },
  discrepancyRatePct: null, damageRatePct: null, evidenceCompliancePct: null,
  volumeDays: null, demurrageKobo: null, costPerCartKobo: null, costPerBagKobo: null,
  platformVarianceKobo: null,
};
const economics = {
  id: "trip:economics", routeId: "route:last", label: "Island optimized trip", deliveryGroupIds: ["group:1", "group:2"],
  standaloneCustomerTotalKobo: 300000, standaloneRunnerTotalKobo: 200000,
  optimizedCustomerTotalKobo: 300000, optimizedRunnerPayableKobo: 150000,
  platformVarianceKobo: 50000,
};

async function withFetch(mock, run) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await run(); } finally { globalThis.fetch = original; }
}

test("performance reads use the exact Ops endpoint and preserve topology, nulls, and optional economics", async () => {
  const calls = [];
  const result = await withFetch(async (path, init) => {
    calls.push({ path, init });
    return Response.json({
      points: [market, sortA, sortB, consolidation],
      routes: [multiHopRoute, secondMileRoute],
      metrics: [nullMetrics],
    });
  }, () => api.getLogisticsPerformance());

  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/ops/api/logistics/performance");
  assert.equal(calls[0].init.method, undefined);
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.equal(calls[0].init.headers.accept, "application/json");
  assert.equal(result.points.length, 4);
  assert.equal(result.routes[0].kind, "sortation-transfer");
  assert.equal(result.routes[0].geometry.length, 4);
  assert.equal(result.metrics[0].inboundCarts, null);
  assert.deepEqual(result.lastMileEconomics, []);
});

test("performance geometry retains every multi-hop vertex and never substitutes endpoints", async () => {
  assert.deepEqual(utils.performanceRouteGeometry(multiHopRoute), multiHopRoute.geometry);
  const invalid = { ...multiHopRoute, geometry: [sortA.location, { latitude: 100, longitude: 3.41 }] };
  assert.deepEqual(utils.performanceRouteGeometry(invalid), []);
  const source = await readFile(new URL("../src/components/logistics/MusterPerformanceMap.tsx", import.meta.url), "utf8");
  assert.match(source, /geometry\.slice\(1\)/);
  assert.match(source, /positions=\{performanceRouteGeometry\(route\)\.map\(position\)\}/);
  assert.match(source, /"sortation-transfer"/);
  assert.match(source, /selected \? " selected"/);
  assert.doesNotMatch(source, /geometry \?\?|origin\.location.*destination\.location/);
});

test("point and edge selections filter details without changing source records", () => {
  const points = [market, sortA, sortB, consolidation];
  const routes = [multiHopRoute, secondMileRoute];
  assert.deepEqual(utils.filterPerformancePoints(points, routes, { kind: "point", id: sortA.id }), [sortA]);
  assert.deepEqual(utils.filterPerformancePoints(points, routes, { kind: "route", id: multiHopRoute.id }), [sortA, sortB]);
  assert.deepEqual(utils.filterPerformancePoints(points, routes, null), points);
  assert.deepEqual(utils.filterPerformancePoints(points, routes, { kind: "route", id: "missing" }), []);
  assert.deepEqual(utils.filterLastMileEconomics([economics], routes, { kind: "point", id: sortA.id }), []);
  assert.deepEqual(utils.filterLastMileEconomics([{ ...economics, routeId: multiHopRoute.id }], routes, { kind: "point", id: sortA.id }), [{ ...economics, routeId: multiHopRoute.id }]);
  assert.equal(points.length, 4);
  assert.equal(routes[0].geometry.length, 4);
});

test("null and insufficient point metrics render explicit states rather than fabricated zeros", () => {
  const html = renderToStaticMarkup(createElement(PointPerformancePanel, {
    points: [sortA], metrics: [nullMetrics], selectedPointId: sortA.id,
  }));
  assert.match(html, /Not enough samples/);
  assert.match(html, /No data/);
  assert.match(html, /Average dwell/);
  assert.match(html, /p95 dwell/);
  assert.match(html, /On-time dispatch/);
  assert.match(html, /Evidence compliance/);
  assert.match(html, /Volume-days/);
  assert.match(html, /Demurrage/);
  assert.match(html, /Cost \/ cart/);
  assert.match(html, /Platform variance/);
  assert.match(html, /Pending/);
  assert.doesNotMatch(html, /₦0|>0</);
  assert.doesNotMatch(html, />—</);
});

test("route savings expose standalone versus one-trip economics and signed platform variance", () => {
  assert.equal(utils.calculatedPlatformVariance(economics), 50000);
  assert.equal(utils.runnerPayableDelta(economics), 50000);
  const loss = { ...economics, id: "trip:loss", optimizedRunnerPayableKobo: 250000, platformVarianceKobo: -50000 };
  assert.equal(utils.calculatedPlatformVariance(loss), -50000);
  const html = renderToStaticMarkup(createElement(LastMileSavingsPanel, { items: [economics, loss] }));
  assert.match(html, /Standalone customer quotes/);
  assert.match(html, /Standalone Runner projections/);
  assert.match(html, /Optimized one-trip Runner payable/);
  assert.match(html, /Platform gain/);
  assert.match(html, /Platform loss/);
  assert.match(html, /Ops only/);
  assert.doesNotMatch(html, /does not reconcile/);
});

test("performance API propagates HTTP errors and rejects malformed metrics without fallback data", async () => {
  await withFetch(async () => Response.json({ message: "Performance read is not authorized" }, { status: 403 }), async () => {
    await assert.rejects(api.getLogisticsPerformance(), (error) => error.status === 403 && error.message === "Performance read is not authorized");
  });
  await withFetch(async () => Response.json({
    points: [market], routes: [], metrics: [{ ...nullMetrics, pointId: market.id, inboundCarts: 0 }],
  }), () => api.getLogisticsPerformance());
  await withFetch(async () => Response.json({
    points: [market], routes: [], metrics: [{ ...nullMetrics, pointId: market.id, averageDwellMinutes: { value: 10, sampleCount: -1 } }],
  }), async () => {
    await assert.rejects(api.getLogisticsPerformance(), /Invalid logistics performance response at metrics\.0\.averageDwellMinutes\.sampleCount/);
  });
  await withFetch(async () => Response.json({
    points: [market], routes: [], metrics: [{ ...nullMetrics, pointId: market.id, costPerCartKobo: -1 }],
  }), async () => {
    await assert.rejects(api.getLogisticsPerformance(), /Invalid logistics performance response at metrics\.0\.costPerCartKobo/);
  });
});

test("all Ops roles receive a read-only Performance tab with loading, error, and empty states and no mutations", async () => {
  const [page, dashboard, points, savings] = await Promise.all([
    readFile(new URL("../src/pages/LogisticsPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/logistics/LogisticsPerformanceDashboard.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/logistics/PointPerformancePanel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/logistics/LastMileSavingsPanel.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(page, /type Tab = "network" \| "configuration" \| "performance"/);
  assert.match(page, /\{ id: "performance", label: "Performance"/);
  assert.match(page, /\{tab === "performance" && <LogisticsPerformanceDashboard/);
  assert.doesNotMatch(page, /tab === "performance"[^\n]*canManage|tab === "performance"[^\n]*canFinance/);
  assert.match(page, /performance\.refresh\(\)/);
  assert.match(dashboard, /Read-only Ops oversight/);
  assert.match(dashboard, /if \(loading\).*LoadingState label="Loading Muster performance/);
  assert.match(dashboard, /if \(error\).*ErrorState title="Muster performance unavailable"/);
  assert.match(dashboard, /EmptyState title="No Muster performance data"/);
  assert.match(dashboard, /data=\{performance\.data\}|filterPerformancePoints/);
  for (const source of [dashboard, points, savings]) {
    assert.doesNotMatch(source, /fetch\(|onSubmit|onUpdate|onDelete|method:\s*"(?:POST|PUT|PATCH|DELETE)"|saved successfully/i);
  }
  for (const role of ["viewer", "operator", "finance", "admin"]) {
    const html = renderToStaticMarkup(createElement(PointPerformancePanel, { points: [sortA], metrics: [nullMetrics] }));
    assert.match(html, /Point performance/, role);
    assert.doesNotMatch(html, /<button|Save|Update|Delete|Dispatch/, role);
  }
});
