import { describe, expect, it } from "vitest";
import { mapServerEvent } from "../src/mapper.js";
import { mapOperationalEvent } from "../src/operational.js";
import { NOW, runnerRiskAlert, sellerSuspension } from "./fixtures.js";

function expectPrivateFieldsAbsent(drafts: ReturnType<typeof mapOperationalEvent>): void {
  const serialized = JSON.stringify(drafts);
  for (const privateValue of [
    "private-bank-code",
    "0123456789",
    "Private Pool Account",
    "evidence:private-receipt",
    "evidence:private-scale",
    "challenge:private",
    "private package note",
    "private measurement note",
    "private internal review reason",
  ]) expect(serialized).not.toContain(privateValue);
  for (const draft of drafts) {
    expect(draft.data).not.toHaveProperty("recipient");
    expect(draft.data).not.toHaveProperty("recipientSnapshot");
    expect(draft.data).not.toHaveProperty("evidenceRefs");
    expect(draft.data).not.toHaveProperty("photoCaptureRef");
    expect(draft.data).not.toHaveProperty("scaleDisplayCaptureRefs");
  }
}

describe("operational risk and governance privacy", () => {
  it("links Runner and Ops to the assigned Run and authorized contact only", () => {
    const drafts = mapOperationalEvent("source:risk", NOW, {
      type: "runner.risk-alerted",
      alert: runnerRiskAlert(),
      runnerContactParticipantId: "ops:duty",
      opsRecipientIds: ["ops-user-1"],
      location: { latitude: 6.5244, longitude: 3.3792 },
    });
    expect(drafts.map((draft) => draft.recipientId)).toEqual(["runner:1", "ops-user-1"]);
    expect(drafts[0]?.deepLink).toBe("/runner/trips");
    expect(drafts[1]?.deepLink).toBe("/logistics?runId=run%3A1&runnerId=runner%3A1&contactParticipantId=runner%3A1");
    expect(drafts[0]?.data).toMatchObject({ contactParticipantId: "ops:duty" });
    expect(drafts[1]?.data).toMatchObject({ contactParticipantId: "runner:1" });
    expect(JSON.stringify(drafts)).not.toContain("6.5244");
    expect(drafts.every((draft) => draft.body.includes("No automatic") || draft.body.includes("No Settlement"))).toBe(true);
  });

  it("maps participant and Ops Mobility/Reserved Goods revalidation roles", () => {
    const base = { id: "alert:1", threshold: "30-days", occurredAt: NOW } as const;
    const mobility = mapOperationalEvent("source:mobility", NOW, {
      type: "revalidation.alerted",
      alert: { ...base, subjectType: "mobility-verification", subjectId: "runner:1", recipientId: "ops-user-1" },
      participantId: "runner:1",
      dueAt: NOW + 30 * 86_400_000,
    });
    expect(mobility[0]).toMatchObject({
      deepLink: "/participants?participantId=runner%3A1&mobilityVerification=revalidation",
      data: { subjectType: "mobility-verification", subjectId: "runner:1", threshold: "30-days" },
    });
    const clearance = mapOperationalEvent("source:clearance", NOW, {
      type: "revalidation.alerted",
      alert: { ...base, subjectType: "reserved-goods-clearance", subjectId: "clearance:1", recipientId: "seller:1" },
      participantId: "seller:1",
      dueAt: NOW + 30 * 86_400_000,
    });
    expect(clearance[0]?.deepLink).toBe("/seller");
    expect(clearance[0]?.data).not.toHaveProperty("evidenceRefs");
  });

  it("notifies Seller suspension without leaking actor or internal reason", () => {
    const drafts = mapOperationalEvent("source:suspension", NOW, {
      type: "participant-capability.suspended",
      capability: sellerSuspension(),
      opsRecipientIds: ["ops-user-1"],
    });
    expect(drafts.map((draft) => draft.recipientId)).toEqual(["seller:1", "ops-user-1"]);
    expect(drafts[0]?.email).toBe("security");
    expect(drafts[1]?.body).toContain("not automatically cancelled");
    expectPrivateFieldsAbsent(drafts);
    expect(JSON.stringify(drafts)).not.toContain("ops:admin");
  });


});
