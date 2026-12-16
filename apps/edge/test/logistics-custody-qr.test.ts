import { describe, expect, it } from "vitest";
import { issueCustodyChallenge, parseCustodyQrPayload } from "../src/logistics/custody-code.js";

describe("custody QR payload", () => {
  it("round-trips the same one-time challenge as the short code", async () => {
    const challenge = await issueCustodyChallenge("test-custody-secret-that-is-long-enough");
    expect(parseCustodyQrPayload(challenge.qrPayload)).toEqual({ challengeId: challenge.id, code: challenge.code });
    expect(parseCustodyQrPayload("market-runs:custody:permanent-tag")).toBeNull();
  });
});
