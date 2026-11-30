import { runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RunStartedSchema } from "@market-runs/proto";
import { STATE_KEY } from "../src/do/state.js";
import type { RunState } from "../src/do/run/state.js";
import { buildSettlementInput } from "../src/do/run/settlement.js";
import { coreRegistry } from "../src/registry/index.js";
import {
  acceptProduct,
  bindings,
  checkout,
  internalPost,
  postIntent,
  productStub,
  readJson,
  runStub,
} from "./helpers.js";
import { getJson, identity } from "./handoff-helpers.js";

const DELIVERY = { kind: "plus-code" as const, plusCode: "6FR5+8X Lagos" };

async function offer(
  market: string,
  buyerId: string,
  productId: string,
  store: { id?: string; participantId?: string; name: string; exchangePoint: string },
) {
  const offered = await productStub(productId).fetch(internalPost("/offer", {
    productId,
    intentId: `intent-${market}`,
    market,
    shopItem: "Tomatoes",
    quantity: 1,
    unit: "kg",
    priceKobo: 100_000,
    sellerName: store.name,
    ...(store.id !== undefined ? { storeId: store.id } : {}),
    ...(store.participantId !== undefined ? { sellerParticipantId: store.participantId } : {}),
    exchangePoint: store.exchangePoint,
  }));
  expect(offered.status).toBe(200);
  expect((await acceptProduct(productId, buyerId)).status).toBe(200);
}

async function challenge(runId: string, handoffId: string): Promise<string> {
  const response = await runStub(runId).fetch(new Request(`http://do/handoff/challenge?handoffId=${encodeURIComponent(handoffId)}`));
  expect(response.status).toBe(200);
  return String((await readJson(response)).challenge);
}

async function completeCanonicalPickup(
  runId: string,
  handoffId: string,
  storeId: string,
  exchangePoint: string,
  session = false,
) {
  const headers = session
    ? new Headers({
        "x-resolved-participant-source": "session",
        "x-resolved-participant-id": "runner:internal",
        "x-resolved-participant-role": "runner",
      })
    : undefined;
  const initiated = await runStub(runId).fetch(internalPost("/handoff/initiate", {
    handoffId,
    handoffType: "pickup",
    storeId,
    exchangePointId: exchangePoint,
    counterparty: "client-supplied display name",
  }, headers));
  expect(initiated.status).toBe(200);
  expect(await readJson(initiated)).toMatchObject({
    storeId,
    exchangePointId: exchangePoint,
    counterparty: "Shared Store",
  });
  const scanned = await runStub(runId).fetch(internalPost("/handoff/scan", {
    type: "handoff.challenge-scanned",
    handoffId,
    runId,
    challenge: await challenge(runId, handoffId),
  }, headers));
  expect(scanned.status).toBe(409);
  const photographed = await runStub(runId).fetch(internalPost("/handoff/photo", {
    type: "handoff.photo-captured",
    handoffId,
    photoCaptureRef: `r2://archive/captures/${handoffId}.jpg`,
  }, headers));
  expect(photographed.status).toBe(200);
}

afterEach(() => vi.restoreAllMocks());

