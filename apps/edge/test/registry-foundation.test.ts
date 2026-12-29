import { beforeAll, describe, expect, it } from "vitest";
import { MemoryCoreRegistry } from "../src/registry/memory.js";
import type { Participant, PoolSettlementAccount } from "@market-runs/proto";
import { normalizeShopItemName } from "@market-runs/proto";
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

});
