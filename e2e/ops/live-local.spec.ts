import { test, expect } from "@playwright/test";

const opsEmail = process.env.E2E_OPS_EMAIL;
const opsPassword = process.env.E2E_OPS_PASSWORD;

test("@live Ops admin signs in and reads the real local logistics network", async ({ page }) => {
  test.skip(!opsEmail || !opsPassword, "Requires a synthetic bootstrap Ops account on an isolated local rehearsal database");
  test.setTimeout(90_000);
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill(opsEmail!);
  await page.getByLabel("Password").fill(opsPassword!);
  await page.getByRole("button", { name: "Sign in with password" }).click();
  const passwordChange = page.getByRole("heading", { name: "Change password" });
  if (await passwordChange.isVisible()) {
    throw new Error("The live rehearsal account must already have completed bootstrap password rotation");
  }
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.goto("/logistics");
  await expect(page.getByRole("heading", { name: "Logistics", exact: true })).toBeVisible();
  await expect(page.getByText("Logistics network unavailable")).toHaveCount(0);
  await page.getByRole("tab", { name: "Performance" }).click();
  await expect(page.getByText("Muster performance unavailable")).toHaveCount(0);
  await page.getByRole("tab", { name: "Rehearsal" }).click();
  await expect(page.getByText("Two-Market rehearsal provisioning")).toBeVisible();
});

test("@live credential account and Ops-provisioned invitation join the same Muster organization", async ({ page }) => {
  test.skip(!opsEmail || !opsPassword, "Requires the isolated local stack and synthetic bootstrap Ops account");
  test.setTimeout(120_000);
  const suffix = `${Date.now()}-${test.info().workerIndex}`;
  const email = `muster.e2e.${suffix}@example.com`;
  const password = "LocalMusterE2E!2026";
  await page.goto("http://localhost:8796/sign-up");
  await page.getByLabel("Your name").fill("Live E2E Owner");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByText("Accept an operator business invitation to access a workspace.")).toBeVisible();
  await page.getByRole("link", { name: "Organization", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Invitation required" })).toBeVisible();

  await page.goto("http://127.0.0.1:7100/");
  await page.getByLabel("Email", { exact: true }).fill(opsEmail!);
  await page.getByLabel("Password").fill(opsPassword!);
  await page.getByRole("button", { name: "Sign in with password" }).click();
  await page.goto("http://127.0.0.1:7100/logistics");
  await page.getByRole("tab", { name: "Operators & invitations" }).click();
  await page.getByLabel("Organization name").fill(`Live E2E ${suffix}`);
  await page.getByLabel("URL-safe slug").fill(`live-e2e-${suffix}`.toLowerCase());
  await page.getByLabel("Owner email").fill(email);
  await page.getByRole("button", { name: "Request Muster invitation" }).click();
  await expect(page.getByText("The edge accepted the Muster invitation request.")).toBeVisible();
  const result = JSON.parse(await page.locator("pre").textContent() ?? "{}") as { invitation?: { id?: string } };
  expect(result.invitation?.id).toBeTruthy();

  await page.goto(`http://localhost:8796/invitations/${encodeURIComponent(result.invitation!.id!)}`);
  await page.getByRole("button", { name: "Accept invitation", exact: true }).click();
  await expect(page.getByRole("heading", { name: `Live E2E ${suffix}` })).toBeVisible();
  await expect(page.getByText("1 members")).toBeVisible();
});
