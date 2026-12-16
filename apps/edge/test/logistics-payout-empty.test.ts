import { describe, expect, it, vi } from "vitest";
import { runWeeklyPayoutScheduler, type FulfillmentPayoutStore } from "../src/logistics/payouts.js";

describe("weekly payouts without runner supply", () => {
  it("is a harmless no-op with no cycles, zero-value transfers, or provider calls", async () => {
    const store = {
      commitDueCycles: vi.fn(async () => 0),
      pendingPaymentOutbox: vi.fn(async () => []),
      markOutboxPublished: vi.fn(),
      markOutboxFailed: vi.fn(),
    } as unknown as FulfillmentPayoutStore;
    const send = vi.fn();
    const result = await runWeeklyPayoutScheduler(store, { send });
    expect(result).toMatchObject({ cyclesCommitted: 0, outboxAttempted: 0, published: 0, failed: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(store.markOutboxPublished).not.toHaveBeenCalled();
    expect(store.markOutboxFailed).not.toHaveBeenCalled();
  });
});
