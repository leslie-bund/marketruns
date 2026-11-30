import { fetchMock, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DISPUTE_WINDOW_MS, signSessionToken } from "@market-runs/domain";
import type { RunnerKind } from "@market-runs/proto";
import { createApp } from "../src/app/app.js";
import { requestId } from "../src/app/middleware/request-id.js";
import { musterOperationRoutes } from "../src/app/routes/muster-operations.js";
import type { Env } from "../src/config/env.js";
import { acceptProduct, bindings, cartStub, internalPost, marketStub, offerProduct, postIntent, readJson, runStub, setMarketConfig, shiftTime } from "./helpers.js";
import { coreRegistry } from "../src/registry/index.js";
import { MemoryCoreRegistry } from "../src/registry/memory.js";
import { opsConsole } from "../src/ops-console/console.js";
import { STATE_KEY } from "../src/do/state.js";
import { issueMusterChallenge } from "../src/do/run/delivery-security.js";
import { defaultMarketConfig } from "../src/do/schemas.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const FLOOR = 100_000;
const GOODS = 80_000;

interface Fixture {
  tag: string;
  market: string;
  buyerId: string;
  runId: string;
  pointId: string;
}

function fixture(tag: string): Fixture {
  return { tag, market: `market-${tag}`, buyerId: `buyer-${tag}`, runId: `run:cart:${tag}:${`buyer-${tag}`}`, pointId: `point-${tag}` };
}

async function base(kase: Fixture) {
  const now = Date.now();
  const registry = coreRegistry(bindings);
  await registry.upsertMarket({
    id: kase.market,
    name: kase.market,
    opensAt: "08:00",
    closesAt: "18:00",
    geofence: { center: { latitude: 6.4541, longitude: 3.3947 }, radiusMeters: 750 },
  });
  await setMarketConfig(kase.market, { closeAt: now + 8 * 60 * 60 * 1000 });
  await registry.saveMusterPoint({
    id: kase.pointId,
    marketId: kase.market,
    name: `Point ${kase.tag}`,
    location: { latitude: 6.4542, longitude: 3.3948 },
    partnerName: "Partner",
    partnerContactName: "Point Lead",
    partnerContactPhone: "+2348000000000",
    collectionInstructions: "Check the transfer challenge and photograph the cart.",
    chargePolicyOverride: "platform",
    active: true,
    createdAt: now,
    updatedAt: now,
  });
  await registry.saveMusterPointStaffScope({
    id: `staff-${kase.tag}`,
    pointId: kase.pointId,
    operatorId: `operator-${kase.tag}`,
    active: true,
    scopedBy: "ops-admin",
    createdAt: now,
  });
}

