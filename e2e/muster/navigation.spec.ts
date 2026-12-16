import { test, expect } from "@playwright/test";
import { collectPageErrors, openMuster } from "../support/muster";

const pages = [
  ["/dashboard", "Good operations start with clarity."],
  ["/incoming-carts", "Incoming carts"],
  ["/custody", "Evidence at every exchange."],
  ["/dispatch", "Runner associations & dispatch"],
  ["/runs", "Trips, clearly assigned."],
  ["/inventory", "Every cart has a place."],
  ["/members", "E2E Logistics"],
  ["/discrepancies", "Observed, never repriced."],
  ["/verification", "Control, evidenced and independently reviewed."],
] as const;

test("every Muster operator route renders its empty state without an uncaught UI error", async ({ page }) => {
  const errors = collectPageErrors(page);
  await openMuster(page);
  for (const [path, heading] of pages) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Operator navigation" })).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("missing point scope keeps operational data and mutations inaccessible", async ({ page }) => {
  await openMuster(page, "/custody", { pointId: "" });
  await expect(page.getByText("Select an operating context")).toBeVisible();
  await expect(page.getByText("Enter the edge-issued Muster Point ID above to load operational data.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Issue custody challenge" })).toHaveCount(0);
  await page.getByLabel("Muster Point ID").fill("point:a");
  await expect(page.getByRole("button", { name: "Issue custody challenge" })).toBeVisible();
});

test("permission resolution failure is visible and fails closed for every write", async ({ page }) => {
  await openMuster(page, "/custody", { permissionsError: true });
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("Point permissions unavailable");
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("Write controls remain disabled.");
  await expect(page.getByRole("button", { name: "Issue custody challenge" })).toBeDisabled();
  await page.goto("/inventory");
  await expect(page.getByRole("button", { name: "Record storage movement" })).toBeDisabled();
  await page.goto("/verification");
  await expect(page.getByText("Read-only Point Role")).toBeVisible();
});

test("viewer role gets read-only operational visibility across all mutation surfaces", async ({ page }) => {
  await openMuster(page, "/custody", { role: "viewer" });
  await expect(page.getByRole("button", { name: "Issue custody challenge" })).toBeDisabled();
  await page.goto("/dispatch");
  await expect(page.getByRole("button", { name: "Create dispatch offer" })).toBeDisabled();
  await page.goto("/inventory");
  await expect(page.getByRole("button", { name: "Record storage movement" })).toBeDisabled();
  await page.goto("/discrepancies");
  await expect(page.getByRole("button", { name: "Record discrepancy" })).toBeDisabled();
  await page.goto("/members");
  await expect(page.getByRole("button", { name: "Create invitation" })).toBeDisabled();
  await page.goto("/verification");
  await expect(page.getByText("Submission unavailable")).toBeVisible();
});

test("narrow viewport keeps navigation and operational content usable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openMuster(page, "/dashboard");
  await expect(page.getByRole("navigation", { name: "Operator navigation" })).toBeVisible();
  await page.getByRole("link", { name: "Incoming carts", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Incoming carts", exact: true })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
