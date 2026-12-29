import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const NOW = 1700000000000;
let server;
let api;
let RehearsalPanel;
let RehearsalResult;

before(async () => {
  server = await createServer({ root, logLevel: "silent", server: { middlewareMode: true, hmr: false } });
  api = await server.ssrLoadModule("/src/lib/logistics-api.ts");
  const panel = await server.ssrLoadModule("/src/components/logistics/RehearsalProvisioningPanel.tsx");
  RehearsalPanel = panel.default;
  RehearsalResult = panel.RehearsalProvisioningResult;
});

after(async () => {
  await server.close();
});

const checkCodes = ["market-pair", "markets-active", "shared-sortation", "sortation-operational", "sortation-mappings", "consolidation", "second-mile-route"];
const ready = {
  ready: true,
  marketIds: ["market:a", "market:b"],
  expectedSharedSortationPointId: "point:shared-sortation",
  checkedAt: NOW,
  checks: checkCodes.map((code) => ({ code, status: "pass", message: `${code} passed` })),
  failureCodes: [],
  consolidationPointIds: ["point:shared-consolidation"],
  routeVersions: [{ routeId: "route:second-mile", version: 3, consolidationPointId: "point:shared-consolidation" }],
};
const input = { marketIds: ["market:a", "market:b"], sharedSortationPointId: "point:shared-sortation" };
const separateInput = { marketIds: ["market:a", "market:b"], sortationPointIds: ["point:sort/a", "point:sort b"] };
const graphReady = {
  ...ready,
  sortationPointIds: ["point:sort/a", "point:sort b"],
  expectedSharedSortationPointId: null,
  checks: [...ready.checks, { code: "market-paths", status: "pass", message: "Every Market has a feasible Cart Path" }],
  pathPlans: [
    {
      marketId: "market:a", sortationPointId: "point:sort/a", status: "planned", consolidationPointId: "point:shared-consolidation",
      pointIds: ["market:a", "point:sort/a", "point:shared-consolidation"],
      edgeIds: ["first-mile:market:a:point:sort/a", "route:a:final"], routeVersions: [{ routeId: "route:a:final", version: 3 }],
      totalEstimatedCostKobo: 100000, reasons: [],
    },
    {
      marketId: "market:b", sortationPointId: "point:sort b", status: "planned", consolidationPointId: "point:shared-consolidation",
      pointIds: ["market:b", "point:sort b", "point:sort/a", "point:shared-consolidation"],
      edgeIds: ["first-mile:market:b:point:sort b", "route:b:a", "route:a:final"],
      routeVersions: [{ routeId: "route:b:a", version: 2 }, { routeId: "route:a:final", version: 3 }],
      totalEstimatedCostKobo: 250000, reasons: [],
    },
  ],
  routeVersions: [
    { routeId: "route:a:final", version: 3, consolidationPointId: "point:shared-consolidation" },
    { routeId: "route:b:a", version: 2, consolidationPointId: "point:shared-consolidation" },
  ],
};

async function withFetch(mock, run) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await run(); } finally { globalThis.fetch = original; }
}

test("ready gate uses exact query encoding and renders all checks, Consolidation Points, and Route versions", async () => {
  const calls = [];
  const result = await withFetch(async (path, init) => {
    calls.push({ path, init });
    return Response.json(ready);
  }, () => api.getRehearsalProvisioningChecklist(input));
  assert.equal(calls[0].path, "/ops/api/logistics/rehearsal-provisioning?marketIds=market%3Aa%2Cmarket%3Ab&sharedSortationPointId=point%3Ashared-sortation");
  assert.equal(calls[0].init.method, undefined);
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.equal(result.ready, true);
  const html = renderToStaticMarkup(createElement(RehearsalResult, { result }));
  assert.match(html, /Ready/);
  assert.match(html, /7 of 7 passing/);
  for (const code of checkCodes) {
    const label = code.split("-").map((part) => `${part[0].toUpperCase()}${part.slice(1)}`).join(" ");
    assert.match(html, new RegExp(label));
  }
  assert.match(html, /No failure codes/);
  assert.match(html, /point:shared-consolidation/);
  assert.match(html, /route:second-mile/);
  assert.match(html, /v3/);
  assert.deepEqual(result.sortationPointIds, ["point:shared-sortation", "point:shared-sortation"]);
});