async function runner(kase: Fixture, id: string, kind: RunnerKind = "internal", batteryLevel = 50) {
  const now = Date.now();
  const registry = coreRegistry(bindings);
  await registry.saveParticipant({
    id,
    role: "runner",
    displayName: id,
    kycStatus: "verified",
    idDocumentType: "nin",
    idDocumentHash: `test-hash-${id}`,
    markets: [kase.market],
    createdAt: now,
  });
  await registry.saveParticipantCapability({
    participantId: id,
    capability: "runner",
    admission: "admitted",
    runnerKind: kind,
    createdAt: now,
    updatedAt: now,
  });
  if (kind === "internal") {
    const poolId = `pool-${kase.tag}`;
    const associationId = `association-${kase.tag}`;
    await registry.saveRiderAssociation({
      id: associationId,
      legalName: `Association ${kase.tag}`,
      contractRef: `contract-${kase.tag}`,
      status: "contracted",
      contactName: "Coordinator",
      contactPhone: "+2348000000000",
      createdAt: now,
      updatedAt: now,
    });
    await registry.saveInternalRunnerApplication({
      id: `application-${kase.tag}-${id}`,
      participantId: id,
      riderAssociationId: associationId,
      marketId: kase.market,
      status: "approved",
      evidenceRefs: [`evidence-${kase.tag}-${id}`],
      submittedAt: now,
      reviewedBy: "ops-admin",
      reviewedAt: now,
    });
    if (!(await registry.internalRunnerPool(poolId))) {
      await registry.saveInternalRunnerPool({
        id: poolId,
        marketId: kase.market,
        riderAssociationId: associationId,
        name: poolId,
        active: true,
        approvedBy: "ops-admin",
        approvedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }
    await registry.saveRunnerPoolMembership({ poolId, marketId: kase.market, runnerId: id, active: true, joinedAt: now });
    await registry.savePoolSettlementAccount({
      id: `account-${kase.tag}`,
      poolId,
      bankCode: "044",
      accountNumber: "0000000000",
      accountName: "Test Pool",
      resolvedAt: now,
      createdBy: "ops-admin",
      createdAt: now,
    });
  }
  await telemetry(kase, id, batteryLevel, null);
}

async function telemetry(kase: Fixture, runnerId: string, batteryLevel: number, currentRunId: string | null, outside = false) {
  const now = Date.now();
  return marketStub(kase.market).fetch(internalPost("/runner/telemetry", {
    runnerId,
    marketId: kase.market,
    location: {
      latitude: outside ? 6.5 : 6.4541,
      longitude: outside ? 3.5 : 3.3947,
      observedAt: now,
      accuracyMeters: 10,
    },
    batteryLevel,
    batteryObservedAt: now,
    heartbeatAt: now,
    currentRunId,
  }, new Headers({ "x-resolved-participant-id": runnerId })));
}

async function seed(kase: Fixture, kind: "buyer-location" | "muster-point", buyerHoldKobo?: number, proposedDeliveryPriceKobo?: number) {
  const now = Date.now();
  const response = await runStub(kase.runId).fetch(internalPost("/seed", {
    run: {
      id: kase.runId,
      market: kase.market,
      status: "unassigned",
      kind,
      floorRateKobo: FLOOR,
      ...(kind === "buyer-location" ? { auctionExpiresAt: now + 10 * 60 * 1000 } : {
        deliveryPricing: {
          runnerDeliveryBasisKobo: FLOOR,
          buyerDeliveryChargeKobo: 0,
          platformDeliveryFundingKobo: FLOOR,
          deliveryMarginKobo: 10_000,
          netRunnerPayableKobo: 90_000,
        },
        musterPoint: {
          pointId: kase.pointId,
          marketId: kase.market,
          name: `Point ${kase.tag}`,
          location: { latitude: 6.4542, longitude: 3.3948 },
          chargePolicy: "platform",
          collectionInstructions: "Check the transfer challenge and photograph the cart.",
        },
      }),
      delivery: kind === "buyer-location" ? { kind: "plus-code", plusCode: "6FR5+8X Lagos" } : { kind: "muster-point", name: `Point ${kase.tag}`, musterPointId: kase.pointId },
      receiver: { kind: "buyer" },
      route: {
        distanceMeters: 2_400,
        durationSeconds: 720,
        destination: { latitude: 6.4555, longitude: 3.3966 },
        geometry: [{ latitude: 6.4541, longitude: 3.3947 }, { latitude: 6.4555, longitude: 3.3966 }],
      },
      stops: [{
        sellerName: "Seller",
        storeId: `store-${kase.tag}`,
        sellerParticipantId: `seller-${kase.tag}`,
        exchangePoint: "Stall",
        shopItems: ["Tomatoes"],
        status: "next",
        location: { latitude: 6.4542, longitude: 3.3948 },
        legDistanceMeters: 800,
        legDurationSeconds: 240,
      }],
      handoffs: [],
    },
    legs: [{ sellerId: `seller-${kase.tag}`, amountKobo: GOODS, storeId: `store-${kase.tag}` }],
    settlement: { goodsCommissionBps: 1_000, deliveryMarginKobo: 10_000 },
    buyerId: kase.buyerId,
    runnerId: null,
    ...(buyerHoldKobo !== undefined ? { buyerHoldKobo, paymentRefs: ["initial-hold"] } : {}),
    ...(proposedDeliveryPriceKobo !== undefined ? { proposedDeliveryPriceKobo } : {}),
  }));
  expect(response.status, await response.text()).toBe(200);
}

async function offer(kase: Fixture, runnerId: string, offerId: string, price = FLOOR) {
  return runStub(kase.runId).fetch(internalPost("/auction/offer", { offerId, runnerId, deliveryPriceKobo: price },
    new Headers({ "x-resolved-participant-id": runnerId, "x-resolved-participant-role": "runner" })));
}

async function select(kase: Fixture, offerId: string, buyerId = kase.buyerId, paymentRefs: string[] = []) {
  return runStub(kase.runId).fetch(internalPost("/auction/select", { offerId, buyerId, paymentRefs },
    new Headers({ "x-resolved-participant-id": buyerId, "x-resolved-participant-role": "buyer" })));
}

async function completePickup(kase: Fixture, runnerId: string) {
  const stub = runStub(kase.runId);
  expect((await stub.fetch(internalPost("/handoff/initiate", {
    handoffId: `pickup-${kase.tag}`,
    handoffType: "pickup",
    exchangePointId: "Stall",
    storeId: `store-${kase.tag}`,
    counterparty: "Seller",
  }))).status).toBe(200);
  const challengeResponse = await stub.fetch(new Request(`http://do/handoff/challenge?handoffId=pickup-${kase.tag}`));
  const challenge = String((await readJson(challengeResponse)).challenge);
  expect((await stub.fetch(internalPost("/handoff/scan", {
    type: "handoff.challenge-scanned",
    handoffId: `pickup-${kase.tag}`,
    runId: kase.runId,
    challenge,
  }))).status).toBe(409);
  expect((await stub.fetch(internalPost("/handoff/photo", {
    type: "handoff.photo-captured",
    handoffId: `pickup-${kase.tag}`,
    photoCaptureRef: `r2://archive/captures/pickup-${kase.tag}.jpg`,
  }))).status).toBe(200);
}

async function evidence(kase: Fixture, name: string, kind: "receipt" | "collection" | "scale-display", eventId: string, capturerId = `operator-${kase.tag}`) {
  const key = `evidence/runs/${kase.runId}/muster/${kind}/${eventId}/${name}.jpg`;
  await bindings.ARCHIVE_BUCKET.put(key, new Uint8Array([1, 2, 3]), {
    httpMetadata: { contentType: "image/jpeg" },
    customMetadata: {
      runId: kase.runId,
      mediaPurpose: "run-evidence",
      mediaKind: "image",
      ownerId: capturerId,
      musterPointId: kase.pointId,
      musterEvidenceKind: kind,
      musterEventId: eventId,
      capturedByOperatorId: capturerId,
    },
  });
  return `r2://archive/${key}`;
}

describe("buyer-judged Trip Auctions", () => {
  it("keeps offers private and binding, requires explicit selection, and never regresses a same-Runner replay", async () => {
    const kase = fixture("auction-privacy");
    await base(kase);
    await seed(kase, "buyer-location", undefined, 105_000);
    await runner(kase, "runner-auction-a");
    await runner(kase, "runner-auction-b");
    const created = await offer(kase, "runner-auction-a", "offer-a", 110_000);
    expect(created.status).toBe(200);
    const createdBody = await readJson(created);
    expect((createdBody.offer as { expiresAt: number; createdAt: number }).expiresAt -
      (createdBody.offer as { createdAt: number }).createdAt).toBe(120_000);
    expect((await offer(kase, "runner-auction-a", "offer-a", 110_000)).status).toBe(200);
    expect((await offer(kase, "runner-auction-a", "offer-replacement", 90_000)).status).toBe(409);
    expect((await offer(kase, "runner-auction-b", "offer-b", 95_000)).status).toBe(200);

    const buyerView = await runStub(kase.runId).fetch(new Request("http://do/auction", {
      headers: { "x-resolved-participant-id": kase.buyerId, "x-resolved-participant-role": "buyer" },
    }));
    const buyerAuction = await readJson(buyerView);
    expect(buyerAuction.pendingSelection).toBeNull();
    expect(buyerAuction.offers).toHaveLength(2);
    expect(buyerAuction.proposedPriceKobo).toBe(105_000);
    expect(buyerAuction.standingInternalOption).toEqual({ deliveryPriceKobo: FLOOR, requiresBuyerSelection: true });
    const runnerView = await runStub(kase.runId).fetch(new Request("http://do/auction", {
      headers: { "x-resolved-participant-id": "runner-auction-a", "x-resolved-participant-role": "runner" },
    }));
    const runnerAuction = await readJson(runnerView);
    expect(runnerAuction.offers).toHaveLength(1);
    expect(runnerAuction).not.toHaveProperty("pendingSelection");
    expect(JSON.stringify(buyerAuction)).not.toContain("accountNumber");
    const internalRead = await marketStub(kase.market).fetch(internalPost("/runner/eligibility", {
      runnerId: "runner-auction-a",
      runId: kase.runId,
      destination: "buyer-location",
    }, new Headers({
      "x-resolved-participant-id": "runner-auction-a",
      "x-resolved-participant-role": "runner",
      "x-resolved-participant-source": "session",
    })));
    expect(internalRead.status).toBe(404);
    expect(await internalRead.text()).not.toContain("accountNumber");

    expect((await select(kase, "offer-b", "buyer-stranger")).status).toBe(403);
    expect((await select(kase, "offer-b")).status).toBe(200);
    const selectedOffer = await coreRegistry(bindings).tripAuctionOffer("offer-b");
    const selectedReplay = await offer(kase, "runner-auction-b", "offer-b", 95_000);
    expect(selectedReplay.status).toBe(200);
    expect((await readJson(selectedReplay)).offer).toEqual(selectedOffer);
    const assigned = await readJson(await runStub(kase.runId).fetch(new Request("http://do/")));
    expect((assigned.run as { status: string; runnerId: string; runnerPoolId: string }).status).toBe("assigned");
    expect((assigned.run as { runnerId: string }).runnerId).toBe("runner-auction-b");
    expect((assigned.run as { runnerPoolId: string }).runnerPoolId).toBe("pool-auction-privacy");
    expect(JSON.stringify(assigned)).not.toContain("accountNumber");

    await completePickup(kase, "runner-auction-b");
    const replay = await runStub(kase.runId).fetch(internalPost("/claim", { participantId: "runner-auction-b" }));
    expect(replay.status).toBe(200);
    expect(((await readJson(replay)).run as { status: string }).status).toBe("delivering");

    const second = fixture("auction-active-run");
    await base(second);
    await seed(second, "buyer-location");
    await runner(second, "runner-auction-b");
    const blocked = await offer(second, "runner-auction-b", "offer-active-run");
    expect(blocked.status).toBe(409);
    const blockedBody = await readJson(blocked);
    expect(JSON.stringify(blockedBody)).toMatch(/active[- ]run/i);
  });

  it("reconciles a missing live_runs row from the seeded Run before first offer and selection", async () => {
    const kase = fixture("auction-missing-live-index");
    await base(kase);
    const sent = vi.spyOn(bindings.ARCHIVE_QUEUE, "send");
    await seed(kase, "buyer-location");
    await runner(kase, "runner-missing-live-index");

    expect((await offer(kase, "runner-missing-live-index", "offer-missing-live-index")).status).toBe(200);
    let starts = sent.mock.calls.map(([body]) => JSON.parse(String(body)) as Record<string, any>)
      .filter((event) => event.type === "run.started");
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({
      runId: kase.runId, status: "unassigned", runnerId: null,
      buyerId: kase.buyerId, storeIds: [`store-${kase.tag}`], auctionExpiresAt: expect.any(Number),
    });

    expect((await select(kase, "offer-missing-live-index")).status).toBe(200);
    starts = sent.mock.calls.map(([body]) => JSON.parse(String(body)) as Record<string, any>)
      .filter((event) => event.type === "run.started");
    expect(starts.at(-1)).toMatchObject({ runId: kase.runId, status: "assigned", runnerId: "runner-missing-live-index" });
    expect(new Set(starts.map((event) => event.runId))).toEqual(new Set([kase.runId]));
    sent.mockRestore();
  });

  it("holds higher-price selection pending verified top-up and passes lower-price over-hold to Settlement", async () => {
    const higher = fixture("auction-topup");
    await base(higher);
    await seed(higher, "buyer-location", GOODS + FLOOR);
    await runner(higher, "runner-topup");
    expect((await offer(higher, "runner-topup", "offer-topup", 120_000)).status).toBe(200);
    const pending = await select(higher, "offer-topup");
    expect(pending.status).toBe(409);
    const pendingBody = await readJson(pending);
    expect(pendingBody.error).toBe("payment-top-up-required");
    expect(pendingBody.funding).toMatchObject({ requiredTopUpKobo: 20_000, overHoldKobo: 0 });
    expect(await coreRegistry(bindings).tripAuctionSelection(higher.runId)).toBeNull();
    const pendingView = await readJson(await runStub(higher.runId).fetch(new Request("http://do/auction", {
      headers: { "x-resolved-participant-id": higher.buyerId, "x-resolved-participant-role": "buyer" },
    })));
    expect(pendingView.pendingSelection).toEqual({
      offerId: "offer-topup",
      funding: { selectedPriceKobo: 120_000, heldDeliveryKobo: FLOOR, requiredTopUpKobo: 20_000, overHoldKobo: 0 },
    });

    fetchMock.activate();
    fetchMock.disableNetConnect();
    try {
      const pool = fetchMock.get("http://localhost:8790");
      pool.intercept({ path: "/payments/holds/topup-ref", method: "GET" }).reply(200, JSON.stringify({
        id: "hold-topup",
        txRef: "topup-ref",
        providerTxId: "provider-topup",
        cartId: `cart:${higher.tag}:${higher.buyerId}`,
        runId: null,
        buyerId: higher.buyerId,
        amountKobo: 20_000,
        paymentMethod: "card",
        status: "held",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }), { headers: { "content-type": "application/json" } });
      pool.intercept({ path: "/payments/holds/topup-ref/bind", method: "POST" }).reply(200, JSON.stringify({ status: "bound" }));
      const selected = await select(higher, "offer-topup", higher.buyerId, ["topup-ref"]);
      expect(selected.status, await selected.text()).toBe(200);
      const selection = await coreRegistry(bindings).tripAuctionSelection(higher.runId);
      expect(selection?.funding).toMatchObject({ heldDeliveryKobo: 120_000, requiredTopUpKobo: 0, overHoldKobo: 0 });
      const completedView = await readJson(await runStub(higher.runId).fetch(new Request("http://do/auction", {
        headers: { "x-resolved-participant-id": higher.buyerId, "x-resolved-participant-role": "buyer" },
      })));
      expect(completedView.pendingSelection).toBeNull();
      const runnerPendingView = await readJson(await runStub(higher.runId).fetch(new Request("http://do/auction", {
        headers: { "x-resolved-participant-id": "runner-topup", "x-resolved-participant-role": "runner" },
      })));
      expect(runnerPendingView).not.toHaveProperty("pendingSelection");
      expect(JSON.stringify(runnerPendingView)).not.toContain("accountNumber");
      await runInDurableObject(runStub(higher.runId), async (_instance, state) => {
        expect((await state.storage.get<{ buyerHoldKobo: number }>(STATE_KEY))?.buyerHoldKobo).toBe(GOODS + 120_000);
      });
    } finally {
      fetchMock.deactivate();
    }

    const lower = fixture("auction-overhold");
    await base(lower);
    await seed(lower, "buyer-location", GOODS + FLOOR);
    await runInDurableObject(runStub(lower.runId), async (instance) => {
      const env = (instance as unknown as { env: Env }).env;
      env.PAYMENTS_INTERNAL_TOKEN = "auction-overhold-reconciliation-token";
      env.PAYMENTS_SERVICE = {
        fetch: async () => Response.json({
          items: [{
            id: "hold:initial-hold", txRef: "initial-hold", providerTxId: "provider:initial-hold",
            cartId: `cart:${lower.tag}:${lower.buyerId}`, runId: lower.runId, buyerId: lower.buyerId,
            amountKobo: GOODS + FLOOR, paymentMethod: "card", status: "held", createdAt: Date.now(), updatedAt: Date.now(),
          }],
          total: 1, limit: 200, offset: 0,
        }),
      } as Fetcher;
    });
    await runner(lower, "runner-lower");
    expect((await offer(lower, "runner-lower", "offer-lower", 80_000)).status).toBe(200);
    const selected = await select(lower, "offer-lower");
    expect(selected.status).toBe(200);
    expect((await readJson(selected)).funding).toMatchObject({ requiredTopUpKobo: 0, overHoldKobo: 20_000 });
    const sent = vi.spyOn(bindings.ARCHIVE_QUEUE, "sendBatch");
    const settled = await runStub(lower.runId).fetch(internalPost("/ops/settle", { mode: "completed" }));
    expect(settled.status).toBe(200);
    const released = (await readJson(settled)).settlement as { buyerRefundKobo: number; runnerKobo: number; inputs: Record<string, unknown> };
    expect(released.buyerRefundKobo).toBe(20_000);
    expect(released.runnerKobo).toBe(70_000);
    expect(released.inputs).toMatchObject({ runnerDeliveryBasisKobo: 80_000, buyerDeliveryChargeKobo: 80_000, platformDeliveryFundingKobo: 0 });
    const queued = sent.mock.calls.flatMap(([messages]) => messages).map((entry) => JSON.parse(String(entry.body)) as { type: string; inputs?: Record<string, unknown>; excessHoldRefundKobo?: number });
    expect(queued.map((event) => event.type)).toEqual(["run.retired", "settlement.released"]);
    expect(queued[1]?.inputs?.buyerHoldKobo).toBe(GOODS + FLOOR);
    expect(queued[1]?.excessHoldRefundKobo).toBe(20_000);
    sent.mockRestore();
  });

  it("does not bind an over-large top-up for a higher selection", async () => {
    const kase = fixture("auction-exact-topup");
    await base(kase);
    await seed(kase, "buyer-location", GOODS + FLOOR);
    await runner(kase, "runner-exact-topup");
    expect((await offer(kase, "runner-exact-topup", "offer-exact-topup", 120_000)).status).toBe(200);
    fetchMock.activate();
    fetchMock.disableNetConnect();
    try {
      fetchMock.get("http://localhost:8790")
        .intercept({ path: "/payments/holds/overlarge-topup", method: "GET" })
        .reply(200, JSON.stringify({
          id: "hold-overlarge", txRef: "overlarge-topup", providerTxId: "provider-overlarge",
          cartId: `cart:${kase.tag}:${kase.buyerId}`, runId: null, buyerId: kase.buyerId,
          amountKobo: 25_000, paymentMethod: "card", status: "held", createdAt: Date.now(), updatedAt: Date.now(),
        }), { headers: { "content-type": "application/json" } });
      const selected = await select(kase, "offer-exact-topup", kase.buyerId, ["overlarge-topup"]);
      expect(selected.status).toBe(409);
      expect(await readJson(selected)).toMatchObject({ error: "payment-top-up-exact-required", exactTopUpKobo: 20_000 });
      expect(await coreRegistry(bindings).tripAuctionSelection(kase.runId)).toBeNull();
      const current = await readJson(await runStub(kase.runId).fetch(new Request("http://do/")));
      expect(current.run).toMatchObject({ status: "unassigned" });
      expect((current.run as { runnerId?: string }).runnerId).toBeUndefined();
    } finally {
      fetchMock.deactivate();
    }
  });

  it("refunds a bound top-up and releases capacity when recipient resolution fails after reservation", async () => {
    const kase = fixture("auction-bound-topup-expiry");
    await base(kase);
    await seed(kase, "buyer-location", GOODS + FLOOR);
    const runnerId = "runner-bound-topup-expiry";
    await runner(kase, runnerId, "gig");
    await runner(kase, "runner-bound-topup-later");

    let recipientFails = false;
    const paymentsService = {
      fetch: async (input: Request | URL) => {
        const request = input instanceof Request ? input : new Request(input);
        const path = new URL(request.url).pathname;
        if (path === `/payments/payout-accounts/${runnerId}/recipient`) {
          if (recipientFails) return Response.json({ error: "recipient-store-unavailable" }, { status: 503 });
          return Response.json({
            kind: "participant", runnerKind: "gig", runnerId,
            payoutAccount: { bankCode: "044", accountNumber: "0690000031", accountName: "Gig Runner", verifiedAt: Date.now() },
          });
        }
        if (path === "/payments/holds/bound-topup-expiry" && request.method === "GET") {
          return Response.json({
            id: "hold-bound-topup-expiry", txRef: "bound-topup-expiry", providerTxId: "provider-bound-topup-expiry",
            cartId: `cart:${kase.tag}:${kase.buyerId}`, runId: null, buyerId: kase.buyerId,
            amountKobo: 20_000, paymentMethod: "card", status: "held", createdAt: Date.now(), updatedAt: Date.now(),
          });
        }
        if (path === "/payments/holds/bound-topup-expiry/bind" && request.method === "POST") {
          return Response.json({ status: "bound" });
        }
        if (path === "/payments/holds" && request.method === "GET") {
          const hold = (txRef: string, amountKobo: number) => ({
            id: `hold:${txRef}`, txRef, providerTxId: `provider:${txRef}`,
            cartId: `cart:${kase.tag}:${kase.buyerId}`, runId: kase.runId, buyerId: kase.buyerId,
            amountKobo, paymentMethod: "card", status: "held", createdAt: Date.now(), updatedAt: Date.now(),
          });
          return Response.json({ items: [hold("initial-hold", GOODS + FLOOR), hold("bound-topup-expiry", 20_000)], total: 2, limit: 200, offset: 0 });
        }
        return Response.json({ error: "unexpected-payments-call", path }, { status: 404 });
      },
    } as Fetcher;
    await runInDurableObject(runStub(kase.runId), async (instance) => {
      const env = (instance as unknown as { env: Env }).env;
      env.PAYMENTS_SERVICE = paymentsService;
      env.PAYMENTS_INTERNAL_TOKEN = "auction-bound-topup-test-token";
    });

    expect((await offer(kase, runnerId, "offer-bound-topup-expiry", FLOOR + 20_000)).status).toBe(200);
    recipientFails = true;
    const refused = await select(kase, "offer-bound-topup-expiry", kase.buyerId, ["bound-topup-expiry"]);
    expect(refused.status).toBe(502);
    const failedView = await readJson(await runStub(kase.runId).fetch(new Request("http://do/auction", {
      headers: { "x-resolved-participant-id": kase.buyerId, "x-resolved-participant-role": "buyer" },
    })));
    expect(failedView.pendingSelection).toBeNull();

    const capacity = await readJson(await marketStub("runner-assignments").fetch(new Request(
      `http://do/runner/status?runnerId=${encodeURIComponent(runnerId)}`,
    )));
    expect(capacity.activeRunId).toBeNull();
    await runInDurableObject(runStub(kase.runId), async (_instance, state) => {
      const stored = await state.storage.get<{
        buyerHoldKobo?: number;
        pendingAuctionOfferId?: string;
        auctionTopUps?: Record<string, number>;
      }>(STATE_KEY);
      expect(stored).toMatchObject({
        buyerHoldKobo: GOODS + FLOOR + 20_000,
        auctionTopUps: { "bound-topup-expiry": 20_000 },
      });
      expect(stored?.pendingAuctionOfferId).toBeUndefined();
    });

    expect((await offer(kase, "runner-bound-topup-later", "offer-bound-topup-later", FLOOR + 40_000)).status).toBe(200);
    expect((await select(kase, "offer-bound-topup-later")).status).toBe(409);
    const remountedWithTopUp = await readJson(await runStub(kase.runId).fetch(new Request("http://do/auction", {
      headers: { "x-resolved-participant-id": kase.buyerId, "x-resolved-participant-role": "buyer" },
    })));
    expect(remountedWithTopUp.pendingSelection).toEqual({
      offerId: "offer-bound-topup-later",
      funding: { selectedPriceKobo: FLOOR + 40_000, heldDeliveryKobo: FLOOR + 20_000, requiredTopUpKobo: 20_000, overHoldKobo: 0 },
    });

    const sent = vi.spyOn(bindings.ARCHIVE_QUEUE, "sendBatch");
    await shiftTime(runStub(kase.runId), 10 * 60 * 1000 + 1);
    expect(await runDurableObjectAlarm(runStub(kase.runId))).toBe(true);
    const events = sent.mock.calls.flatMap(([messages]) => messages).map((entry) => JSON.parse(String(entry.body)) as Record<string, any>);
    expect(events.find((event) => event.type === "run.retired")).toMatchObject({
      status: "expired", buyerRefundKobo: GOODS + FLOOR + 20_000,
    });
    expect(events.find((event) => event.type === "settlement.released")).toMatchObject({
      mode: "expired", buyerRefundKobo: GOODS + FLOOR + 20_000,
      inputs: { buyerHoldKobo: GOODS + FLOOR + 20_000 },
    });
    sent.mockRestore();
  });

  it("reconciles a committed top-up whose bind response was lost into expired Settlement and its queue replay", async () => {
    const kase = fixture("auction-lost-bind-expiry");
    await base(kase);
    await seed(kase, "buyer-location", GOODS + FLOOR);
    const runnerId = "runner-lost-bind-expiry";
    await runner(kase, runnerId);
    let bound = false;
    let reconciliationReads = 0;
    const hold = (txRef: string, amountKobo: number) => ({
      id: `hold:${txRef}`, txRef, providerTxId: `provider:${txRef}`,
      cartId: `cart:${kase.tag}:${kase.buyerId}`, runId: kase.runId, buyerId: kase.buyerId,
      amountKobo, paymentMethod: "card", status: "held", createdAt: Date.now(), updatedAt: Date.now(),
    });
    const paymentsService = {
      fetch: async (input: Request | URL) => {
        const request = input instanceof Request ? input : new Request(input);
        const url = new URL(request.url);
        if (url.pathname === "/payments/holds/lost-bind-topup" && request.method === "GET") {
          return Response.json({ ...hold("lost-bind-topup", 20_000), runId: bound ? kase.runId : null });
        }
        if (url.pathname === "/payments/holds/lost-bind-topup/bind" && request.method === "POST") {
          bound = true;
          return Response.json({ error: "response-lost-after-commit" }, { status: 503 });
        }
        if (url.pathname === "/payments/holds" && url.searchParams.get("runId") === kase.runId) {
          reconciliationReads += 1;
          return Response.json({
            items: [hold("initial-hold", GOODS + FLOOR), hold("lost-bind-topup", 20_000)],
            total: 2, limit: 100, offset: 0,
          });
        }
        return Response.json({ error: "unexpected-payments-call", path: url.pathname }, { status: 404 });
      },
    } as Fetcher;
    await runInDurableObject(runStub(kase.runId), async (instance) => {
      const env = (instance as unknown as { env: Env }).env;
      env.PAYMENTS_SERVICE = paymentsService;
      env.PAYMENTS_INTERNAL_TOKEN = "auction-lost-bind-expiry-token";
    });

    expect((await offer(kase, runnerId, "offer-lost-bind-expiry", FLOOR + 20_000)).status).toBe(200);
    const lost = await select(kase, "offer-lost-bind-expiry", kase.buyerId, ["lost-bind-topup"]);
    expect(lost.status, await lost.text()).toBe(409);
    const sent = vi.spyOn(bindings.ARCHIVE_QUEUE, "sendBatch");
    await shiftTime(runStub(kase.runId), 10 * 60 * 1000 + 1);
    expect(await runDurableObjectAlarm(runStub(kase.runId))).toBe(true);

    const events = sent.mock.calls.flatMap(([messages]) => messages).map((entry) => JSON.parse(String(entry.body)) as Record<string, any>);
    expect(reconciliationReads).toBe(1);
    expect(events.find((event) => event.type === "settlement.released")).toMatchObject({
      mode: "expired", buyerRefundKobo: GOODS + FLOOR + 20_000,
      inputs: { buyerHoldKobo: GOODS + FLOOR + 20_000 },
    });
    expect(await runDurableObjectAlarm(runStub(kase.runId))).toBe(false);
    expect(sent).toHaveBeenCalledTimes(1);
    sent.mockRestore();
  });

  it("recovers a committed top-up on selection retry without a second bind", async () => {
    const kase = fixture("auction-lost-bind-retry");
    await base(kase);
    await seed(kase, "buyer-location", GOODS + FLOOR);
    const runnerId = "runner-lost-bind-retry";
    await runner(kase, runnerId);
    let bound = false;
    let bindCalls = 0;
    const paymentsService = {
      fetch: async (input: Request | URL) => {
        const request = input instanceof Request ? input : new Request(input);
        const path = new URL(request.url).pathname;
        if (path === "/payments/holds/lost-bind-retry" && request.method === "GET") {
          return Response.json({
            id: "hold-lost-bind-retry", txRef: "lost-bind-retry", providerTxId: "provider-lost-bind-retry",
            cartId: `cart:${kase.tag}:${kase.buyerId}`, runId: bound ? kase.runId : null, buyerId: kase.buyerId,
            amountKobo: 20_000, paymentMethod: "card", status: "held", createdAt: Date.now(), updatedAt: Date.now(),
          });
        }
        if (path === "/payments/holds/lost-bind-retry/bind" && request.method === "POST") {
          bindCalls += 1;
          bound = true;
          return Response.json({ status: bindCalls === 1 ? "response-lost" : "already-bound" }, { status: bindCalls === 1 ? 503 : 200 });
        }
        return Response.json({ error: "unexpected-payments-call", path }, { status: 404 });
      },
    } as Fetcher;
    await runInDurableObject(runStub(kase.runId), async (instance) => {
      const env = (instance as unknown as { env: Env }).env;
      env.PAYMENTS_SERVICE = paymentsService;
      env.PAYMENTS_INTERNAL_TOKEN = "auction-lost-bind-retry-token";
    });
    expect((await offer(kase, runnerId, "offer-lost-bind-retry", FLOOR + 20_000)).status).toBe(200);
    expect((await select(kase, "offer-lost-bind-retry", kase.buyerId, ["lost-bind-retry"])).status).toBe(409);

    const retried = await select(kase, "offer-lost-bind-retry", kase.buyerId, ["lost-bind-retry"]);
    expect(retried.status, await retried.text()).toBe(200);
    expect(bindCalls).toBe(1);
    await runInDurableObject(runStub(kase.runId), async (_instance, state) => {
      expect((await state.storage.get<{ buyerHoldKobo?: number }>(STATE_KEY))?.buyerHoldKobo).toBe(GOODS + FLOOR + 20_000);
    });
  });

  it("allows a lower-priced alternative after a bound top-up and treats the old top-up as refundable over-hold", async () => {
    const kase = fixture("auction-lower-after-bound");
    await base(kase);
    await seed(kase, "buyer-location", GOODS + FLOOR);
    const runnerId = "runner-lower-after-bound";
    await runner(kase, runnerId, "gig");
    await runner(kase, "runner-lower-alternative");
    let recipientFails = false;
    const paymentsService = {
      fetch: async (input: Request | URL) => {
        const request = input instanceof Request ? input : new Request(input);
        const path = new URL(request.url).pathname;
        if (path === `/payments/payout-accounts/${runnerId}/recipient`) {
          if (recipientFails) return Response.json({ error: "recipient-store-unavailable" }, { status: 503 });
          return Response.json({
            kind: "participant", runnerKind: "gig", runnerId,
            payoutAccount: { bankCode: "044", accountNumber: "0690000031", accountName: "Gig Runner", verifiedAt: Date.now() },
          });
        }
        if (path === "/payments/holds/lower-after-bound" && request.method === "GET") {
          return Response.json({
            id: "hold-lower-after-bound", txRef: "lower-after-bound", providerTxId: "provider-lower-after-bound",
            cartId: `cart:${kase.tag}:${kase.buyerId}`, runId: null, buyerId: kase.buyerId,
            amountKobo: 20_000, paymentMethod: "card", status: "held", createdAt: Date.now(), updatedAt: Date.now(),
          });
        }
        if (path === "/payments/holds/lower-after-bound/bind" && request.method === "POST") {
          return Response.json({ status: "bound" });
        }
        return Response.json({ error: "unexpected-payments-call", path }, { status: 404 });
      },
    } as Fetcher;
    await runInDurableObject(runStub(kase.runId), async (instance) => {
      const env = (instance as unknown as { env: Env }).env;
      env.PAYMENTS_SERVICE = paymentsService;
      env.PAYMENTS_INTERNAL_TOKEN = "auction-lower-after-bound-token";
    });
    expect((await offer(kase, runnerId, "offer-lower-after-bound", FLOOR + 20_000)).status).toBe(200);
    expect((await offer(kase, "runner-lower-alternative", "offer-lower-alternative", FLOOR - 20_000)).status).toBe(200);
    recipientFails = true;
    expect((await select(kase, "offer-lower-after-bound", kase.buyerId, ["lower-after-bound"])).status).toBe(502);

    const selected = await select(kase, "offer-lower-alternative");
    expect(selected.status, await selected.text()).toBe(200);
    expect(await coreRegistry(bindings).tripAuctionSelection(kase.runId)).toMatchObject({
      runnerId: "runner-lower-alternative",
      deliveryPriceKobo: FLOOR - 20_000,
      funding: { heldDeliveryKobo: FLOOR + 20_000, requiredTopUpKobo: 0, overHoldKobo: 40_000 },
    });
    await runInDurableObject(runStub(kase.runId), async (_instance, state) => {
      expect((await state.storage.get<{ buyerHoldKobo?: number }>(STATE_KEY))?.buyerHoldKobo).toBe(GOODS + FLOOR + 20_000);
    });
  });

  it("lets a valid offer directly replace an abandoned pending selection", async () => {
    const kase = fixture("auction-direct-pending-switch");
    await base(kase);
    await seed(kase, "buyer-location", GOODS + FLOOR);
    await runner(kase, "runner-direct-pending-a");
    await runner(kase, "runner-direct-pending-b");
    expect((await offer(kase, "runner-direct-pending-a", "offer-direct-pending-a", FLOOR + 20_000)).status).toBe(200);
    expect((await offer(kase, "runner-direct-pending-b", "offer-direct-pending-b", FLOOR)).status).toBe(200);
    expect((await select(kase, "offer-direct-pending-a")).status).toBe(409);

    const selected = await select(kase, "offer-direct-pending-b");
    expect(selected.status, await selected.text()).toBe(200);
    expect(await coreRegistry(bindings).tripAuctionSelection(kase.runId)).toMatchObject({
      offerId: "offer-direct-pending-b",
      runnerId: "runner-direct-pending-b",
    });
    await runInDurableObject(runStub(kase.runId), async (_instance, state) => {
      expect((await state.storage.get<{ pendingAuctionOfferId?: string }>(STATE_KEY))?.pendingAuctionOfferId).toBeUndefined();
    });
  });

  it("clears pending selection after an exact-top-up refusal and offer expiry so a valid alternative can win", async () => {
    const kase = fixture("auction-pending-abandonment");
    await base(kase);
    await seed(kase, "buyer-location", GOODS + FLOOR);
    await runner(kase, "runner-pending-a");
    await runner(kase, "runner-pending-b");
    expect((await offer(kase, "runner-pending-a", "offer-pending-a", FLOOR + 20_000)).status).toBe(200);

    const pending = await select(kase, "offer-pending-a");
    expect(pending.status).toBe(409);
    expect((await readJson(pending)).error).toBe("payment-top-up-required");

    fetchMock.activate();
    fetchMock.disableNetConnect();
    try {
      fetchMock.get("http://localhost:8790")
        .intercept({ path: "/payments/holds/pending-overlarge", method: "GET" })
        .reply(200, JSON.stringify({
          id: "hold-pending-overlarge", txRef: "pending-overlarge", providerTxId: "provider-pending-overlarge",
          cartId: `cart:${kase.tag}:${kase.buyerId}`, runId: null, buyerId: kase.buyerId,
          amountKobo: 25_000, paymentMethod: "card", status: "held", createdAt: Date.now(), updatedAt: Date.now(),
        }), { headers: { "content-type": "application/json" } });
      const refused = await select(kase, "offer-pending-a", kase.buyerId, ["pending-overlarge"]);
      expect(refused.status).toBe(409);
      expect((await readJson(refused)).error).toBe("payment-top-up-exact-required");
      await runInDurableObject(runStub(kase.runId), async (_instance, state) => {
        expect((await state.storage.get<{ pendingAuctionOfferId?: string }>(STATE_KEY))?.pendingAuctionOfferId).toBeUndefined();
      });

      expect((await select(kase, "offer-pending-a")).status).toBe(409);
      await shiftTime(runStub(kase.runId), 120_001);
      const expiredView = await readJson(await runStub(kase.runId).fetch(new Request("http://do/auction", {
        headers: { "x-resolved-participant-id": kase.buyerId, "x-resolved-participant-role": "buyer" },
      })));
      expect(expiredView.pendingSelection).toBeNull();
      await runInDurableObject(runStub(kase.runId), async (_instance, state) => {
        expect((await state.storage.get<{ pendingAuctionOfferId?: string }>(STATE_KEY))?.pendingAuctionOfferId).toBeUndefined();
      });
      const expired = await select(kase, "offer-pending-a");
      expect(expired.status).toBe(409);
      await runInDurableObject(runStub(kase.runId), async (_instance, state) => {
        expect((await state.storage.get<{ pendingAuctionOfferId?: string }>(STATE_KEY))?.pendingAuctionOfferId).toBeUndefined();
      });

      expect((await offer(kase, "runner-pending-b", "offer-pending-b", FLOOR)).status).toBe(200);
      const selected = await select(kase, "offer-pending-b");
      expect(selected.status, await selected.text()).toBe(200);
      expect((await coreRegistry(bindings).tripAuctionSelection(kase.runId))?.runnerId).toBe("runner-pending-b");
    } finally {
      fetchMock.deactivate();
    }
  });

  it("caps production auction expiry at Market close", async () => {
    const kase = fixture("auction-close-cap");
    await base(kase);
    const now = Date.now();
    const closeAt = now + 4 * 60 * 1000;
    const geo = defaultMarketConfig(now).geo!;
    geo.exchangePoints = [{ name: `${kase.market} Market, Stall B14`, latitude: 6.4542, longitude: 3.3948 }];
    await setMarketConfig(kase.market, { closeAt, estTripMs: 0, bufferMs: 0, geo });
    const cartId = `cart:${kase.market}:${kase.buyerId}`;
    expect((await postIntent(`intent-${kase.tag}`, kase.market, kase.buyerId)).status).toBe(200);
    expect((await offerProduct(`product-${kase.tag}`, `intent-${kase.tag}`, kase.market)).status).toBe(200);
    expect((await acceptProduct(`product-${kase.tag}`, kase.buyerId)).status).toBe(200);
    await runInDurableObject(cartStub(cartId), async (instance) => {
      (instance as unknown as { env: { ALLOW_HEADER_AUTH?: string } }).env.ALLOW_HEADER_AUTH = "";
    });
    const runId = `run:${cartId}`;
    await runInDurableObject(runStub(runId), async (instance) => {
      const env = (instance as unknown as { env: { ALLOW_HEADER_AUTH?: string; IDENTITY_SESSION_SECRET?: string } }).env;
      env.ALLOW_HEADER_AUTH = "";
      env.IDENTITY_SESSION_SECRET = "auction-test-session-secret";
    });
    const checkedOut = await cartStub(cartId).fetch(internalPost("/checkout", {
      type: "checkout.requested",
      cartId,
      buyerId: kase.buyerId,
      delivery: { kind: "plus-code", plusCode: "6FR5+8X Lagos" },
      proposedDeliveryPriceKobo: 105_000,
    }));
    expect(checkedOut.status).toBe(200);
    expect((await readJson(checkedOut.clone())).proposedDeliveryPriceKobo).toBe(105_000);
    await runInDurableObject(runStub(runId), async (_instance, state) => {
      expect((await state.storage.get<{ proposedDeliveryPriceKobo?: number }>(STATE_KEY))?.proposedDeliveryPriceKobo).toBe(105_000);
    });
    const current = await readJson(await runStub(runId).fetch(new Request("http://do/")));
    expect(current.run).toMatchObject({ status: "unassigned", auctionExpiresAt: closeAt });
    expect((current.run as { runnerId?: string }).runnerId).toBeUndefined();
  });

  it("expires without a winner and archives one no-work Run and expired Settlement without proceeds", async () => {
    const kase = fixture("auction-expiry");
    await base(kase);
    await seed(kase, "buyer-location", GOODS + FLOOR);
    await runInDurableObject(runStub(kase.runId), async (instance) => {
      const env = (instance as unknown as { env: Env }).env;
      env.PAYMENTS_INTERNAL_TOKEN = "auction-expiry-reconciliation-token";
      env.PAYMENTS_SERVICE = {
        fetch: async () => Response.json({
          items: [{
            id: "hold:initial-hold", txRef: "initial-hold", providerTxId: "provider:initial-hold",
            cartId: `cart:${kase.tag}:${kase.buyerId}`, runId: kase.runId, buyerId: kase.buyerId,
            amountKobo: GOODS + FLOOR, paymentMethod: "card", status: "held", createdAt: Date.now(), updatedAt: Date.now(),
          }],
          total: 1, limit: 200, offset: 0,
        }),
      } as Fetcher;
    });
    await runner(kase, "runner-expiry");
    expect((await offer(kase, "runner-expiry", "offer-expiry")).status).toBe(200);
    const sent = vi.spyOn(bindings.ARCHIVE_QUEUE, "send");
    const batch = vi.spyOn(bindings.ARCHIVE_QUEUE, "sendBatch");
    await shiftTime(runStub(kase.runId), 10 * 60 * 1000 + 1);
    const expiredReplay = await offer(kase, "runner-expiry", "offer-expiry");
    expect(expiredReplay.status).toBe(200);
    expect((await readJson(expiredReplay)).offer).toMatchObject({ id: "offer-expiry", status: "expired" });
    expect(await runDurableObjectAlarm(runStub(kase.runId))).toBe(true);
    expect(sent).not.toHaveBeenCalled();
    const events = batch.mock.calls.flatMap(([messages]) => messages).map((entry) => JSON.parse(String(entry.body)) as Record<string, any>);
    expect(events.map((event) => event.type)).toEqual(["run.expired", "run.retired", "settlement.released"]);
    expect(events[0]).toMatchObject({ type: "run.expired", reason: "auction-expired", status: "expired" });
    expect(events[1]).toMatchObject({
      type: "run.retired", status: "expired", mode: "expired", runnerId: "runner:unassigned",
      runnerKobo: 0, platformKobo: 0, buyerRefundKobo: GOODS + FLOOR,
    });
    expect(events[2]).toMatchObject({
      type: "settlement.released", mode: "expired", runnerKobo: 0, platformKobo: 0,
      buyerRefundKobo: GOODS + FLOOR,
      inputs: { mode: "expired", buyerHoldKobo: GOODS + FLOOR },
    });
    expect(events[2].excessHoldRefundKobo).toBeUndefined();
    expect(events[2].sellers).toEqual([{ sellerId: `seller-${kase.tag}`, amountKobo: 0 }]);
    expect((await runStub(kase.runId).fetch(new Request("http://do/"))).status).toBe(404);
    const retiredReplay = await offer(kase, "runner-expiry", "offer-expiry");
    expect(retiredReplay.status).toBe(200);
    expect((await readJson(retiredReplay)).offer).toMatchObject({ id: "offer-expiry", status: "expired" });
    sent.mockRestore();
    batch.mockRestore();
  });

  it("fails closed rather than snapshotting a masked Gig payout account", async () => {
    const kase = fixture("auction-gig-recipient");
    await base(kase);
    await seed(kase, "buyer-location");
    await runner(kase, "runner-gig-recipient", "gig");
    fetchMock.activate();
    fetchMock.disableNetConnect();
    try {
      fetchMock.get("http://localhost:8790")
        .intercept({ path: "/payments/payout-accounts/runner-gig-recipient/recipient", method: "GET" })
        .reply(200, JSON.stringify({
          kind: "participant",
          runnerKind: "gig",
          runnerId: "runner-gig-recipient",
          payoutAccount: {
            bankCode: "044",
            accountNumber: "******0000",
            accountName: "Gig Runner",
            verifiedAt: Date.now(),
          },
        }), { headers: { "content-type": "application/json" } });
      const response = await offer(kase, "runner-gig-recipient", "offer-gig-recipient");
      expect(response.status).toBe(502);
      expect((await readJson(response)).error).toBe("payout-recipient-unresolved");
      expect(await coreRegistry(bindings).tripAuctionOffer("offer-gig-recipient")).toBeNull();
    } finally {
      fetchMock.deactivate();
    }
  });

  it("uses the trusted full Gig recipient for assignment without exposing it on participant reads", async () => {
    const kase = fixture("auction-gig-full-recipient");
    await base(kase);
    await seed(kase, "buyer-location");
    await runner(kase, "runner-gig-full", "gig");
    fetchMock.activate();
    fetchMock.disableNetConnect();
    try {
      fetchMock.get("http://localhost:8790")
        .intercept({ path: "/payments/payout-accounts/runner-gig-full/recipient", method: "GET" })
        .reply(200, JSON.stringify({
          kind: "participant", runnerKind: "gig", runnerId: "runner-gig-full",
          payoutAccount: { bankCode: "044", accountNumber: "0690000031", accountName: "Gig Runner", verifiedAt: Date.now() },
        }), { headers: { "content-type": "application/json" } })
        .times(2);
      expect((await offer(kase, "runner-gig-full", "offer-gig-full")).status).toBe(200);
      expect((await select(kase, "offer-gig-full")).status).toBe(200);
      const selection = await coreRegistry(bindings).tripAuctionSelection(kase.runId);
      expect(selection?.recipient).toMatchObject({ kind: "participant", payoutAccount: { accountNumber: "0690000031" } });
      const publicRun = await readJson(await runStub(kase.runId).fetch(new Request("http://do/")));
      expect(publicRun.run).toMatchObject({ status: "assigned", runnerId: "runner-gig-full", runnerKind: "gig" });
      expect(JSON.stringify(publicRun)).not.toContain("0690000031");
      const ops = new Hono<{ Bindings: Env }>();
      ops.use("*", requestId());
      ops.use("*", async (c, next) => {
        c.set("opsIdentity", { id: "ops:recipient-privacy", email: "ops@example.test", name: "Ops", role: "viewer", mustChangePassword: false });
        await next();
      });
      ops.route("/ops", opsConsole());
      const opsResponse = await ops.fetch(new Request(`http://edge/ops/api/runs/${encodeURIComponent(kase.runId)}`), bindings);
      expect(opsResponse.status, await opsResponse.clone().text()).toBe(200);
      const opsBody = await readJson(opsResponse);
      expect(opsBody.recipient).toMatchObject({ payoutAccount: { accountNumber: "******0031" } });
      expect(JSON.stringify(opsBody)).not.toContain("0690000031");
    } finally {
      fetchMock.deactivate();
    }
  });

  it("gates new work at 50% and emits deduplicated mid-Run risks without reassignment", async () => {
    const kase = fixture("runner-risk");
    await base(kase);
    await seed(kase, "buyer-location");
    await runner(kase, "runner-low", "internal", 49);
    const refused = await offer(kase, "runner-low", "offer-low");
    expect(refused.status).toBe(409);
    expect((await readJson(refused)).reasons).toContain("battery-too-low");
    await telemetry(kase, "runner-low", 50, null);
    expect((await offer(kase, "runner-low", "offer-low")).status).toBe(200);
    expect((await select(kase, "offer-low")).status).toBe(200);

    const low = await telemetry(kase, "runner-low", 49, kase.runId);
    expect((await readJson(low)).alerts).toHaveLength(1);
    expect((await readJson(await telemetry(kase, "runner-low", 48, kase.runId))).alerts).toHaveLength(0);
    const absent = await telemetry(kase, "runner-low", 48, kase.runId, true);
    expect((await readJson(absent)).alerts).toMatchObject([{ kind: "presence-lost" }]);
    expect((await readJson(await telemetry(kase, "runner-low", 48, kase.runId, true))).alerts).toHaveLength(0);
    const current = await readJson(await runStub(kase.runId).fetch(new Request("http://do/")));
    expect((current.run as { runnerId: string; status: string }).runnerId).toBe("runner-low");
    expect((current.run as { status: string }).status).toBe("assigned");
    const ops = await readJson(await runStub(kase.runId).fetch(new Request("http://do/ops")));
    expect(ops.riskAlerts).toHaveLength(2);
    const runnerRisks = await runStub(kase.runId).fetch(new Request("http://do/risks", {
      headers: { "x-resolved-participant-id": "runner-low", "x-resolved-participant-role": "runner" },
    }));
    expect((await readJson(runnerRisks)).alerts).toHaveLength(2);
    expect((await runStub(kase.runId).fetch(new Request("http://do/risks", {
      headers: { "x-resolved-participant-id": kase.buyerId, "x-resolved-participant-role": "buyer" },
    }))).status).toBe(403);
  });
});

describe("Muster checkout pricing", () => {
  it("charges the buyer goods only, seeds the actual hold, and snapshots point policy", async () => {
    const kase = fixture("muster-checkout");
    await base(kase);
    const cartId = `cart:${kase.market}:${kase.buyerId}`;
    expect((await postIntent(`intent-${kase.tag}`, kase.market, kase.buyerId)).status).toBe(200);
    expect((await offerProduct(`product-${kase.tag}`, `intent-${kase.tag}`, kase.market)).status).toBe(200);
    expect((await acceptProduct(`product-${kase.tag}`, kase.buyerId)).status).toBe(200);
    const delivery = { kind: "muster-point", name: `Point ${kase.tag}`, musterPointId: kase.pointId };
    const quoteResponse = await cartStub(cartId).fetch(internalPost("/quote", { delivery },
      new Headers({ "x-participant-id": kase.buyerId })));
    expect(quoteResponse.status).toBe(200);
    const quote = await readJson(quoteResponse);
    expect(quote).toMatchObject({
      goodsKobo: 165_000,
      deliveryKobo: 0,
      totalKobo: 165_000,
      deliveryPricing: { runnerDeliveryBasisKobo: 170_000, buyerDeliveryChargeKobo: 0, platformDeliveryFundingKobo: 170_000 },
      musterPoint: { pointId: kase.pointId, chargePolicy: "platform" },
    });

    await runInDurableObject(cartStub(cartId), async (instance) => {
      (instance as unknown as { env: { PAYMENTS_REQUIRED?: string } }).env.PAYMENTS_REQUIRED = "true";
    });
    fetchMock.activate();
    fetchMock.disableNetConnect();
    try {
      const pool = fetchMock.get("http://localhost:8790");
      pool.intercept({ path: "/payments/holds/muster-goods-only", method: "GET" }).reply(200, JSON.stringify({
        id: "hold-muster-goods-only",
        txRef: "muster-goods-only",
        providerTxId: "provider-muster-goods-only",
        cartId,
        runId: null,
        buyerId: kase.buyerId,
        amountKobo: 165_000,
        paymentMethod: "card",
        status: "held",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }), { headers: { "content-type": "application/json" } });
      pool.intercept({ path: "/payments/holds/muster-goods-only/bind", method: "POST" }).reply(200, JSON.stringify({ status: "bound" }));
      const checkedOut = await cartStub(cartId).fetch(internalPost("/checkout", {
        type: "checkout.requested",
        cartId,
        buyerId: kase.buyerId,
        delivery,
        quoteId: quote.quoteId,
        paymentRef: "muster-goods-only",
      }));
      expect(checkedOut.status).toBe(200);
      const accepted = await readJson(checkedOut);
      expect(accepted).toMatchObject({ runnerId: null, deliveryPricing: { buyerDeliveryChargeKobo: 0 }, musterPoint: { pointId: kase.pointId } });
    } finally {
      fetchMock.deactivate();
    }
    const registered = await coreRegistry(bindings).musterPoint(kase.pointId);
    await coreRegistry(bindings).saveMusterPoint({ ...registered!, chargePolicyOverride: "buyer", updatedAt: Date.now() });
    const actualRunId = `run:${cartId}`;
    const current = await readJson(await runStub(actualRunId).fetch(new Request("http://do/")));
    expect(current.run).toMatchObject({ status: "unassigned", kind: "muster-point", musterPoint: { chargePolicy: "platform" } });
    await runInDurableObject(runStub(actualRunId), async (_instance, state) => {
      expect((await state.storage.get<{ buyerHoldKobo: number }>(STATE_KEY))?.buyerHoldKobo).toBe(165_000);
    });
  });
});

describe("legacy development Runner eligibility", () => {
  it("allows the unprovisioned synthetic demo Runner to read a Muster Run without persisting governance fixtures", async () => {
    const kase = fixture("legacy-demo-runner");
    await base(kase);
    await seed(kase, "muster-point");
    const registry = coreRegistry(bindings);
    expect(await registry.participant("runner:internal")).toBeNull();
    expect(await registry.participantCapabilities("runner:internal")).toEqual([]);

    const response = await edgeRequest(`/runs/${encodeURIComponent(kase.runId)}`, {
      id: "runner:internal",
      role: "runner",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect((await readJson(response)).run).toMatchObject({
      id: kase.runId,
      kind: "muster-point",
      status: "unassigned",
    });
    expect(await registry.participant("runner:internal")).toBeNull();
    expect(await registry.participantCapabilities("runner:internal")).toEqual([]);
    expect(await registry.listInternalRunnerPools(kase.market)).toEqual([]);

    const deployed = new Proxy(bindings, {
      get: (target, property, receiver) => property === "ALLOW_HEADER_AUTH" ? "false" : Reflect.get(target, property, receiver),
    }) as Env;
    expect((await edgeRequest(`/runs/${encodeURIComponent(kase.runId)}`, {
      id: "runner:internal",
      role: "runner",
      env: deployed,
    })).status).toBe(401);
  });

  it("uses a real approved pool recipient for the legacy demo Muster assignment without a Participant or capability", async () => {
    const kase = fixture("legacy-demo-assignment");
    await base(kase);
    await seed(kase, "muster-point");
    const registry = coreRegistry(bindings);
    const now = Date.now();
    const associationId = `association-${kase.tag}`;
    const poolId = `pool-${kase.tag}`;
    await registry.saveRiderAssociation({
      id: associationId,
      legalName: "Demo Riders",
      contractRef: `contract-${kase.tag}`,
      status: "contracted",
      contactName: "Coordinator",
      contactPhone: "+2348000000000",
      createdAt: now,
      updatedAt: now,
    });
    await registry.saveInternalRunnerPool({
      id: poolId,
      marketId: kase.market,
      riderAssociationId: associationId,
      name: "Demo Internal Runners",
      active: true,
      approvedBy: "ops-admin",
      approvedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await registry.saveRunnerPoolMembership({ poolId, marketId: kase.market, runnerId: "runner:internal", active: true, joinedAt: now });
    await registry.savePoolSettlementAccount({
      id: `account-${kase.tag}`,
      poolId,
      bankCode: "044",
      accountNumber: "0690000033",
      accountName: "Demo Internal Runners",
      resolvedAt: now,
      createdBy: "ops-admin",
      createdAt: now,
    });

    const accepted = await edgeRequest(`/runs/${encodeURIComponent(kase.runId)}/muster/accept`, {
      id: "runner:internal",
      role: "runner",
      body: {},
    });
    expect(accepted.status, await accepted.text()).toBe(200);
    expect(await registry.musterAssignment(kase.runId)).toMatchObject({
      runnerId: "runner:internal",
      runnerKind: "internal",
      poolId,
      recipient: { kind: "pool", poolId, poolSettlementAccount: { accountNumber: "0690000033" } },
    });
    expect(await registry.participant("runner:internal")).toBeNull();
    expect(await registry.participantCapabilities("runner:internal")).toEqual([]);
  });
});

describe("Muster assignment, custody, and measurement", () => {
  it("uses first-valid-acceptance at Floor Rate and refuses launch Gig assignment", async () => {
    const kase = fixture("muster-assignment");
    await base(kase);
    await seed(kase, "muster-point");
    await runner(kase, "runner-muster-a");
    await runner(kase, "runner-muster-b");
    const accepted = await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId: "runner-muster-a" },
      new Headers({ "x-resolved-participant-id": "runner-muster-a" })));
    expect(accepted.status, await accepted.text()).toBe(200);
    const assignment = await coreRegistry(bindings).musterAssignment(kase.runId);
    expect(assignment).toMatchObject({ runnerId: "runner-muster-a", runnerKind: "internal", routedFloorRateKobo: FLOOR, runnerDeliveryBasisKobo: FLOOR });
    expect((await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId: "runner-muster-b" }))).status).toBe(409);
    await completePickup(kase, "runner-muster-a");
    const replay = await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId: "runner-muster-a" }));
    expect(((await readJson(replay)).run as { status: string }).status).toBe("delivering");

    const gig = fixture("muster-gig-off");
    await base(gig);
    await seed(gig, "muster-point");
    await runner(gig, "runner-gig-off", "gig");
    const refused = await runStub(gig.runId).fetch(internalPost("/muster/accept", { runnerId: "runner-gig-off" }));
    expect(refused.status).toBe(409);
    expect((await readJson(refused)).message).toContain("disabled");
  });

  it("reconciles a missing live_runs row before the first Muster assignment", async () => {
    const kase = fixture("muster-missing-live-index");
    await base(kase);
    const sent = vi.spyOn(bindings.ARCHIVE_QUEUE, "send");
    await seed(kase, "muster-point");
    await runner(kase, "runner-muster-missing-index");

    const accepted = await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId: "runner-muster-missing-index" }));
    expect(accepted.status, await accepted.text()).toBe(200);
    const starts = sent.mock.calls.map(([body]) => JSON.parse(String(body)) as Record<string, any>)
      .filter((event) => event.type === "run.started");
    expect(starts).toHaveLength(2);
    expect(starts[0]).toMatchObject({ runId: kase.runId, status: "unassigned", runnerId: null, runKind: "muster-point" });
    expect(starts[1]).toMatchObject({ runId: kase.runId, status: "assigned", runnerId: "runner-muster-missing-index" });
    expect(await coreRegistry(bindings).musterAssignment(kase.runId)).toMatchObject({ runId: kase.runId });
    sent.mockRestore();
  });

  it("retries a first assignment when the asynchronous live_runs index is briefly unavailable", async () => {
    const kase = fixture("muster-live-index-lag");
    await base(kase);
    await seed(kase, "muster-point");
    await runner(kase, "runner-muster-live-index-lag");
    const registry = coreRegistry(bindings);
    const save = vi.spyOn(MemoryCoreRegistry.prototype, "saveMusterAssignment");
    save.mockRejectedValueOnce(new Error("Muster assignment requires an unassigned Muster Point Run"));
    try {
      const accepted = await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId: "runner-muster-live-index-lag" }));
      expect(accepted.status, await accepted.text()).toBe(200);
      expect(save).toHaveBeenCalledTimes(2);
      expect(await registry.musterAssignment(kase.runId)).toMatchObject({
        runId: kase.runId, runnerId: "runner-muster-live-index-lag", runnerKind: "internal",
      });
    } finally {
      save.mockRestore();
    }
  });

  it("releases a Muster reservation on recipient refusal and permits an exact assignment retry", async () => {
    const kase = fixture("muster-reservation-refusal");
    await base(kase);
    await seed(kase, "muster-point");
    const runnerId = "runner-muster-reservation-refusal";
    await runner(kase, runnerId, "gig");
    await coreRegistry(bindings).saveMarketMusterPolicy({
      marketId: kase.market,
      defaultChargePolicy: "platform",
      gigRunnersEligible: true,
      updatedBy: "ops-admin",
      updatedAt: Date.now(),
    });

    let recipientFails = true;
    const paymentsService = {
      fetch: async (input: Request | URL) => {
        const path = new URL(input instanceof Request ? input.url : input).pathname;
        if (path !== `/payments/payout-accounts/${runnerId}/recipient`) {
          return Response.json({ error: "unexpected-payments-call", path }, { status: 404 });
        }
        if (recipientFails) return Response.json({ error: "recipient-store-unavailable" }, { status: 503 });
        return Response.json({
          kind: "participant", runnerKind: "gig", runnerId,
          payoutAccount: { bankCode: "044", accountNumber: "0690000031", accountName: "Gig Runner", verifiedAt: Date.now() },
        });
      },
    } as Fetcher;
    await runInDurableObject(runStub(kase.runId), async (instance) => {
      const env = (instance as unknown as { env: Env }).env;
      env.PAYMENTS_SERVICE = paymentsService;
      env.PAYMENTS_INTERNAL_TOKEN = "muster-reservation-test-token";
    });

    const accept = () => runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId },
      new Headers({ "x-resolved-participant-id": runnerId, "x-resolved-participant-role": "runner" })));
    expect((await accept()).status).toBe(502);
    const capacity = await readJson(await marketStub("runner-assignments").fetch(new Request(
      `http://do/runner/status?runnerId=${encodeURIComponent(runnerId)}`,
    )));
    expect(capacity.activeRunId).toBeNull();
    expect(await coreRegistry(bindings).musterAssignment(kase.runId)).toBeNull();
    expect((await readJson(await runStub(kase.runId).fetch(new Request("http://do/")))).run).toMatchObject({ status: "unassigned" });

    recipientFails = false;
    const retried = await accept();
    expect(retried.status, await retried.text()).toBe(200);
    expect(await coreRegistry(bindings).musterAssignment(kase.runId)).toMatchObject({ runId: kase.runId, runnerId });
  });

  it("releases reserved capacity when the assignment response fails validation", async () => {
    const kase = fixture("muster-assignment-bad-response");
    await base(kase);
    await seed(kase, "muster-point");
    const runnerId = "runner-assignment-bad-response";
    await runner(kase, runnerId);
    const namespace = bindings.MARKET_DO;
    const malformedAssignment = {
      idFromName: (name: string) => namespace.idFromName(name),
      get: (id: DurableObjectId) => {
        const stub = namespace.get(id);
        return {
          fetch: async (input: Request | URL, init?: RequestInit) => {
            const request = input instanceof Request ? input : new Request(input, init);
            const response = await stub.fetch(request);
            if (new URL(request.url).pathname === "/runner/assign" && response.ok) {
              return Response.json({ runnerId: "missing-required-assignment-fields" });
            }
            return response;
          },
        };
      },
    } as unknown as DurableObjectNamespace;
    await runInDurableObject(runStub(kase.runId), async (instance) => {
      (instance as unknown as { env: Env }).env.MARKET_DO = malformedAssignment;
    });

    const accepted = await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId }));
    expect(accepted.status).toBe(502);
    const capacity = await readJson(await marketStub("runner-assignments").fetch(new Request(
      `http://do/runner/status?runnerId=${encodeURIComponent(runnerId)}`,
    )));
    expect(capacity.activeRunId).toBeNull();
    expect(await coreRegistry(bindings).musterAssignment(kase.runId)).toBeNull();
  });

  it("recovers an exact Muster assignment before current eligibility and never regresses advanced Run status", async () => {
    const kase = fixture("muster-exact-recovery");
    await base(kase);
    await seed(kase, "muster-point");
    const runnerId = "runner-muster-exact-recovery";
    await runner(kase, runnerId);
    expect((await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId }))).status).toBe(200);
    const registry = coreRegistry(bindings);
    const assignment = (await registry.musterAssignment(kase.runId))!;
    const poolId = `pool-${kase.tag}`;
    const pool = (await registry.internalRunnerPool(poolId))!;
    const account = (await registry.currentPoolSettlementAccount(poolId))!;
    await registry.savePoolSettlementAccount({ ...account, revokedAt: Date.now() });
    await registry.saveInternalRunnerPool({ ...pool, active: false, updatedAt: Date.now() });

    const loseAssignmentState = async (status: "unassigned" | "delivering") => {
      await runInDurableObject(runStub(kase.runId), async (_instance, state) => {
        const stored = await state.storage.get<Record<string, any>>(STATE_KEY);
        stored!.run.status = status;
        delete stored!.runnerId;
        delete stored!.runnerKind;
        delete stored!.runnerPoolId;
        delete stored!.recipient;
        await state.storage.put(STATE_KEY, stored);
      });
      expect((await marketStub(kase.market).fetch(internalPost("/runner/release", { runnerId, runId: kase.runId }))).status).toBe(200);
    };

    await loseAssignmentState("unassigned");
    const recovered = await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId }));
    expect(recovered.status, await recovered.text()).toBe(200);
    expect((await readJson(await runStub(kase.runId).fetch(new Request("http://do/")))).run).toMatchObject({
      status: "assigned", runnerId, runnerPoolId: poolId,
    });
    expect(await registry.musterAssignment(kase.runId)).toEqual(assignment);

    await completePickup(kase, runnerId);
    await loseAssignmentState("delivering");
    const recoveredAdvanced = await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId }));
    expect(recoveredAdvanced.status, await recoveredAdvanced.text()).toBe(200);
    const advanced = await readJson(await runStub(kase.runId).fetch(new Request("http://do/")));
    expect(advanced.run).toMatchObject({ status: "delivering", runnerId, runnerKind: "internal", runnerPoolId: poolId });
    expect((advanced.run as { stops: Array<{ status: string }> }).stops).toMatchObject([{ status: "completed" }]);
    expect((await readJson(await marketStub("runner-assignments").fetch(new Request(
      `http://do/runner/status?runnerId=${encodeURIComponent(runnerId)}`,
    )))).activeRunId).toBe(kase.runId);
    expect(await registry.musterAssignment(kase.runId)).toEqual(assignment);
  });

  it("keeps collection and calibrated measurement durable after RunDO close and queues an unpaid payable for archive commit", async () => {
    const kase = fixture("muster-close");
    await base(kase);
    await seed(kase, "muster-point");
    await runner(kase, "runner-muster-close");
    expect((await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId: "runner-muster-close" }))).status).toBe(200);
    await completePickup(kase, "runner-muster-close");
    const operatorId = `operator-${kase.tag}`;
    expect((await runStub(kase.runId).fetch(new Request(`http://do/muster/receipt/challenge?operatorId=operator-stranger`))).status).toBe(403);
    const challengeResponse = await runStub(kase.runId).fetch(new Request(`http://do/muster/receipt/challenge?operatorId=${operatorId}`));
    const challenge = await readJson(challengeResponse);
    const receiptPhoto = await evidence(kase, "receipt", "receipt", String(challenge.challengeId));
    expect((await runStub(kase.runId).fetch(internalPost("/muster/receipt", {
      challengeId: challenge.challengeId,
      challenge: "invalid-challenge",
      photoCaptureRef: receiptPhoto,
      receivedByOperatorId: operatorId,
    }))).status).toBe(409);
    const received = await runStub(kase.runId).fetch(internalPost("/muster/receipt", {
      challengeId: challenge.challengeId,
      challenge: challenge.challenge,
      photoCaptureRef: receiptPhoto,
      receivedByOperatorId: operatorId,
    }));
    expect(received.status).toBe(200);
    const receivedBody = await readJson(received);
    expect((receivedBody.run as { status: string; finalDeliveryAt: number }).status).toBe("delivered");
    expect((receivedBody.run as { finalDeliveryAt: number }).finalDeliveryAt).toBe((receivedBody.receipt as { receivedAt: number }).receivedAt);
    const pendingView = await readJson(await runStub(kase.runId).fetch(new Request("http://do/muster")));
    expect(pendingView).toMatchObject({ measurementStatus: "measurement-pending" });

    const sent = vi.spyOn(bindings.ARCHIVE_QUEUE, "sendBatch");
    const notices = bindings.NOTIFICATION_QUEUE ? vi.spyOn(bindings.NOTIFICATION_QUEUE, "send") : null;
    await shiftTime(runStub(kase.runId), DISPUTE_WINDOW_MS + 1_000);
    expect(await runDurableObjectAlarm(runStub(kase.runId))).toBe(true);
    expect((await runStub(kase.runId).fetch(new Request("http://do/"))).status).toBe(404);
    const events = sent.mock.calls.flatMap(([messages]) => messages).map((entry) => JSON.parse(String(entry.body)) as Record<string, any>);
    const retired = events.find((event) => event.type === "run.retired");
    const released = events.find((event) => event.type === "settlement.released");
    expect(retired).toMatchObject({
      runKind: "muster-point",
      runnerKind: "internal",
      runnerPoolId: "pool-muster-close",
      deliveryPricing: { runnerDeliveryBasisKobo: FLOOR, buyerDeliveryChargeKobo: 0, platformDeliveryFundingKobo: FLOOR },
      platformDeliveryPayable: { amountKobo: 90_000, status: "unpaid" },
    });
    expect(released?.inputs).toMatchObject({ runnerDeliveryBasisKobo: FLOOR, buyerDeliveryChargeKobo: 0, platformDeliveryFundingKobo: FLOOR });
    expect(released).toMatchObject({
      platformDeliveryPayableKobo: 90_000,
      platformDeliveryRetainedKobo: 0,
      platformDeliveryPayable: { amountKobo: 90_000, status: "unpaid" },
    });
    expect(retired?.recipient?.poolSettlementAccount?.accountNumber).toBe("0000000000");
    expect(JSON.stringify(notices?.mock.calls ?? [])).not.toContain("0000000000");
    notices?.mockRestore();
    sent.mockRestore();
    expect(await coreRegistry(bindings).platformDeliveryPayable(`platform-delivery:${kase.runId}`)).toBeNull();

    const collectionChallenge = await readJson(await runStub(kase.runId).fetch(new Request(`http://do/muster/collection/challenge?operatorId=${operatorId}&runId=${encodeURIComponent(kase.runId)}`)));
    const collectionPhoto = await evidence(kase, "collection", "collection", String(collectionChallenge.challengeId));
    expect((await runStub(kase.runId).fetch(internalPost("/muster/collection", {
      challengeId: collectionChallenge.challengeId,
      challenge: collectionChallenge.challenge,
      photoCaptureRef: collectionPhoto,
      collectedByParticipantId: "buyer-stranger",
      confirmedByOperatorId: operatorId,
    }, new Headers({ "x-run-id": kase.runId })))).status).toBe(403);
    const collectionInput = {
      challengeId: collectionChallenge.challengeId,
      challenge: collectionChallenge.challenge,
      photoCaptureRef: collectionPhoto,
      collectedByParticipantId: kase.buyerId,
      confirmedByOperatorId: operatorId,
    };
    const collected = await runStub(kase.runId).fetch(internalPost("/muster/collection", collectionInput, new Headers({ "x-run-id": kase.runId })));
    expect(collected.status, await collected.text()).toBe(200);
    expect((await coreRegistry(bindings).buyerCollection(kase.runId))?.collectedByParticipantId).toBe(kase.buyerId);

    const now = Date.now();
    await coreRegistry(bindings).saveCalibratedScale({
      id: `scale-${kase.tag}`,
      pointId: kase.pointId,
      assetTag: "SCALE-1",
      active: true,
      calibrationDueAt: now + DAY_MS,
      createdAt: now,
      updatedAt: now,
    });
    const scalePhoto = await evidence(kase, "scale", "scale-display", `measurement-${kase.tag}`);
    const measurementInput = {
      id: `measurement-${kase.tag}`,
      pointId: kase.pointId,
      packages: [{ packageId: "package-1", actualWeightKg: 2.5 }],
      totalActualWeightKg: 2.5,
      scaleId: `scale-${kase.tag}`,
      scaleDisplayCaptureRefs: [scalePhoto],
      measuredByOperatorId: operatorId,
    };
    const measured = await runStub(kase.runId).fetch(internalPost("/muster/measurements", measurementInput, new Headers({ "x-run-id": kase.runId })));
    expect(measured.status, await measured.text()).toBe(200);
    expect((await coreRegistry(bindings).listMusterPointMeasurements(kase.runId))[0]).toMatchObject({ totalActualWeightKg: 2.5, scaleId: `scale-${kase.tag}` });
    expect(await coreRegistry(bindings).listMusterEvidence(kase.runId)).toHaveLength(3);
    expect((await readJson(await runStub(kase.runId).fetch(new Request(`http://do/muster?runId=${encodeURIComponent(kase.runId)}`)))).measurementStatus).toBe("recorded");

    const registry = coreRegistry(bindings);
    const collectionEvidence = (await registry.listMusterEvidence(kase.runId)).find((entry) => entry.kind === "collection")!;
    await registry.saveMusterEvidence({
      ...collectionEvidence,
      status: "held",
      holdReason: "custody review",
      heldBy: "ops-admin",
      heldAt: Date.now(),
    });
    const collectionReplay = await runStub(kase.runId).fetch(internalPost("/muster/collection", collectionInput, new Headers({ "x-run-id": kase.runId })));
    expect(collectionReplay.status).toBe(200);
    expect((await registry.listMusterEvidence(kase.runId)).find((entry) => entry.id === collectionEvidence.id)).toMatchObject({
      status: "held", holdReason: "custody review", heldBy: "ops-admin",
    });

    const scaleEvidence = (await registry.listMusterEvidence(kase.runId)).find((entry) => entry.kind === "scale-display")!;
    for (const status of ["deleting", "deleted"] as const) {
      await registry.saveMusterEvidence({
        ...scaleEvidence,
        status,
        ...(status === "deleted" ? { deletedAt: Date.now() } : {}),
      });
      const measurementReplay = await runStub(kase.runId).fetch(internalPost("/muster/measurements", measurementInput, new Headers({ "x-run-id": kase.runId })));
      expect(measurementReplay.status).toBe(200);
      expect((await registry.listMusterEvidence(kase.runId)).find((entry) => entry.id === scaleEvidence.id)?.status).toBe(status);
    }
  });

  it("applies admin custody exceptions only with the actual challenge, bound fresh evidence, receiver, and reason", async () => {
    const kase = fixture("muster-custody-exception");
    await base(kase);
    await seed(kase, "muster-point");
    await runner(kase, "runner-custody-exception");
    expect((await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId: "runner-custody-exception" }))).status).toBe(200);
    await completePickup(kase, "runner-custody-exception");
    const receiptChallenge = await readJson(await runStub(kase.runId).fetch(new Request(`http://do/muster/receipt/challenge?operatorId=operator-${kase.tag}`)));
    const adminId = `admin-${kase.tag}`;
    const receiptPhoto = await evidence(kase, "admin-receipt", "receipt", String(receiptChallenge.challengeId), adminId);
    const exceptionBody = {
      event: "receipt",
      pointId: kase.pointId,
      challengeId: receiptChallenge.challengeId,
      challenge: receiptChallenge.challenge,
      photoCaptureRef: receiptPhoto,
      reason: "Point staffing outage; global admin reviewed the transfer",
      operatorId: adminId,
    };
    expect((await runStub(kase.runId).fetch(internalPost("/ops/muster/custody-exception", { ...exceptionBody, reason: "" })))).toHaveProperty("status", 400);
    expect((await runStub(kase.runId).fetch(internalPost("/ops/muster/custody-exception", { ...exceptionBody, challenge: "invalid-challenge" })))).toHaveProperty("status", 409);

    const wrongKey = `captures/${kase.tag}-wrong-key.jpg`;
    await bindings.ARCHIVE_BUCKET.put(wrongKey, new Uint8Array([1]), {
      httpMetadata: { contentType: "image/jpeg" },
      customMetadata: {
        runId: kase.runId, mediaPurpose: "run-evidence", mediaKind: "image", ownerId: adminId,
        musterPointId: kase.pointId, musterEvidenceKind: "receipt", musterEventId: String(receiptChallenge.challengeId), capturedByOperatorId: adminId,
      },
    });
    expect((await runStub(kase.runId).fetch(internalPost("/ops/muster/custody-exception", {
      ...exceptionBody, photoCaptureRef: `r2://archive/${wrongKey}`,
    })))).toHaveProperty("status", 400);

    const received = await runStub(kase.runId).fetch(internalPost("/ops/muster/custody-exception", exceptionBody));
    expect(received.status, await received.text()).toBe(200);
    const receiptAudits = await coreRegistry(bindings).listGovernanceAudit("muster-point", kase.pointId);
    expect(receiptAudits.some((entry) => entry.action === "muster-custody-exception" && entry.metadata.reason === exceptionBody.reason)).toBe(true);
    expect(receiptAudits.some((entry) => entry.action === "muster-run-receipt" && entry.metadata.custodyException === true)).toBe(true);
    expect(await coreRegistry(bindings).listMusterEvidence(kase.runId)).toHaveLength(1);
    expect((await runStub(kase.runId).fetch(internalPost("/ops/muster/custody-exception", exceptionBody))).status).toBe(409);
    expect(await coreRegistry(bindings).listMusterEvidence(kase.runId)).toHaveLength(1);
    const durableReceipt = (await coreRegistry(bindings).musterPointReceipt(kase.runId))!;
    const legacyCollectionChallenge = await issueMusterChallenge(bindings, kase.runId, "collection", durableReceipt.receivedAt);
    const staleCollectionPhoto = await evidence(kase, "stale-admin-collection", "collection", legacyCollectionChallenge.challengeId, adminId);
    const collectionChallenge = await readJson(await runStub(kase.runId).fetch(new Request(`http://do/muster/collection/challenge?operatorId=operator-${kase.tag}&runId=${encodeURIComponent(kase.runId)}`)));
    expect((await runStub(kase.runId).fetch(internalPost("/ops/settle", { mode: "completed" }))).status).toBe(200);

    const staleAdminException = await runStub(kase.runId).fetch(internalPost("/ops/muster/custody-exception", {
      event: "collection",
      pointId: kase.pointId,
      challengeId: legacyCollectionChallenge.challengeId,
      challenge: legacyCollectionChallenge.challenge,
      photoCaptureRef: staleCollectionPhoto,
      reason: "A staged Receipt-derived transfer must not pass as a Collection exception",
      operatorId: adminId,
      collectedByParticipantId: kase.buyerId,
    }, new Headers({ "x-run-id": kase.runId })));
    expect(staleAdminException.status).toBe(409);
    expect(await coreRegistry(bindings).buyerCollection(kase.runId)).toBeNull();

    const collectionPhoto = await evidence(kase, "admin-collection", "collection", String(collectionChallenge.challengeId), adminId);
    const collectionBody = {
      event: "collection",
      pointId: kase.pointId,
      challengeId: collectionChallenge.challengeId,
      challenge: collectionChallenge.challenge,
      photoCaptureRef: collectionPhoto,
      reason: "Global admin verified the buyer after the staffing outage",
      operatorId: adminId,
      collectedByParticipantId: kase.buyerId,
    };
    expect((await runStub(kase.runId).fetch(internalPost("/ops/muster/custody-exception", {
      ...collectionBody,
      collectedByParticipantId: "buyer-stranger",
    }, new Headers({ "x-run-id": kase.runId })))).status).toBe(403);
    const collection = await runStub(kase.runId).fetch(internalPost("/ops/muster/custody-exception", collectionBody, new Headers({ "x-run-id": kase.runId })));
    expect(collection.status, await collection.text()).toBe(200);
    expect(await coreRegistry(bindings).buyerCollection(kase.runId)).toMatchObject({
      collectedByParticipantId: kase.buyerId, confirmedByOperatorId: adminId, photoCaptureRef: collectionPhoto,
    });
    expect(await coreRegistry(bindings).listMusterEvidence(kase.runId)).toHaveLength(2);
    expect((await coreRegistry(bindings).listGovernanceAudit("muster-point", kase.pointId))
      .filter((entry) => entry.action === "muster-custody-exception")).toHaveLength(2);
  });

  it("issues Buyer Collection independently of Receipt and rejects a pre-issued custody photo after Run close", async () => {
    const kase = fixture("muster-independent-collection");
    await base(kase);
    await seed(kase, "muster-point");
    const runnerId = "runner-independent-collection";
    await runner(kase, runnerId);
    expect((await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId }))).status).toBe(200);
    await completePickup(kase, runnerId);
    const operatorId = `operator-${kase.tag}`;
    const receiptChallenge = await readJson(await runStub(kase.runId).fetch(new Request(
      `http://do/muster/receipt/challenge?operatorId=${operatorId}`,
    )));
    const receiptPhoto = await evidence(kase, "independent-receipt", "receipt", String(receiptChallenge.challengeId));
    expect((await runStub(kase.runId).fetch(internalPost("/muster/receipt", {
      challengeId: receiptChallenge.challengeId,
      challenge: receiptChallenge.challenge,
      photoCaptureRef: receiptPhoto,
      receivedByOperatorId: operatorId,
    }))).status).toBe(200);
    const receipt = (await coreRegistry(bindings).musterPointReceipt(kase.runId))!;
    const legacyChallenge = await issueMusterChallenge(bindings, kase.runId, "collection", receipt.receivedAt);
    const stalePhoto = await evidence(kase, "stale-collection", "collection", legacyChallenge.challengeId);
    expect((await runStub(kase.runId).fetch(internalPost("/ops/settle", { mode: "completed" }))).status).toBe(200);

    const challengePath = `http://do/muster/collection/challenge?operatorId=${operatorId}&runId=${encodeURIComponent(kase.runId)}`;
    const issuedResponse = await runStub(kase.runId).fetch(new Request(challengePath));
    expect(issuedResponse.status).toBe(200);
    const issued = await readJson(issuedResponse);
    expect(issued.challengeId).not.toBe(legacyChallenge.challengeId);
    expect(issued.challenge).not.toBe(legacyChallenge.challenge);
    expect(await readJson(await runStub(kase.runId).fetch(new Request(challengePath)))).toEqual(issued);
    const issuanceAudits = (await coreRegistry(bindings).listGovernanceAudit("muster-point", kase.pointId))
      .filter((entry) => entry.action === "muster-collection-challenge-issued" && entry.metadata.runId === kase.runId);
    expect(issuanceAudits).toHaveLength(1);
    expect(issuanceAudits[0]?.metadata).toMatchObject({
      runId: kase.runId,
      challengeId: issued.challengeId,
      issuedAt: expect.any(Number),
      challengeHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(issuanceAudits[0]?.metadata.challenge).toBeUndefined();

    const stale = await runStub(kase.runId).fetch(internalPost("/muster/collection", {
      challengeId: legacyChallenge.challengeId,
      challenge: legacyChallenge.challenge,
      photoCaptureRef: stalePhoto,
      collectedByParticipantId: kase.buyerId,
      confirmedByOperatorId: operatorId,
    }, new Headers({ "x-run-id": kase.runId })));
    expect(stale.status).toBe(409);
    expect(await coreRegistry(bindings).buyerCollection(kase.runId)).toBeNull();

    const freshPhoto = await evidence(kase, "fresh-collection", "collection", String(issued.challengeId));
    const collected = await runStub(kase.runId).fetch(internalPost("/muster/collection", {
      challengeId: issued.challengeId,
      challenge: issued.challenge,
      photoCaptureRef: freshPhoto,
      collectedByParticipantId: kase.buyerId,
      confirmedByOperatorId: operatorId,
    }, new Headers({ "x-run-id": kase.runId })));
    expect(collected.status, await collected.text()).toBe(200);
    expect(await coreRegistry(bindings).buyerCollection(kase.runId)).toMatchObject({
      challengeId: issued.challengeId,
      photoCaptureRef: freshPhoto,
    });
  });

  it("rejects stale Collection photos and expired challenges, then requires fresh issuance", async () => {
    const kase = fixture("muster-collection-expiry");
    await base(kase);
    await seed(kase, "muster-point");
    const runnerId = "runner-collection-expiry";
    await runner(kase, runnerId);
    expect((await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId }))).status).toBe(200);
    await completePickup(kase, runnerId);
    const operatorId = `operator-${kase.tag}`;
    const receiptChallenge = await readJson(await runStub(kase.runId).fetch(new Request(
      `http://do/muster/receipt/challenge?operatorId=${operatorId}`,
    )));
    const receiptPhoto = await evidence(kase, "collection-expiry-receipt", "receipt", String(receiptChallenge.challengeId));
    expect((await runStub(kase.runId).fetch(internalPost("/muster/receipt", {
      challengeId: receiptChallenge.challengeId,
      challenge: receiptChallenge.challenge,
      photoCaptureRef: receiptPhoto,
      receivedByOperatorId: operatorId,
    }))).status).toBe(200);

    const challengePath = `http://do/muster/collection/challenge?operatorId=${operatorId}&runId=${encodeURIComponent(kase.runId)}`;
    const issued = await readJson(await runStub(kase.runId).fetch(new Request(challengePath)));
    const photo = await evidence(kase, "collection-expiry", "collection", String(issued.challengeId));
    const input = {
      challengeId: issued.challengeId,
      challenge: issued.challenge,
      photoCaptureRef: photo,
      collectedByParticipantId: kase.buyerId,
      confirmedByOperatorId: operatorId,
    };
    await shiftTime(runStub(kase.runId), 5 * 60 * 1000 + 1);
    const stale = await runStub(kase.runId).fetch(internalPost("/muster/collection", input, new Headers({ "x-run-id": kase.runId })));
    expect(stale.status).toBe(409);
    expect((await readJson(stale)).error).toBe("fresh-photo-required");
    expect(await coreRegistry(bindings).buyerCollection(kase.runId)).toBeNull();
    const adminId = `admin-${kase.tag}`;
    const adminPhoto = await evidence(kase, "collection-expiry-admin", "collection", String(issued.challengeId), adminId);
    const adminInput = {
      event: "collection", pointId: kase.pointId,
      challengeId: issued.challengeId, challenge: issued.challenge, photoCaptureRef: adminPhoto,
      reason: "Review stale evidence", operatorId: adminId, collectedByParticipantId: kase.buyerId,
    };
    const adminStale = await runStub(kase.runId).fetch(internalPost("/ops/muster/custody-exception", adminInput, new Headers({ "x-run-id": kase.runId })));
    expect(adminStale.status).toBe(409);
    expect((await readJson(adminStale)).error).toBe("fresh-photo-required");

    await shiftTime(runStub(kase.runId), 60 * 60 * 1000 + 1);
    const expired = await runStub(kase.runId).fetch(internalPost("/muster/collection", input, new Headers({ "x-run-id": kase.runId })));
    expect(expired.status).toBe(409);
    expect((await readJson(expired)).error).toBe("challenge-expired");
    const adminExpired = await runStub(kase.runId).fetch(internalPost("/ops/muster/custody-exception", adminInput, new Headers({ "x-run-id": kase.runId })));
    expect(adminExpired.status).toBe(409);
    expect((await readJson(adminExpired)).error).toBe("challenge-expired");
    const reissued = await readJson(await runStub(kase.runId).fetch(new Request(challengePath)));
    expect(reissued.challengeId).not.toBe(issued.challengeId);
    expect(reissued.challenge).not.toBe(issued.challenge);
    const oldAfterReissue = await runStub(kase.runId).fetch(internalPost("/muster/collection", input, new Headers({ "x-run-id": kase.runId })));
    expect(oldAfterReissue.status).toBe(409);
    expect(await coreRegistry(bindings).buyerCollection(kase.runId)).toBeNull();
  });

  it("repairs missing Receipt retention evidence on an exact retry before completing the transfer", async () => {
    const kase = fixture("muster-receipt-evidence-retry");
    await base(kase);
    await seed(kase, "muster-point");
    const runnerId = "runner-receipt-evidence-retry";
    await runner(kase, runnerId);
    expect((await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId }))).status).toBe(200);
    await completePickup(kase, runnerId);
    const operatorId = `operator-${kase.tag}`;
    const challenge = await readJson(await runStub(kase.runId).fetch(new Request(
      `http://do/muster/receipt/challenge?operatorId=${operatorId}`,
    )));
    const photo = await evidence(kase, "receipt-evidence-retry", "receipt", String(challenge.challengeId));
    const input = {
      challengeId: challenge.challengeId,
      challenge: challenge.challenge,
      photoCaptureRef: photo,
      receivedByOperatorId: operatorId,
    };
    const failedEvidence = vi.spyOn(MemoryCoreRegistry.prototype, "saveMusterEvidence")
      .mockImplementationOnce(async () => { throw new Error("retention write unavailable"); });
    expect((await runStub(kase.runId).fetch(internalPost("/muster/receipt", input))).status).toBe(500);
    failedEvidence.mockRestore();
    expect(await coreRegistry(bindings).musterPointReceipt(kase.runId)).not.toBeNull();
    expect(await coreRegistry(bindings).listMusterEvidence(kase.runId)).toHaveLength(0);

    const retried = await runStub(kase.runId).fetch(internalPost("/muster/receipt", input));
    expect(retried.status, await retried.clone().text()).toBe(200);
    expect(await coreRegistry(bindings).listMusterEvidence(kase.runId)).toMatchObject([{
      id: `muster-receipt:${kase.runId}`, kind: "receipt", captureRef: photo, status: "retained",
    }]);
    expect((await readJson(retried)).run).toMatchObject({ status: "delivered" });
  });

  it("keeps Platform Delivery Payable timestamps stable when a producer close retries after enqueue failure", async () => {
    const kase = fixture("muster-payable-close-retry");
    await base(kase);
    await seed(kase, "muster-point");
    const runnerId = "runner-payable-close-retry";
    await runner(kase, runnerId);
    expect((await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId }))).status).toBe(200);
    await completePickup(kase, runnerId);
    const operatorId = `operator-${kase.tag}`;
    const challenge = await readJson(await runStub(kase.runId).fetch(new Request(
      `http://do/muster/receipt/challenge?operatorId=${operatorId}`,
    )));
    const photo = await evidence(kase, "receipt-close-retry", "receipt", String(challenge.challengeId));
    expect((await runStub(kase.runId).fetch(internalPost("/muster/receipt", {
      challengeId: challenge.challengeId,
      challenge: challenge.challenge,
      photoCaptureRef: photo,
      receivedByOperatorId: operatorId,
    }))).status).toBe(200);

    const batches: Array<Array<{ body: unknown }>> = [];
    const originalSendBatch = bindings.ARCHIVE_QUEUE.sendBatch.bind(bindings.ARCHIVE_QUEUE);
    const sent = vi.spyOn(bindings.ARCHIVE_QUEUE, "sendBatch").mockImplementation(async (messages) => {
      batches.push(messages.map((message) => ({ body: message.body })));
      if (batches.length === 1) throw new Error("archive enqueue unavailable");
      return originalSendBatch(messages);
    });
    try {
      expect((await runStub(kase.runId).fetch(internalPost("/ops/settle", { mode: "completed" }))).status).toBe(500);
      await shiftTime(runStub(kase.runId), 5_000);
      const retried = await runStub(kase.runId).fetch(internalPost("/ops/settle", { mode: "completed" }));
      expect(retried.status, await retried.text()).toBe(200);
    } finally {
      sent.mockRestore();
    }

    const payables = batches.map((batch) => batch
      .map((message) => JSON.parse(String(message.body)) as Record<string, any>)
      .find((event) => event.type === "run.retired")?.platformDeliveryPayable);
    expect(payables).toHaveLength(2);
    expect(payables[0]).toMatchObject({ id: `platform-delivery:${kase.runId}`, amountKobo: 90_000, status: "unpaid" });
    expect(payables[1]?.createdAt).toBe(payables[0]?.createdAt);
    expect(payables[1]?.updatedAt).toBe(payables[0]?.updatedAt);
  });

  it("persists 24/72-hour follow-up markers without automatically collecting", async () => {
    const kase = fixture("muster-followup");
    await base(kase);
    await seed(kase, "muster-point");
    await runner(kase, "runner-followup");
    expect((await runStub(kase.runId).fetch(internalPost("/muster/accept", { runnerId: "runner-followup" }))).status).toBe(200);
    await completePickup(kase, "runner-followup");
    const operatorId = `operator-${kase.tag}`;
    const challenge = await readJson(await runStub(kase.runId).fetch(new Request(`http://do/muster/receipt/challenge?operatorId=${operatorId}`)));
    const photo = await evidence(kase, "receipt", "receipt", String(challenge.challengeId));
    expect((await runStub(kase.runId).fetch(internalPost("/muster/receipt", {
      challengeId: challenge.challengeId,
      challenge: challenge.challenge,
      photoCaptureRef: photo,
      receivedByOperatorId: operatorId,
    }))).status).toBe(200);

    await shiftTime(marketStub(kase.market), DAY_MS + 1_000);
    await runDurableObjectAlarm(marketStub(kase.market));
    let audits = await coreRegistry(bindings).listGovernanceAudit("muster-point", kase.pointId);
    expect(audits.some((entry) => entry.action === "buyer-collection-reminder-due" && entry.metadata.runId === kase.runId)).toBe(true);
    expect(await coreRegistry(bindings).buyerCollection(kase.runId)).toBeNull();

    await shiftTime(marketStub(kase.market), 3 * DAY_MS + 1_000);
    await runDurableObjectAlarm(marketStub(kase.market));
    audits = await coreRegistry(bindings).listGovernanceAudit("muster-point", kase.pointId);
    expect(audits.some((entry) => entry.action === "buyer-collection-ops-escalation-due" && entry.metadata.runId === kase.runId)).toBe(true);
    expect(await coreRegistry(bindings).buyerCollection(kase.runId)).toBeNull();
  });
});


