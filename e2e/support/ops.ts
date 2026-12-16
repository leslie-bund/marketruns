import { expect, type Page, type Route } from "@playwright/test";

export type OpsRole = "viewer" | "operator" | "finance" | "admin";

export function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

export async function mockOpsSession(page: Page, role: OpsRole = "admin") {
  await page.route("**/ops/auth/get-session", (route) => json(route, {
    user: {
      id: "ops:e2e",
      email: "e2e@example.com",
      name: "E2E Operator",
      role,
      mustChangePassword: false,
    },
    session: { id: "session:e2e" },
  }));
}

export function emptyOpsResponse(pathname: string): unknown {
  if (pathname === "/ops/api/markets") return { markets: [] };
  if (pathname === "/ops/api/device-resets") return { requests: [] };
  if (pathname === "/ops/api/admin/biometric-diagnostics") return { sessions: [] };
  if (pathname === "/ops/api/logistics/network") {
    return { markets: [], facilities: [], points: [], dispatchPolicies: [], policies: [] };
  }
  if (pathname === "/ops/api/logistics/routes") return { routes: [] };
  if (pathname === "/ops/api/logistics/discrepancies") return { discrepancies: [] };
  if (pathname === "/ops/api/logistics/payout-worksheets") return { worksheets: [] };
  if (pathname === "/ops/api/logistics/performance") {
    return { points: [], routes: [], metrics: [], lastMileEconomics: [] };
  }
  if (pathname === "/ops/api/logistics/bag-categories" || pathname === "/ops/api/logistics/runner-contracts") return [];
  if (pathname === "/ops/api/logistics/seller-penalties") return { penalties: [] };
  if (pathname.includes("verification")) return { documents: [], inspections: [], points: [] };
  if (pathname === "/ops/api/telemetry") return { generatedAt: 1_700_000_000_000, items: [] };
  return { items: [], total: 0 };
}

export async function mockOpsEmptyApi(page: Page) {
  await page.route("**/ops/api/**", (route) => {
    if (route.request().method() !== "GET") return json(route, {});
    return json(route, emptyOpsResponse(new URL(route.request().url()).pathname));
  });
  await page.route("**/ops/auth/admin/list-users**", (route) => json(route, { users: [], total: 0 }));
}

export async function openOps(page: Page, path = "/", role: OpsRole = "admin") {
  await mockOpsSession(page, role);
  await mockOpsEmptyApi(page);
  await page.goto(path);
  await expect(page.getByRole("navigation", { name: "Operations navigation" })).toBeVisible();
}

export function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}
