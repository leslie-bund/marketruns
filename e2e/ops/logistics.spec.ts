import { test, expect, type Page } from "@playwright/test";
import { emptyOpsResponse, json, mockOpsSession } from "../support/ops";

const point = (latitude: number, longitude: number) => ({ latitude, longitude });
const worksheet = {
  id: "worksheet:1", category: "second-mile", marketId: "Balogun", routeId: "route:1", legId: "leg:second",
  recipientId: "runner:1", recipientLabel: "Runner One",
  calculation: {
    sourceFields: [{ label: "Routed distance", value: 12.4, unit: "km" }, { label: "Pallets", value: 2 }],
    formula: "₦2,000 base + 12.4 km × ₦100 + 2 pallets × ₦50", calculatedAmountKobo: 334000,
  },
  sourceEvidenceRefs: ["r2://archive/route-calculation"],
};

async function openLogistics(page: Page, responses: Record<string, unknown> = {}) {
  await mockOpsSession(page);
  await page.route("**/ops/api/**", (route) => {
    if (route.request().method() !== "GET") return json(route, {});
    const path = new URL(route.request().url()).pathname;
    return json(route, responses[path] ?? emptyOpsResponse(path));
  });
  await page.goto("/logistics");
  await expect(page.getByRole("heading", { name: "Logistics", exact: true })).toBeVisible();
}

test("all logistics control surfaces render their empty, read-only, and authorization states", async ({ page }) => {
  await openLogistics(page);
  await expect(page.getByText("No mapped logistics network data")).toBeVisible();
  for (const tab of ["Configuration", "Performance", "Packaging", "Manual finance", "Property verification", "Rehearsal", "Operators & invitations"]) {
    await page.getByRole("tab", { name: tab }).click();
  }
  await page.getByRole("tab", { name: "Performance" }).click();
  await expect(page.getByText("No Muster performance data")).toBeVisible();
  await page.getByRole("tab", { name: "Packaging" }).click();
  await expect(page.getByText("No packaging discrepancies")).toBeVisible();
  await page.getByRole("tab", { name: "Manual finance" }).click();
  await expect(page.getByText("No second-mile or consolidation worksheets")).toBeVisible();
  await page.getByRole("tab", { name: "Property verification" }).click();
  await expect(page.getByText("No pending document reviews")).toBeVisible();
  await page.getByRole("tab", { name: "Operators & invitations" }).click();
  await expect(page.getByRole("button", { name: "Request Muster invitation" })).toBeVisible();
});

test("configuration writes preserve the complete Bag Category version and surface server rejection", async ({ page }) => {
  let fail = false;
  await openLogistics(page);
  await page.route("**/ops/api/logistics/bag-categories", async (route) => {
    if (route.request().method() === "GET") return json(route, []);
    const body = route.request().postDataJSON() as Record<string, unknown>;
    expect(body).toMatchObject({
      id: "bag:e2e", version: 3, name: "E2E Bag", lengthCm: 40, widthCm: 30, heightCm: 20,
      maxWeightKg: 20, referenceWeightKg: 10, svgRef: "bags/e2e.svg", active: true,
    });
    return fail ? json(route, { error: "version-conflict", message: "Bag Category version already exists" }, 409) : json(route, body, 201);
  });
  await page.getByRole("tab", { name: "Configuration" }).click();
  await page.getByLabel("Bag Category id").fill("bag:e2e");
  await page.getByLabel("Version", { exact: true }).fill("3");
  await page.getByLabel("Display name", { exact: true }).fill("E2E Bag");
  await page.getByLabel("SVG asset reference").fill("bags/e2e.svg");
  fail = true;
  await page.getByRole("button", { name: "Save Bag Category" }).click();
  await expect(page.getByText("Bag Category version already exists")).toBeVisible();
  fail = false;
  await page.getByRole("button", { name: "Save Bag Category" }).click();
  await expect(page.getByText("Bag Category bag:e2e v3 saved.")).toBeVisible();
});

test("performance preserves null samples, paused resources, transfer geometry, and one-trip economics", async ({ page }) => {
  const market = { id: "market:a", name: "Market A", kind: "market", marketIds: ["market:a"], location: point(6.45, 3.39), operationalState: "active", overdue: false, capacity: null, verificationStatus: null };
  const sortA = { id: "point:a", name: "Sort A", kind: "sortation", marketIds: ["market:a"], location: point(6.46, 3.4), operationalState: "paused", overdue: true, capacity: { used: 8, limit: 10, unit: "carts" }, verificationStatus: "pending" };
  const sortB = { ...sortA, id: "point:b", name: "Sort B", location: point(6.47, 3.41), operationalState: "active", overdue: false, verificationStatus: "verified" };
  const transfer = {
    id: "route:transfer", kind: "sortation-transfer", label: "Sortation balancing transfer", originPointId: "point:a", destinationPointId: "point:b",
    geometry: [point(6.46, 3.4), point(6.462, 3.402), point(6.465, 3.406), point(6.47, 3.41)],
    operationalState: "active", overdue: true, capacity: { used: 4, limit: 4, unit: "pallets" }, distanceMeters: 1600, durationMs: 480000, cutoffAt: null,
  };
  const metrics = {
    pointId: "point:a", inboundCarts: null, outboundCarts: null, inboundBags: null, outboundBags: null,
    averageDwellMinutes: { value: null, sampleCount: 0 }, p95DwellMinutes: { value: null, sampleCount: 1 }, onTimeDispatchPct: { value: null, sampleCount: 0 },
    discrepancyRatePct: null, damageRatePct: null, evidenceCompliancePct: null, volumeDays: null, demurrageKobo: null,
    costPerCartKobo: null, costPerBagKobo: null, platformVarianceKobo: null,
  };
  await openLogistics(page, {
    "/ops/api/logistics/performance": {
      points: [market, sortA, sortB], routes: [transfer], metrics: [metrics],
      lastMileEconomics: [{
        id: "trip:last", routeId: "route:transfer", label: "Optimized trip", deliveryGroupIds: ["group:1", "group:2"],
        standaloneCustomerTotalKobo: 300000, standaloneRunnerTotalKobo: 200000,
        optimizedCustomerTotalKobo: 300000, optimizedRunnerPayableKobo: 150000, platformVarianceKobo: 50000,
      }],
    },
  });
  await page.getByRole("tab", { name: "Performance" }).click();
  await expect(page.getByText("Not enough samples").first()).toBeVisible();
  await expect(page.getByText("Standalone customer quotes")).toBeVisible();
  await expect(page.getByText("Optimized one-trip Runner payable")).toBeVisible();
  await expect(page.getByText("Platform gain", { exact: true })).toBeVisible();
  await expect(page.getByText("Paused", { exact: true }).first()).toBeVisible();
  await expect(page.locator(".performance-dashboard")).not.toContainText("₦0");
});

