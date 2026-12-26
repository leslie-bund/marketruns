import { expect, type Page, type Route } from "@playwright/test";
import type { OperatorRole } from "../../apps/muster/src/lib/permissions";

export function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

const now = 1_700_000_000_000;
const location = { latitude: 6.45, longitude: 3.39 };

export function operatorSession(role: OperatorRole = "owner", withOrganization = true) {
  const user = { id: "user:e2e", name: "E2E Operator", email: "operator@example.com" };
  if (!withOrganization) {
    return { user, organizations: [], organization: null, membership: null, permissions: [] };
  }
  const member = { id: "member:e2e", userId: user.id, role, user, createdAt: new Date(now).toISOString() };
  return {
    user,
    organizations: [{ id: "org:e2e", name: "E2E Logistics", slug: "e2e-logistics" }],
    organization: { id: "org:e2e", name: "E2E Logistics", slug: "e2e-logistics", members: [member] },
    membership: member,
    permissions: [],
  };
}

export function emptyOperation(operation: string): unknown {
  switch (operation) {
    case "dashboard":
      return { pointId: "point:a", incomingCarts: 0, storedCarts: 0, awaitingCollection: 0, activeRuns: 0, exceptions: [] };
    case "incoming-carts":
      return { items: [] };
    case "points":
      return { points: [{ id: "point:a", name: "E2E Sortation", kind: "sortation", operationalState: "active", marketIds: ["market:e2e"] }] };
    case "inventory":
      return { pointId: "point:a", incomingCarts: 0, capacity: { occupied: 0, total: 0, unit: "carts" }, locations: [], items: [] };
    case "runs":
      return { runs: [] };
    case "runner-associations":
      return { associations: [] };
    case "discrepancies":
      return { discrepancies: [] };
    case "verification-documents":
      return { documents: [] };
    case "verification-premises":
      return { inspections: [] };
    default:
      return {};
  }
}

export async function mockMuster(
  page: Page,
  options: { role?: OperatorRole; withOrganization?: boolean; pointId?: string; permissionsError?: boolean } = {},
) {
  const role = options.role ?? "owner";
  const pointId = options.pointId === undefined ? "point:a" : options.pointId;
  await page.addInitScript(({ pointId, withOrganization }) => {
    window.localStorage.clear();
    if (withOrganization) window.localStorage.setItem("muster.organization", "org:e2e");
    if (pointId) window.localStorage.setItem("muster.point", pointId);
  }, { pointId, withOrganization: options.withOrganization ?? true });
  await page.route("**/api/session**", (route) => json(route, {
    session: operatorSession(role, options.withOrganization ?? true),
  }));
  await page.route("**/api/operator/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const operation = url.pathname.split("/").pop()!;
    if (request.method() !== "GET") return json(route, { error: "unhandled-mutation", message: `Unhandled ${operation}` }, 500);
    if (operation === "permissions") {
      if (options.permissionsError) return json(route, { error: "forbidden", message: "Point role could not be resolved" }, 403);
      return json(route, { participantId: "participant:e2e", organizationId: "org:e2e", pointId: url.searchParams.get("pointId"), role });
    }
    return json(route, emptyOperation(operation));
  });
}

export async function openMuster(page: Page, path = "/dashboard", options: Parameters<typeof mockMuster>[1] = {}) {
  await mockMuster(page, options);
  await page.goto(path);
  await expect(page.getByRole("navigation", { name: "Operator navigation" })).toBeVisible();
}

export const fixtures = {
  now,
  location,
  trip: {
    id: "trip:second", kind: "second-mile", origin: { name: "Sort A", location }, destination: { name: "Consolidation", location: { latitude: 6.47, longitude: 3.41 } },
    geometry: { type: "LineString", coordinates: [[3.39, 6.45], [3.4, 6.46], [3.41, 6.47]] },
    distanceMeters: 2400, durationMs: 600000, capacity: { used: 1, limit: 4, unit: "pallets" },
    runnerChannelPreference: "internal", status: "proposed", runnerPayableKobo: 150000,
    stops: [
      { id: "stop:1", sequence: 1, kind: "sortation", pointId: "point:a", location },
      { id: "stop:2", sequence: 2, kind: "consolidation", pointId: "point:c", location: { latitude: 6.47, longitude: 3.41 } },
    ],
  },
  discrepancy: {
    id: "discrepancy:1", subjectKind: "cart", subjectId: "cart:1", productId: "product:1", cartId: "cart:1",
    expected: { bagCount: 2 }, declared: { bagCount: 2 }, observed: { bagCount: 3, verifiedWeightKg: 12.5 }, sortationActual: { bagCount: 3, verifiedWeightKg: 12.5 },
    evidenceRefs: ["r2://archive/evidence/1"], status: "recorded", recordedBy: "participant:e2e", recordedAt: now,
    resolvedAt: null, financialExposureKobo: null, exposureBasis: "Observation only; paid Cart charges remain unchanged",
  },
};

export function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}
