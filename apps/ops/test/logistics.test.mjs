import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
let server;
let logistics;

before(async () => {
  server = await createServer({ root, logLevel: "silent", server: { middlewareMode: true, hmr: false } });
  const utils = await server.ssrLoadModule("/src/components/logistics/utils.ts");
  const [routePlan, discrepancies, payout, runnerPolicy] = await Promise.all([
    server.ssrLoadModule("/src/components/logistics/RoutePlanPanel.tsx"),
    server.ssrLoadModule("/src/components/logistics/PackagingDiscrepancyPanel.tsx"),
    server.ssrLoadModule("/src/components/logistics/ManualPayoutWorksheet.tsx"),
    server.ssrLoadModule("/src/components/logistics/RunnerDispatchPolicyControl.tsx"),
  ]);
  logistics = {
    ...utils,
    RoutePlanPanel: routePlan.default,
    PackagingDiscrepancyPanel: discrepancies.default,
    ManualPayoutWorksheet: payout.default,
    RunnerDispatchPolicyControl: runnerPolicy.default,
  };
});

after(async () => {
  await server.close();
});

const point = (latitude, longitude) => ({ latitude, longitude });
const endpoint = (name, latitude, longitude) => ({ name, location: point(latitude, longitude) });
const plan = {
  id: "route:1",
  marketId: "Balogun",
  name: "Balogun morning wave",
  active: true,
  legs: [
    {
      id: "leg:first", kind: "first-mile", origin: endpoint("Balogun", 6.45, 3.39), destination: endpoint("Sort A", 6.46, 3.4),
      geometry: [point(6.45, 3.39), point(6.455, 3.395), point(6.46, 3.4)], distanceMeters: 1200, durationMs: 300000,
      cutoffAt: 1030000, capacity: { used: 9, limit: 8, unit: "pallets" }, runnerChannelPreference: "internal",
    },
    {
      id: "leg:second", kind: "second-mile", origin: endpoint("Sort A", 6.46, 3.4), destination: endpoint("Consolidation B", 6.47, 3.41),
      distanceMeters: 1400, durationMs: 360000, cutoffAt: 1180000, capacity: { used: 8, limit: 8, unit: "pallets" }, runnerChannelPreference: "gig",
    },
    {
      id: "leg:last", kind: "last-mile", origin: endpoint("Consolidation B", 6.47, 3.41), destination: endpoint("Delivery Group C", 6.48, 3.42),
      distanceMeters: 800, durationMs: 240000, runnerChannelPreference: null,
    },
  ],
  carts: [{ id: "cart:1", palletId: "pallet:1", deliveryGroupId: "group:1" }],
  pallets: [{ id: "pallet:1", cartIds: ["cart:1"] }],
  deliveryGroups: [{ id: "group:1", name: "Group C", destination: "Marina", cartIds: ["cart:1"] }],
};

const worksheet = {
  id: "worksheet:1", category: "second-mile", marketId: "Balogun", routeId: "route:1", legId: "leg:second",
  recipientId: "participant:runner", recipientLabel: "Runner A",
  calculation: {
    sourceFields: [{ label: "Routed distance", value: 12.4, unit: "km" }, { label: "Pallets", value: 8 }],
    formula: "₦2,000 base + 12.4 km × ₦100 + 8 pallets × ₦50",
    calculatedAmountKobo: 364000,
  },
  sourceEvidenceRefs: ["evidence:route-calculation"],
};

const draft = {
  adjustmentReason: "Reviewed consolidation handling adjustment",
  approvalReference: "approval:1",
  approvalEvidenceRef: "evidence:approval",
  externalReference: "transfer:1",
  externalEvidenceRef: "evidence:transfer",
};

test("logistics barrel exports all five isolated control surfaces", async () => {
  const source = await readFile(new URL("../src/components/logistics/index.ts", import.meta.url), "utf8");
  for (const name of ["LogisticsNetworkMap", "RoutePlanPanel", "PackagingDiscrepancyPanel", "ManualPayoutWorksheet", "RunnerDispatchPolicyControl"]) {
    assert.match(source, new RegExp(`default as ${name}`), name);
  }
});