test("separate local Sortation ids use exact ordered query encoding and render direct plus transfer Cart Paths", async () => {
  let path;
  const result = await withFetch(async (requestPath) => {
    path = requestPath;
    return Response.json(graphReady);
  }, () => api.getRehearsalProvisioningChecklist(separateInput));

  assert.equal(path, "/ops/api/logistics/rehearsal-provisioning?marketIds=market%3Aa%2Cmarket%3Ab&sortationPointIds=point%3Asort%2Fa%2Cpoint%3Asort+b");
  assert.doesNotMatch(path, /sharedSortationPointId/);
  assert.deepEqual(result.sortationPointIds, separateInput.sortationPointIds);
  assert.equal(result.expectedSharedSortationPointId, null);
  assert.equal(result.pathPlans[0].status, "planned");
  assert.equal(result.pathPlans[1].routeVersions.length, 2);
  const html = renderToStaticMarkup(createElement(RehearsalResult, { result }));
  assert.match(html, /8 of 8 passing/);
  assert.match(html, /Market Paths/);
  assert.match(html, /market:a rehearsal Cart/);
  assert.match(html, /market:b rehearsal Cart/);
  assert.match(html, /Direct path/);
  assert.match(html, /Transfer path/);
  assert.match(html, /market:b → point:sort b → point:sort\/a → point:shared-consolidation/);
  assert.match(html, /route:b:a/);
  assert.match(html, /No failure codes/);
  assert.doesNotMatch(html, /Legacy shared Sortation Point/);
});

test("no-feasible-path and planning reasons remain visible on a failed transfer path", async () => {
  const noPath = {
    ...graphReady,
    ready: false,
    checks: graphReady.checks.map((check) => check.code === "market-paths" ? { ...check, status: "fail", message: "Market B has no feasible transfer", failureCode: "no-feasible-path" } : check),
    failureCodes: ["no-feasible-path"],
    pathPlans: [graphReady.pathPlans[0], {
      ...graphReady.pathPlans[1], status: "no-path", consolidationPointId: null, pointIds: [], edgeIds: [], routeVersions: [],
      totalEstimatedCostKobo: null, reasons: [{ code: "point-not-operational", pointId: "point:sort/a" }, { code: "hop-limit-exceeded", edgeId: "route:b:a" }],
    }],
  };
  const result = await withFetch(async () => Response.json(noPath), () => api.getRehearsalProvisioningChecklist(separateInput));
  assert.deepEqual(result.failureCodes, ["no-feasible-path"]);
  const html = renderToStaticMarkup(createElement(RehearsalResult, { result }));
  assert.match(html, /no-feasible-path/);
  assert.match(html, /No feasible path/);
  assert.match(html, /point-not-operational/);
  assert.match(html, /hop-limit-exceeded/);
  assert.match(html, /No Point path was returned/);
});

const failures = [
  ["missing-sortation", "shared-sortation", "Shared Sortation Point is missing"],
  ["sortation-not-operational", "sortation-operational", "Shared Sortation Point is not operational"],
  ["sortation-market-mapping-missing", "sortation-mappings", "Explicit Market mappings are missing"],
  ["missing-consolidation", "consolidation", "No shared Consolidation Point is eligible"],
  ["missing-route", "second-mile-route", "No active Second-Mile Route version exists"],
];

for (const [failureCode, failedCheck, message] of failures) {
  test(`not-ready result exposes ${failureCode} and its failed check`, async () => {
    const result = {
      ...ready,
      ready: false,
      checks: ready.checks.map((check) => check.code === failedCheck ? { ...check, status: "fail", message, failureCode } : check),
      failureCodes: [failureCode],
      consolidationPointIds: failureCode === "missing-consolidation" || failureCode === "missing-route" ? [] : ready.consolidationPointIds,
      routeVersions: failureCode === "missing-route" ? [] : ready.routeVersions,
    };
    const parsed = await withFetch(async () => Response.json(result), () => api.getRehearsalProvisioningChecklist(input));
    assert.equal(parsed.ready, false);
    assert.deepEqual(parsed.failureCodes, [failureCode]);
    const html = renderToStaticMarkup(createElement(RehearsalResult, { result: parsed }));
    assert.match(html, /Not ready/);
    assert.match(html, new RegExp(failureCode));
    assert.match(html, new RegExp(message));
    assert.match(html, /Fail/);
    if (failureCode === "missing-consolidation") assert.match(html, /No eligible Consolidation Points/);
    if (failureCode === "missing-route") assert.match(html, /No generated Second-Mile route versions/);
  });
}

