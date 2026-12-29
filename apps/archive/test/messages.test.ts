import { describe, expect, it } from "vitest";
import { parseArchiveMessage } from "../src/messages.js";

const cart = {
  type: "cart.retired",
  cartId: "cart:1",
  market: "market:1",
  reason: "deadline-expired",
  retiredAt: 1_000,
  snapshot: {
    id: "cart:1", market: "market:1", products: [], firstAcceptedAt: 1,
    acceptanceCount: 0, deadline: 100, status: "retired", buyerId: "buyer:1",
  },
};

describe("archive message parsing", () => {
  it("accepts Cart retirement as an object or serialized queue body", () => {
    expect(parseArchiveMessage(cart).success).toBe(true);
    expect(parseArchiveMessage(JSON.stringify(cart)).success).toBe(true);
  });

  it("rejects legacy Run and Settlement events", () => {
    expect(parseArchiveMessage({ type: "run.retired", runId: "run:1" }).success).toBe(false);
    expect(parseArchiveMessage({ type: "settlement.released", runId: "run:1" }).success).toBe(false);
  });
});
