import { describe, expect, it } from "vitest";
import { CUSTODY_CHALLENGE_TTL_MS, custodyCodeMatches, issueCustodyChallenge } from "../src/logistics/custody-code.js";

const secret = "test-custody-secret-that-is-long-enough";

describe("one-time custody challenges", () => {
  it("supports QR and eight-character short-code forms", async () => {
    const challenge = await issueCustodyChallenge(secret, 1_000);
    expect(challenge.code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    expect(challenge.qrPayload).toContain(challenge.id);
    expect(challenge.qrPayload).toContain(challenge.code);
    expect(challenge.expiresAt).toBe(1_000 + CUSTODY_CHALLENGE_TTL_MS);
    expect(challenge.codeDigest).not.toContain(challenge.code);
    await expect(custodyCodeMatches({
      secret, challengeId: challenge.id, code: challenge.code.toLowerCase(), expectedDigest: challenge.codeDigest,
      consumedAt: null, expiresAt: challenge.expiresAt, now: 2_000,
    })).resolves.toBe(true);
  });

  it("rejects expired, consumed and incorrect challenges", async () => {
    const challenge = await issueCustodyChallenge(secret, 1_000);
    const input = { secret, challengeId: challenge.id, expectedDigest: challenge.codeDigest, expiresAt: challenge.expiresAt };
    await expect(custodyCodeMatches({ ...input, code: challenge.code, consumedAt: 2_000, now: 2_000 })).resolves.toBe(false);
    await expect(custodyCodeMatches({ ...input, code: challenge.code, consumedAt: null, now: challenge.expiresAt })).resolves.toBe(false);
    await expect(custodyCodeMatches({ ...input, code: "AAAAAAAA", consumedAt: null, now: 2_000 })).resolves.toBe(false);
  });
});
