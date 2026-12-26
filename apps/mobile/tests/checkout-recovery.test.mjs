import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
const checkoutScreen = readFileSync(new URL("../app/buyer/checkout.tsx", import.meta.url), "utf8");

test("replacement checkout retries the same reserved quote and opens its Delivery Group", () => {
  assert.match(checkoutScreen, /checkoutOutcomeUnknown\(error\)/);
  assert.match(checkoutScreen, /Retry with this same quote and the same confirmed payment references/);
  assert.match(checkoutScreen, /checkoutFulfillment\(\{ cartId, quoteId: quote\.quoteId, paymentRefs: refs \}\)/);
  assert.match(checkoutScreen, /pathname: "\/buyer\/fulfillment"/);
  assert.match(checkoutScreen, /groupId: result\.deliveryGroupId/);
  assert.doesNotMatch(checkoutScreen, /recoverCheckout|recordRunId|pathname: "\/buyer\/run"/);
});
