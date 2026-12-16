import { describe, expect, it } from "vitest";
import { projectBuyerFulfillment } from "../src/logistics/buyer-projection.js";

describe("buyer fulfillment projection", () => {
  it("allowlists buyer fields instead of serializing internal logistics", () => {
    const internal = {
      id: "group-1",
      status: "being-prepared" as const,
      destination: { kind: "home" as const, label: "Home delivery", instructions: "Use your delivery code" },
      goodsKobo: 200_000,
      deliveryKobo: 80_000,
      updatedAt: 1_000,
      runnerPhone: "secret",
      sellerPhone: "secret",
      palletId: "internal-pallet",
      route: { geometry: [] },
      platformMarginKobo: 20_000,
      investigation: "internal-note",
    };
    const projected = projectBuyerFulfillment(internal);
    expect(projected.charges.totalKobo).toBe(280_000);
    const serialized = JSON.stringify(projected);
    for (const forbidden of ["runnerPhone", "sellerPhone", "palletId", "route", "platformMarginKobo", "investigation", "secret", "internal-note"]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("surfaces outstanding demurrage as an explicit buyer action", () => {
    const projected = projectBuyerFulfillment({
      id: "group-2", status: "ready-for-collection", destination: { kind: "collection", label: "Point A", instructions: "Bring your code" },
      goodsKobo: 100, deliveryKobo: 50, outstandingDemurrageKobo: 25, updatedAt: 1_000,
    });
    expect(projected.actionRequired).toBe("pay-demurrage");
    expect(projected.charges.totalKobo).toBe(150);
    expect(projected.charges.outstandingDemurrageKobo).toBe(25);
  });
});
