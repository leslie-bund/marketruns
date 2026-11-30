import { describe, expect, it } from "vitest";
import { EnrollmentProofRequestSchema, KycVerificationStatusSchema, ParticipantSelfSchema } from "../src/index.js";

describe("pending-first identity contracts", () => {
  it("allows the internal seam to request an initial-enrollment proof for a pending participant", () => {
    const parsed = EnrollmentProofRequestSchema.safeParse({
      participantId: "participant-pending",
      role: "buyer",
      displayName: "Pending Buyer",
      kycStatus: "pending",
    });
    expect(parsed.success).toBe(true);
  });

  it("represents rejected and expired verification without treating them as verified", () => {
    expect(KycVerificationStatusSchema.safeParse("rejected").success).toBe(true);
    expect(KycVerificationStatusSchema.safeParse("expired").success).toBe(true);
  });

  it("strips document hashes, captures, and consent receipts from self-profiles", () => {
    const parsed = ParticipantSelfSchema.parse({
      id: "participant-1", role: "buyer", displayName: "Amina", email: "amina@example.com",
      kycStatus: "pending", idDocumentType: "bvn", idDocumentHash: "hash", facialCaptureRef: "r2://private",
      consentAt: 1, consentVersion: "kyc-onboarding-v1", markets: ["Balogun"], createdAt: 1,
    });
    expect(parsed).toEqual({
      id: "participant-1", role: "buyer", displayName: "Amina", email: "amina@example.com",
      kycStatus: "pending", idDocumentType: "bvn", markets: ["Balogun"], createdAt: 1,
    });
  });
});
