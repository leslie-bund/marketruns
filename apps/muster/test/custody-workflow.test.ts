import { describe, expect, it } from "vitest";
import { canConfirmCustody, type CustodyCapture } from "../src/lib/custody-workflow";

const ready: CustodyCapture = {
  name: "handoff.jpg",
  status: "ready",
  ref: "r2://archive/evidence/runs/logistics/point/server.jpg",
  capturedAt: 1_800_000_000_123,
};

describe("custody confirmation UI gating", () => {
  it("blocks confirmation without a successful private evidence upload", () => {
    expect(canConfirmCustody({ allowed: true, verified: true, capture: null, pending: false, confirmed: false })).toBe(false);
    expect(canConfirmCustody({ allowed: true, verified: true, capture: { name: "handoff.jpg", status: "uploading" }, pending: false, confirmed: false })).toBe(false);
    expect(canConfirmCustody({ allowed: true, verified: true, capture: { name: "handoff.jpg", status: "failed", error: "forbidden" }, pending: false, confirmed: false })).toBe(false);
    expect(canConfirmCustody({ allowed: true, verified: false, capture: ready, pending: false, confirmed: false })).toBe(false);
  });

  it("enables only a verified, ready, idle upload and closes again after confirmation", () => {
    expect(canConfirmCustody({ allowed: true, verified: true, capture: ready, pending: false, confirmed: false })).toBe(true);
    expect(canConfirmCustody({ allowed: false, verified: true, capture: ready, pending: false, confirmed: false })).toBe(false);
    expect(canConfirmCustody({ allowed: true, verified: true, capture: ready, pending: true, confirmed: false })).toBe(false);
    expect(canConfirmCustody({ allowed: true, verified: true, capture: ready, pending: false, confirmed: true })).toBe(false);
  });
});
