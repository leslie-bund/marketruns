import { test, expect } from "@playwright/test";
import { fixtures, json, mockMuster } from "../support/muster";

test("incoming-cart search filters real rows and group locking posts the authorized scope", async ({ page }) => {
  await mockMuster(page);
  await page.route("**/api/operator/incoming-carts?**", (route) => json(route, {
    items: [
      { cartId: "cart:1", marketId: "market:a", buyerId: "buyer:1", paymentStatus: "paid", preparationStatus: "ready", bagCount: 2, declaredBagVolumeCm3: 24000, deliveryGroupId: "group:1", mode: "home" },
      { cartId: "cart:2", marketId: "market:b", buyerId: "buyer:2", paymentStatus: "paid", preparationStatus: "preparing", bagCount: 1, declaredBagVolumeCm3: 12000, deliveryGroupId: "group:2", mode: "collection" },
    ],
  }));
  await page.route("**/api/operator/delivery-group-lock", async (route) => {
    expect(route.request().headers()["idempotency-key"]).toBeTruthy();
    expect(route.request().postDataJSON()).toEqual({ deliveryGroupId: "group:1", organizationId: "org:e2e", pointId: "point:a" });
    return json(route, {
      id: "lock:1", deliveryGroupId: "group:1", status: "locked", lockedAt: fixtures.now,
      carts: [{ cartId: "cart:1", marketId: "market:a", paymentStatus: "paid", preparationStatus: "ready" }],
    });
  });
  await page.goto("/incoming-carts");
  await page.getByLabel("Search incoming").fill("cart:2");
  await expect(page.getByText("1 visible")).toBeVisible();
  await expect(page.getByText("cart:1", { exact: true })).toHaveCount(0);
  await page.getByLabel("Search incoming").fill("");
  await page.getByRole("button", { name: "Lock group" }).first().click();
  await expect(page.getByRole("status")).toContainText("Delivery Group group:1: locked");
});

test("dispatch offers require eligible proposed work and return an offer, never an assignment", async ({ page }) => {
  await mockMuster(page, { role: "dispatcher" });
  await page.route("**/api/operator/runs?**", (route) => json(route, { runs: [fixtures.trip] }));
  await page.route("**/api/operator/runner-associations?**", (route) => json(route, {
    associations: [{ id: "association:1", name: "E2E Riders", status: "contracted", runnerCount: 3 }],
  }));
  await page.route("**/api/operator/dispatch-offers", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ tripId: "trip:second", runnerId: "runner:1", organizationId: "org:e2e", pointId: "point:a" });
    return json(route, {
      id: "offer:1", offerId: "offer:1", tripId: "trip:second", runnerId: "runner:1", status: "offered",
      offeredAt: fixtures.now, expiresAt: fixtures.now + 120000,
    });
  });
  await page.goto("/dispatch");
  await expect(page.getByText("E2E Riders")).toBeVisible();
  await page.getByLabel("Trip ID").selectOption("trip:second");
  await page.getByLabel("Runner Participant ID").fill("runner:1");
  await page.getByRole("button", { name: "Create dispatch offer" }).click();
  await expect(page.getByRole("status")).toContainText("Runner Offer offered");
  await expect(page.getByRole("status")).toContainText("offer:1");
  await expect(page.getByRole("status")).not.toContainText("Assignment");
});

test("inventory movement records edge-accepted storage history without repricing", async ({ page }) => {
  await mockMuster(page, { role: "receiver" });
  await page.route("**/api/operator/inventory?**", (route) => json(route, {
    pointId: "point:a", incomingCarts: 0, capacity: { occupied: 1, total: 20, unit: "carts" },
    locations: [{ id: "location:a", name: "Aisle A", occupied: 1 }, { id: "location:b", name: "Aisle B", occupied: 0 }],
    items: [{ cartId: "cart:1", storageLocation: "location:a", packageCount: 2, measuredWeightKg: 10.5, receivedAt: fixtures.now, movedAt: null, status: "stored" }],
  }));
  await page.route("**/api/operator/inventory-movements", async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      cartId: "cart:1", fromLocation: "location:a", toLocation: "location:b", note: "Capacity balancing", organizationId: "org:e2e", pointId: "point:a",
    });
    return json(route, { id: "movement:1", cartId: "cart:1", pointId: "point:a", fromLocation: "location:a", toLocation: "location:b", createdAt: fixtures.now });
  });
  await page.goto("/inventory");
  await page.getByLabel("Cart ID").fill("cart:1");
  await page.getByLabel("From location").fill("location:a");
  await page.getByLabel("To location").fill("location:b");
  await page.getByLabel("Reason or note").fill("Capacity balancing");
  await page.getByRole("button", { name: "Record storage movement" }).click();
  await expect(page.getByRole("status")).toContainText("Storage movement movement:1 accepted by the edge.");
});

test("discrepancy observations preserve evidence and null financial exposure", async ({ page }) => {
  await mockMuster(page, { role: "receiver" });
  await page.route("**/api/operator/discrepancies?**", (route) => json(route, { discrepancies: [fixtures.discrepancy] }));
  await page.route("**/api/operator/discrepancy-record", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    expect(body).toMatchObject({ productId: "product:1", cartId: "cart:1", evidenceRefs: ["r2://archive/evidence/1"], organizationId: "org:e2e", pointId: "point:a" });
    expect(body.observed).toEqual({ bagCount: 3, verifiedWeightKg: 12.5, lengthCm: 40, widthCm: 30, heightCm: 20 });
    return json(route, fixtures.discrepancy);
  });
  await page.goto("/discrepancies");
  await expect(page.getByText("Weight not observed")).toHaveCount(0);
  await page.getByLabel("Product ID").fill("product:1");
  await page.getByLabel("Cart ID").fill("cart:1");
  await page.getByLabel("Observed bag count").fill("3");
  await page.getByLabel("Verified weight (kg)").fill("12.5");
  await page.getByLabel("Length (cm)").fill("40");
  await page.getByLabel("Width (cm)").fill("30");
  await page.getByLabel("Height (cm)").fill("20");
  await page.getByLabel("Evidence references").fill("r2://archive/evidence/1");
  await page.getByRole("button", { name: "Record discrepancy" }).click();
  await expect(page.getByRole("status")).toContainText("Discrepancy discrepancy:1: recorded");
  await expect(page.getByRole("status")).toContainText("paid Cart charges remain unchanged");
});

test("Trip monitoring exposes complete stop and geometry metadata without runner breadcrumbs", async ({ page }) => {
  await mockMuster(page);
  await page.route("**/api/operator/runs?**", (route) => json(route, { runs: [fixtures.trip] }));
  await page.goto("/runs");
  await expect(page.getByText("Route geometry available")).toBeVisible();
  await expect(page.getByText("2.40 km")).toBeVisible();
  await expect(page.getByText("Sort A → Consolidation")).toBeVisible();
  await expect(page.getByText("Live Runner breadcrumbs are not returned by this endpoint.")).toBeVisible();
});
