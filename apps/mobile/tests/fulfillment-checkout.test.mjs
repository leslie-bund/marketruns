import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const { registerHooks } = require("node:module");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".js") && context.parentURL?.includes("/packages/proto/src/")) {
      return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
const ts = require("typescript");
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

class StubApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function response(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "ERROR",
    json: async () => body,
  };
}

function loadApi(fetchImpl) {
  const writes = [];
  let sessionClears = 0;
  const module = { exports: {} };
  const context = vm.createContext({
    module,
    exports: module.exports,
    require(id) {
      if (id === "./config") return { EDGE_URL: "https://edge.test" };
      if (id === "./client") return {
        ApiError: StubApiError,
        assertAuthenticatedWrite: (method) => writes.push(method),
      };
      if (id === "./participant") return { participantHeaders: () => ({ "x-participant-id": "buyer:one", "x-participant-role": "buyer" }) };
      if (id === "./auth") return {
        sessionHeaders: () => ({ authorization: "Bearer participant-session" }),
        clearSession: async () => { sessionClears += 1; },
      };
      if (id === "@market-runs/proto") return require(id);
      throw new Error(`Unexpected fulfillment checkout dependency: ${id}`);
    },
    fetch: fetchImpl,
  });
  const compiled = ts.transpileModule(read("src/api/fulfillment-checkout.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInContext(compiled, context, { filename: "fulfillment-checkout.ts" });
  return { api: module.exports, writes, sessionClears: () => sessionClears };
}

const collectionOption = {
  kind: "collection",
  collectionPoint: {
    id: "point:public",
    name: "Central Collection",
    location: { latitude: 6.525, longitude: 3.379 },
    collectionHours: { Monday: "09:00–17:00" },
    instructions: "Use the public entrance",
  },
  goodsKobo: 10000,
  deliveryKobo: 2500,
  totalKobo: 12500,
  estimateExpiresAt: 2000,
  etaRange: { earliestAt: 4000, latestAt: 5000 },
};

const buyerLocation = { latitude: 6.5244, longitude: 3.3792 };
const multiMarketHome = { address: "12 Market Street", location: buyerLocation };

const quote = {
  quoteId: "quote:one",
  cartId: "cart:one",
  deliveryGroupId: "group:edge",
  goodsKobo: 10000,
  deliveryKobo: 2500,
  totalKobo: 12500,
  expiresAt: 3000,
};

test("delivery-options sends cartId and buyer location for nearest collection estimates", async () => {
  const calls = [];
  const { api, writes } = loadApi(async (url, init) => {
    calls.push({ url, init });
    return response({ cartId: "cart:one", quoteRequired: true, options: [collectionOption], unavailableCount: 0 });
  });

  const result = await api.getFulfillmentDeliveryOptions({ cartId: "cart:one", location: buyerLocation });
  assert.equal(calls[0].url, "https://edge.test/fulfillment/delivery-options");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), { cartId: "cart:one", location: buyerLocation });
  assert.equal(calls[0].init.headers.authorization, "Bearer participant-session");
  assert.equal(calls[0].init.headers["x-participant-id"], "buyer:one");
  assert.deepEqual(writes, ["POST"]);
  assert.equal(result.options[0].collectionPoint.name, "Central Collection");
});

test("home estimates and quotes send the exact same complete public destination", async () => {
  const calls = [];
  const home = {
    address: "12 Market Street",
    plusCode: "6FR8+2X Lagos",
    instructions: "Call at the gate",
    location: { latitude: 6.5244, longitude: 3.3792 },
  };
  const { api } = loadApi(async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/delivery-options")) {
      return response({
        cartId: "cart:one",
        quoteRequired: true,
        options: [{ kind: "home", goodsKobo: 10000, deliveryKobo: 2500, totalKobo: 12500, estimateExpiresAt: 2000, etaRange: { earliestAt: 4000, latestAt: 5000 } }],
        unavailableCount: 0,
      });
    }
    return response(quote);
  });

  await api.getFulfillmentDeliveryOptions({ cartId: "cart:one", location: buyerLocation, home });
  await api.createFulfillmentQuote({ cartId: "cart:one", destination: { mode: "home", ...home } });
  assert.deepEqual(JSON.parse(calls[0].init.body), { cartId: "cart:one", location: buyerLocation, home });
  assert.deepEqual(JSON.parse(calls[1].init.body), { cartId: "cart:one", destination: { mode: "home", ...home } });
  assert.equal(calls[1].url, "https://edge.test/fulfillment/quote");
});

test("collection and checkout requests use exact replacement identifiers and all hold references", async () => {
  const calls = [];
  const { api } = loadApi(async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/quote")) return response(quote);
    return response({
      deliveryGroupId: "group:edge",
      status: "confirmed",
      goodsKobo: 10000,
      deliveryKobo: 2500,
      totalKobo: 12500,
    });
  });

  await api.createFulfillmentQuote({
    cartId: "cart:one",
    destination: { mode: "collection", collectionPointId: "point:public", instructions: "Buyer collection", location: buyerLocation },
  });
  const confirmed = await api.checkoutFulfillment({ cartId: "cart:one", quoteId: "quote:one", paymentRefs: ["pay:one", "pay:two"] });
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    cartId: "cart:one",
    destination: { mode: "collection", collectionPointId: "point:public", instructions: "Buyer collection", location: buyerLocation },
  });
  assert.deepEqual(JSON.parse(calls[1].init.body), { cartId: "cart:one", quoteId: "quote:one", paymentRefs: ["pay:one", "pay:two"] });
  assert.equal(calls[1].url, "https://edge.test/fulfillment/checkout");
  assert.equal(confirmed.deliveryGroupId, "group:edge");
  assert.equal(confirmed.status, "confirmed");
});

