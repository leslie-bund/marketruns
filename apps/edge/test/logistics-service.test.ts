import { describe, expect, it, vi } from "vitest";
import {
  channelMayAccept,
  type RunnerChannel,
  type RunnerDispatchPolicy,
} from "../src/logistics/dispatch-policy.js";
import { custodyCodeMatches, parseCustodyQrPayload } from "../src/logistics/custody-code.js";
import { LogisticsError, type CustodyChallengeWrite, type CustodyConfirmationInput, type CustodyProofInput, type LogisticsRepository, type OperatorScope, type ParticipantActor, type RunnerOfferView } from "../src/logistics/repository.js";
import { LogisticsService, ManualWorksheetSubmissionSchema, RunnerContractMutationSchema, type LogisticsParticipant } from "../src/logistics/service.js";
import { runnerPresenceAvailable } from "../src/logistics/runner-presence.js";

const SECRET = "test-logistics-custody-secret-with-32-characters";
const NOW = 1_800_000_000_000;
const runner = (id = "runner:one"): LogisticsParticipant => ({ id, role: "runner", source: "header" });
const buyer = (id = "buyer:one"): LogisticsParticipant => ({ id, role: "buyer", source: "header" });

function repository(overrides: Partial<LogisticsRepository>): LogisticsRepository {
  return overrides as LogisticsRepository;
}

function route(leg: "second-mile" | "last-mile" = "last-mile") {
  return {
    id: `route:${leg}`,
    version: 1,
    leg,
    originPointId: "point:consolidation",
    geometry: { type: "LineString" as const, coordinates: [[3.39, 6.45], [3.4, 6.46]] as Array<[number, number]> },
    distanceMeters: 12_000,
    durationMs: 1_800_000,
    stops: [
      { id: "stop:origin", sequence: 1, kind: "consolidation" as const, pointId: "point:consolidation", location: { latitude: 6.45, longitude: 3.39 } },
      { id: "stop:delivery", sequence: 2, kind: "delivery" as const, deliveryGroupId: "group:one", location: { latitude: 6.46, longitude: 3.4 } },
    ],
    active: true,
  };
}

function offerView(id: string, runnerId: string, channel: RunnerChannel): RunnerOfferView {
  return {
    id,
    tripId: "trip:last",
    runnerId,
    runnerChannel: channel,
    channelPreference: "any",
    status: "open",
    offeredAt: NOW,
    expiresAt: NOW + 600_000,
    route: route(),
    load: { deliveryGroupIds: ["group:one", "group:two"], bagCount: 4 },
    capacity: { used: 4, limit: 8, unit: "bags" },
    earningSnapshot: { contractId: `contract:${runnerId}`, runnerPayableKobo: 250_000, optimizedTrip: true },
    deliveryGroups: [{ id: "group:one" }, { id: "group:two" }],
  };
}

class AllocationFake {
  readonly offers = new Map<string, RunnerOfferView>();
  readonly outbox: Array<Record<string, unknown>> = [];
  assignment: Record<string, unknown> | null = null;
  policy: RunnerDispatchPolicy = {
    marketId: "market:a",
    leg: "last-mile",
    preferredChannel: "internal",
    gigEnabled: false,
    advantageWindowMs: 120_000,
    openWindowMs: 480_000,
  };

  constructor() {
    this.offers.set("offer:internal", offerView("offer:internal", "runner:internal", "internal"));
    this.offers.set("offer:gig", offerView("offer:gig", "runner:gig", "gig"));
  }

  readonly repository = repository({
    acceptRunnerOffer: async (actor, offerId, now) => {
      const offer = this.offers.get(offerId);
      if (!offer || offer.runnerId !== actor.id) throw new LogisticsError(404, "not-found", "Runner Offer not found");
      if (this.assignment) throw new LogisticsError(409, "offer-already-assigned", "Only the first eligible Runner acceptance can win");
      if (offer.status !== "open" || !channelMayAccept(this.policy, offer.runnerChannel, offer.offeredAt, now)) {
        throw new LogisticsError(409, "offer-not-eligible", "Runner channel or Dispatch window is not eligible");
      }
      offer.status = "accepted";
      this.assignment = { assignmentId: `assignment:${offerId}`, offerId, tripId: offer.tripId, runnerId: actor.id, status: "assigned" };
      for (const [id, candidate] of this.offers) if (id !== offerId && candidate.tripId === offer.tripId) candidate.status = "expired";
      this.outbox.push({ eventType: "logistics.runner-offer.accepted", offerId, tripId: offer.tripId });
      return this.assignment;
    },
    declineRunnerOffer: async (actor, offerId) => {
      const offer = this.offers.get(offerId);
      if (!offer || offer.runnerId !== actor.id) throw new LogisticsError(404, "not-found", "Runner Offer not found");
      if (offer.status === "rejected") return { offerId, status: "rejected", idempotent: true };
      if (offer.status !== "open") throw new LogisticsError(409, "offer-unavailable", "Offer is not open");
      offer.status = "rejected";
      this.outbox.push({ eventType: "logistics.runner-offer.declined", offerId, runnerId: actor.id });
      return { offerId, status: "rejected", idempotent: false };
    },
  });
}

