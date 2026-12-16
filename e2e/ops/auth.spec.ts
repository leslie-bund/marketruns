import { test, expect } from "@playwright/test";
import { json, mockOpsEmptyApi } from "../support/ops";

test("password sign-in rejects invalid credentials and preserves the login journey", async ({ page }) => {
  await page.route("**/ops/auth/get-session", (route) => json(route, null));
  await page.route("**/ops/auth/sign-in/email", (route) => json(route, { error: "invalid-credentials", message: "Invalid email or password" }, 401));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Operations sign in" })).toBeVisible();
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("alert")).toHaveText("Enter your admin email address first.");
  await page.getByLabel("Email", { exact: true }).fill("ops@example.com");
  await page.getByLabel("Password", { exact: true }).fill("incorrect-password");
  await page.getByRole("button", { name: "Sign in with password" }).click();
  await expect(page.getByRole("alert")).toHaveText("Invalid email or password");
  await expect(page.getByRole("heading", { name: "Operations sign in" })).toBeVisible();
});

test("magic-link request gives a non-enumerating status and handles delivery failure", async ({ page }) => {
  let available = false;
  await page.route("**/ops/auth/get-session", (route) => json(route, null));
  await page.route("**/ops/auth/sign-in/magic-link", (route) => available
    ? json(route, {})
    : json(route, { error: "delivery-unavailable", message: "Email delivery is unavailable" }, 503));
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("ops@example.com");
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("alert")).toHaveText("Email delivery is unavailable");
  available = true;
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("status")).toContainText("If an admin account matches that address");
  await expect(page.getByRole("status")).toContainText("expires in 10 minutes");
});

test("successful password sign-in establishes a session and sign-out returns to login", async ({ page }) => {
  let authenticated = false;
  const user = { id: "ops:1", email: "ops@example.com", name: "Ops Admin", role: "admin", mustChangePassword: false };
  await page.route("**/ops/auth/get-session", (route) => json(route, authenticated ? { user } : null));
  await page.route("**/ops/auth/sign-in/email", async (route) => {
    const body = route.request().postDataJSON() as { email: string; password: string };
    if (body.email !== "ops@example.com" || body.password !== "LocalE2EPassword!") return json(route, { message: "Invalid credentials" }, 401);
    authenticated = true;
    return json(route, { user });
  });
  await page.route("**/ops/auth/sign-out", async (route) => {
    authenticated = false;
    return json(route, {});
  });
  await mockOpsEmptyApi(page);
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("ops@example.com");
  await page.getByLabel("Password", { exact: true }).fill("LocalE2EPassword!");
  await page.getByRole("button", { name: "Sign in with password" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Operations sign in" })).toBeVisible();
});

test("bootstrap password rotation revokes other sessions before exposing Ops", async ({ page }) => {
  let changed = false;
  const user = { id: "ops:1", email: "ops@example.com", name: "Ops Admin", role: "admin" };
  await page.route("**/ops/auth/get-session", (route) => json(route, { user: { ...user, mustChangePassword: !changed } }));
  await page.route("**/ops/auth/change-password", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    expect(body).toMatchObject({ currentPassword: "BootstrapPassword!", newPassword: "ReplacementPassword!", revokeOtherSessions: true });
    changed = true;
    return json(route, {});
  });
  await mockOpsEmptyApi(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Change password" })).toBeVisible();
  await page.getByLabel("Current password").fill("BootstrapPassword!");
  await page.getByLabel("New password").fill("ReplacementPassword!");
  await page.getByRole("button", { name: "Change password and continue" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
});
