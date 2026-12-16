import { test, expect } from "@playwright/test";
import { fixtures, json, mockMuster } from "../support/muster";

const file = { name: "evidence.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF synthetic local evidence") };

test("property documents upload privately and remain pending independent Ops review", async ({ page }) => {
  await mockMuster(page);
  await page.route("**/api/operator/verification/documents/upload", async (route) => {
    expect(route.request().method()).toBe("POST");
    const document = {
      id: "document:1", pointId: "point:a", organizationId: "org:e2e", kind: "deed", evidenceRef: "r2://archive/verification/document:1",
      submittedByUserId: "user:e2e", submittedByParticipantId: "participant:e2e", submittedAt: fixtures.now, validUntil: null,
      status: "pending", reviewedBy: null, reviewedAt: null, reviewReason: null, reviewEvidenceRef: null,
    };
    return json(route, { document, ref: document.evidenceRef, bytes: 32, submittedAt: fixtures.now }, 201);
  });
  await page.goto("/verification");
  await expect(page.getByText("Required", { exact: true })).toHaveCount(3);
  await page.getByLabel("PDF or image evidence").setInputFiles(file);
  await page.getByRole("button", { name: "Submit property document" }).click();
  await expect(page.getByRole("status")).toContainText("Document document:1: pending");
  await expect(page.getByRole("status")).toContainText("Independent Ops review is still required.");
});

test("lease validity is mandatory before any upload", async ({ page }) => {
  let uploads = 0;
  await mockMuster(page);
  await page.route("**/api/operator/verification/documents/upload", (route) => {
    uploads += 1;
    return json(route, {}, 500);
  });
  await page.goto("/verification");
  await page.getByLabel("Document kind").selectOption("lease");
  await page.getByLabel("PDF or image evidence").setInputFiles(file);
  await page.getByRole("button", { name: "Submit property document" }).click();
  expect(await page.getByLabel("Lease valid until").evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(false);
  expect(uploads).toBe(0);
});

test("premises inspection uploads every file before creating one pending inspection", async ({ page }) => {
  let uploads = 0;
  await mockMuster(page);
  await page.route("**/api/operator/verification/premises/upload", (route) => {
    uploads += 1;
    return json(route, { ref: `r2://archive/premises/${uploads}`, bytes: 32, submittedAt: fixtures.now }, 201);
  });
  await page.route("**/api/operator/verification-premises-create", async (route) => {
    expect(uploads).toBe(2);
    expect(route.request().postDataJSON()).toMatchObject({
      kind: "initial", evidenceRefs: ["r2://archive/premises/1", "r2://archive/premises/2"],
      note: "Synthetic in-person inspection", organizationId: "org:e2e", pointId: "point:a",
    });
    return json(route, {
      inspection: {
        id: "inspection:1", pointId: "point:a", organizationId: "org:e2e", kind: "initial", source: "operator",
        evidenceRefs: ["r2://archive/premises/1", "r2://archive/premises/2"], inspectorUserId: "user:e2e", inspectorParticipantId: "participant:e2e",
        inspectedAt: fixtures.now, submittedByUserId: "user:e2e", submittedByParticipantId: "participant:e2e", submittedAt: fixtures.now,
        nextDueAt: fixtures.now + 2_678_400_000, note: "Synthetic in-person inspection", status: "pending", confirmedBy: null,
        confirmedAt: null, reviewReason: null, reviewEvidenceRef: null,
      },
    }, 201);
  });
  await page.goto("/verification");
  await page.getByLabel("Inspected at").fill("2023-11-14T22:13");
  await page.getByLabel("Inspection note").fill("Synthetic in-person inspection");
  await page.getByLabel("Private premises evidence").setInputFiles([
    file,
    { name: "evidence-2.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF second synthetic evidence") },
  ]);
  await page.getByRole("button", { name: "Submit premises inspection" }).click();
  await expect(page.getByRole("status")).toContainText("Inspection inspection:1: pending");
  await expect(page.getByRole("status")).toContainText("Independent Ops confirmation is required.");
  expect(uploads).toBe(2);
});

test("evidence upload failure creates no inspection record", async ({ page }) => {
  let creates = 0;
  await mockMuster(page);
  await page.route("**/api/operator/verification/premises/upload", (route) => json(route, { error: "storage-unavailable", message: "Private storage unavailable" }, 503));
  await page.route("**/api/operator/verification-premises-create", (route) => {
    creates += 1;
    return json(route, {}, 500);
  });
  await page.goto("/verification");
  await page.getByLabel("Inspected at").fill("2023-11-14T22:13");
  await page.getByLabel("Inspection note").fill("Synthetic in-person inspection");
  await page.getByLabel("Private premises evidence").setInputFiles(file);
  await page.getByRole("button", { name: "Submit premises inspection" }).click();
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toHaveText("Private storage unavailable");
  expect(creates).toBe(0);
});