describe("canonical Store identity across checkout and RunDO", () => {
  it("keeps same-named, co-located Sellers as distinct stops through settlement", async () => {
    const market = "canonical-store-identity";
    const buyerId = "buyer:canonical-store-identity";
    expect((await postIntent(`intent-${market}`, market, buyerId)).status).toBe(200);
    await offer(market, buyerId, "product:store-a", {
      id: "store:a", participantId: "seller:a", name: "Shared Store", exchangePoint: "Shared Point",
    });
    await offer(market, buyerId, "product:store-b", {
      id: "store:b", participantId: "seller:b", name: "Shared Store", exchangePoint: "Shared Point",
    });

    const sendSpy = vi.spyOn(bindings.ARCHIVE_QUEUE, "send");
    const cartId = `cart:${market}:${buyerId}`;
    const checkedOut = await checkout(cartId, DELIVERY, buyerId);
    expect(checkedOut.status).toBe(200);
    const runId = String((await readJson(checkedOut)).runId);
    const initial = await readJson(await runStub(runId).fetch(new Request("http://do/")));
    expect(initial.run).toMatchObject({
      stops: [
        { storeId: "store:a", sellerName: "Shared Store", exchangePoint: "Shared Point", shopItems: ["Tomatoes"] },
        { storeId: "store:b", sellerName: "Shared Store", exchangePoint: "Shared Point", shopItems: ["Tomatoes"] },
      ],
    });
    const started = sendSpy.mock.calls
      .map(([body]) => RunStartedSchema.safeParse(JSON.parse(String(body))))
      .find((parsed) => parsed.success && parsed.data.runId === runId);
    expect(started?.success && started.data.storeIds).toEqual(["store:a", "store:b"]);

    await completeCanonicalPickup(runId, "handoff:store-a", "store:a", "Shared Point");
    const afterFirst = await readJson(await runStub(runId).fetch(new Request("http://do/")));
    const firstRun = afterFirst.run as RunState["run"] & object;
    expect(firstRun.stops.map((stop) => ({ storeId: stop.storeId, status: stop.status }))).toEqual([
      { storeId: "store:a", status: "completed" },
      { storeId: "store:b", status: "next" },
    ]);
    expect(firstRun.handoffs[0]).toMatchObject({ storeId: "store:a", status: "confirmed" });

    await runInDurableObject(runStub(runId), async (_instance, state) => {
      const stored = await state.storage.get<RunState>(STATE_KEY);
      if (!stored?.run) throw new Error("run state missing");
      const input = buildSettlementInput(stored, "completed");
      expect(input.sellers).toEqual([
        { sellerId: "seller:a", amountKobo: 100_000, stopCompleted: true },
        { sellerId: "seller:b", amountKobo: 100_000, stopCompleted: false },
      ]);

      // A same-name Store at another location must use its own geofence target,
      // not the first stop's location. This exercises the session-only path.
      stored.run.stops[0]!.location = { latitude: 6.0, longitude: 3.0 };
      stored.run.stops[1]!.location = { latitude: 6.4544, longitude: 3.3949 };
      stored.run.location = { latitude: 6.4544, longitude: 3.3949, observedAt: Date.now(), accuracyMeters: 10 };
      stored.locationRequired = true;
      await state.storage.put(STATE_KEY, stored);
    });
    await completeCanonicalPickup(runId, "handoff:store-b", "store:b", "Shared Point", true);
    const afterSecond = await readJson(await runStub(runId).fetch(new Request("http://do/")));
    expect((afterSecond.run as NonNullable<RunState["run"]>).stops.every((stop) => stop.status === "completed")).toBe(true);
  });

  it("prefers canonical Pickup Location coordinates and retains legacy routing fallback", async () => {
    const market = "canonical-pickup-location";
    const buyerId = "buyer:canonical-pickup-location";
    const storeId = "store:canonical-pickup";
    const canonical = { latitude: 6.4544, longitude: 3.3949 };
    await coreRegistry(bindings).saveStore({
      id: storeId,
      market,
      name: "Canonical Store",
      sellerParticipantId: "seller:canonical-pickup",
      exchangePoint: "Shared Point",
      pickupLocation: { address: "Shared Point", location: canonical },
      shopItems: ["Tomatoes"],
      joinedAt: Date.now(),
    });
    expect((await postIntent(`intent-${market}`, market, buyerId)).status).toBe(200);
    await offer(market, buyerId, "product:canonical-pickup", {
      id: storeId, participantId: "seller:canonical-pickup", name: "Canonical Store", exchangePoint: "Shared Point",
    });
    const checkedOut = await checkout(`cart:${market}:${buyerId}`, DELIVERY, buyerId);
    expect(checkedOut.status).toBe(200);
    const runId = String((await readJson(checkedOut)).runId);
    const current = await readJson(await runStub(runId).fetch(new Request("http://do/")));
    expect((current.run as NonNullable<RunState["run"]>).stops[0]?.location).toEqual(canonical);
  });

  it("uses name and location only for legacy checkout stops without Store ids", async () => {
    const market = "legacy-store-identity";
    const buyerId = "buyer:legacy-store-identity";
    expect((await postIntent(`intent-${market}`, market, buyerId)).status).toBe(200);
    const legacy = { name: "Legacy Shared Store", exchangePoint: "Legacy Shared Point" };
    await offer(market, buyerId, "product:legacy-a", legacy);
    await offer(market, buyerId, "product:legacy-b", legacy);

    const cartId = `cart:${market}:${buyerId}`;
    const checkedOut = await checkout(cartId, DELIVERY, buyerId);
    expect(checkedOut.status).toBe(200);
    const runId = String((await readJson(checkedOut)).runId);
    const run = await readJson(await runStub(runId).fetch(new Request("http://do/")));
    expect((run.run as NonNullable<RunState["run"]>).stops).toHaveLength(1);
    expect((run.run as NonNullable<RunState["run"]>).stops[0]).toMatchObject({
      sellerName: legacy.name,
      exchangePoint: legacy.exchangePoint,
      shopItems: ["Tomatoes", "Tomatoes"],
    });
  });

  it("authorizes canonical pickup challenges only for the Seller owning that Store stop", async () => {
    const market = "pickup-challenge-store-identity";
    const buyerId = "buyer:pickup-challenge-store-identity";
    expect((await postIntent(`intent-${market}`, market, buyerId)).status).toBe(200);
    for (const suffix of ["a", "b"]) {
      await offer(market, buyerId, `product:pickup-challenge-${suffix}`, {
        id: `store:challenge-${suffix}`,
        participantId: `seller:challenge-${suffix}`,
        name: "Shared Store",
        exchangePoint: "Shared Point",
      });
    }
    const checkedOut = await checkout(`cart:${market}:${buyerId}`, DELIVERY, buyerId);
    expect(checkedOut.status).toBe(200);
    const runId = String((await readJson(checkedOut)).runId);
    for (const suffix of ["a", "b"]) {
      const initiated = await runStub(runId).fetch(internalPost("/handoff/initiate", {
        handoffId: `handoff:challenge-${suffix}`,
        handoffType: "pickup",
        storeId: `store:challenge-${suffix}`,
        exchangePointId: "Shared Point",
        counterparty: "Shared Store",
      }));
      expect(initiated.status).toBe(200);
    }

    for (const owner of ["a", "b"]) {
      const other = owner === "a" ? "b" : "a";
      const path = `/runs/${runId}/handoffs/handoff:challenge-${owner}/challenge`;
      expect((await getJson(path, identity(`seller:challenge-${owner}`, "seller"))).status).toBe(200);
      expect((await getJson(path, identity(`seller:challenge-${other}`, "seller"))).status).toBe(403);
    }
  });

  it("keeps legacy pickup challenge fallback scoped to the matching stop owner", async () => {
    const market = "pickup-challenge-legacy-identity";
    const buyerId = "buyer:pickup-challenge-legacy-identity";
    expect((await postIntent(`intent-${market}`, market, buyerId)).status).toBe(200);
    for (const suffix of ["a", "b"]) {
      await offer(market, buyerId, `product:pickup-legacy-${suffix}`, {
        participantId: `seller:legacy-${suffix}`,
        name: "Legacy Shared Store",
        exchangePoint: "Legacy Shared Point",
      });
    }
    const checkedOut = await checkout(`cart:${market}:${buyerId}`, DELIVERY, buyerId);
    expect(checkedOut.status).toBe(200);
    const runId = String((await readJson(checkedOut)).runId);
    const initiated = await runStub(runId).fetch(internalPost("/handoff/initiate", {
      handoffId: "handoff:legacy-challenge",
      handoffType: "pickup",
      exchangePointId: "Legacy Shared Point",
      counterparty: "Legacy Shared Store",
    }));
    expect(initiated.status).toBe(200);

    const path = `/runs/${runId}/handoffs/handoff:legacy-challenge/challenge`;
    expect((await getJson(path, identity("seller:legacy-a", "seller"))).status).toBe(200);
    expect((await getJson(path, identity("seller:legacy-b", "seller"))).status).toBe(403);
  });
});