test("strict responses reject internal fields, inconsistent totals, and wrong cart projections", async () => {
  for (const body of [
    { ...quote, deliveryPricing: { platformMarginKobo: 1 } },
    { ...quote, route: { geometry: [] } },
    { ...quote, totalKobo: quote.totalKobo + 1 },
  ]) {
    const { api } = loadApi(async () => response(body));
    await assert.rejects(api.createFulfillmentQuote({ cartId: "cart:one", destination: { mode: "collection", collectionPointId: "point:public", location: buyerLocation } }),
      (error) => error?.code === "invalid-fulfillment-response" && error?.status === 502);
  }

  const wrongCart = loadApi(async () => response({ ...quote, cartId: "cart:other" }));
  await assert.rejects(wrongCart.api.createFulfillmentQuote({ cartId: "cart:one", destination: { mode: "collection", collectionPointId: "point:public", location: buyerLocation } }),
    /different Cart/);

  const internalPoint = loadApi(async () => response({
    cartId: "cart:one",
    quoteRequired: true,
    options: [{ ...collectionOption, collectionPoint: { ...collectionOption.collectionPoint, runnerCompensationKobo: 400 } }],
    unavailableCount: 0,
  }));
  await assert.rejects(internalPoint.api.getFulfillmentDeliveryOptions({ cartId: "cart:one" }),
    (error) => error?.code === "invalid-fulfillment-response" && error?.status === 502);
});

test("checkout source uses only replacement APIs and the returned edge Delivery Group", () => {
  const checkout = read("app/buyer/checkout.tsx");
  const api = read("src/api/fulfillment-checkout.ts");
  for (const prohibited of [
    /proposedDeliveryPriceKobo/,
    /TripAuction/,
    /checkoutRecoveryRunId/,
    /rememberAuctionCart/,
    /recordRunId/,
    /\/buyer\/run/,
    /quoteCart/,
    /getCartDeliveryOptions/,
    /designated receiver/i,
  ]) {
    assert.doesNotMatch(checkout, prohibited);
    assert.doesNotMatch(api, prohibited);
  }
  assert.doesNotMatch(api, /\/command|proposedDeliveryPriceKobo|runId|receiver/);
  assert.match(checkout, /checkoutFulfillment\(\{ cartId, quoteId: quote\.quoteId, paymentRefs: refs \}\)/);
  assert.match(checkout, /router\.replace\(\{ pathname: "\/buyer\/fulfillment" as never, params: \{ groupId: result\.deliveryGroupId \} \}\)/);
  assert.match(checkout, /result\.deliveryGroupId !== quote\.deliveryGroupId/);
  assert.match(checkout, /quoteStorageKey/);
  assert.match(checkout, /JSON\.stringify\(\{ destination: selectedDestination, quote: result \}\)/);
  assert.match(checkout, /readDeliveryGroupContinuation\(buyerId\)/);
  assert.match(checkout, /recordDeliveryGroupContinuation\(buyerId, \{ deliveryGroupId: result\.deliveryGroupId, marketId: cart\.data!\.market \}\)/);
  assert.match(checkout, /Combine with my previous Market delivery/);
});

test("payment errors preserve confirmed holds and make ambiguous states explicit", () => {
  const checkout = read("app/buyer/checkout.tsx");
  assert.match(checkout, /expectedAmountKobo: attempt\.amountKobo/);
  assert.match(checkout, /error\.code === "charge-not-found" \|\| error\.code === "charge-not-successful"/);
  assert.match(checkout, /stage: "confirmation-unknown"/);
  assert.match(checkout, /Retry confirmation before starting another payment/);
  assert.match(checkout, /error\.code === "payment-hold-insufficient"/);
  assert.match(checkout, /existing holds will be reused/);
  assert.match(checkout, /Checkout outcome is unconfirmed/);
  assert.match(checkout, /same quote and the same confirmed payment references\. Do not start another payment/);
  assert.match(checkout, /await clearPayment\(\)\.catch\(\(\) => undefined\)/);
  assert.ok(checkout.indexOf("const result = await checkoutFulfillment") < checkout.indexOf("await clearPayment().catch"));
  assert.ok(checkout.indexOf("await clearPayment().catch") < checkout.indexOf('pathname: "/buyer/fulfillment"'));
});

test("multi-Market checkout sends the selected Sortation convergence and Delivery Group", async () => {
  const calls = [];
  const { api } = loadApi(async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/delivery-options")) {
      return response({
        cartId: "cart:one",
        quoteRequired: true,
        options: [{
          kind: "home",
          goodsKobo: 10000,
          deliveryKobo: 2500,
          totalKobo: 12500,
          estimateExpiresAt: 2000,
          etaRange: { earliestAt: 4000, latestAt: 5000 },
          sortationPoint: { id: "sort:a", name: "Sortation A" },
        }],
        unavailableCount: 0,
      });
    }
    return response(quote);
  });
  await api.getFulfillmentDeliveryOptions({ cartId: "cart:one", deliveryGroupId: "group:edge", location: buyerLocation });
  await api.createFulfillmentQuote({
    cartId: "cart:one",
    deliveryGroupId: "group:edge",
    destination: { mode: "home", ...multiMarketHome, sortationPointId: "sort:a" },
  });
  assert.deepEqual(JSON.parse(calls[0].init.body), { cartId: "cart:one", location: buyerLocation, deliveryGroupId: "group:edge" });
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    cartId: "cart:one",
    destination: { mode: "home", ...multiMarketHome, sortationPointId: "sort:a" },
    deliveryGroupId: "group:edge",
  });
});
