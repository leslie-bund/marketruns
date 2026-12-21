import { beforeAll, describe, expect, it } from "vitest";
import { MemoryCoreRegistry } from "../src/registry/memory.js";
import type { Participant, PoolSettlementAccount } from "@market-runs/proto";
import { auctionFundingRequirement, musterEvidenceDeleteAfter, normalizeShopItemName } from "@market-runs/proto";
import { ensureShopItemDictionaryEntry } from "../src/app/shop-item-dictionary.js";

const registry = new MemoryCoreRegistry();
const now = 1_800_000_000_000;
const prefix = "registry-foundation";
const participant = (id: string, role: "seller" | "runner"): Participant => ({
  id, role, displayName: id, kycStatus: "verified", idDocumentType: "nin", idDocumentHash: `hash:${id}`,
  markets: ["Balogun"], createdAt: now,
});
const poolAccount: PoolSettlementAccount = {
  id: `${prefix}:account`, poolId: `${prefix}:pool`, bankCode: "001", accountNumber: "0123456789",
  accountName: "Pool Account", resolvedAt: now, createdBy: "ops:test", createdAt: now,
};
const recipient = {
  kind: "pool", runnerKind: "internal", runnerId: `${prefix}:runner`, poolId: `${prefix}:pool`,
  poolSettlementAccount: poolAccount,
} as const;
const operationalStatus = {
  runnerId: `${prefix}:runner`, available: true, transportMode: "motorcycle", mobilityVerification: "approved",
  reputationBps: 8_000, completedRunCount: 2, currentWorkload: 0,
} as const;

beforeAll(async () => {
  await registry.saveParticipant(participant(`${prefix}:seller`, "seller"));
  await registry.saveParticipant(participant(`${prefix}:other-seller`, "seller"));
  await registry.saveParticipant(participant(`${prefix}:runner`, "runner"));
  await registry.saveParticipant(participant(`${prefix}:other-runner`, "runner"));
});

