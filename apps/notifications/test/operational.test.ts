import { describe, expect, it } from "vitest";
import { mapServerEvent } from "../src/mapper.js";
import { mapOperationalEvent } from "../src/operational.js";
import {
  NOW,
  auctionOffer,
  musterAssignment,
  musterMeasurement,
  musterReceipt,
  platformPayable,
  runnerRiskAlert,
  sellerSuspension,
  tripSelection,
} from "./fixtures.js";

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

describe("ADR-0034 private auction notifications", () => {
  it("notifies only the buyer and offering Runner, with entity-stable dedupe", () => {
    const event = { type: "trip-auction.offer-recorded", buyerId: "buyer:1", offer: auctionOffer() };
    const drafts = mapOperationalEvent("source:queue", NOW, event);
    expect(drafts.map((draft) => draft.recipientId)).toEqual(["buyer:1", "runner:1"]);
    expect(drafts.map((draft) => draft.recipientId)).not.toContain("runner:2");
    expect(drafts[0]).toMatchObject({
      sourceEventType: "trip-auction.offer-recorded",
      deepLink: "/buyer/run?runId=run%3A1&offerId=offer%3A1",
      data: { runId: "run:1", offerId: "offer:1", runnerId: "runner:1", deliveryPriceKobo: 12_500 },
    });
    const replay = mapOperationalEvent("source:schedule", NOW + 100, event);
    expect(replay.map((draft) => draft.dedupeKey)).toEqual(drafts.map((draft) => draft.dedupeKey));
    expectPrivateFieldsAbsent(drafts);
  });

  it("maps explicit selection to buyer and selected Runner without recipient bank details", () => {
    const drafts = mapOperationalEvent("source:selection", NOW, { type: "trip-auction.selection-recorded", selection: tripSelection() });
    expect(drafts.map((draft) => draft.recipientId)).toEqual(["buyer:1", "runner:1"]);
    expect(drafts.every((draft) => draft.title.includes("selected") || draft.title.includes("Selected"))).toBe(true);
    expectPrivateFieldsAbsent(drafts);
  });

  it("maps offer and whole-auction expiry without claiming automatic selection", () => {
    const offer = mapOperationalEvent("source:expiry", NOW, { type: "trip-auction.offer-expired", buyerId: "buyer:1", offer: auctionOffer() });
    expect(offer).toHaveLength(2);
    expect(offer.every((draft) => draft.body.toLowerCase().includes("automatic"))).toBe(true);

    const auction = mapServerEvent("source:run-expired", NOW, {
      type: "run.expired",
      runId: "run:1",
      cartId: "cart:1",
      market: "market:1",
      buyerId: "buyer:1",
      status: "expired",
      reason: "auction-expired",
      storeIds: [],
      startedAt: NOW - 600_000,
      auctionExpiresAt: NOW,
      expiredAt: NOW,
    });
    expect(auction).toHaveLength(1);
    expect(auction[0]).toMatchObject({ recipientId: "buyer:1", title: "Trip Auction expired" });
    expect(auction[0]?.body).toContain("without automatic Runner selection");
  });
});

describe("ADR-0036 Muster custody notifications", () => {
  it("maps assignment without exposing the pool settlement account", () => {
    const drafts = mapOperationalEvent("source:assignment", NOW, { type: "muster.assignment-recorded", buyerId: "buyer:1", assignment: musterAssignment() });
    expect(drafts.map((draft) => draft.recipientId)).toEqual(["runner:1", "buyer:1"]);
    expect(drafts[0]?.body).toContain("Muster Point");
    expectPrivateFieldsAbsent(drafts);
  });

  it("keeps receipt and collection-ready distinct and strips custody evidence", () => {
    const receipt = musterReceipt();
    const received = mapOperationalEvent("source:receipt", NOW, { type: "muster.receipt-recorded", buyerId: "buyer:1", runnerId: "runner:1", receipt });
    const ready = mapOperationalEvent("source:ready", NOW, { type: "muster.collection-ready", buyerId: "buyer:1", receipt });
    expect(received.map((draft) => draft.recipientId)).toEqual(["buyer:1", "runner:1"]);
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({
      recipientId: "buyer:1",
      title: "Your cart is ready for collection",
      data: { runId: "run:1", cartId: "cart:1", pointId: "point:1" },
    });
    expectPrivateFieldsAbsent([...received, ...ready]);
  });

  it("notifies actual measurement without evidence, package notes, or repricing", () => {
    const drafts = mapOperationalEvent("source:measurement", NOW, { type: "muster.measurement-recorded", buyerId: "buyer:1", runnerId: "runner:1", measurement: musterMeasurement() });
    expect(drafts.map((draft) => draft.recipientId)).toEqual(["buyer:1", "runner:1"]);
    expect(drafts[0]?.data).toEqual({ runId: "run:1", pointId: "point:1", measurementId: "measurement:1", totalActualWeightKg: 2.5, scaleId: "scale:1" });
    expect(drafts[0]?.body).toContain("does not change your quote or Settlement");
    expectPrivateFieldsAbsent(drafts);
  });
});

describe("operational risk, governance, and payable privacy", () => {
  it("links Runner and Ops to the assigned Run and authorized contact only", () => {
    const drafts = mapOperationalEvent("source:risk", NOW, {
      type: "runner.risk-alerted",
      alert: runnerRiskAlert(),
      runnerContactParticipantId: "ops:duty",
      opsRecipientIds: ["ops-user-1"],
      location: { latitude: 6.5244, longitude: 3.3792 },
    });
    expect(drafts.map((draft) => draft.recipientId)).toEqual(["runner:1", "ops-user-1"]);
    expect(drafts[0]?.deepLink).toBe("/runner?runId=run%3A1&runnerId=runner%3A1&contactParticipantId=ops%3Aduty");
    expect(drafts[1]?.deepLink).toBe("/runs?runId=run%3A1&runnerId=runner%3A1&contactParticipantId=runner%3A1");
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

  it("creates Ops-only unpaid/resolved payable attention with no bank details or Dispatch claim", () => {
    for (const status of ["unpaid", "resolved"] as const) {
      const drafts = mapOperationalEvent("source:payable", NOW, {
        type: "platform-delivery-payable.attention",
        payable: platformPayable(status),
        opsRecipientIds: ["ops-user-1"],
      });
      expect(drafts).toHaveLength(1);
      expect(drafts[0]).toMatchObject({
        recipientId: "ops-user-1",
        category: "payment",
        deepLink: "/payments?payableId=payable%3A1&runId=run%3A1",
        data: { payableId: "payable:1", runId: "run:1", amountKobo: 8_000, status },
      });
      expectPrivateFieldsAbsent(drafts);
      if (status === "unpaid") expect(drafts[0]?.body).toContain("No automatic provider Dispatch");
      else expect(drafts[0]?.body).toContain("Settlement was not rewritten");
    }
  });
});
