import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { batteryPercent } from "../src/features/runner/presence-rules.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const api = read("src/api/adr.ts");
const capabilities = read("app/capabilities.tsx");
const sellerJoin = read("app/seller/join.tsx");
const store = read("app/seller/store.tsx");
const presence = read("src/features/runner/presence.tsx");

test("capability activation uses server routes and replaces the selected session", () => {
  assert.match(api, /\/command\/capabilities\/activate/);
  assert.match(api, /\/command\/capabilities\/switch/);
  assert.match(capabilities, /replaceAuthSession\(result\.session\)/);
  assert.match(capabilities, /catch \(error\) \{ await clearSession\(\); throw error; \}/);
  assert.match(capabilities, /currentRunner\?\.runnerKind === "internal"/);
  assert.match(capabilities, /Open Buyer first for independent activation/);
  assert.match(capabilities, /referralCode\.trim\(\)/);
  assert.match(capabilities, /participant\.kycStatus === "verified" \? "IDENTITY VERIFIED"/);
  assert.doesNotMatch(capabilities, /PoolSettlementAccount|accountNumber|bankCode/);
});

test("Internal Runners view, copy, and share only their server-issued referral code", () => {
  assert.match(api, /issueRunnerReferralCode/);
  assert.match(api, /getRunnerReferralCode/);
  assert.match(api, /\/referral-code\?marketId=/);
  assert.match(capabilities, /issueRunnerReferralCode\(market\)/);
  assert.match(capabilities, /Clipboard\.setString\(runnerReferralCode\.code\)/);
  assert.match(capabilities, /Share\.share\(\{ message: runnerReferralCode\.code \}\)/);
  assert.match(capabilities, /canViewReferralCode/);
  assert.match(capabilities, /Referring Runner id/);
  assert.doesNotMatch(capabilities, /reward|earn|bonus|commission|access.*Seller|PoolSettlementAccount|accountNumber|bankCode/i);
});

test("Mobility evidence and revalidation stay camera-only and pending Ops review", () => {
  assert.match(api, /submitMobilityEvidence/);
  assert.match(api, /submitMobilityRevalidation/);
  assert.match(capabilities, /mobility-verification\/\$\{kind\}|submitMobilityRevalidation\(input\)/);
  assert.match(capabilities, /submitMobilityEvidence\(input\)/);
  assert.match(capabilities, /Mobility Verification is pending Ops review/);
  assert.match(capabilities, /GovernanceEvidenceInput/);
  assert.doesNotMatch(capabilities, /reviewedBy|reviewedAt|reviewNote|launchImageLibrary|media-library/);
});

test("Store onboarding and management use structured Pickup Location and governance routes", () => {
  assert.match(sellerJoin, /getDeviceLocationFix/);
  assert.match(sellerJoin, /pickupLocation: \{/);
  assert.match(sellerJoin, /location: locationFromFix\(fix\)/);
  assert.match(sellerJoin, /instructions\.trim\(\)/);
  for (const route of ["/store/items", "/store/revisions", "/store/clearances/"]) assert.ok(api.includes(route));
  assert.match(store, /deactivateShopItem/);
  assert.match(store, /restarts the full 120-hour wait/);
  assert.match(store, /submitClearanceEvidence/);
  assert.match(store, /Submit revalidation evidence/);
  assert.match(read("src/features/seller/governance-evidence.tsx"), /takePictureAsync/);
  assert.doesNotMatch(read("src/features/seller/governance-evidence.tsx"), /launchImageLibrary|media-library/);
});

test("buyer fulfillment checkout uses computed options, reserved quotes, and Delivery Groups", () => {
  const checkout = read("app/buyer/checkout.tsx");
  assert.match(checkout, /getFulfillmentDeliveryOptions/);
  assert.match(checkout, /createFulfillmentQuote/);
  assert.match(checkout, /checkoutFulfillment\(\{ cartId, quoteId: quote\.quoteId, paymentRefs: refs \}\)/);
  assert.match(checkout, /quote required/);
  assert.match(checkout, /pathname: "\/buyer\/fulfillment"/);
  assert.match(checkout, /groupId: result\.deliveryGroupId/);
  assert.doesNotMatch(checkout, /Proposed delivery price|Floor Rate advice|proposedDeliveryPriceKobo|designated|recoverCheckout|recordRunId/);
});

test("participant-facing routes never expose pool account details", () => {
  for (const source of [api, capabilities]) {
    assert.doesNotMatch(source, /poolSettlementAccount|PoolSettlementAccount|accountNumber|accountName|bankCode/);
  }
});
