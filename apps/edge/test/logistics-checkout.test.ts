import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Cart, PaymentHoldView } from "@market-runs/proto";
import type { LogisticsRouteCache, ProposedLogisticsRoute } from "../src/logistics/route-planner.js";
import { fulfillmentCheckoutRoutes } from "../src/logistics/checkout.js";
import {
  FulfillmentCheckoutService,
  type BuyerCheckoutQuote,
  type CheckoutCartStore,
  type CheckoutPayments,
} from "../src/logistics/checkout-service.js";
import type {
  CheckoutCommitInput,
  CheckoutGroupRecord,
  CheckoutPlanningContext,
  CheckoutRepository,
  StoredCheckoutQuote,
} from "../src/logistics/checkout-repository.js";

const NOW = 1_800_000_000_000;
const BUYER = "buyer:one";

class RouteCache implements LogisticsRouteCache {
  readonly values = new Map<string, ProposedLogisticsRoute>();
  async read(key: string) { return this.values.get(key) ?? null; }
  async write(route: ProposedLogisticsRoute) { this.values.set(route.cacheKey, route); }
}

function packaging() {
  return {
    bagCategoryId: "bag:standard",
    bagCategoryVersion: 3,
    bagCount: 1,
    lengthCm: 10,
    widthCm: 10,
    heightCm: 10,
    maxWeightKg: 5,
    referenceWeightKg: 2,
    svgRef: "bag-standard-v3.svg",
  };
}

function product(id: string, fulfillment: "runner-pickup" | "seller-self-submit", priceKobo: number) {
  return {
    id,
    intentId: `intent:${id}`,
    shopItem: "Tomatoes",
    quantity: 1,
    unit: "crate",
    priceKobo,
    sellerName: `Seller ${id}`,
    storeId: `store:${id}`,
    sellerParticipantId: `seller:${id}`,
    sellerListingId: `listing:${id}`,
    bagCategoryId: "bag:standard",
    bagCount: 1,
    packaging: packaging(),
    fulfillment,
    exchangePoint: `Pickup ${id}`,
    expiresAt: NOW + 60 * 60_000,
    status: "accepted" as const,
  };
}

function cart(id: string, market: string, products: ReturnType<typeof product>[]): Cart {
  return {
    id,
    market,
    products,
    firstAcceptedAt: NOW - 60_000,
    acceptanceCount: products.length,
    deadline: NOW + 60 * 60_000,
    status: "open",
    buyerId: BUYER,
    paymentStatus: "unpaid",
  };
}

function planningContext(): CheckoutPlanningContext {
  const point = (id: string, kind: "sortation" | "consolidation", marketIds: string[]) => ({
    id,
    kind,
    name: id,
    marketIds,
    location: { latitude: 6.45, longitude: 3.39 },
    operationalState: "active" as const,
    verification: "verified" as const,
    verificationDueAt: NOW + 60 * 60_000,
    bagCapacity: 100,
    usableVolumeCm3: 100_000,
    dailyRentKobo: 1_000,
    minimumStorageKobo: 500,
    storageMargin: { fixedKobo: 50, bps: 100 },
    collectionHours: { monday: "08:00-18:00" },
    collectionInstructions: "Bring your collection code",
  });
  const route = (id: string, originPointId: string, destinationPointId: string) => ({
    id,
    version: 1,
    leg: "second-mile" as const,
    originPointId,
    destinationPointId,
    geometry: { type: "LineString" as const, coordinates: [[3.39, 6.45], [3.4, 6.46]] as Array<[number, number]> },
    distanceMeters: 10_000,
    durationMs: 600_000,
    stops: [],
    active: true,
  });
  return {
    markets: ["market:a", "market:b"].map((id) => ({
      id,
      cutoffAt: NOW + 8 * 60 * 60_000,
      bufferMs: 0,
      sortationPerBagKobo: 100,
      deliveryMargin: { fixedKobo: 250, bps: 500 },
    })),
    points: [
      point("sort:a", "sortation", ["market:a"]),
      point("sort:b", "sortation", ["market:b"]),
      point("consolidation:main", "consolidation", ["market:a", "market:b"]),
    ],
    routes: [
      route("route:a:direct", "sort:a", "consolidation:main"),
      route("route:b:direct", "sort:b", "consolidation:main"),
    ],
    stores: ["store:p1", "store:p2", "store:p3"].map((id, index) => ({
      id,
      marketId: id === "store:p3" ? "market:b" : "market:a",
      location: { latitude: 6.451 + index / 1_000, longitude: 3.391 + index / 1_000 },
    })),
    contracts: [
      { id: "contract:first", runnerId: "runner:first", leg: "first-mile" as const, channel: "internal" as const, active: true, fixedConsignmentFeeKobo: 1_000 },
      {
        id: "contract:second", runnerId: "runner:second", leg: "second-mile" as const, channel: "internal" as const, active: true,
        rate: { amountKobo: 100, weightAmount: 1, weightUnitKg: 1, distanceKm: 1 },
      },
      {
        id: "contract:last", runnerId: "runner:last", leg: "last-mile" as const, channel: "internal" as const, active: true,
        floorRate: { baseKobo: 1_000, perKilometerKobo: 100, perMinuteKobo: 10 },
      },
    ],
    dispatchPolicies: ["market:a", "market:b"].flatMap((marketId) =>
      (["first-mile", "second-mile", "last-mile"] as const).map((leg) => ({
        id: `policy:${marketId}:${leg}`, marketId, leg, preferredChannel: "internal" as const,
        gigEnabled: false, preferredWindowMs: 120_000, allRunnerWindowMs: 480_000, active: true,
      }))),
    usedBagsByPoint: {},
  };
}

