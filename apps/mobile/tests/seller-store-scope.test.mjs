import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/features/seller/hooks.ts", import.meta.url), "utf8");
const client = readFileSync(new URL("../src/api/client.ts", import.meta.url), "utf8");
const runner = readFileSync(new URL("../app/runner/index.tsx", import.meta.url), "utf8");
const sellerTrip = readFileSync(new URL("../app/seller/trip.tsx", import.meta.url), "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
const requireStub = (id) => {
  if (id === "react") return { useState: () => [null, () => undefined] };
  return {};
};
new Function("require", "module", "exports", output)(requireStub, loaded, loaded.exports);
const { sellerOwnsProduct, sellerTripBadge } = loaded.exports;

const store = (id, name = "Shared Store") => ({
  id,
  market: "Balogun",
  name,
  sellerParticipantId: `seller:${id}`,
  exchangePoint: "Shared Point",
  shopItems: ["Tomatoes"],
  joinedAt: 1,
});
const handoff = (id, extra = {}) => ({
  id,
  type: "pickup",
  exchangePoint: "Shared Point",
  counterparty: "Shared Store",
  status: "pending",
  requestedAt: 1,
  ...extra,
});

test("Seller product scoping uses Store id and only falls back to name for legacy products", () => {
  const a = store("store:a");
  const b = store("store:b");
  const productA = { sellerName: "Shared Store", storeId: "store:a" };
  assert.equal(sellerOwnsProduct(productA, a), true);
  assert.equal(sellerOwnsProduct(productA, b), false);
  assert.equal(sellerOwnsProduct({ sellerName: "Shared Store" }, b), true);
  assert.equal(sellerOwnsProduct({ sellerName: "Other Store" }, b), false);
});

test("Seller trip badges do not leak same-location canonical handoffs across Stores", () => {
  const run = {
    id: "run:shared",
    market: "Balogun",
    status: "collecting",
    floorRateKobo: 1000,
    delivery: { kind: "plus-code", plusCode: "6FR5+8X Lagos" },
    stops: [],
    handoffs: [handoff("a", { storeId: "store:a" }), handoff("b", { storeId: "store:b" })],
  };
  assert.equal(sellerTripBadge(run, store("store:a")), 1);
  assert.equal(sellerTripBadge(run, store("store:b")), 1);
});

test("Seller trip badges retain legacy location fallback and exclude delivery handoffs", () => {
  const run = {
    id: "run:legacy",
    market: "Balogun",
    status: "collecting",
    floorRateKobo: 1000,
    delivery: { kind: "plus-code", plusCode: "6FR5+8X Lagos" },
    stops: [],
    handoffs: [handoff("legacy"), handoff("delivery", { type: "delivery" })],
  };
  assert.equal(sellerTripBadge(run, store("store:legacy")), 1);
});

test("pickup initiation and Seller Run scoping carry Store ids with legacy fallback", () => {
  assert.match(client, /handoffType: "pickup" \| "delivery"; exchangePointId: string; storeId\?: string \| undefined;/);
  assert.match(runner, /exchangePointId: nextStop\.exchangePoint, storeId: nextStop\.storeId/);
  assert.match(sellerTrip, /runId\?: string; storeId\?: string/);
  assert.match(sellerTrip, /const canonicalStoreId = storeId \?\? store\?\.id/);
  assert.match(sellerTrip, /subject\.storeId !== undefined \? subject\.storeId === storeId : subject\.exchangePoint === exchangePoint/);
  assert.match(sellerTrip, /handoff\.type === "pickup" && inStoreScope\(handoff, canonicalStoreId, scope\)/);
});
