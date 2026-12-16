import { test, expect, type Page } from "@playwright/test";
import { fixtures, json, mockMuster } from "../support/muster";

const challenge = {
  id: "challenge:1", challengeId: "challenge:1", action: "sortation-receipt", subjects: { cartIds: ["cart:1"] },
  pointId: "point:a", issuedAt: fixtures.now, expiresAt: fixtures.now + 300000,
  code: "ABCD1234", qrPayload: "marketruns-custody-challenge-1",
};
const verification = { ...challenge, consumedAt: null, valid: true };
const photo = { name: "handoff.png", mimeType: "image/png", buffer: Buffer.from("synthetic-e2e-image") };

async function prepareCustody(page: Page, confirmStatus = 200) {
  await mockMuster(page, { role: "receiver" });
  await page.route("**/api/operator/custody-challenge", async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      action: "sortation-receipt", subjects: { cartIds: ["cart:1"] }, organizationId: "org:e2e", pointId: "point:a",
    });
    return json(route, challenge, 201);
  });
  await page.route("**/api/operator/custody-verify", (route) => json(route, verification));
  await page.route("**/api/operator/captures", (route) => json(route, { ref: "r2://archive/custody/1", capturedAt: fixtures.now }, 201));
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
}

test("complete QR plus fresh photo confirms custody only after edge acceptance", async ({ page }) => {
  await prepareCustody(page);
  await expect(page.getByRole("button", { name: "Confirm custody with photo" })).toBeDisabled();
  await page.getByRole("button", { name: "Verify proof" }).click();
  await expect(page.getByText("Proof valid; custody is not confirmed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm custody with photo" })).toBeDisabled();
  await page.getByLabel("Fresh handoff photo").setInputFiles(photo);
  await expect(page.getByText("Private evidence upload complete")).toBeVisible();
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
  await page.getByLabel("Fresh handoff photo").setInputFiles(photo);
  await expect(page.getByText("Private evidence upload complete")).toBeVisible();
  await page.getByLabel("Connectivity").selectOption("offline");
  await page.getByRole("button", { name: "Record pending custody" }).click();
  await expect(page.getByText("Pending sync only — not confirmed")).toBeVisible();
  await expect(page.getByText("Edge confirmation accepted")).toHaveCount(0);
});

test("reused or rejected evidence leaves no local confirmed custody state", async ({ page }) => {
  await prepareCustody(page, 409);
  await page.getByRole("button", { name: "Verify proof" }).click();
  await page.getByLabel("Fresh handoff photo").setInputFiles(photo);
  await expect(page.getByText("Private evidence upload complete")).toBeVisible();
  await page.getByRole("button", { name: "Confirm custody with photo" }).click();
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("No local custody state was changed");
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("Custody challenge was already used");
  await expect(page.getByText("Edge confirmation accepted")).toHaveCount(0);
});

test("failed private upload disables confirmation and can be retried", async ({ page }) => {
  let upload = 0;
  await prepareCustody(page);
  await page.unroute("**/api/operator/captures");
  await page.route("**/api/operator/captures", (route) => {
    upload += 1;
    return upload === 1
      ? json(route, { error: "storage-unavailable", message: "Private storage unavailable" }, 503)
      : json(route, { ref: "r2://archive/custody/retry", capturedAt: fixtures.now }, 201);
  });
  await page.getByRole("button", { name: "Verify proof" }).click();
  await page.getByLabel("Fresh handoff photo").setInputFiles(photo);
  await expect(page.getByText("Evidence upload failed; confirmation is disabled")).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm custody with photo" })).toBeDisabled();
  await page.getByLabel("Fresh handoff photo").setInputFiles(photo);
  await expect(page.getByText("Private evidence upload complete")).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm custody with photo" })).toBeEnabled();
});