class RepositoryFake {
  readonly context = planningContext();
  readonly quotes = new Map<string, StoredCheckoutQuote>();
  readonly groups = new Map<string, CheckoutGroupRecord>();
  readonly commits: CheckoutCommitInput[] = [];
  readonly finalized: Array<{ cartId: string; finalizedAt: number }> = [];
  failCommit = false;

  readonly repository: CheckoutRepository = {
    planningContext: async () => structuredClone(this.context),
    deliveryGroup: async (id) => this.groups.get(id) ?? null,
    quoteById: async (id) => [...this.quotes.values()].find((quote) => quote.quoteId === id) ?? null,
    quoteByCart: async (cartId) => this.quotes.get(cartId) ?? null,
    saveQuote: async (quote) => { this.quotes.set(quote.cartId, structuredClone(quote)); },
    commit: async (input) => {
      if (this.failCommit) throw new Error("commit failed");
      this.commits.push(structuredClone(input));
      const quote = this.quotes.get(input.quote.cartId)!;
      quote.status = "committed";
      quote.paymentRefs = [...input.paymentRefs];
      this.groups.set(quote.deliveryGroupId, {
        id: quote.deliveryGroupId,
        buyerId: quote.buyerId,
        consolidationPointId: quote.snapshot.consolidationPoint.id,
        destination: quote.destination,
        serviceDay: quote.serviceDay,
        planId: quote.planId,
        lockedAt: null,
      });
      return { deliveryGroupId: quote.deliveryGroupId, planId: quote.planId };
    },
    markFinalized: async (cartId, finalizedAt) => {
      this.finalized.push({ cartId, finalizedAt });
      const quote = this.quotes.get(cartId);
      if (quote) quote.status = "finalized";
    },
  };
}

class CartStoreFake implements CheckoutCartStore {
  readonly events: string[] = [];
  constructor(readonly carts: Map<string, Cart>) {}
  async read(cartId: string) {
    const value = this.carts.get(cartId);
    if (!value) throw new Error(`missing Cart ${cartId}`);
    return value;
  }
  async finalize(request: { cartId: string }) {
    this.events.push(`finalize:${request.cartId}`);
    this.carts.delete(request.cartId);
    return { cartId: request.cartId, status: "finalized" as const, finalizedAt: NOW };
  }
}

class PaymentsFake implements CheckoutPayments {
  readonly holds = new Map<string, PaymentHoldView>();
  readonly events: string[] = [];
  ambiguousBindOnce = false;
  async verifyHold(paymentRef: string) {
    const hold = this.holds.get(paymentRef);
    if (!hold) throw new Error(`missing hold ${paymentRef}`);
    return hold;
  }
  async bindHold(paymentRef: string, input: { cartId: string }) {
    this.events.push(`bind:${input.cartId}`);
    const hold = this.holds.get(paymentRef)!;
    hold.runId = `fulfillment-cart:${input.cartId}`;
    if (this.ambiguousBindOnce) {
      this.ambiguousBindOnce = false;
      throw new Error("response lost after bind committed");
    }
  }
}