test("manual finance submits the calculated basis and complete write-once evidence, with no Dispatch action", async ({ page }) => {
  await openLogistics(page, { "/ops/api/logistics/payout-worksheets": { worksheets: [worksheet] } });
  await page.route("**/ops/api/logistics/payout-worksheets/worksheet:1/submission", async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      category: "second-mile", calculatedAmountKobo: 334000,
      adjustmentReason: "Reviewed actual route and contract", approvalReference: "approval:1",
      approvalEvidenceRef: "r2://archive/approval/1", externalReference: "external:1", externalEvidenceRef: "r2://archive/external/1",
    });
    return json(route, {});
  });
  await page.getByRole("tab", { name: "Manual finance" }).click();
  await expect(page.getByText("Sortation has no payable or Dispatch action here.")).toBeVisible();
  await page.getByLabel("Adjustment reason").fill("Reviewed actual route and contract");
  await page.getByLabel("Approval reference", { exact: true }).fill("approval:1");
  await page.getByLabel("Approval evidence reference").fill("r2://archive/approval/1");
  await page.getByLabel("External payment reference", { exact: true }).fill("external:1");
  await page.getByLabel("External payment evidence reference").fill("r2://archive/external/1");
  await page.getByRole("button", { name: "Submit manual worksheet" }).click();
  await expect(page.getByText("worksheet:1 was submitted for manual review.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Dispatch|Pay now/ })).toHaveCount(0);
});

test("two-Market rehearsal gate preserves ordered ids and renders explicit blockers", async ({ page }) => {
  await openLogistics(page);
  await page.route("**/ops/api/logistics/rehearsal-provisioning?**", async (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get("marketIds")).toBe("market:a,market:b");
    expect(url.searchParams.get("sortationPointIds")).toBe("point:a,point:b");
    return json(route, {
      ready: false, marketIds: ["market:a", "market:b"], sortationPointIds: ["point:a", "point:b"], expectedSharedSortationPointId: null,
      checkedAt: 1_700_000_000_000,
      checks: [
        { code: "market-pair", status: "pass", message: "Both Markets are distinct" },
        { code: "market-paths", status: "fail", message: "Market B has no feasible path", failureCode: "no-feasible-path" },
      ],
      failureCodes: ["no-feasible-path"], consolidationPointIds: [], routeVersions: [],
      pathPlans: [{ marketId: "market:b", sortationPointId: "point:b", status: "no-path", consolidationPointId: null, pointIds: [], edgeIds: [], routeVersions: [], totalEstimatedCostKobo: null, reasons: [{ code: "route-missing", pointId: "point:b" }] }],
    });
  });
  await page.getByRole("tab", { name: "Rehearsal" }).click();
  await page.getByLabel("First Market ID").fill("market:a");
  await page.getByLabel("Second Market ID").fill("market:b");
  await page.getByLabel("Market A local Sortation Point ID").fill("point:a");
  await page.getByLabel("Market B local Sortation Point ID").fill("point:b");
  await page.getByRole("button", { name: "Run read-only gate" }).click();
  await expect(page.getByText("Not ready", { exact: true })).toBeVisible();
  await expect(page.getByText("no-feasible-path", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Market B has no feasible path")).toBeVisible();
});

test("Muster owner invitation returns the edge provisioning envelope and exposes failures", async ({ page }) => {
  let fail = true;
  await openLogistics(page);
  await page.route("**/ops/api/logistics/organizations/invite", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    expect(body).toEqual({ name: "E2E Muster", slug: "e2e-muster", ownerEmail: "owner@example.com", resend: false });
    if (fail) return json(route, { error: "identity-unavailable", message: "Identity service unavailable" }, 503);
    return json(route, { organization: { id: "org:1" }, invitation: { id: "invite:1" }, delivery: { status: "stubbed" }, requestId: "request:1" }, 201);
  });
  await page.getByRole("tab", { name: "Operators & invitations" }).click();
  await page.getByLabel("Organization name").fill("E2E Muster");
  await page.getByLabel("URL-safe slug").fill("e2e-muster");
  await page.getByLabel("Owner email").fill("owner@example.com");
  await page.getByRole("button", { name: "Request Muster invitation" }).click();
  await expect(page.getByRole("alert")).toHaveText("Identity service unavailable");
  fail = false;
  await page.getByRole("button", { name: "Request Muster invitation" }).click();
  await expect(page.getByText("The edge accepted the Muster invitation request.")).toBeVisible();
  await expect(page.locator("pre")).toContainText("invite:1");
});
