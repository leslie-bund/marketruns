import { test, expect } from "@playwright/test";
import { collectPageErrors, json, mockOpsEmptyApi, mockOpsSession, openOps } from "../support/ops";

const pages = [
  ["/", "Overview"],
  ["/runs", "Runs"],
  ["/disputes", "Disputes"],
  ["/settlements", "Settlement records"],
  ["/ledger", "Ledger"],
  ["/payments", "Payments"],
  ["/markets", "Markets"],
  ["/logistics", "Logistics"],
  ["/stores", "Stores"],
  ["/runner-pools", "Runner pools"],
  ["/participants", "Participants"],
  ["/archive", "Archived records"],
  ["/events", "Events & audit"],
  ["/telemetry", "Service health & events"],
  ["/access", "Access recovery"],
  ["/roles", "Roles & invitations"],
  ["/biometric-diagnostics", "Biometric diagnostics"],
] as const;

test("every exposed Ops route renders its empty state without an uncaught UI error", async ({ page }) => {
  const errors = collectPageErrors(page);
  await openOps(page);
  for (const [path, heading] of pages) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(page.locator("main.workspace")).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("viewer role hides administration and mutation controls on every management surface", async ({ page }) => {
  await openOps(page, "/", "viewer");
  await expect(page.getByRole("link", { name: "Roles & invitations" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Biometric diagnostics" })).toHaveCount(0);
  for (const path of ["/markets", "/stores", "/runner-pools"]) {
    await page.goto(path);
    await expect(page.getByRole("button", { name: /Onboard market|Create store|Create pool/ })).toHaveCount(0);
  }
  await page.goto("/logistics");
  await page.getByRole("tab", { name: "Configuration" }).click();
  await expect(page.getByRole("button", { name: "Save Bag Category" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save Runner Contract" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Create Point" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Create Directed Route" })).toBeDisabled();
  await page.goto("/roles");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
});

test("failed registry reads expose retry and recover without losing the shell", async ({ page }) => {
  let attempts = 0;
  await mockOpsSession(page);
  await page.route("**/ops/api/markets**", (route) => {
    attempts += 1;
    return attempts <= 2
      ? json(route, { error: "registry-unavailable", message: "Registry temporarily unavailable" }, 503)
      : json(route, { markets: [] });
  });
  await page.goto("/markets");
  await expect(page.getByText("Registry temporarily unavailable")).toBeVisible();
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByText("No markets found")).toBeVisible();
  expect(attempts).toBe(3);
});

test("mobile navigation opens, closes with Escape, and keeps the active route", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openOps(page, "/logistics");
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(page.getByRole("button", { name: "Close navigation", exact: true }).first()).toBeVisible();
  await page.getByRole("link", { name: "Payments", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Payments", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Open navigation" })).toHaveAttribute("aria-expanded", "false");
});