class CustodyFake {
  readonly challenges = new Map<string, CustodyChallengeWrite & { consumedAt: number | null }>();
  readonly events = new Map<string, Record<string, unknown>>();
  readonly subjects: Array<Record<string, unknown>> = [];
  readonly outbox: Array<Record<string, unknown>> = [];

  readonly repository = repository({
    issueCustodyChallenge: async (_actor, challenge) => {
      this.challenges.set(challenge.id, { ...challenge, consumedAt: null });
      return { challengeId: challenge.id, action: challenge.action, subjects: challenge.subjects, issuedAt: challenge.issuedAt, expiresAt: challenge.expiresAt };
    },
    verifyCustodyChallenge: async (actor, proof, secret, now) => {
      const challenge = await this.verify(actor, proof, secret, now);
      return { challengeId: challenge.id, valid: true, consumedAt: challenge.consumedAt };
    },
    confirmCustodyChallenge: async (actor, input, secret, now) => {
      const existing = this.events.get(input.eventId);
      if (existing) return { ...existing, idempotent: true };
      const challenge = await this.verify(actor, input.proof, secret, now);
      if (input.photos.some((photo) => photo.capturedAt < challenge.issuedAt || photo.capturedAt > now)) {
        throw new LogisticsError(409, "stale-photo", "Fresh photo evidence is required");
      }
      if (input.connectivity === "online") {
        if (challenge.consumedAt !== null) throw new LogisticsError(409, "challenge-consumed", "Code is already consumed");
        challenge.consumedAt = now;
      }
      const state = input.connectivity === "online" ? "confirmed" : "pending";
      const event = {
        eventId: input.eventId,
        actorId: actor.kind === "operator" ? actor.participantId : actor.id,
        action: challenge.action,
        state,
        connectivity: input.connectivity,
        photoRefs: input.photos.map((photo) => photo.ref),
        idempotent: false,
      };
      this.events.set(input.eventId, event);
      for (const cartId of challenge.subjects.cartIds ?? []) this.subjects.push({ eventId: input.eventId, subjectType: "cart", subjectId: cartId });
      this.outbox.push({ id: input.outboxId, eventType: state === "confirmed" ? "logistics.custody.confirmed" : "logistics.custody.pending", eventId: input.eventId });
      return event;
    },
  });

  private async verify(actor: ParticipantActor | OperatorScope, proof: CustodyProofInput, secret: string, now: number) {
    const parsed = proof.kind === "qr" ? parseCustodyQrPayload(proof.payload) : null;
    const challengeId = proof.kind === "qr" ? parsed?.challengeId : proof.challengeId;
    const challenge = challengeId ? this.challenges.get(challengeId) : undefined;
    if (!challenge) throw new LogisticsError(404, "not-found", "Challenge not found");
    if (actor.kind === "participant" && actor.id !== "buyer:one" && actor.id !== "runner:one") {
      throw new LogisticsError(403, "forbidden", "Participant is not authorized");
    }
    const code = proof.kind === "qr" ? parsed!.code : proof.code;
    const valid = await custodyCodeMatches({
      secret,
      challengeId: challenge.id,
      code,
      expectedDigest: challenge.codeDigest,
      consumedAt: challenge.consumedAt,
      expiresAt: challenge.expiresAt,
      now,
    });
    if (!valid) throw new LogisticsError(409, "challenge-invalid", "Challenge is invalid, expired, or consumed");
    return challenge;
  }
}

function custodyInput(proof: CustodyProofInput, idempotencyKey = "request:one") {
  return {
    proof,
    photos: [{ ref: "r2://private/custody/fresh.jpg", capturedAt: NOW + 1_000 }],
    connectivity: "online" as const,
    idempotencyKey,
  };
}

