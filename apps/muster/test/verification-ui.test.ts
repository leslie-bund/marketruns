import { describe, expect, it } from "vitest";
import {
  PremisesEvidenceCreateInputSchema,
  VerificationDocumentCreateInputSchema,
  canSubmitVerification,
  verificationRequirements,
} from "../src/lib/verification";

const NOW = 1_800_000_000_000;
const verified = (kind: "deed" | "lease" | "land-use" | "utility-bill", validUntil: number | null = null) => ({
  kind, status: "verified" as const, validUntil,
});

describe("verification UI requirements and role boundaries", () => {
  it("displays deed-or-valid-lease, land-use, and utility-bill requirements from verified records", () => {
    expect(verificationRequirements([verified("deed"), verified("land-use"), verified("utility-bill")], NOW)).toEqual([
      { id: "deed-or-valid-lease", label: "Verified deed or valid lease", satisfied: true },
      { id: "land-use", label: "Verified land-use evidence", satisfied: true },
      { id: "utility-bill", label: "Verified utility bill", satisfied: true },
    ]);
    expect(verificationRequirements([verified("lease", NOW + 1)], NOW)[0]?.satisfied).toBe(true);
    expect(verificationRequirements([verified("lease", NOW)], NOW)[0]?.satisfied).toBe(false);
    expect(verificationRequirements([{ kind: "deed", status: "pending", validUntil: null }], NOW)[0]?.satisfied).toBe(false);
  });

  it("allows only owners and managers to see submission controls", () => {
    expect(canSubmitVerification("owner")).toBe(true);
    expect(canSubmitVerification("manager")).toBe(true);
    expect(canSubmitVerification("receiver")).toBe(false);
    expect(canSubmitVerification("dispatcher")).toBe(false);
    expect(canSubmitVerification("viewer")).toBe(false);
    expect(canSubmitVerification(null)).toBe(false);
  });

  it("requires lease validity and rejects self-review or forged inspector fields", () => {
    const evidenceRef = "r2://archive/evidence/property/point/document.pdf";
    expect(VerificationDocumentCreateInputSchema.safeParse({ kind: "lease", evidenceRef }).success).toBe(false);
    expect(VerificationDocumentCreateInputSchema.safeParse({ kind: "deed", evidenceRef, validUntil: NOW + 1 }).success).toBe(false);
    expect(VerificationDocumentCreateInputSchema.safeParse({ kind: "deed", evidenceRef, decision: "verified", reviewedBy: "user-1" }).success).toBe(false);
    expect(PremisesEvidenceCreateInputSchema.safeParse({
      kind: "initial", inspectedAt: NOW - 1, evidenceRefs: [evidenceRef], note: "In-person inspection",
      inspectorUserId: "forged-inspector", status: "confirmed", confirmedBy: "self",
    }).success).toBe(false);
  });
});
