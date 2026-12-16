import { test, expect } from "@playwright/test";
import { json, mockOpsEmptyApi, mockOpsSession } from "../support/ops";

const emptyList = { items: [], total: 0 };

test("all payment queues render and a failed dispatch replays with its persisted id", async ({ page }) => {
  const dispatch = {
    id: "dispatch:1", settlementRecordId: "settlement:1", runId: "run:1", market: "Balogun", partyId: "runner:1",
    account: "runner_payout", status: "failed", amountKobo: 125000, attempts: 2, providerRef: null,
    idempotencyKey: "dispatch-key-1", createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000,
    memo: "Automatic First-Mile execution", failureReason: "Provider timeout",
  };
  await mockOpsSession(page);
  await mockOpsEmptyApi(page);
  await page.route("**/ops/api/admin/payments?**", (route) => json(route, { items: [dispatch], total: 1 }));
  await page.route("**/ops/api/admin/payments/dispatch:1/replay", async (route) => {
    expect(route.request().method()).toBe("POST");
    return json(route, {});
  });
  await page.goto("/payments");
  for (const tab of ["Buyer holds", "Refunds", "Delivery payables", "Recovery queue", "Dispatches"]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
  }
  await expect(page.getByText("Provider timeout")).toBeVisible();
  await page.getByRole("button", { name: "Replay through dispatcher" }).click();
  await expect(page.getByRole("dialog")).toContainText("persisted idempotency key");
  await page.getByRole("button", { name: "Replay dispatch", exact: true }).click();
  await expect(page.getByText("Replay completed for dispatch:1.")).toBeVisible();
});

test("device recovery approval requires confirmation and revokes live sessions by default", async ({ page }) => {
  const request = {
    id: "reset:1", participantId: "participant:1", reason: "Lost test device", status: "pending",
    createdAt: 1_700_000_000_000, resolvedAt: null, resolvedBy: null,
  };
  await mockOpsSession(page);
  await mockOpsEmptyApi(page);
  await page.route("**/ops/api/device-resets?**", (route) => json(route, { requests: [request] }));
  await page.route("**/ops/api/device-resets/reset:1/decision", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ decision: "approved", revokeSessions: true });
    return json(route, {});
  });
  await page.goto("/access");
  await page.getByRole("button", { name: "Approve reset", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Credential and session revocation");
  await expect(page.getByLabel("Revoke live sessions")).toBeChecked();
  await page.getByRole("dialog").getByRole("button", { name: "Approve reset", exact: true }).click();
  await expect(page.getByText("Request reset:1 was approved.")).toBeVisible();
});

test("admin invitation creates the account and requests its magic link exactly once", async ({ page }) => {
  const account = { id: "ops:2", email: "finance@example.com", name: "Finance Reviewer", role: "finance", emailVerified: false, createdAt: "2026-01-01T00:00:00Z", mustChangePassword: true };
  const current = { id: "ops:e2e", email: "e2e@example.com", name: "E2E Operator", role: "admin", emailVerified: true, createdAt: "2026-01-01T00:00:00Z", mustChangePassword: false };
  let creates = 0;
  let links = 0;
  await mockOpsSession(page);
  await mockOpsEmptyApi(page);
  await page.route("**/ops/auth/admin/list-users**", (route) => json(route, { users: [current, account], total: 2 }));
  await page.route("**/ops/auth/admin/create-user", async (route) => {
    creates += 1;
    expect(route.request().postDataJSON()).toEqual({ email: "new.finance@example.com", name: "New Finance", role: "finance" });
    return json(route, {});
  });
  await page.route("**/ops/auth/sign-in/magic-link", async (route) => {
    links += 1;
    expect(route.request().postDataJSON()).toMatchObject({ email: "new.finance@example.com", callbackURL: "/" });
    return json(route, {});
  });
  await page.goto("/roles");
  await expect(page.getByLabel("Role for E2E Operator")).toBeDisabled();
  await page.getByRole("button", { name: "Invite operator" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("New Finance");
  await page.getByRole("dialog").getByLabel("Email").fill("New.Finance@example.com");
  await page.getByRole("dialog").getByLabel("Initial role").selectOption("finance");
  await page.getByRole("button", { name: "Create account & send invitation" }).click();
  await expect(page.getByText("Invitation sent to new.finance@example.com.")).toBeVisible();
  expect(creates).toBe(1);
  expect(links).toBe(1);
});

test("empty payment and recovery queues never fabricate financial activity", async ({ page }) => {
  await mockOpsSession(page);
  await page.route("**/ops/api/admin/**", (route) => json(route, emptyList));
  await page.goto("/payments");
  await expect(page.getByText("No dispatches found")).toBeVisible();
  await page.getByRole("tab", { name: "Recovery queue" }).click();
  await expect(page.getByText("All settlements are clear")).toBeVisible();
  await expect(page.getByText("0 settlements need attention")).toBeVisible();
});
