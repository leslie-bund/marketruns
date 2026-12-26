import { test, expect, type Page } from "@playwright/test";
import { fixtures, json, mockMuster } from "../support/muster";

const challenge = {
  id: "challenge:1", challengeId: "challenge:1", action: "sortation-receipt", subjects: { cartIds: ["cart:1"] },
  pointId: "point:a", issuedAt: fixtures.now, expiresAt: fixtures.now + 300000,
  code: "ABCD1234", qrPayload: "marketruns-custody-challenge-1",
};
const verification = { ...challenge, consumedAt: null, valid: true };
const capture = {
  captureId: "capture:1", subjectKind: "custody-challenge", subjectId: "challenge:1", status: "pending",
  captureUrl: "marketruns://muster-capture?captureId=capture%3A1&token=synthetic-one-time-token-for-e2e",
  captureRef: null, capturedAt: null, expiresAt: Date.now() + 300000,
};

async function createLinkedCapture(page: Page) {
  await page.getByRole("button", { name: "Create mobile capture link" }).click();
  await expect(page.getByText("Linked mobile evidence ready")).toBeVisible();
}

async function prepareCustody(page: Page, confirmStatus = 200) {
  await mockMuster(page, { role: "receiver" });
  await page.route("**/api/operator/custody-challenge", async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      action: "sortation-receipt", subjects: { cartIds: ["cart:1"] }, organizationId: "org:e2e", pointId: "point:a",
    });
    return json(route, challenge, 201);
  });
  await page.route("**/api/operator/custody-verify", (route) => json(route, verification));
  await page.route("**/api/operator/linked-capture-create", async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      subjectKind: "custody-challenge", subjectId: "challenge:1", organizationId: "org:e2e", pointId: "point:a",
    });
    return json(route, capture, 201);
  });
  await page.route("**/api/operator/linked-capture-status*", (route) => json(route, {
    ...capture, status: "captured", captureUrl: null,
    captureRef: "r2://archive/custody/1", capturedAt: fixtures.now,
  }));
  await page.route("**/api/operator/custody-confirm", (route) => confirmStatus === 200 ? json(route, {
    id: "event:1", eventId: "event:1", actorId: "participant:e2e", action: "sortation-receipt", connectivity: "online",
    state: "confirmed", status: "confirmed", photoRefs: ["r2://archive/custody/1"], occurredAt: fixtures.now,
    recordedAt: fixtures.now, idempotent: false,
  }, 201) : json(route, { error: "challenge-consumed", message: "Custody challenge was already used" }, confirmStatus));
  await page.route("**/api/operator/custody-pending", (route) => json(route, {
    id: "event:pending", eventId: "event:pending", actorId: "participant:e2e", action: "sortation-receipt", connectivity: "offline",
    state: "pending", status: "pending", photoRefs: ["r2://archive/custody/1"], occurredAt: fixtures.now,
    recordedAt: fixtures.now, idempotent: false,
  }, 201));
  await page.goto("/custody");
  await page.getByLabel("Cart IDs").fill("cart:1");
  await page.getByRole("button", { name: "Issue custody challenge" }).click();
  await expect(page.getByText("ABCD1234", { exact: true })).toBeVisible();
  await expect(page.locator('input[type="file"]')).toHaveCount(0);
}

test("complete QR plus linked mobile photo confirms custody only after edge acceptance", async ({ page }) => {
  await prepareCustody(page);
  await expect(page.getByRole("button", { name: "Confirm custody with photo" })).toBeDisabled();
  await page.getByRole("button", { name: "Verify proof" }).click();
  await expect(page.getByText("Proof valid; custody is not confirmed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm custody with photo" })).toBeDisabled();
  await createLinkedCapture(page);
  await page.getByRole("button", { name: "Confirm custody with photo" }).click();
  await expect(page.getByText("Edge confirmation accepted")).toBeVisible();
  await expect(page.getByText("event:1", { exact: true })).toBeVisible();
});

test("short-code proof follows the same evidence gate and offline returns pending only", async ({ page }) => {
  await prepareCustody(page);
  await page.getByLabel("Proof type").selectOption("short-code");
  await expect(page.getByLabel("Challenge ID")).toHaveValue("challenge:1");
  await expect(page.getByLabel("One-time short code")).toHaveValue("ABCD1234");
  await page.getByRole("button", { name: "Verify proof" }).click();
  await createLinkedCapture(page);
  await page.getByLabel("Connectivity").selectOption("offline");
  await page.getByRole("button", { name: "Record pending custody" }).click();
  await expect(page.getByText("Pending sync only — not confirmed")).toBeVisible();
  await expect(page.getByText("Edge confirmation accepted")).toHaveCount(0);
});

test("reused or rejected evidence leaves no local confirmed custody state", async ({ page }) => {
  await prepareCustody(page, 409);
  await page.getByRole("button", { name: "Verify proof" }).click();
  await createLinkedCapture(page);
  await page.getByRole("button", { name: "Confirm custody with photo" }).click();
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("No local custody state was changed");
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("Custody challenge was already used");
  await expect(page.getByText("Edge confirmation accepted")).toHaveCount(0);
});

test("failed linked capture creation disables confirmation and can be retried", async ({ page }) => {
  let creation = 0;
  await prepareCustody(page);
  await page.unroute("**/api/operator/linked-capture-create");
  await page.route("**/api/operator/linked-capture-create", (route) => {
    creation += 1;
    return creation === 1
      ? json(route, { error: "storage-unavailable", message: "Private storage unavailable" }, 503)
      : json(route, capture, 201);
  });
  await page.getByRole("button", { name: "Verify proof" }).click();
  await page.getByRole("button", { name: "Create mobile capture link" }).click();
  await expect(page.getByText("Private storage unavailable", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm custody with photo" })).toBeDisabled();
  await page.getByRole("button", { name: "Create mobile capture link" }).click();
  await expect(page.getByText("Linked mobile evidence ready")).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm custody with photo" })).toBeEnabled();
});