function osrmFetch(): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    const count = url.pathname.split("/").at(-1)!.split(";").length;
    return Response.json({
      code: "Ok",
      trips: [{ distance: 10_000, duration: 600, geometry: { coordinates: [[3.39, 6.45], [3.4, 6.46]] } }],
      waypoints: Array.from({ length: count }, (_, waypoint_index) => ({ waypoint_index })),
    });
  };
}

class Harness {
  readonly repository = new RepositoryFake();
  readonly carts = new Map<string, Cart>();
  readonly cartStore = new CartStoreFake(this.carts);
  readonly payments = new PaymentsFake();
  readonly app: Hono;

  constructor(fetchImpl: typeof fetch = osrmFetch()) {
    const service = new FulfillmentCheckoutService({
      repository: this.repository.repository,
      carts: this.cartStore,
      payments: this.payments,
      routeCache: new RouteCache(),
      osrmBaseUrl: "https://osrm.test",
      fetchImpl,
      now: () => NOW,
    });
    this.app = fulfillmentCheckoutRoutes({ service });
  }

  async quote(body: unknown) {
    return this.app.request("/quote", {
      method: "POST",
      headers: { "content-type": "application/json", "x-participant-id": BUYER, "x-participant-role": "buyer" },
      body: JSON.stringify(body),
    }, { ALLOW_HEADER_AUTH: "true" });
  }

  async deliveryOptions(body: unknown) {
    return this.app.request("/delivery-options", {
      method: "POST",
      headers: { "content-type": "application/json", "x-participant-id": BUYER, "x-participant-role": "buyer" },
      body: JSON.stringify(body),
    }, { ALLOW_HEADER_AUTH: "true" });
  }

  async checkout(body: unknown) {
    return this.app.request("/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", "x-participant-id": BUYER, "x-participant-role": "buyer" },
      body: JSON.stringify(body),
    }, { ALLOW_HEADER_AUTH: "true" });
  }

  hold(cartId: string, paymentRef: string, amountKobo: number): PaymentHoldView {
    const hold: PaymentHoldView = {
      id: `hold:${paymentRef}`,
      txRef: paymentRef,
      providerTxId: `provider:${paymentRef}`,
      cartId,
      runId: null,
      buyerId: BUYER,
      amountKobo,
      paymentMethod: "card",
      status: "held",
      createdAt: NOW - 1_000,
      updatedAt: NOW - 1_000,
    };
    this.payments.holds.set(paymentRef, hold);
    return hold;
  }
}

describe("replacement fulfillment quote", () => {
  it("charges zero First-Mile fee for seller self-submission in a mixed Cart", async () => {
    const harness = new Harness();
    harness.carts.set("cart:mixed", cart("cart:mixed", "market:a", [
      product("p1", "runner-pickup", 5_000),
      product("p2", "seller-self-submit", 7_000),
    ]));

    const response = await harness.quote({
      cartId: "cart:mixed",
      destination: {
        mode: "home",
        address: "12 Buyer Street",
        location: { latitude: 6.46, longitude: 3.4 },
      },
    });

    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body).toEqual({
      quoteId: expect.any(String),
      cartId: "cart:mixed",
      deliveryGroupId: "group:cart:mixed",
      goodsKobo: 12_000,
      deliveryKobo: 8_498,
      totalKobo: 20_498,
      expiresAt: NOW + 5 * 60_000,
    });
  });
});