describe("logistics service runner allocation", () => {
  it("allows only the first eligible Runner to win a multi-group Last-Mile Trip", async () => {
    const fake = new AllocationFake();
    let now = NOW + 121_000;
    fake.policy.gigEnabled = true;
    const service = new LogisticsService({ repository: fake.repository, custodySecret: SECRET, now: () => now });
    const results = await Promise.allSettled([
      service.acceptRunnerOffer(runner("runner:internal"), "offer:internal"),
      service.acceptRunnerOffer(runner("runner:gig"), "offer:gig"),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(fake.assignment).toMatchObject({ runnerId: "runner:internal", tripId: "trip:last" });
    expect(fake.outbox).toHaveLength(1);
    expect(fake.offers.get("offer:gig")?.status).toBe("expired");
    now += 1;
  });

  it("enforces the preferred two-minute window and Gig disablement", async () => {
    const fake = new AllocationFake();
    let now = NOW + 30_000;
    const service = new LogisticsService({ repository: fake.repository, now: () => now });
    await expect(service.acceptRunnerOffer(runner("runner:gig"), "offer:gig")).rejects.toMatchObject({ code: "offer-not-eligible" });
    now = NOW + 121_000;
    await expect(service.acceptRunnerOffer(runner("runner:gig"), "offer:gig")).rejects.toMatchObject({ code: "offer-not-eligible" });
    await expect(service.acceptRunnerOffer(runner("runner:internal"), "offer:internal")).resolves.toMatchObject({ status: "assigned" });
  });

  it("audits decline exactly once and makes replay idempotent", async () => {
    const fake = new AllocationFake();
    const service = new LogisticsService({ repository: fake.repository, now: () => NOW });
    await expect(service.declineRunnerOffer(runner("runner:internal"), "offer:internal")).resolves.toMatchObject({ status: "rejected", idempotent: false });
    await expect(service.declineRunnerOffer(runner("runner:internal"), "offer:internal")).resolves.toMatchObject({ status: "rejected", idempotent: true });
    expect(fake.outbox).toHaveLength(1);
    expect(fake.outbox[0]).toMatchObject({ eventType: "logistics.runner-offer.declined" });
  });

  it("exposes complete route, multiple ready groups, capacity, and one-trip earnings", () => {
    const offer = offerView("offer:internal", "runner:internal", "internal");
    expect(offer.route.geometry.coordinates).toHaveLength(2);
    expect(offer.route.stops.map((stop) => stop.sequence)).toEqual([1, 2]);
    expect(offer.deliveryGroups).toHaveLength(2);
    expect(offer.capacity).toEqual({ used: 4, limit: 8, unit: "bags" });
    expect(offer.earningSnapshot.runnerPayableKobo).toBe(250_000);
  });
});

describe("logistics service custody", () => {
  it("verifies without consuming, then atomically confirms event, subjects, outbox, and code", async () => {
    const fake = new CustodyFake();
    let now = NOW;
    const service = new LogisticsService({ repository: fake.repository, custodySecret: SECRET, now: () => now, newId: () => "fixed" });
    const issued = await service.issueParticipantCustodyChallenge(buyer(), {
      action: "delivery",
      subjects: { cartIds: ["cart:one"] },
    });
    const proof = { kind: "short-code" as const, challengeId: issued.challengeId, code: issued.code };
    now += 500;
    await expect(service.verifyParticipantCustody(buyer(), proof)).resolves.toMatchObject({ valid: true, consumedAt: null });
    now += 500;
    const confirmed = await service.confirmParticipantCustody(buyer(), custodyInput(proof));
    expect(confirmed).toMatchObject({ state: "confirmed", connectivity: "online" });
    expect(fake.challenges.get(issued.challengeId)?.consumedAt).toBe(now);
    expect(fake.events.size).toBe(1);
    expect(fake.subjects).toEqual([{ eventId: "custody-event:request:one", subjectType: "cart", subjectId: "cart:one" }]);
    expect(fake.outbox).toHaveLength(1);
    await expect(service.confirmParticipantCustody(buyer(), custodyInput(proof))).resolves.toMatchObject({ idempotent: true });
    expect(fake.outbox).toHaveLength(1);
    await expect(service.confirmParticipantCustody(buyer(), custodyInput(proof, "request:two"))).rejects.toMatchObject({ code: "challenge-invalid" });
  });

  it("supports QR and keeps offline submissions pending without consuming the code", async () => {
    const fake = new CustodyFake();
    let now = NOW;
    const service = new LogisticsService({ repository: fake.repository, custodySecret: SECRET, now: () => now });
    const issued = await service.issueParticipantCustodyChallenge(buyer(), { action: "collection", subjects: { cartIds: ["cart:one"] } });
    now += 1_000;
    const proof = { kind: "qr" as const, payload: issued.qrPayload };
    const pending = await service.confirmParticipantCustody(buyer(), { ...custodyInput(proof), connectivity: "offline" });
    expect(pending).toMatchObject({ state: "pending", connectivity: "offline" });
    expect(fake.challenges.get(issued.challengeId)?.consumedAt).toBeNull();
    expect(fake.outbox[0]).toMatchObject({ eventType: "logistics.custody.pending" });
    const confirmed = await service.confirmParticipantCustody(buyer(), {
      ...custodyInput(proof, "request:online-sync"), connectivity: "online",
    });
    expect(confirmed).toMatchObject({ state: "confirmed", connectivity: "online" });
    expect(fake.events.size).toBe(2);
    expect(fake.outbox).toHaveLength(2);
    expect(fake.challenges.get(issued.challengeId)?.consumedAt).toBe(now);
  });

  it("refuses missing configuration and stale photos instead of auto-confirming", async () => {
    const fake = new CustodyFake();
    const unconfigured = new LogisticsService({ repository: fake.repository, now: () => NOW });
    await expect(unconfigured.issueParticipantCustodyChallenge(buyer(), { action: "delivery", subjects: { cartIds: ["cart:one"] } }))
      .rejects.toMatchObject({ status: 503, code: "custody-unconfigured" });
    const service = new LogisticsService({ repository: fake.repository, custodySecret: SECRET, now: () => NOW });
    const issued = await service.issueParticipantCustodyChallenge(buyer(), { action: "delivery", subjects: { cartIds: ["cart:one"] } });
    const proof = { kind: "short-code" as const, challengeId: issued.challengeId, code: issued.code };
    await expect(service.confirmParticipantCustody(buyer(), {
      ...custodyInput(proof), photos: [{ ref: "r2://private/custody/old.jpg", capturedAt: NOW - 1 }],
    })).rejects.toMatchObject({ code: "stale-photo" });
    expect(fake.events).toHaveLength(0);
  });
});

describe("logistics service authorization, readiness, and manual finance", () => {
  it("authorizes Buyer reads and returns only the buyer-safe projection", async () => {
    const read = vi.fn(async () => ({
      deliveryGroupId: "group:one",
      status: "out-for-delivery",
      destination: { kind: "home", label: "Home", instructions: "Use your code" },
      charges: { goodsKobo: 1000, deliveryKobo: 500, totalKobo: 1500, outstandingDemurrageKobo: 0 },
      collectionAvailableFrom: null,
      prepaidStorageEndsAt: null,
      actionRequired: "none",
      updatedAt: NOW,
    }));
    const service = new LogisticsService({ repository: repository({ buyerDeliveryGroup: read }), now: () => NOW });
    const result = await service.buyerDeliveryGroup(buyer(), "group:one");
    expect(read).toHaveBeenCalledWith("buyer:one", "group:one");
    expect(JSON.stringify(result)).not.toMatch(/pallet|geometry|margin|sellerPhone|runnerPayable/);
    await expect(async () => service.buyerDeliveryGroup(runner(), "group:one")).rejects.toMatchObject({ status: 403 });
  });

  it("locks only when every durable Cart is paid and ready", async () => {
    const carts = [
      { cartId: "cart:one", paymentStatus: "paid", preparationStatus: "ready-for-collection" },
      { cartId: "cart:two", paymentStatus: "paid", preparationStatus: "ready-for-collection" },
    ];
    const lockDeliveryGroup = vi.fn(async () => {
      if (carts.length === 0 || carts.some((cart) => cart.paymentStatus !== "paid" || cart.preparationStatus !== "ready-for-collection")) {
        throw new LogisticsError(409, "group-not-ready", "Every durable Cart must be ready");
      }
      return { deliveryGroupId: "group:one", status: "locked", lockedAt: NOW, carts };
    });
    const service = new LogisticsService({ repository: repository({ lockDeliveryGroup }), now: () => NOW });
    await expect(service.lockDeliveryGroup("ops:admin", "group:one")).resolves.toMatchObject({ status: "locked" });
    carts[1]!.preparationStatus = "being-prepared";
    await expect(service.lockDeliveryGroup("ops:admin", "group:one")).rejects.toMatchObject({ code: "group-not-ready" });
  });

  it("requires external payment evidence only for consolidation and preserves write-once review", async () => {
    const reviews = new Map<string, string>();
    const reviewManualWorksheet = vi.fn(async (_actor, worksheetId: string, input: { approvalEvidenceRef: string }) => {
      const existing = reviews.get(worksheetId);
      if (existing && existing !== input.approvalEvidenceRef) throw new LogisticsError(409, "review-write-once", "Evidence is write-once");
      reviews.set(worksheetId, input.approvalEvidenceRef);
      return { worksheetId, status: "approved", providerDispatchCreated: false };
    });
    const service = new LogisticsService({ repository: repository({ reviewManualWorksheet }), now: () => NOW });
    const secondMile = ManualWorksheetSubmissionSchema.parse({
      category: "second-mile",
      calculatedAmountKobo: 50_000,
      adjustmentReason: "Reviewed discrepancy without changing the accepted payable",
      approvalReference: "approval:one",
      approvalEvidenceRef: "evidence:approval",
    });
    expect(secondMile.externalReference).toBeUndefined();
    expect(secondMile.externalEvidenceRef).toBeUndefined();
    expect(ManualWorksheetSubmissionSchema.safeParse({ ...secondMile, externalEvidenceRef: "evidence:external" }).success).toBe(false);
    await expect(service.reviewManualWorksheet("ops:finance", "worksheet:second", secondMile)).resolves.toMatchObject({ providerDispatchCreated: false });
    expect(ManualWorksheetSubmissionSchema.safeParse({ ...secondMile, category: "consolidation" }).success).toBe(false);
    const consolidation = ManualWorksheetSubmissionSchema.parse({
      ...secondMile,
      category: "consolidation",
      externalReference: "invoice:one",
      externalEvidenceRef: "evidence:payment",
    });
    await service.reviewManualWorksheet("ops:finance", "worksheet:consolidation", consolidation);
    await expect(service.reviewManualWorksheet("ops:finance", "worksheet:consolidation", { ...consolidation, approvalEvidenceRef: "evidence:replacement" }))
      .rejects.toMatchObject({ code: "review-write-once" });
    expect(ManualWorksheetSubmissionSchema.safeParse({ ...secondMile, category: "last-mile" }).success).toBe(false);
    expect(ManualWorksheetSubmissionSchema.safeParse({ ...secondMile, category: "sortation" }).success).toBe(false);
  });

  it("requires fresh, in-Market Presence and sufficient battery for Second-Mile planning", async () => {
    const presence = {
      heartbeatAt: NOW, batteryObservedAt: NOW, batteryLevel: 100, expiresAt: NOW + 60_000,
      location: { latitude: 6.5, longitude: 3.3, accuracyMeters: 1, observedAt: NOW },
    };
    const fence = { center: { latitude: 6.5, longitude: 3.3 }, radiusMeters: 1000 };
    const reader = { read: async () => presence };
    expect(await runnerPresenceAvailable(reader, "market:a", "runner:one", NOW, fence)).toBe(true);
    expect(await runnerPresenceAvailable(reader, "market:a", "runner:one", NOW + 60_001, fence)).toBe(false);
    expect(await runnerPresenceAvailable({ read: async () => ({ ...presence, batteryLevel: 49 }) }, "market:a", "runner:one", NOW, fence)).toBe(false);
    expect(await runnerPresenceAvailable({ read: async () => ({ ...presence, location: { ...presence.location, latitude: 7.5 } }) }, "market:a", "runner:one", NOW, fence)).toBe(false);
    expect(await runnerPresenceAvailable(null, "market:a", "runner:one", NOW, fence)).toBe(false);
  });

  it("requires Second-Mile weight and volume capacity and rejects legacy bag capacity", () => {
    const contract = {
      id: "contract:second", runnerId: "runner:one", leg: "second-mile", channel: "internal", active: true,
      effectiveFrom: NOW, rate: { amountKobo: 100, weightAmount: 2, weightUnitKg: 1, distanceKm: 2 }, weightCapacityKg: 20, volumeCapacityCm3: 100_000,
    };
    expect(RunnerContractMutationSchema.safeParse(contract).success).toBe(true);
    expect(RunnerContractMutationSchema.safeParse({ ...contract, weightCapacityKg: undefined }).success).toBe(false);
    expect(RunnerContractMutationSchema.safeParse({ ...contract, volumeCapacityCm3: undefined }).success).toBe(false);
    expect(RunnerContractMutationSchema.safeParse({ ...contract, bagCapacity: 5 }).success).toBe(false);
  });

});