type EdgeRole = "buyer" | "seller" | "runner";

async function edgeRequest(
  path: string,
  options: { method?: string; id?: string; role?: EdgeRole; body?: unknown; env?: Env; authorization?: string } = {},
): Promise<Response> {
  const headers = new Headers(options.body !== undefined ? { "content-type": "application/json" } : {});
  if (options.id && options.role) {
    headers.set("x-participant-id", options.id);
    headers.set("x-participant-role", options.role);
  }
  if (options.authorization) headers.set("authorization", options.authorization);
  return createApp().fetch(new Request(`http://edge${path}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  }), options.env ?? bindings);
}

function operatorApi(id: string, role: "viewer" | "operator" | "admin" = "operator"): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", requestId());
  app.use("*", async (c, next) => {
    c.set("opsIdentity", { id, email: `${id}@example.test`, name: id, role, mustChangePassword: false });
    await next();
  });
  app.route("/ops/api/runs", musterOperationRoutes());
  return app;
}

async function operatorRequest(
  app: Hono<{ Bindings: Env }>,
  path: string,
  body?: unknown,
): Promise<Response> {
  return app.fetch(new Request(`http://edge${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }), bindings);
}

describe("public auction and Runner telemetry routes", () => {
  it("resolves participant identity, filters private offers, and permits only buyer selection", async () => {
    const kase = fixture("edge-auction-privacy");
    await base(kase);
    await seed(kase, "buyer-location", undefined, 105_000);
    await runner(kase, "runner-edge-a");
    await runner(kase, "runner-edge-b");
    const path = `/runs/${encodeURIComponent(kase.runId)}`;

    expect((await edgeRequest(`${path}/auction/offers`, {
      id: kase.buyerId, role: "buyer", body: { offerId: "wrong-role", deliveryPriceKobo: FLOOR },
    })).status).toBe(403);
    expect((await edgeRequest(`${path}/auction/offers`, {
      id: "runner-edge-a", role: "runner", body: { offerId: "spoofed", runnerId: "runner-edge-b", deliveryPriceKobo: FLOOR },
    })).status).toBe(403);
    expect((await edgeRequest(`${path}/auction/offer`, {
      id: "runner-edge-a", role: "runner", body: { offerId: "edge-a", deliveryPriceKobo: 110_000 },
    })).status).toBe(200);
    expect((await edgeRequest(`${path}/auction/offers`, {
      id: "runner-edge-b", role: "runner", body: { offerId: "edge-b", deliveryPriceKobo: 95_000 },
    })).status).toBe(200);

    const buyerResponse = await edgeRequest(`${path}/auction`, { id: kase.buyerId, role: "buyer" });
    const buyerView = await readJson(buyerResponse);
    expect(buyerView.proposedPriceKobo).toBe(105_000);
    expect((buyerView.offers as Array<{ id: string }>).map((entry) => entry.id)).toEqual(["edge-a", "edge-b"]);
    expect(JSON.stringify(buyerView)).not.toContain("accountNumber");
    const runnerView = await readJson(await edgeRequest(`${path}/auction`, { id: "runner-edge-a", role: "runner" }));
    expect((runnerView.offers as Array<{ id: string }>).map((entry) => entry.id)).toEqual(["edge-a"]);
    expect(JSON.stringify(runnerView)).not.toContain("edge-b");
    expect((await edgeRequest(`${path}/auction`, { id: "buyer-stranger", role: "buyer" })).status).toBe(403);
    expect((await edgeRequest(`${path}/auction/select`, {
      id: "runner-edge-a", role: "runner", body: { offerId: "edge-a" },
    })).status).toBe(403);
    expect((await edgeRequest(`${path}/auction/select`, {
      id: "buyer-stranger", role: "buyer", body: { offerId: "edge-b" },
    })).status).toBe(403);
    expect((await edgeRequest(`${path}/auction/select`, {
      id: kase.buyerId, role: "buyer", body: { offerId: "edge-b", buyerId: "buyer-stranger" },
    })).status).toBe(403);
    const selected = await edgeRequest(`${path}/auction/select`, {
      id: kase.buyerId, role: "buyer", body: { offerId: "edge-b" },
    });
    expect(selected.status).toBe(200);
    expect(JSON.stringify(await readJson(selected))).not.toContain("accountNumber");

    const muster = fixture("edge-no-muster-selection");
    await base(muster);
    await seed(muster, "muster-point");
    expect((await edgeRequest(`/runs/${encodeURIComponent(muster.runId)}/auction/select`, {
      id: muster.buyerId, role: "buyer", body: { offerId: "not-a-muster-offer" },
    })).status).toBe(409);
    expect((await edgeRequest(`/runs/${encodeURIComponent(muster.runId)}/auction/offers`, {
      id: "runner-edge-a", role: "runner", body: { offerId: "not-a-muster-offer", deliveryPriceKobo: FLOOR },
    })).status).toBe(409);
  });

  it("passes through top-up state and refuses expired selections and header-auth in deployed posture", async () => {
    const kase = fixture("edge-auction-topup");
    await base(kase);
    await seed(kase, "buyer-location", GOODS + FLOOR);
    await runner(kase, "runner-edge-topup");
    const path = `/runs/${encodeURIComponent(kase.runId)}`;
    expect((await edgeRequest(`${path}/auction/offers`, {
      id: "runner-edge-topup", role: "runner", body: { offerId: "edge-topup", deliveryPriceKobo: FLOOR + 20_000 },
    })).status).toBe(200);
    const pending = await edgeRequest(`${path}/auction/select`, {
      id: kase.buyerId, role: "buyer", body: { offerId: "edge-topup" },
    });
    expect(pending.status).toBe(409);
    expect(await readJson(pending)).toMatchObject({
      error: "payment-top-up-required",
      selectionPending: true,
      offerId: "edge-topup",
      funding: { requiredTopUpKobo: 20_000, overHoldKobo: 0 },
    });
    expect((await readJson(await runStub(kase.runId).fetch(new Request("http://do/")))).run).toMatchObject({ status: "unassigned" });

    const expired = fixture("edge-offer-expiry");
    await base(expired);
    await seed(expired, "buyer-location");
    await runner(expired, "runner-edge-expiry");
    const expiredPath = `/runs/${encodeURIComponent(expired.runId)}`;
    expect((await edgeRequest(`${expiredPath}/auction/offers`, {
      id: "runner-edge-expiry", role: "runner", body: { offerId: "edge-expiry", deliveryPriceKobo: FLOOR },
    })).status).toBe(200);
    await shiftTime(runStub(expired.runId), 120_001);
    expect((await edgeRequest(`${expiredPath}/auction/select`, {
      id: expired.buyerId, role: "buyer", body: { offerId: "edge-expiry" },
    })).status).toBe(409);
    const auction = await readJson(await edgeRequest(`${expiredPath}/auction`, { id: expired.buyerId, role: "buyer" }));
    expect(auction.offers).toMatchObject([{ id: "edge-expiry", status: "expired" }]);

    const deployed = new Proxy(bindings, {
      get: (target, property, receiver) => property === "ALLOW_HEADER_AUTH" ? "false" : Reflect.get(target, property, receiver),
    }) as Env;
    const refused = await edgeRequest(`${path}/auction/offers`, {
      id: "runner-edge-topup", role: "runner", body: { offerId: "deployed-header", deliveryPriceKobo: FLOOR }, env: deployed,
    });
    expect(refused.status).toBe(403);
    expect(await coreRegistry(bindings).tripAuctionOffer("deployed-header")).toBeNull();

    const sessionRunner = "runner-edge-session";
    await runner(kase, sessionRunner);
    const existingProfile = (await coreRegistry(bindings).participant(sessionRunner))!;
    await coreRegistry(bindings).saveParticipant({
      ...existingProfile,
      consumerPolicyVersion: "consumer-refund-v1",
      consumerPolicyAcceptedAt: Date.now(),
    });
    const sessionSecret = "edge-auction-session-secret";
    const sessionEnv = new Proxy(bindings, {
      get: (target, property, receiver) => property === "IDENTITY_SESSION_SECRET" ? sessionSecret : Reflect.get(target, property, receiver),
    }) as Env;
    const at = Date.now();
    const token = await signSessionToken({
      tokenId: "edge-auction-session", participantId: sessionRunner, role: "runner", iat: at, exp: at + 60_000,
    }, sessionSecret);
    const mobilityRequired = await edgeRequest(`${path}/auction/offers`, {
      authorization: `Bearer ${token}`,
      body: { offerId: "session-mobility", deliveryPriceKobo: FLOOR },
      env: sessionEnv,
    });
    expect(mobilityRequired.status, await mobilityRequired.clone().text()).toBe(403);
    expect((await readJson(mobilityRequired)).error).toBe("mobility-verification-required");
    expect(await coreRegistry(bindings).tripAuctionOffer("session-mobility")).toBeNull();
  });

  it("discovers only eligible Gig auction Runs without hiding assigned work or exposing payout details", async () => {
    const kase = fixture("edge-gig-discovery");
    await base(kase);
    await seed(kase, "buyer-location");
    const runnerId = "runner-edge-gig-discovery";
    await runner(kase, runnerId, "gig");
    const now = Date.now();
    const entry = (runId: string, overrides: Record<string, unknown>) => ({
      kind: "live", runId, market: kase.market, status: "unassigned", runKind: "buyer-location", runnerId: null,
      buyerId: kase.buyerId, startedAt: now, retiredAt: null, stopCount: 1, storeIds: [], ...overrides,
    });
    const assignedId = `run:${kase.tag}:assigned`;
    const eligibleId = kase.runId;
    const archiveService = {
      fetch: async () => Response.json({
        items: [
          entry(assignedId, { runnerId, status: "assigned", startedAt: now + 2_000 }),
          entry(eligibleId, { auctionExpiresAt: now + 600_000, startedAt: now + 3_000 }),
          entry(`run:${kase.tag}:expired`, { auctionExpiresAt: now - 1 }),
          entry(`run:${kase.tag}:muster`, { runKind: "muster-point" }),
          entry(`run:${kase.tag}:other`, { runnerId: "runner:other", status: "assigned" }),
        ],
        total: 5, limit: 200, offset: 0,
      }),
    } as Fetcher;
    let masked = false;
    const paymentsService = {
      fetch: async () => Response.json({
        kind: "participant", runnerKind: "gig", runnerId,
        payoutAccount: { bankCode: "044", accountNumber: masked ? "******0031" : "0690000031", accountName: "Gig Runner", verifiedAt: now },
      }),
    } as Fetcher;
    const secret = "edge-gig-discovery-session-secret";
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => {
        if (property === "IDENTITY_SESSION_SECRET") return secret;
        if (property === "OPS_ARCHIVE_URL") return "https://archive.example.test";
        if (property === "ARCHIVE_SERVICE") return archiveService;
        if (property === "PAYMENTS_SERVICE") return paymentsService;
        if (property === "PAYMENTS_INTERNAL_TOKEN") return "discovery-payments-token";
        return Reflect.get(target, property, receiver);
      },
    }) as Env;
    const token = await signSessionToken({ tokenId: `session:${kase.tag}`, participantId: runnerId, role: "runner", iat: now, exp: now + 60_000 }, secret);
    const discover = () => edgeRequest(`/markets/${encodeURIComponent(kase.market)}/runs/active`, { authorization: `Bearer ${token}`, env });
    const response = await discover();
    expect(response.status, await response.clone().text()).toBe(200);
    const discovered = await readJson(response);
    expect((discovered.runs as Array<{ runId: string }>).map((run) => run.runId)).toEqual([eligibleId, assignedId]);
    const eligible = (discovered.runs as Array<Record<string, any>>).find((run) => run.runId === eligibleId)!;
    const assigned = (discovered.runs as Array<Record<string, any>>).find((run) => run.runId === assignedId)!;
    expect(eligible).toMatchObject({
      status: "unassigned",
      cart: { items: [{ shopItems: ["Tomatoes"] }] },
      route: { distanceMeters: 2_400, durationSeconds: 720 },
      stops: [{ storeId: `store-${kase.tag}` }],
      distanceMeters: 2_400,
      approximateArea: kase.market,
    });
    expect(eligible.buyerId).toBeUndefined();
    expect(eligible.delivery).toBeUndefined();
    expect(eligible.route.destination).toBeUndefined();
    expect(eligible.route.geometry).toBeUndefined();
    expect(assigned.buyerId).toBe(kase.buyerId);
    expect(eligible.cart.id).toBeUndefined();
    expect(JSON.stringify(eligible)).not.toContain("6FR5+8X");
    expect(JSON.stringify(eligible)).not.toContain("6.4555");
    expect(JSON.stringify(discovered)).not.toContain("0690000031");

    expect((await marketStub("runner-assignments").fetch(internalPost("/runner/reserve", { runnerId, runId: "run:active-elsewhere" }))).status).toBe(200);
    expect(((await readJson(await discover())).runs as Array<{ runId: string }>).map((run) => run.runId)).toEqual([assignedId]);
    await marketStub("runner-assignments").fetch(internalPost("/runner/global-release", { runnerId, runId: "run:active-elsewhere" }));
    await telemetry(kase, runnerId, 49, null);
    expect(((await readJson(await discover())).runs as Array<{ runId: string }>).map((run) => run.runId)).toEqual([assignedId]);
    await telemetry(kase, runnerId, 50, null);
    masked = true;
    expect(((await readJson(await discover())).runs as Array<{ runId: string }>).map((run) => run.runId)).toEqual([assignedId]);
    masked = false;
    const capability = (await coreRegistry(bindings).participantCapabilities(runnerId))[0]!;
    await coreRegistry(bindings).saveParticipantCapability({ ...capability, admission: "pending", updatedAt: Date.now() });
    const pendingView = await readJson(await discover());
    expect((pendingView.runs as Array<{ runId: string }>).map((run) => run.runId)).toEqual([assignedId]);
    expect(JSON.stringify(pendingView)).not.toContain("accountNumber");
  });

  it("checks telemetry freshness and Run ownership while preserving mid-Run risk alerts", async () => {
    const kase = fixture("edge-telemetry");
    await base(kase);
    await seed(kase, "buyer-location");
    await runner(kase, "runner-edge-telemetry");
    const path = `/markets/${encodeURIComponent(kase.market)}/runner/telemetry`;
    const now = Date.now();
    const input = {
      location: { latitude: 6.4541, longitude: 3.3947, observedAt: now, accuracyMeters: 10 },
      batteryLevel: 50,
      batteryObservedAt: now,
      heartbeatAt: now,
      currentRunId: null,
    };
    expect((await edgeRequest(path, {
      id: "runner-edge-telemetry", role: "runner", body: { ...input, runnerId: "runner-other" },
    })).status).toBe(403);
    expect((await edgeRequest(path, {
      id: "runner-edge-telemetry", role: "runner", body: { ...input, location: { ...input.location, observedAt: now - 61_000 } },
    })).status).toBe(409);
    expect((await edgeRequest(path, {
      id: "runner-edge-telemetry", role: "runner", body: { ...input, heartbeatAt: now - 61_000 },
    })).status).toBe(409);
    expect((await edgeRequest(path, {
      id: "runner-edge-telemetry", role: "runner", body: { ...input, batteryObservedAt: now - 61_000 },
    })).status).toBe(409);
    expect((await edgeRequest(path, {
      id: "runner-edge-telemetry", role: "runner", body: { ...input, currentRunId: kase.runId },
    })).status).toBe(403);
    expect((await edgeRequest(path, { id: "runner-edge-telemetry", role: "runner", body: input })).status).toBe(200);

    const runPath = `/runs/${encodeURIComponent(kase.runId)}`;
    expect((await edgeRequest(`${runPath}/auction/offers`, {
      id: "runner-edge-telemetry", role: "runner", body: { offerId: "edge-telemetry-offer", deliveryPriceKobo: FLOOR },
    })).status).toBe(200);
    expect((await edgeRequest(`${runPath}/auction/select`, {
      id: kase.buyerId, role: "buyer", body: { offerId: "edge-telemetry-offer" },
    })).status).toBe(200);
    expect((await edgeRequest(path, {
      id: "runner-edge-telemetry", role: "runner", body: { ...input, currentRunId: kase.runId },
    })).status).toBe(200);
    expect((await edgeRequest(path, {
      id: "runner-other", role: "runner", body: { ...input, currentRunId: kase.runId },
    })).status).toBe(403);
    const low = await edgeRequest(path, {
      id: "runner-edge-telemetry", role: "runner", body: { ...input, batteryLevel: 49, currentRunId: kase.runId },
    });
    expect((await readJson(low)).alerts).toMatchObject([{ kind: "battery-below-50" }]);
    const risks = await readJson(await edgeRequest(`${runPath}/risks`, { id: "runner-edge-telemetry", role: "runner" }));
    expect(risks.alerts).toHaveLength(1);
    expect((await edgeRequest(`${runPath}/risks`, { id: kase.buyerId, role: "buyer" })).status).toBe(403);
    expect((await edgeRequest(`${runPath}/telemetry`, { id: "runner-edge-telemetry", role: "runner", body: input })).status).toBe(404);

    for (const operation of ["eligibility", "reserve", "assign", "release", "complete"]) {
      const response = await edgeRequest(`/markets/${encodeURIComponent(kase.market)}/runner/${operation}`, {
        id: "runner-edge-telemetry", role: "runner", body: { runnerId: "runner-edge-telemetry", runId: kase.runId, destination: "buyer-location" },
      });
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("accountNumber");
    }
    expect((await edgeRequest(`/markets/${encodeURIComponent(kase.market)}/ops/store`, {
      id: "seller-stranger", role: "seller", body: { store: { id: "spoofed", shopItems: ["Restricted"] } },
    })).status).toBe(404);
  });

  it("gives eligible Internal Runners only a minimized pre-assignment Run and re-checks current admission", async () => {
    const kase = fixture("edge-internal-preassignment-privacy");
    await base(kase);
    await seed(kase, "buyer-location");
    const runnerId = "runner-edge-internal-preassignment";
    await runner(kase, runnerId);
    const path = `/runs/${encodeURIComponent(kase.runId)}`;
    const read = () => edgeRequest(path, { id: runnerId, role: "runner" });

    const response = await read();
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await readJson(response);
    const projected = body.run as Record<string, any>;
    expect(projected).toMatchObject({
      id: kase.runId,
      market: kase.market,
      status: "unassigned",
      cart: { items: [{ storeId: `store-${kase.tag}`, shopItems: ["Tomatoes"] }] },
      stops: [{ storeId: `store-${kase.tag}`, exchangePoint: "Stall", legDistanceMeters: 800 }],
      route: { distanceMeters: 2_400, durationSeconds: 720 },
      distanceMeters: 2_400,
      approximateArea: kase.market,
    });
    expect(projected.buyerId).toBeUndefined();
    expect(projected.delivery).toBeUndefined();
    expect(projected.receiver).toBeUndefined();
    expect(projected.route.destination).toBeUndefined();
    expect(projected.route.geometry).toBeUndefined();
    expect(projected.stops[0].sellerParticipantId).toBeUndefined();
    expect(projected.cart.id).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("6FR5+8X");
    expect(JSON.stringify(body)).not.toContain("6.4555");

    expect((await edgeRequest(path, { id: "runner:not-admitted", role: "runner" })).status).toBe(409);
    const application = (await coreRegistry(bindings).listInternalRunnerApplications(kase.market))
      .find((entry) => entry.participantId === runnerId)!;
    await coreRegistry(bindings).saveInternalRunnerApplication({ ...application, status: "pending", reviewedBy: null, reviewedAt: null });
    const pending = await read();
    expect(pending.status).toBe(409);
    expect(JSON.stringify(await readJson(pending))).not.toContain("6FR5+8X");

    await coreRegistry(bindings).saveInternalRunnerApplication(application);
    const association = (await coreRegistry(bindings).riderAssociation(application.riderAssociationId))!;
    await coreRegistry(bindings).saveRiderAssociation({ ...association, status: "suspended", updatedAt: Date.now() });
    expect((await read()).status).toBe(409);
    await coreRegistry(bindings).saveRiderAssociation(association);

    expect((await offer(kase, runnerId, "offer-preassignment-privacy")).status).toBe(200);
    expect((await select(kase, "offer-preassignment-privacy")).status).toBe(200);
    const assigned = await readJson(await read());
    expect(assigned.run).toMatchObject({ status: "assigned", runnerId, delivery: { plusCode: "6FR5+8X Lagos" } });
  });
});