describe("buyer delivery options", () => {
  it("computes non-binding collection and home totals without reserving capacity", async () => {
    const harness = new Harness();
    harness.carts.set("cart:options", cart("cart:options", "market:a", [product("p1", "runner-pickup", 5_000)]));

    const response = await harness.deliveryOptions({
      cartId: "cart:options",
      home: { address: "12 Buyer Street", location: { latitude: 6.46, longitude: 3.4 } },
    });
    const body = await response.json();

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body).toEqual({
      cartId: "cart:options",
      quoteRequired: true,
      options: [
        {
          kind: "collection",
          collectionPoint: {
            id: "consolidation:main",
            name: "consolidation:main",
            location: { latitude: 6.45, longitude: 3.39 },
            collectionHours: { monday: "08:00-18:00" },
            instructions: "Bring your collection code",
          },
          goodsKobo: 5_000,
          deliveryKobo: 4_088,
          totalKobo: 9_088,
          estimateExpiresAt: NOW + 5 * 60_000,
        },
        {
          kind: "home",
          goodsKobo: 5_000,
          deliveryKobo: 6_293,
          totalKobo: 11_293,
          estimateExpiresAt: NOW + 5 * 60_000,
        },
      ],
      unavailableCount: 0,
    });
    expect(harness.repository.quotes.size).toBe(0);
    expect(harness.repository.commits).toHaveLength(0);
  });

  it("omits nonoperational points and every internal logistics or pricing field", async () => {
    const harness = new Harness();
    harness.carts.set("cart:safe-options", cart("cart:safe-options", "market:a", [product("p1", "runner-pickup", 5_000)]));
    const main = harness.repository.context.points.find((point) => point.id === "consolidation:main")!;
    harness.repository.context.points.push(
      { ...main, id: "consolidation:paused", operationalState: "paused" },
      { ...main, id: "consolidation:pending", verification: "pending" },
    );

    const response = await harness.deliveryOptions({ cartId: "cart:safe-options" });
    const body = await response.json() as {
      options: Array<{ kind: string; collectionPoint?: { id: string } }>;
      unavailableCount: number;
    };

    expect(response.status).toBe(200);
    expect(body.options).toHaveLength(1);
    expect(body.options[0]).toMatchObject({ kind: "collection", collectionPoint: { id: "consolidation:main" } });
    expect(body.unavailableCount).toBe(0);
    expect(JSON.stringify(body)).not.toContain("quoteId");
    expect(JSON.stringify(body)).not.toMatch(/route|osrm|capacity|pallet|sortation|runner|rate|margin|verification|operational|buyerId|seller/i);
    expect(harness.repository.quotes.size).toBe(0);
  });
});


describe("replacement paid fulfillment checkout", () => {
  it("joins paid Carts from two Markets into one Buyer Delivery Group with independent holds", async () => {
    const harness = new Harness();
    harness.carts.set("cart:a", cart("cart:a", "market:a", [product("p1", "runner-pickup", 5_000)]));
    harness.carts.set("cart:b", cart("cart:b", "market:b", [product("p3", "seller-self-submit", 7_000)]));
    const destination = { mode: "collection", collectionPointId: "consolidation:main" };

    const firstQuoteResponse = await harness.quote({ cartId: "cart:a", destination });
    const firstQuote = await firstQuoteResponse.json() as BuyerCheckoutQuote;
    expect(firstQuoteResponse.status).toBe(200);
    harness.hold("cart:a", "pay:a", firstQuote.totalKobo);
    const firstCheckout = await harness.checkout({ cartId: "cart:a", quoteId: firstQuote.quoteId, paymentRefs: ["pay:a"] });
    expect(firstCheckout.status).toBe(200);

    const secondQuoteResponse = await harness.quote({ cartId: "cart:b", destination, deliveryGroupId: firstQuote.deliveryGroupId });
    const secondQuote = await secondQuoteResponse.json() as BuyerCheckoutQuote;
    expect(secondQuoteResponse.status).toBe(200);
    expect(secondQuote.deliveryGroupId).toBe(firstQuote.deliveryGroupId);
    harness.hold("cart:b", "pay:b", secondQuote.totalKobo);
    const secondCheckout = await harness.checkout({ cartId: "cart:b", quoteId: secondQuote.quoteId, paymentRefs: ["pay:b"] });

    expect(secondCheckout.status).toBe(200);
    expect(await secondCheckout.json()).toEqual({
      deliveryGroupId: firstQuote.deliveryGroupId,
      status: "confirmed",
      goodsKobo: secondQuote.goodsKobo,
      deliveryKobo: secondQuote.deliveryKobo,
      totalKobo: secondQuote.totalKobo,
    });
    expect(harness.repository.commits.map((commit) => commit.quote.marketId)).toEqual(["market:a", "market:b"]);
    expect(harness.repository.groups.size).toBe(1);
    expect(harness.payments.events).toEqual(["bind:cart:a", "bind:cart:b"]);
    expect(harness.repository.commits[0]!.holds).toEqual([{ paymentRef: "pay:a", amountKobo: firstQuote.totalKobo }]);
    expect(harness.repository.commits[1]!.holds).toEqual([{ paymentRef: "pay:b", amountKobo: secondQuote.totalKobo }]);
  });
});