test("network map has honest loading and no-data fallbacks", async () => {
  const source = await readFile(new URL("../src/components/logistics/LogisticsNetworkMap.tsx", import.meta.url), "utf8");
  assert.match(source, /if \(loading\).*LoadingState label="Loading logistics network/);
  assert.match(source, /if \(error\).*ErrorState title="Logistics network unavailable"/);
  assert.match(source, /if \(points\.length === 0\).*EmptyState title="No mapped logistics network data"/);
  assert.doesNotMatch(source, /6\.4541|3\.3947|defaultMarket|demoMarket/);
});

test("network map distinguishes all nodes and complete first, second, and last legs", async () => {
  const [source, css] = await Promise.all([
    readFile(new URL("../src/components/logistics/LogisticsNetworkMap.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/logistics/logistics.css", import.meta.url), "utf8"),
  ]);
  assert.match(source, /kind: "market" \| "sortation" \| "consolidation"/);
  assert.match(source, /"first-mile": \{ color: .*weight:/);
  assert.match(source, /"second-mile": \{ color: .*dashArray:/);
  assert.match(source, /"last-mile": \{ color: .*dashArray:/);
  assert.match(source, /routeLegGeometry\(leg\)/);
  assert.match(source, /route\.active \? 0\.9 : 0\.35/);
  assert.match(css, /\.logistics-map-marker\.inactive/);
  assert.match(css, /\.logistics-legend-line\.second/);
  assert.match(css, /\.logistics-legend-line\.last/);
});

test("route summaries retain every geometry point and do not invent missing totals", () => {
  const summary = logistics.summarizeRouteGeometry(plan);
  assert.equal(summary.totalDistanceMeters, 3400);
  assert.equal(summary.totalDurationMs, 900000);
  assert.equal(summary.geometryPointCount, 7);
  assert.equal(summary.complete, true);
  const withoutMetrics = { ...plan, legs: [{ ...plan.legs[0], distanceMeters: null }] };
  assert.equal(logistics.summarizeRouteGeometry(withoutMetrics).totalDistanceMeters, null);
  const invalid = { ...plan, legs: [{ ...plan.legs[0], geometry: [point(6.45, 3.39), point(100, 3.4)] }] };
  assert.equal(logistics.summarizeRouteGeometry(invalid).complete, false);
  assert.equal(logistics.routeLegGeometry(invalid.legs[0]).length, 0);
});

test("route plan surfaces capacity and cutoff warnings plus carts, pallets, groups, and full geometry", () => {
  const warnings = logistics.routePlanWarnings(plan, 1000000);
  assert.ok(warnings.some((warning) => warning.kind === "capacity" && /over capacity by 1 pallets/.test(warning.message)));
  assert.ok(warnings.some((warning) => warning.kind === "cutoff" && /within 15 minutes/.test(warning.message)));
  const html = renderToStaticMarkup(createElement(logistics.RoutePlanPanel, { plan, now: 1000000 }));
  assert.match(html, /3,400|3\.4 km/);
  assert.match(html, /cart:1/);
  assert.match(html, /pallet:1/);
  assert.match(html, /Group C/);
  assert.match(html, /Full geometry · 3 points/);
  assert.match(html, /6\.455000, 3\.395000/);
  assert.doesNotMatch(html, /Runner assignment preference/);
});

test("packaging discrepancies compare product, cart, and pallet actuals with evidence and exposure only", () => {
  const subjects = ["product", "cart", "pallet"].map((subjectKind) => ({
    id: `discrepancy:${subjectKind}`, subjectKind, subjectId: `${subjectKind}:1`,
    declared: { weightGrams: 1000, units: 2 }, sortationActual: { weightGrams: 1250, units: 2 },
    evidenceRefs: [`evidence:${subjectKind}`], financialExposureKobo: 25000, exposureBasis: "Observed handling exposure",
  }));
  const html = renderToStaticMarkup(createElement(logistics.PackagingDiscrepancyPanel, { discrepancies: subjects }));
  assert.match(html, /Product/);
  assert.match(html, /Cart/);
  assert.match(html, /Pallet/);
  assert.match(html, /Sortation actual/);
  assert.match(html, /\+250 g/);
  assert.match(html, /evidence:product/);
  assert.match(html, /Financial exposure/);
  assert.match(html, /No repricing/);
  assert.doesNotMatch(html, /Reprice|Change charge|Adjust Settlement/);
  assert.equal(logistics.comparePackagingMeasurements({ weightGrams: 1000 }, { weightGrams: 1250 })[0].delta, 250);
});

test("Second-Mile review requires approval evidence and omits external payment fields", () => {
  const submission = logistics.createManualPayoutSubmission(worksheet, Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, `  ${value}  `])));
  assert.equal(submission.calculatedAmountKobo, 364000);
  assert.equal(submission.category, "second-mile");
  assert.equal(submission.approvalEvidenceRef, "evidence:approval");
  assert.equal(submission.externalReference, undefined);
  assert.equal(submission.externalEvidenceRef, undefined);
  assert.throws(() => logistics.createManualPayoutSubmission(worksheet, { ...draft, approvalEvidenceRef: " " }), /required/);
  assert.throws(() => logistics.createManualPayoutSubmission({ ...worksheet, category: "consolidation" }, { ...draft, externalReference: " " }), /external reference and evidence/);
  assert.throws(() => logistics.createManualPayoutSubmission({ ...worksheet, category: "sortation" }, draft), /second-mile and consolidation/);
});

test("Second-Mile worksheet preserves the accepted payable and same-day Settlement boundary", () => {
  const html = renderToStaticMarkup(createElement(logistics.ManualPayoutWorksheet, { worksheet, onSubmit() {} }));
  assert.match(html, /Calculated source fields/);
  assert.match(html, /₦2,000 base/);
  assert.match(html, /Accepted whole-trip payable/);
  assert.match(html, /Adjustment reason/);
  assert.match(html, /Approval reference/);
  assert.match(html, /Approval evidence reference/);
  assert.match(html, /automatic same-day provider Dispatch/);
  assert.match(html, /Sortation has no payable or Dispatch action/);
  assert.doesNotMatch(html, /External payment reference|External payment evidence reference/);
  assert.doesNotMatch(html, /Pay now|Send payout|Create Dispatch|Execute Dispatch|Sortation amount/);
  const consolidation = renderToStaticMarkup(createElement(logistics.ManualPayoutWorksheet, { worksheet: { ...worksheet, category: "consolidation" }, onSubmit() {} }));
  assert.match(consolidation, /External payment reference/);
  assert.match(consolidation, /without creating provider Dispatch/);
});

test("Runner policy exposes each Market and leg with controlled channel and windows", () => {
  const markets = ["Balogun", "Computer Village"].map((marketId) => ({
    marketId, marketName: marketId,
    policies: ["first-mile", "second-mile", "last-mile"].map((legKind) => ({
      marketId, legKind, preferredChannel: legKind === "last-mile" ? "gig" : "internal", advantageWindowMs: 120000, openWindowMs: 480000,
    })),
  }));
  const html = renderToStaticMarkup(createElement(logistics.RunnerDispatchPolicyControl, { markets, onChange() {} }));
  assert.match(html, /Balogun/);
  assert.match(html, /Computer Village/);
  assert.equal((html.match(/Preferred channel/g) ?? []).length, 6);
  assert.equal((html.match(/Advantage window \(minutes\)/g) ?? []).length, 6);
  assert.equal((html.match(/Open window \(minutes\)/g) ?? []).length, 6);
  assert.match(html, /assignment-offer settings, not payment Dispatch controls/);
  assert.doesNotMatch(html, /fake|success|saved/i);
});

test("logistics components have no API resource coupling or fabricated success path", async () => {
  const files = [
    "LogisticsNetworkMap.tsx", "RoutePlanPanel.tsx", "PackagingDiscrepancyPanel.tsx",
    "ManualPayoutWorksheet.tsx", "RunnerDispatchPolicyControl.tsx",
  ];
  for (const file of files) {
    const source = await readFile(new URL(`../src/components/logistics/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /ops-api|useResource|fetch\(|saved successfully|payment successful/i, file);
  }
});