describe("point-scoped Muster operation routes and post-close participant recovery", () => {
  it("injects operator identity, rejects wrong point/role, and retains collection and measurement access after close", async () => {
    const kase = fixture("edge-muster-ops");
    await base(kase);
    await seed(kase, "muster-point");
    await runner(kase, "runner-edge-muster");
    const runPath = `/runs/${encodeURIComponent(kase.runId)}`;
    const opsPath = `/ops/api/runs/${encodeURIComponent(kase.runId)}/muster`;
    expect((await edgeRequest(`${runPath}/muster/accept`, {
      id: kase.buyerId, role: "buyer", body: {},
    })).status).toBe(403);
    expect((await edgeRequest(`${runPath}/muster/accept`, {
      id: "runner-edge-muster", role: "runner", body: { runnerId: "runner-other" },
    })).status).toBe(403);
    expect((await edgeRequest(`${runPath}/muster/accept`, {
      id: "runner-edge-muster", role: "runner", body: {},
    })).status).toBe(200);
    await completePickup(kase, "runner-edge-muster");

    const operatorId = `operator-${kase.tag}`;
    expect((await edgeRequest(`${opsPath}/receipt/challenge`)).status).toBe(403);
    const ops = operatorApi(operatorId);
    expect((await operatorRequest(operatorApi(operatorId, "viewer"), `${opsPath}/receipt/challenge`)).status).toBe(403);
    expect((await edgeRequest(`${runPath}/muster/receipt/challenge`, { id: kase.buyerId, role: "buyer" })).status).toBe(404);
    const otherPoint = `point-other-${kase.tag}`;
    const now = Date.now();
    await coreRegistry(bindings).saveMusterPoint({
      id: otherPoint,
      marketId: kase.market,
      name: "Other Point",
      location: { latitude: 6.4542, longitude: 3.3948 },
      partnerName: "Other Partner",
      partnerContactName: "Other Contact",
      partnerContactPhone: "+2348000000001",
      collectionInstructions: "Other point",
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    await coreRegistry(bindings).saveMusterPointStaffScope({
      id: `staff-other-${kase.tag}`,
      pointId: otherPoint,
      operatorId: "operator-other-point",
      active: true,
      scopedBy: "ops-admin",
      createdAt: now,
    });
    expect((await operatorRequest(operatorApi("operator-other-point"), `${opsPath}/receipt/challenge`)).status).toBe(403);
    await coreRegistry(bindings).saveMusterPointStaffScope({
      id: `staff-revoked-${kase.tag}`,
      pointId: kase.pointId,
      operatorId: "operator-revoked",
      active: true,
      scopedBy: "ops-admin",
      createdAt: now,
      revokedAt: now,
    });
    expect((await operatorRequest(operatorApi("operator-revoked"), `${opsPath}/receipt/challenge`)).status).toBe(403);

    const receiptChallenge = await readJson(await operatorRequest(ops, `${opsPath}/receipt/challenge`));
    const receiptPhoto = await evidence(kase, "edge-receipt", "receipt", String(receiptChallenge.challengeId));
    const receiptInput = {
      challengeId: receiptChallenge.challengeId,
      challenge: receiptChallenge.challenge,
      photoCaptureRef: receiptPhoto,
    };
    expect((await operatorRequest(ops, `${opsPath}/receipt`, { ...receiptInput, receivedByOperatorId: "spoofed-operator" })).status).toBe(400);
    const received = await operatorRequest(ops, `${opsPath}/receipt`, receiptInput);
    expect(received.status).toBe(200);
    expect((await readJson(received)).receipt).toMatchObject({ receivedByOperatorId: operatorId });
    expect((await runStub(kase.runId).fetch(internalPost("/ops/settle", { mode: "completed" }))).status).toBe(200);
    expect((await runStub(kase.runId).fetch(new Request("http://do/"))).status).toBe(404);

    const collectionChallengeResponse = await operatorRequest(ops, `${opsPath}/collection/challenge`);
    const collectionChallenge = await readJson(collectionChallengeResponse);
    expect(collectionChallengeResponse.status).toBe(200);
    expect(collectionChallenge.challengeId).not.toBe(receiptChallenge.challengeId);
    expect(collectionChallenge.challenge).not.toBe(receiptChallenge.challenge);
    expect((await operatorRequest(operatorApi("operator-other-point"), `${opsPath}/collection/challenge`)).status).toBe(403);
    const collectionPhoto = await evidence(kase, "edge-collection", "collection", String(collectionChallenge.challengeId));
    const wrongBuyer = await operatorRequest(ops, `${opsPath}/collection`, {
      challengeId: collectionChallenge.challengeId,
      challenge: collectionChallenge.challenge,
      photoCaptureRef: collectionPhoto,
      collectedByParticipantId: "buyer-stranger",
    });
    expect(wrongBuyer.status).toBe(403);
    const collectionInput = {
      challengeId: collectionChallenge.challengeId,
      challenge: collectionChallenge.challenge,
      photoCaptureRef: collectionPhoto,
      collectedByParticipantId: kase.buyerId,
    };
    expect((await operatorRequest(ops, `${opsPath}/collection`, { ...collectionInput, confirmedByOperatorId: "spoofed-operator" })).status).toBe(400);
    const collected = await operatorRequest(ops, `${opsPath}/collection`, collectionInput);
    expect(collected.status).toBe(200);
    expect((await readJson(collected)).collection).toMatchObject({
      collectedByParticipantId: kase.buyerId,
      confirmedByOperatorId: operatorId,
    });

    await coreRegistry(bindings).saveCalibratedScale({
      id: `scale-${kase.tag}`,
      pointId: kase.pointId,
      assetTag: "EDGE-SCALE",
      active: true,
      calibrationDueAt: Date.now() + DAY_MS,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const measurementId = `measurement-${kase.tag}`;
    const scalePhoto = await evidence(kase, "edge-scale", "scale-display", measurementId);
    const measurementInput = {
      id: measurementId,
      pointId: kase.pointId,
      packages: [{ packageId: "package-1", actualWeightKg: 2.5 }],
      totalActualWeightKg: 2.5,
      scaleId: `scale-${kase.tag}`,
      scaleDisplayCaptureRefs: [scalePhoto],
    };
    expect((await operatorRequest(ops, `${opsPath}/measurements`, { ...measurementInput, measuredByOperatorId: "spoofed-operator" })).status).toBe(400);
    const wrongPoint = await operatorRequest(ops, `${opsPath}/measurements`, { ...measurementInput, pointId: otherPoint });
    expect(wrongPoint.status).toBe(409);
    const measured = await operatorRequest(ops, `${opsPath}/measurements`, measurementInput);
    expect(measured.status).toBe(200);
    expect((await readJson(measured)).measurement).toMatchObject({ measuredByOperatorId: operatorId, totalActualWeightKg: 2.5 });
    expect((await readJson(await operatorRequest(ops, opsPath))).measurementStatus).toBe("recorded");

    const archivedRun = {
      kind: "archived",
      runId: kase.runId,
      cartId: kase.runId.slice(4),
      market: kase.market,
      buyerId: kase.buyerId,
      runnerId: "runner-edge-muster",
      status: "closed",
      runKind: "muster-point",
      floorRateKobo: FLOOR,
      startedAt: now,
      finalDeliveryAt: now,
      closedAt: Date.now(),
    };
    let seenToken: string | null = null;
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => {
        if (property === "ARCHIVE_SERVICE") return {
          fetch: async (input: Request | URL, init?: RequestInit) => {
            const url = new URL(input instanceof Request ? input.url : input);
            seenToken = input instanceof Request ? input.headers.get("x-archive-internal") : new Headers(init?.headers).get("x-archive-internal");
            const participantId = url.searchParams.get("participantId");
            return Response.json({ carts: [], sales: [], runs: participantId === kase.buyerId || participantId === "runner-edge-muster" ? [archivedRun] : [] });
          },
        } as Fetcher;
        if (property === "ARCHIVE_INTERNAL_TOKEN") return "edge-muster-history-token";
        return Reflect.get(target, property, receiver);
      },
    }) as Env;
    const buyerRead = await edgeRequest(`${runPath}/muster`, { id: kase.buyerId, role: "buyer", env });
    expect(buyerRead.status).toBe(200);
    const runnerRead = await edgeRequest(`${runPath}/muster/measurements`, { id: "runner-edge-muster", role: "runner", env });
    expect(runnerRead.status).toBe(200);
    expect((await readJson(runnerRead)).measurements).toMatchObject([{ id: measurementId }]);
    expect((await edgeRequest(`${runPath}/muster`, { id: "buyer-stranger", role: "buyer", env })).status).toBe(404);
    expect(seenToken).toBe("edge-muster-history-token");
  });
});
