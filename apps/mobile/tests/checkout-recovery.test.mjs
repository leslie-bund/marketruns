import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkoutRecoveryRunId } from "../src/features/buyer/checkout-recovery.ts";

const checkoutScreen = readFileSync(new URL("../app/buyer/checkout.tsx", import.meta.url), "utf8");

test("a checkout tombstone recovers only its server-issued run id", () => {
  const error = {
    status: 409,
    code: "cart-already-checked-out",
    details: { runId: "run:cart:Balogun:buyer:one", retiredAt: 123 },
  };
  assert.equal(checkoutRecoveryRunId(error), "run:cart:Balogun:buyer:one");
});

test("other checkout errors and malformed tombstones remain ordinary failures", () => {
  assert.equal(checkoutRecoveryRunId({ status: 409, code: "payment-hold-insufficient", details: { runId: "run:wrong" } }), null);
  assert.equal(checkoutRecoveryRunId({ status: 500, code: "cart-already-checked-out", details: { runId: "run:wrong" } }), null);
  assert.equal(checkoutRecoveryRunId({ status: 409, code: "cart-already-checked-out", details: {} }), null);
  assert.equal(checkoutRecoveryRunId({ status: 409, code: "cart-already-checked-out", details: { runId: "" } }), null);
  assert.equal(checkoutRecoveryRunId(new Error("network unavailable")), null);
});

test("replacement checkout retries the same reserved quote and opens its Delivery Group", () => {
  assert.match(checkoutScreen, /checkoutOutcomeUnknown\(error\)/);
  assert.match(checkoutScreen, /Retry with this same quote and the same confirmed payment references/);
  assert.match(checkoutScreen, /checkoutFulfillment\(\{ cartId, quoteId: quote\.quoteId, paymentRefs: refs \}\)/);
  assert.match(checkoutScreen, /pathname: "\/buyer\/fulfillment"/);
  assert.match(checkoutScreen, /groupId: result\.deliveryGroupId/);
  assert.doesNotMatch(checkoutScreen, /recoverCheckout|recordRunId|pathname: "\/buyer\/run"/);
});