describe("MemoryCoreRegistry ADR foundation", () => {
  it("persists independent capabilities, reviewed supply records, and write-once referrals", async () => {
    await registry.saveParticipantCapability({
      participantId: `${prefix}:seller`, capability: "seller", admission: "admitted", createdAt: now, updatedAt: now,
    });
    await registry.saveParticipantCapability({
      participantId: `${prefix}:seller`, capability: "runner", admission: "admitted", runnerKind: "internal",
      suspendedAt: now + 1, suspendedBy: "ops:test", suspensionReason: "review", createdAt: now, updatedAt: now + 1,
    });
    const capabilities = await registry.participantCapabilities(`${prefix}:seller`);
    expect(capabilities).toHaveLength(2);
    expect(capabilities.find((entry) => entry.capability === "seller")?.suspendedAt).toBeUndefined();

    await registry.saveRiderAssociation({
      id: `${prefix}:association`, legalName: "Riders Ltd", contractRef: "contract:1", status: "contracted",
      contactName: "Coordinator", contactPhone: "+2348000000000", createdAt: now, updatedAt: now,
    });
    await registry.saveInternalRunnerApplication({
      id: `${prefix}:application`, participantId: `${prefix}:runner`, riderAssociationId: `${prefix}:association`,
      marketId: "Balogun", status: "approved", evidenceRefs: ["evidence:application"], submittedAt: now,
      reviewedBy: "ops:test", reviewedAt: now + 1,
    });
    await registry.saveTransportVerificationPolicy({
      marketId: "Balogun", transportMode: "motorcycle", requiresMobilityVerification: true, updatedBy: "ops:test", updatedAt: now,
    });
    await registry.saveMobilityVerification({
      participantId: `${prefix}:runner`, transportMode: "motorcycle", status: "approved", evidenceRefs: ["evidence:vehicle"],
      submittedAt: now, reviewedBy: "ops:test", reviewedAt: now, revalidationDueAt: now + 86_400_000, updatedAt: now,
    });
    const issued = await registry.issueRunnerReferralCode(`${prefix}:runner`, now);
    const otherIssued = await registry.issueRunnerReferralCode(`${prefix}:other-runner`, now);
    expect(issued.code).toMatch(/^MR-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{20}$/);
    expect(otherIssued.code).not.toBe(issued.code);
    expect(await registry.issueRunnerReferralCode(`${prefix}:runner`, now + 1)).toEqual(issued);
    expect(await registry.runnerReferralCode(issued.code)).toEqual(issued);
    expect(await registry.runnerReferralCodeForRunner(issued.runnerId)).toEqual(issued);
    expect(await registry.runnerReferralCode("MR-ABCDEFGHJKLMNPQRSTUV")).toBeNull();
    const referral = {
      sellerParticipantId: `${prefix}:seller`, referrerRunnerId: `${prefix}:runner`, referralCode: issued.code, attributedAt: now,
    };
    await registry.attributeSellerReferral(referral);
    expect(await registry.attributeSellerReferral(referral)).toEqual(referral);
    await expect(registry.attributeSellerReferral({ ...referral, referralCode: otherIssued.code, referrerRunnerId: `${prefix}:other-runner` })).rejects.toThrow("write-once");
    await expect(registry.attributeSellerReferral({
      sellerParticipantId: `${prefix}:other-seller`, referrerRunnerId: `${prefix}:other-runner`, referralCode: issued.code, attributedAt: now,
    })).rejects.toThrow("does not belong");
    expect(await registry.sellerReferral(`${prefix}:other-seller`)).toBeNull();
  });

  it("enforces one active pool and current account while preserving Runner attribution", async () => {
    await registry.saveInternalRunnerPool({
      id: `${prefix}:pool`, marketId: "Balogun", riderAssociationId: `${prefix}:association`, name: "Pool", active: true,
      approvedBy: "ops:test", approvedAt: now, createdAt: now, updatedAt: now,
    });
    await registry.saveRunnerPoolMembership({
      poolId: `${prefix}:pool`, marketId: "Balogun", runnerId: `${prefix}:runner`, active: true, joinedAt: now,
    });
    await registry.savePoolSettlementAccount(poolAccount);
    expect((await registry.activeRunnerPool("Balogun", `${prefix}:runner`))?.id).toBe(`${prefix}:pool`);
    expect(await registry.isInternalRunner("Balogun", `${prefix}:runner`)).toBe(true);
    await registry.saveInternalRunnerPool({
      id: `${prefix}:pool:2`, marketId: "Balogun", riderAssociationId: `${prefix}:association`, name: "Inactive", active: false,
      createdAt: now, updatedAt: now,
    });
    await expect(registry.saveInternalRunnerPool({
      id: `${prefix}:pool:2`, marketId: "Balogun", riderAssociationId: `${prefix}:association`, name: "Inactive", active: true,
      createdAt: now, updatedAt: now,
    })).rejects.toThrow("only one active");
  });

  it("uses relational Shop Items linked to the global dictionary", async () => {
    const tomatoes = await ensureShopItemDictionaryEntry(registry, "Fresh  Tomatoes", "test:dictionary", now);
    const rice = await ensureShopItemDictionaryEntry(registry, "Rice", "test:dictionary", now);
    const store = {
      id: `${prefix}:store`, market: "Balogun", name: "Store", sellerParticipantId: `${prefix}:seller`,
      exchangePoint: "Legacy Stall", pickupLocation: { address: "Stall 1", location: { latitude: 6.4541, longitude: 3.3947 } },
      shopItems: ["Fresh  Tomatoes"],
      shopItemRecords: [{
        id: `${prefix}:shop-item`,
        storeId: `${prefix}:store`,
        dictionaryId: tomatoes.id,
        name: tomatoes.name,
        normalizedName: tomatoes.normalizedName,
        active: true,
        createdAt: now,
        updatedAt: now,
      }],
      joinedAt: now,
    };
    await registry.saveStore(store);
    let stored = await registry.store(store.id);
    expect(stored?.shopItems).toEqual(["Fresh  Tomatoes"]);
    expect(stored?.shopItemRecords?.[0]?.normalizedName).toBe(normalizeShopItemName("Fresh  Tomatoes"));
    await registry.saveShopItem({ ...stored!.shopItemRecords![0]!, active: false, updatedAt: now + 1 });
    stored = await registry.store(store.id);
    expect(stored?.shopItems).toEqual([]);
    expect(stored?.shopItemRecords?.[0]?.active).toBe(false);

    expect((await registry.storeForSeller("balogun", `${prefix}:seller`))?.id).toBe(store.id);
    await registry.saveParticipant(participant(`${prefix}:legacy-seller`, "seller"));
    await registry.saveStore({
      id: `${prefix}:legacy-store`, market: "Balogun", name: "Legacy", sellerParticipantId: `${prefix}:legacy-seller`,
      exchangePoint: "Legacy",
      shopItems: ["Rice"],
      shopItemRecords: [{
        id: `${prefix}:legacy-shop-item`,
        storeId: `${prefix}:legacy-store`,
        dictionaryId: rice.id,
        name: rice.name,
        normalizedName: rice.normalizedName,
        active: true,
        createdAt: now,
        updatedAt: now,
      }],
      joinedAt: now,
    });
    expect((await registry.store(`${prefix}:legacy-store`))?.shopItems).toEqual(["Rice"]);
  });

  it("persists point-scoped custody, measurement, calibration, and receipt-anchored evidence", async () => {
    await registry.saveMusterPoint({
      id: `${prefix}:point`, marketId: "Balogun", name: "Point", location: { latitude: 6.4541, longitude: 3.3947 },
      partnerName: "Partner", partnerContactName: "Contact", partnerContactPhone: "+2348000000000",
      collectionInstructions: "Bring code", active: true, createdAt: now, updatedAt: now,
    });
    await expect(registry.saveMusterPoint({
      id: `${prefix}:outside`, marketId: "Balogun", name: "Outside", location: { latitude: 7, longitude: 4 },
      partnerName: "Partner", partnerContactName: "Contact", partnerContactPhone: "+2348000000000",
      collectionInstructions: "Bring code", active: true, createdAt: now, updatedAt: now,
    })).rejects.toThrow("inside");
    await registry.saveMusterPointStaffScope({
      id: `${prefix}:staff`, pointId: `${prefix}:point`, operatorId: "ops:test", active: true, scopedBy: "admin:test", createdAt: now,
    });
    const receipt = {
      runId: `${prefix}:run`, cartId: `${prefix}:cart`, pointId: `${prefix}:point`, challengeId: `${prefix}:receipt-challenge`,
      photoCaptureRef: `${prefix}:receipt-photo`, receivedByOperatorId: "ops:test", receivedAt: now,
    };
    await registry.saveMusterPointReceipt(receipt);
    await registry.saveBuyerCollection({
      runId: receipt.runId, pointId: receipt.pointId, challengeId: `${prefix}:collection-challenge`,
      photoCaptureRef: `${prefix}:collection-photo`, collectedByParticipantId: `${prefix}:seller`,
      confirmedByOperatorId: "ops:test", collectedAt: now + 1000,
    });
    await registry.saveCalibratedScale({
      id: `${prefix}:scale`, pointId: receipt.pointId, assetTag: "SCALE-1", active: true,
      calibrationDueAt: now + 100_000, createdAt: now, updatedAt: now,
    });
    await registry.appendScaleCalibration({
      id: `${prefix}:calibration`, scaleId: `${prefix}:scale`, evidenceRefs: ["evidence:calibration"],
      calibratedBy: "ops:test", calibratedAt: now, validUntil: now + 100_000,
    });
    await registry.saveMusterPointMeasurement({
      id: `${prefix}:measurement`, runId: receipt.runId, pointId: receipt.pointId,
      packages: [{ packageId: "package:1", actualWeightKg: 1.25 }], totalActualWeightKg: 1.25,
      scaleId: `${prefix}:scale`, scaleDisplayCaptureRefs: [`${prefix}:scale-photo`], measuredByOperatorId: "ops:test", measuredAt: now + 2000,
    });
    await registry.saveMusterEvidence({
      id: `${prefix}:evidence`, runId: receipt.runId, kind: "scale-display", captureRef: `${prefix}:scale-photo`,
      capturedAt: now + 2000, receiptAt: now, deleteAfter: musterEvidenceDeleteAfter(now), status: "held",
      holdReason: "dispute", heldBy: "ops:test", heldAt: now + 2000,
    });
    expect((await registry.listMusterPointMeasurements(receipt.runId))[0]?.totalActualWeightKg).toBe(1.25);
    expect((await registry.listMusterEvidence(receipt.runId))[0]?.deleteAfter).toBe(now + 90 * 86_400_000);
  });

  it("enforces binding offers, top-up-before-selection, and atomic first Muster acceptance", async () => {
    const offer = {
      id: `${prefix}:offer`, runId: `${prefix}:auction`, runnerId: `${prefix}:runner`, runnerKind: "internal",
      deliveryPriceKobo: 90_000, operationalStatus, status: "open", createdAt: now, expiresAt: now + 120_000,
    } as const;
    await registry.saveTripAuctionOffer(offer, now + 600_000);
    await expect(registry.saveTripAuctionOffer({ ...offer, id: `${prefix}:offer:2` }, now + 600_000)).rejects.toThrow("binding open offer");
    const selection = {
      runId: offer.runId, offerId: offer.id, buyerId: `${prefix}:seller`, runnerId: offer.runnerId,
      runnerKind: "internal", deliveryPriceKobo: 90_000, funding: auctionFundingRequirement(90_000, 100_000),
      recipient, selectedAt: now + 1000,
    } as const;
    await registry.saveTripAuctionSelection(selection);
    expect((await registry.tripAuctionOffer(offer.id))?.status).toBe("selected");
    const higherOffer = { ...offer, id: `${prefix}:higher-offer`, runId: `${prefix}:higher-auction`, deliveryPriceKobo: 110_000 };
    await registry.saveTripAuctionOffer(higherOffer, now + 600_000);
    await expect(registry.saveTripAuctionSelection({
      ...selection, runId: higherOffer.runId, offerId: higherOffer.id, deliveryPriceKobo: 110_000,
      funding: auctionFundingRequirement(110_000, 100_000),
    })).rejects.toThrow("top-up");

    const assignment = {
      runId: `${prefix}:muster-assignment`, marketId: "Balogun", runnerId: `${prefix}:runner`, runnerKind: "internal",
      poolId: `${prefix}:pool`, routedFloorRateKobo: 100_000, runnerDeliveryBasisKobo: 100_000, recipient, acceptedAt: now,
    } as const;
    await registry.saveMusterAssignment(assignment);
    await expect(registry.saveMusterAssignment({ ...assignment, runnerId: "runner:other" })).rejects.toThrow("first valid acceptance");
    await expect(registry.saveMusterAssignment({
      runId: `${prefix}:gig-assignment`, marketId: "Balogun", runnerId: `${prefix}:runner`, runnerKind: "gig", poolId: null,
      routedFloorRateKobo: 100_000, runnerDeliveryBasisKobo: 100_000,
      recipient: {
        kind: "participant", runnerKind: "gig", runnerId: `${prefix}:runner`,
        payoutAccount: { bankCode: "001", accountNumber: "0123456789", accountName: "Runner", verifiedAt: now },
      },
      acceptedAt: now,
    })).rejects.toThrow("disabled");
  });

  it("keeps ordinary custody staff-scoped and makes global-admin exceptions audited and replay-safe", async () => {
    const pointId = `${prefix}:exception-point`;
    const runId = `${prefix}:exception-run`;
    const adminId = "ops:global-admin";
    await registry.saveMusterPoint({
      id: pointId, marketId: "Balogun", name: "Exception Point", location: { latitude: 6.4541, longitude: 3.3947 },
      partnerName: "Partner", partnerContactName: "Contact", partnerContactPhone: "+2348000000000",
      collectionInstructions: "Bring code", active: true, createdAt: now, updatedAt: now,
    });
    const receipt = {
      runId, cartId: `${prefix}:exception-cart`, pointId, challengeId: `${prefix}:exception-receipt-challenge`,
      photoCaptureRef: `${prefix}:exception-receipt-photo`, receivedByOperatorId: adminId, receivedAt: now + 10_000,
    };
    await expect(registry.saveMusterPointReceipt(receipt)).rejects.toThrow("active point-scoped staff");
    const receiptException = { event: "receipt" as const, receipt, adminId, reason: "Global admin reviewed receipt", occurredAt: receipt.receivedAt };
    await registry.saveMusterCustodyException(receiptException);
    await registry.saveMusterCustodyException(receiptException);
    await expect(registry.saveMusterCustodyException({ ...receiptException, reason: "rewrite" })).rejects.toThrow("write-once");
    expect(await registry.musterPointReceipt(runId)).toEqual(receipt);
    expect(await registry.listMusterEvidence(runId)).toHaveLength(1);

    const collection = {
      runId, pointId, challengeId: `${prefix}:exception-collection-challenge`, photoCaptureRef: `${prefix}:exception-collection-photo`,
      collectedByParticipantId: `${prefix}:seller`, confirmedByOperatorId: adminId, collectedAt: now + 20_000,
    };
    await expect(registry.saveBuyerCollection(collection)).rejects.toThrow("active point-scoped staff");
    const collectionException = { event: "collection" as const, collection, adminId, reason: "Global admin reviewed collection", occurredAt: collection.collectedAt };
    await registry.saveMusterCustodyException(collectionException);
    await registry.saveMusterCustodyException(collectionException);
    await expect(registry.saveMusterCustodyException({
      ...collectionException,
      collection: { ...collection, challengeId: `${prefix}:replacement-challenge` },
    })).rejects.toThrow("write-once");
    await expect(registry.saveMusterCustodyException({
      ...collectionException,
      collection: { ...collection, runId: `${prefix}:missing-receipt` },
    })).rejects.toThrow("prior Muster Point Receipt");
    expect(await registry.buyerCollection(runId)).toEqual(collection);
    expect(await registry.listMusterEvidence(runId)).toHaveLength(2);
    const audits = await registry.listGovernanceAudit("muster-point", pointId);
    expect(audits).toHaveLength(2);
    expect(audits.map((entry) => entry.action)).toEqual(["muster-custody-exception", "muster-custody-exception"]);
    expect(audits[1]).toMatchObject({ actorId: adminId, occurredAt: collection.collectedAt, metadata: { runId, event: "collection", reason: collectionException.reason } });
  });

  it("replays Muster snapshots after eligibility changes and enforces pool capacity under races", async () => {
    const marketId = `${prefix}:capacity-market`;
    const otherMarketId = `${prefix}:other-market`;
    const poolId = `${prefix}:capacity-pool`;
    const otherPoolId = `${prefix}:other-pool`;
    const runnerId = `${prefix}:capacity-runner`;
    const capacityRunnerId = `${prefix}:racing-runner`;
    await registry.upsertMarket({ id: marketId, name: marketId, opensAt: "08:00", closesAt: "18:00" });
    await registry.upsertMarket({ id: otherMarketId, name: otherMarketId, opensAt: "08:00", closesAt: "18:00" });
    await registry.saveInternalRunnerPool({ id: poolId, marketId, name: "Pool", active: true, approvedBy: "ops:test", approvedAt: now, createdAt: now, updatedAt: now });
    await registry.saveInternalRunnerPool({ id: otherPoolId, marketId, name: "Other", active: false, createdAt: now, updatedAt: now });
    await registry.saveRunnerPoolMembership({ poolId, marketId, runnerId, active: true, joinedAt: now });
    const account = { ...poolAccount, id: `${prefix}:capacity-account`, poolId };
    await registry.savePoolSettlementAccount(account);
    const assignment = {
      runId: `${prefix}:replay-run`, marketId, runnerId, runnerKind: "internal", poolId,
      routedFloorRateKobo: 100_000, runnerDeliveryBasisKobo: 100_000,
      recipient: { ...recipient, runnerId, poolId, poolSettlementAccount: account }, acceptedAt: now,
    } as const;
    await registry.saveMusterAssignment(assignment);

    const results = await Promise.allSettled([
      registry.saveRunnerPoolMembership({ poolId, marketId, runnerId: capacityRunnerId, active: true, joinedAt: now }),
      registry.saveRunnerPoolMembership({ poolId: otherPoolId, marketId, runnerId: capacityRunnerId, active: true, joinedAt: now }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const winningPoolId = (await registry.runnerPoolMembership(poolId, capacityRunnerId))?.active ? poolId : otherPoolId;
    await expect(registry.saveRunnerPoolMembership({
      poolId: winningPoolId === poolId ? otherPoolId : poolId, marketId, runnerId: capacityRunnerId, active: true, joinedAt: now + 1,
    })).rejects.toThrow("active pool");
    expect((await registry.activeRunnerPool(marketId, capacityRunnerId))?.id ?? null).toBe(winningPoolId === poolId ? poolId : null);

    const otherPool = `${prefix}:other-market-pool`;
    await registry.saveInternalRunnerPool({ id: otherPool, marketId: otherMarketId, name: "Other Market", active: true, createdAt: now, updatedAt: now });
    await registry.saveRunnerPoolMembership({ poolId: otherPool, marketId: otherMarketId, runnerId: capacityRunnerId, active: true, joinedAt: now });
    expect((await registry.activeRunnerPool(otherMarketId, capacityRunnerId))?.id).toBe(otherPool);
    expect((await registry.activeRunnerPool(marketId, capacityRunnerId))?.id ?? null).toBe(winningPoolId === poolId ? poolId : null);

    await registry.saveRunnerPoolMembership({ poolId, marketId, runnerId, active: false, joinedAt: now, endedAt: now + 1 });
    await registry.saveInternalRunnerPool({ id: poolId, marketId, name: "Pool", active: false, approvedBy: "ops:test", approvedAt: now, createdAt: now, updatedAt: now + 1 });
    await registry.savePoolSettlementAccount({ ...account, revokedAt: now + 1 });
    await registry.saveMusterAssignment(assignment);
    expect(await registry.musterAssignment(assignment.runId)).toEqual(assignment);
    await expect(registry.saveMusterAssignment({ ...assignment, routedFloorRateKobo: 1, runnerDeliveryBasisKobo: 1 })).rejects.toThrow("first valid acceptance");
  });

  it("keeps Platform Delivery Payables unpaid until write-once evidence resolution", async () => {
    const payable = {
      id: `${prefix}:payable`, settlementRecordId: `${prefix}:settlement`, runId: `${prefix}:run`, runnerId: `${prefix}:runner`,
      runnerKind: "internal", poolId: `${prefix}:pool`, recipient, amountKobo: 90_000, status: "unpaid", createdAt: now, updatedAt: now,
    } as const;
    await registry.savePlatformDeliveryPayable(payable);
    const resolution = {
      payableId: payable.id, externalReference: `${prefix}:external`, evidenceRef: "evidence:payment",
      note: "Paid externally", resolvedBy: "ops:test", resolvedAt: now + 1000,
    };
    expect((await registry.resolvePlatformDeliveryPayable(resolution)).status).toBe("resolved");
    await expect(registry.resolvePlatformDeliveryPayable({ ...resolution, evidenceRef: "evidence:other" })).rejects.toThrow("write-once");
    await registry.savePlatformDeliveryPayable(payable);
    expect((await registry.platformDeliveryPayable(payable.id))?.resolution).toEqual(resolution);
  });
});
