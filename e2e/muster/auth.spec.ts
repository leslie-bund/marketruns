import { test, expect } from "@playwright/test";
import { json, operatorSession } from "../support/muster";

test("password sign-in shows credential errors without implying KYC or point access", async ({ page }) => {
  await page.route("**/participant-auth/sign-in/email", (route) => json(route, { error: "invalid-credentials", message: "Invalid email or password" }, 401));
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in to your workspace." })).toBeVisible();
  await page.getByLabel("Email address").fill("operator@example.com");
  await page.getByLabel("Password").fill("IncorrectPassword!");
  await page.getByRole("button", { name: "Sign in with password" }).click();
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toHaveText("Invalid email or password");
  await expect(page.getByText("Credential access does not verify a legal identity or authorize an edge operation.")).toBeVisible();
});

test("magic-link and social provider failures remain recoverable and preserve entered email", async ({ page }) => {
  let magicAvailable = false;
  await page.route("**/participant-auth/sign-in/magic-link", (route) => magicAvailable
    ? json(route, {})
    : json(route, { error: "email-unavailable", message: "Magic-link delivery is unavailable." }, 503));
  await page.route("**/participant-auth/sign-in/social", (route) => json(route, { error: "provider-unavailable", message: "Google sign-in is unavailable." }, 503));
  await page.goto("/sign-in");
  await expect(page.getByRole("button", { name: "Email me a magic link" })).toBeDisabled();
  await page.getByLabel("Email address").fill("operator@example.com");
  await page.getByRole("button", { name: "Email me a magic link" }).click();
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toHaveText("Magic-link delivery is unavailable.");
  magicAvailable = true;
  await page.getByRole("button", { name: "Email me a magic link" }).click();
  await expect(page.getByRole("status")).toContainText("The link expires in ten minutes.");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toHaveText("Google sign-in is unavailable.");
  await expect(page.getByLabel("Email address")).toHaveValue("operator@example.com");
});

test("public sign-up creates only credential access and lands on the invitation-only state", async ({ page }) => {
  let signedUp = false;
  await page.route("**/participant-auth/sign-up/email", async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      name: "New Operator", email: "new.operator@example.com", callbackURL: "/dashboard",
    });
    signedUp = true;
    return json(route, {});
  });
  await page.route("**/api/session**", (route) => json(route, {
    session: signedUp ? operatorSession("owner", false) : null,
  }));
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("New Operator");
  await page.getByLabel("Email address").fill("new.operator@example.com");
  await page.getByLabel("Password").fill("LocalE2EPassword!");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByText("Accept an operator business invitation to access a workspace.")).toBeVisible();
  await page.getByRole("link", { name: "Organization", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Invitation required" })).toBeVisible();
  await expect(page.getByText("Public organization creation is disabled.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create organization" })).toHaveCount(0);
});

test("invitation acceptance requires an authenticated invited account", async ({ page }) => {
  await page.route("**/api/invitations", (route) => json(route, { error: "unauthenticated", message: "Sign in with the invited email address first." }, 401));
  await page.goto("/invitations/invite:e2e");
  await expect(page.getByRole("heading", { name: "You’ve been invited to Muster." })).toBeVisible();
  await page.getByRole("button", { name: "Accept invitation", exact: true }).click();
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("Sign in with the invited email address first.");
  await expect(page.getByRole("link", { name: "Sign in with the invited email" })).toHaveAttribute("href", /callbackURL/);
});