describe("per-Cart graph checkout", () => {
  it("joins direct Market A and multi-hop Market B paths without sharing first sortation or exposing paths", async () => {
    const harness = new Harness();
    harness.repository.context.routes = [
      harness.repository.context.routes.find((route) => route.id === "route:a:direct")!,
      {
        ...harness.repository.context.routes[0]!,
        id: "route:b:a",
        originPointId: "sort:b",
        destinationPointId: "sort:a",
      },
    ];
    harness.carts.set("cart:graph:a", cart("cart:graph:a", "market:a", [product("p1", "runner-pickup", 5_000)]));
    harness.carts.set("cart:graph:b", cart("cart:graph:b", "market:b", [product("p3", "seller-self-submit", 7_000)]));
    const destination = { mode: "collection", collectionPointId: "consolidation:main" };

    const responseA = await harness.quote({ cartId: "cart:graph:a", destination });
    const quoteA = await responseA.json() as BuyerCheckoutQuote;
    expect(responseA.status).toBe(200);
    harness.hold("cart:graph:a", "pay:graph:a", quoteA.totalKobo);
    expect((await harness.checkout({ cartId: "cart:graph:a", quoteId: quoteA.quoteId, paymentRefs: ["pay:graph:a"] })).status).toBe(200);

    const responseB = await harness.quote({ cartId: "cart:graph:b", destination, deliveryGroupId: quoteA.deliveryGroupId });
    const quoteB = await responseB.json() as BuyerCheckoutQuote;
    expect(responseB.status).toBe(200);
    expect(JSON.stringify(quoteB)).not.toMatch(/pointIds|edgeIds|geometry|sortationPoint|transport|pallet|runner/i);
    harness.hold("cart:graph:b", "pay:graph:b", quoteB.totalKobo);
    const checkoutB = await harness.checkout({ cartId: "cart:graph:b", quoteId: quoteB.quoteId, paymentRefs: ["pay:graph:b"] });
    expect(checkoutB.status).toBe(200);
    expect(JSON.stringify(await checkoutB.json())).not.toMatch(/pointIds|edgeIds|geometry|sortationPoint|transport|pallet|runner/i);

    const storedA = harness.repository.quotes.get("cart:graph:a")!;
    const storedB = harness.repository.quotes.get("cart:graph:b")!;
    expect(storedA.snapshot.cartPath).toMatchObject({
      pointIds: ["market:a", "sort:a", "consolidation:main"],
      firstMileSortationPointId: "sort:a",
      finalConsolidationPointId: "consolidation:main",
    });
    expect(storedA.snapshot.cartPath.secondMileLegs).toHaveLength(1);
    expect(storedA.snapshot.firstMileRoute?.destinationPointId).toBe("sort:a");
    expect(storedB.snapshot.cartPath).toMatchObject({
      pointIds: ["market:b", "sort:b", "sort:a", "consolidation:main"],
      edgeIds: ["first-mile:market:b:sort:b", "route:b:a", "route:a:direct"],
      firstMileSortationPointId: "sort:b",
      finalConsolidationPointId: "consolidation:main",
    });
    expect(storedB.snapshot.reservedPointIds).toEqual(["sort:b", "sort:a", "consolidation:main"]);
    expect(storedB.snapshot.sortationPoint.id).toBe("sort:b");
    expect(storedB.snapshot.firstMileRoute).toBeNull();
    expect(storedB.snapshot.selfSubmissionStoreIds).toEqual(["store:p3"]);
    expect(storedB.snapshot.cartPath.secondMileLegs.map((leg) => [leg.originPointId, leg.destinationPointId])).toEqual([
      ["sort:b", "sort:a"],
      ["sort:a", "consolidation:main"],
    ]);
    expect(storedB.snapshot.cartPath.secondMileLegs.every((leg) =>
      leg.route.geometry.coordinates.length >= 2 && leg.edgeVersion === 1 && leg.rateSnapshotId.length > 0
    )).toBe(true);
    expect(storedB.snapshot.pricing.charges.sortationKobo).toBe(200);
    expect(storedB.snapshot.pricing.charges.secondMileKobo).toBe(
      storedB.snapshot.cartPath.secondMileLegs.reduce((sum, leg) => sum + leg.transportEstimateKobo, 0),
    );
    expect(storedB.snapshot.cartPath.totalEstimatedCostKobo).toBe(
      storedB.snapshot.pricing.charges.firstMileKobo + storedB.snapshot.pricing.charges.sortationKobo +
      storedB.snapshot.pricing.charges.secondMileKobo,
    );
  });

  it("uses the active Directed Route version without duplicate historical edge ids", async () => {
    const harness = new Harness();
    const active = harness.repository.context.routes.find((route) => route.id === "route:a:direct")!;
    harness.repository.context.routes = [
      { ...active, version: 1, active: false },
      { ...active, version: 2, active: true },
      harness.repository.context.routes.find((route) => route.id === "route:b:direct")!,
    ];
    harness.carts.set("cart:versioned", cart("cart:versioned", "market:a", [product("p1", "runner-pickup", 5_000)]));
    const response = await harness.quote({
      cartId: "cart:versioned",
      destination: { mode: "collection", collectionPointId: "consolidation:main" },
    });
    expect(response.status).toBe(200);
    expect(harness.repository.quotes.get("cart:versioned")?.snapshot.cartPath.secondMileLegs[0]).toMatchObject({
      edgeId: "route:a:direct",
      edgeVersion: 2,
      route: { version: 2 },
    });
  });

  it.each(["missing", "nonoperational-intermediate", "capacity-intermediate", "cycle"] as const)(
    "refuses %s without a static or partial-path quote",
    async (scenario) => {
      const harness = new Harness();
      harness.carts.set("cart:no-path", cart("cart:no-path", "market:b", [product("p3", "seller-self-submit", 7_000)]));
      const directA = harness.repository.context.routes.find((route) => route.id === "route:a:direct")!;
      if (scenario === "missing") {
        harness.repository.context.routes = [];
      } else {
        harness.repository.context.routes = [{
          ...directA,
          id: "route:b:a",
          originPointId: "sort:b",
          destinationPointId: "sort:a",
        }, ...(scenario === "cycle" ? [] : [directA])];
        if (scenario === "cycle") {
          harness.repository.context.routes.push({ ...directA, id: "route:a:b", originPointId: "sort:a", destinationPointId: "sort:b" });
        }
        if (scenario === "nonoperational-intermediate") {
          harness.repository.context.points.find((point) => point.id === "sort:a")!.operationalState = "paused";
        }
        if (scenario === "capacity-intermediate") harness.repository.context.usedBagsByPoint["sort:a"] = 100;
      }

      const response = await harness.quote({
        cartId: "cart:no-path",
        destination: { mode: "collection", collectionPointId: "consolidation:main" },
      });
      const body = await response.json() as { error: string; reasons?: Array<{ code: string; pointId?: string }> };
      expect(response.status).toBe(422);
      expect(body.error).toBe("no-feasible-path");
      if (scenario === "nonoperational-intermediate") expect(body.reasons).toContainEqual({ code: "point-not-operational", pointId: "sort:a" });
      if (scenario === "capacity-intermediate") expect(body.reasons).toContainEqual({ code: "point-over-capacity", pointId: "sort:a" });
      expect(harness.repository.quotes.size).toBe(0);
    },
  );
});


