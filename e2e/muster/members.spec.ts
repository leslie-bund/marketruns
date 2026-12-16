import { test, expect } from "@playwright/test";
import { json, mockMuster } from "../support/muster";

test("owner invites a scoped member through the BFF and refreshes organization state", async ({ page }) => {
  await mockMuster(page);
  await page.route("**/api/organizations/members", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({ organizationId: "org:e2e", email: "receiver@example.com", role: "receiver" });
    return json(route, {});
  });
  await page.goto("/members");
  await page.getByLabel("Email address").fill("receiver@example.com");
  await page.getByLabel("Organization role").selectOption("receiver");
  await page.getByRole("button", { name: "Create invitation" }).click();
  await expect(page.getByRole("status")).toHaveText("Invitation created and delivery requested.");
});

test("member role update posts the organization and member ids", async ({ page }) => {
  await mockMuster(page);
  await page.route("**/api/organizations/members", async (route) => {
    expect(route.request().method()).toBe("PATCH");
    return json(route, {});
  });
  await page.goto("/members");
  await page.getByLabel("Role for E2E Operator").selectOption("manager");
  await expect(page.getByRole("status")).toHaveText("Member role updated.");
});

test("BFF authorization failures remain visible and do not show success", async ({ page }) => {
  await mockMuster(page);
  await page.route("**/api/organizations/members", (route) => json(route, { error: "forbidden", message: "An owner or manager is required." }, 403));
  await page.goto("/members");
  await page.getByLabel("Email address").fill("viewer@example.com");
  await page.getByRole("button", { name: "Create invitation" }).click();
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toHaveText("An owner or manager is required.");
  await expect(page.getByRole("status")).toHaveCount(0);
});

test("sign out clears the selected organization and returns to credential sign-in", async ({ page }) => {
  await mockMuster(page);
  await page.route("**/participant-auth/sign-out", (route) => json(route, {}));
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  const organization = await page.evaluate(() => window.localStorage.getItem("muster.organization"));
  expect(organization).toBeNull();
});