test("invalid, duplicate, empty, or comma-containing Market pairs never call the edge", async () => {
  let calls = 0;
  await withFetch(async () => { calls += 1; return Response.json(ready); }, async () => {
    await assert.rejects(api.getRehearsalProvisioningChecklist({ ...input, marketIds: ["market:a", "market:a"] }), /Invalid rehearsal provisioning request/);
    await assert.rejects(api.getRehearsalProvisioningChecklist({ ...input, marketIds: ["market:a", " "] }), /Invalid rehearsal provisioning request/);
    await assert.rejects(api.getRehearsalProvisioningChecklist({ ...input, marketIds: ["market:a", "market,b"] }), /Invalid rehearsal provisioning request/);
    await assert.rejects(api.getRehearsalProvisioningChecklist({ ...input, sharedSortationPointId: "" }), /Invalid rehearsal provisioning request/);
    await assert.rejects(api.getRehearsalProvisioningChecklist({ marketIds: ["market:a", "market:b"] }), /Invalid rehearsal provisioning request/);
    await assert.rejects(api.getRehearsalProvisioningChecklist({ ...separateInput, sortationPointIds: ["point:a", " "] }), /Invalid rehearsal provisioning request/);
    await assert.rejects(api.getRehearsalProvisioningChecklist({ ...separateInput, sortationPointIds: ["point:a", "point,b"] }), /Invalid rehearsal provisioning request/);
    await assert.rejects(api.getRehearsalProvisioningChecklist({ ...separateInput, sharedSortationPointId: "point:different" }), /Invalid rehearsal provisioning request/);
  });
  assert.equal(calls, 0);
});

test("legacy shared query encoding preserves ordered IDs and adapts the shared response", async () => {
  let path;
  const result = await withFetch(async (requestPath) => {
    path = requestPath;
    return Response.json({ ...ready, marketIds: ["market one/a", "market:two"], expectedSharedSortationPointId: "point:shared/one" });
  }, () => api.getRehearsalProvisioningChecklist({ marketIds: ["market one/a", "market:two"], sharedSortationPointId: "point:shared/one" }));
  assert.equal(path, "/ops/api/logistics/rehearsal-provisioning?marketIds=market+one%2Fa%2Cmarket%3Atwo&sharedSortationPointId=point%3Ashared%2Fone");
  assert.doesNotMatch(path, /sortationPointIds/);
  assert.deepEqual(result.sortationPointIds, ["point:shared/one", "point:shared/one"]);
  assert.equal(result.expectedSharedSortationPointId, "point:shared/one");
  const html = renderToStaticMarkup(createElement(RehearsalResult, { result }));
  assert.match(html, /Legacy shared Sortation Point/);
  assert.match(html, /The edge returned no Cart Path plans/);
});

test("edge errors propagate and the initial panel is empty without auto-provisioning", async () => {
  await withFetch(async () => Response.json({ message: "Provisioning database unavailable" }, { status: 503 }), async () => {
    await assert.rejects(api.getRehearsalProvisioningChecklist(input), (error) => error.status === 503 && error.message === "Provisioning database unavailable");
  });
  const html = renderToStaticMarkup(createElement(RehearsalPanel));
  assert.match(html, /First Market ID/);
  assert.match(html, /Second Market ID/);
  assert.match(html, /Market A local Sortation Point ID/);
  assert.match(html, /Market B local Sortation Point ID/);
  assert.match(html, /Separate local Sortation Points/);
  assert.match(html, /One shared Sortation Point where explicitly allowed/);
  assert.match(html, /Enter two Markets and a Sortation Point selection to run the checklist/);
  assert.match(html, /no default geographic fallback/);
  assert.match(html, /no startup auto-provisioning/);
  assert.match(html, /never creates Points/);
  assert.doesNotMatch(html, /value="market|Create Point|Provision Point/);
});

test("Rehearsal tab has explicit loading/error/empty states and no mutation endpoint", async () => {
  const [page, panel] = await Promise.all([
    readFile(new URL("../src/pages/LogisticsPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/logistics/RehearsalProvisioningPanel.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(page, /\{ id: "rehearsal", label: "Rehearsal" \}/);
  assert.match(page, /tab === "rehearsal" && <RehearsalProvisioningPanel \/>/);
  assert.match(panel, /LoadingState label="Checking two-Market rehearsal provisioning/);
  assert.match(panel, /ErrorState title="Rehearsal provisioning gate unavailable"/);
  assert.match(panel, /EmptyState title="The edge returned no provisioning checks"/);
  assert.match(panel, /result\.checks\.map/);
  assert.match(panel, /result\.failureCodes\.map/);
  assert.match(panel, /result\.pathPlans\.map/);
  assert.match(panel, /EmptyState title="The edge returned no Cart Path plans"/);
  assert.match(panel, /sortationPointIds/);
  assert.match(panel, /sharedSortationPointId/);
  assert.doesNotMatch(panel, /method: "POST"|createPoint|provisionPoint|fetch\(/);
});