describe("replacement fulfillment refusal safety", () => {
  it("refuses an instant quote when no trustworthy OSRM route is available", async () => {
    const harness = new Harness(async () => new Response("OSRM unavailable", { status: 503 }));
    harness.carts.set("cart:no-route", cart("cart:no-route", "market:a", [product("p1", "runner-pickup", 5_000)]));

    const response = await harness.quote({
      cartId: "cart:no-route",
      destination: { mode: "collection", collectionPointId: "consolidation:main" },
    });
    const body = await response.json() as { error: string };

    expect(response.status).toBe(503);
    expect(body.error).toBe("route-unavailable");
    expect(harness.repository.quotes.size).toBe(0);
    expect(harness.repository.commits).toHaveLength(0);
    expect(harness.carts.has("cart:no-route")).toBe(true);
  });

  it("refuses a hold shortfall before commit, binding, or CartDO finalization", async () => {
    const harness = new Harness();
    harness.carts.set("cart:short", cart("cart:short", "market:a", [product("p1", "runner-pickup", 5_000)]));
    const quoteResponse = await harness.quote({
      cartId: "cart:short",
      destination: { mode: "collection", collectionPointId: "consolidation:main" },
    });
    const quote = await quoteResponse.json() as BuyerCheckoutQuote;
    harness.hold("cart:short", "pay:short", quote.totalKobo - 1);

    const response = await harness.checkout({ cartId: "cart:short", quoteId: quote.quoteId, paymentRefs: ["pay:short"] });
    const body = await response.json() as { error: string; shortfallKobo: number };

    expect(response.status).toBe(409);
    expect(body).toMatchObject({ error: "payment-hold-insufficient", shortfallKobo: 1 });
    expect(harness.repository.commits).toHaveLength(0);
    expect(harness.repository.groups.size).toBe(0);
    expect(harness.payments.events).toEqual([]);
    expect(harness.cartStore.events).toEqual([]);
    expect(harness.carts.has("cart:short")).toBe(true);
  });
});


