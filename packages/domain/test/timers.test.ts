import { describe, expect, it } from "vitest";
import {
  CART_MAX_DURATION_MS,
  cartDeadline,
  INTENT_TTL_MS,
  marketCloseGateOk,
  productTtl,
  RUNNER_OFFER_TTL_MS,
  runnerOfferDeadline,
  TRIP_AUCTION_EXPIRY_MS,
  tripAuctionDeadline,
} from "../src/index.js";

describe("timer rules", () => {
  it("sets the Cart lap timer from first acceptance and extends it by ten minutes", () => {
    const first = 1_000;
    expect(cartDeadline(first, 1)).toBe(first + 30 * 60_000);
    expect(cartDeadline(first, 2)).toBe(first + 40 * 60_000);
    expect(cartDeadline(first, 4)).toBe(first + CART_MAX_DURATION_MS);
  });

  it("expires Product with its Intent, at most thirty minutes from creation", () => {
    expect(productTtl(0, 10 * 60_000)).toBe(10 * 60_000);
    expect(productTtl(0, 45 * 60_000)).toBe(INTENT_TTL_MS);
  });

  it("requires strictly more than estimated trip duration plus buffer before Market close", () => {
    expect(marketCloseGateOk(0, 31, 20, 10)).toBe(true);
    expect(marketCloseGateOk(0, 30, 20, 10)).toBe(false);
  });

  it("expires a Trip Auction at ten minutes or the Market-close cutoff, whichever is earlier", () => {
    const checkedOutAt = 100_000;
    expect(TRIP_AUCTION_EXPIRY_MS).toBe(10 * 60_000);
    expect(tripAuctionDeadline(checkedOutAt, checkedOutAt + 11 * 60_000)).toBe(checkedOutAt + TRIP_AUCTION_EXPIRY_MS);
    expect(tripAuctionDeadline(checkedOutAt, checkedOutAt + 5 * 60_000)).toBe(checkedOutAt + 5 * 60_000);
    expect(tripAuctionDeadline(checkedOutAt, checkedOutAt + TRIP_AUCTION_EXPIRY_MS)).toBe(checkedOutAt + TRIP_AUCTION_EXPIRY_MS);
  });

  it("keeps each Runner offer binding for exactly two minutes", () => {
    expect(RUNNER_OFFER_TTL_MS).toBe(2 * 60_000);
    expect(runnerOfferDeadline(123_456)).toBe(123_456 + RUNNER_OFFER_TTL_MS);
  });
});