describe("replacement fulfillment recovery and buyer safety", () => {
  async function quotedCart(harness: Harness, cartId: string) {
    harness.carts.set(cartId, cart(cartId, "market:a", [product("p1", "runner-pickup", 5_000)]));
    const response = await harness.quote({
      cartId,
      destination: { mode: "collection", collectionPointId: "consolidation:main" },
    });
    const quote = await response.json() as BuyerCheckoutQuote;
    harness.hold(cartId, `pay:${cartId}`, quote.totalKobo);
    return quote;
  }

  it("returns the same group and totals on retry without duplicate commit, bind, or finalization", async () => {
    const harness = new Harness();
    const quote = await quotedCart(harness, "cart:retry");
    const command = { cartId: "cart:retry", quoteId: quote.quoteId, paymentRefs: ["pay:cart:retry"] };

    const first = await harness.checkout(command);
    const firstBody = await first.json();
    const retry = await harness.checkout(command);

    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(firstBody);
    expect(harness.repository.commits).toHaveLength(1);
    expect(harness.payments.events).toEqual(["bind:cart:retry"]);
    expect(harness.cartStore.events).toEqual(["finalize:cart:retry"]);
    expect(harness.repository.finalized).toHaveLength(1);
  });

  it("recovers an ambiguous bind without a second charge, commit, bind, or premature finalization", async () => {
    const harness = new Harness();
    const quote = await quotedCart(harness, "cart:ambiguous-bind");
    harness.payments.ambiguousBindOnce = true;
    const command = { cartId: "cart:ambiguous-bind", quoteId: quote.quoteId, paymentRefs: ["pay:cart:ambiguous-bind"] };

    const lost = await harness.checkout(command);
    expect(lost.status).toBe(503);
    expect(harness.repository.commits).toHaveLength(1);
    expect(harness.cartStore.events).toEqual([]);
    expect(harness.carts.has("cart:ambiguous-bind")).toBe(true);

    const retry = await harness.checkout(command);
    expect(retry.status).toBe(200);
    expect(harness.repository.commits).toHaveLength(1);
    expect(harness.payments.events).toEqual(["bind:cart:ambiguous-bind"]);
    expect(harness.cartStore.events).toEqual(["finalize:cart:ambiguous-bind"]);
  });

  it("never calls CartDO finalization before the durable commit succeeds", async () => {
    const harness = new Harness();
    const quote = await quotedCart(harness, "cart:commit-failure");
    harness.repository.failCommit = true;

    const response = await harness.checkout({
      cartId: "cart:commit-failure",
      quoteId: quote.quoteId,
      paymentRefs: ["pay:cart:commit-failure"],
    });

    expect(response.status).toBe(503);
    expect(harness.payments.events).toEqual([]);
    expect(harness.cartStore.events).toEqual([]);
    expect(harness.carts.has("cart:commit-failure")).toBe(true);
    expect(harness.repository.finalized).toHaveLength(0);
  });

  it("omits routes, margins, Pallets, Runner data, and contacts from buyer quote and checkout responses", async () => {
    const harness = new Harness();
    const quote = await quotedCart(harness, "cart:buyer-safe");
    const quoteResponse = await harness.quote({
      cartId: "cart:buyer-safe",
      destination: { mode: "collection", collectionPointId: "consolidation:main" },
      buyerId: "buyer:override",
    });
    expect(quoteResponse.status).toBe(400);

    const checkoutResponse = await harness.checkout({
      cartId: "cart:buyer-safe",
      quoteId: quote.quoteId,
      paymentRefs: ["pay:cart:buyer-safe"],
    });
    const body = await checkoutResponse.json() as Record<string, unknown>;

    expect(checkoutResponse.status).toBe(200);
    expect(Object.keys(body)).toEqual(["deliveryGroupId", "status", "goodsKobo", "deliveryKobo", "totalKobo"]);
    expect(JSON.stringify(body)).not.toMatch(/route|margin|pallet|runner|seller|contact|phone|paymentRef|buyerId/i);
  });
});
