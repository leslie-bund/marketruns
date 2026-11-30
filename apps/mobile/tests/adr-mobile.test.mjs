import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { batteryPercent } from "../src/features/runner/presence-rules.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const api = read("src/api/adr.ts");
const capabilities = read("app/capabilities.tsx");
const sellerJoin = read("app/seller/join.tsx");
const store = read("app/seller/store.tsx");
const auction = read("src/features/buyer/TripAuctionPanel.tsx");
const runner = read("app/runner/index.tsx");
const work = read("src/features/runner/RunnerWorkCard.tsx");
const presence = read("src/features/runner/presence.tsx");
const muster = read("src/features/run/MusterRunStatus.tsx");
const buyerRun = read("app/buyer/run.tsx");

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

test("buyer auction selection is explicit, expiry-aware, and server-funded", () => {
  const checkout = read("app/buyer/checkout.tsx");
  assert.match(checkout, /Proposed delivery price/);
  assert.match(checkout, /Floor Rate advice/);
  assert.match(checkout, /quote\.goodsKobo \+ collectionDeliveryKobo/);
  assert.match(checkout, /proposedDeliveryPriceKobo/);
  assert.match(read("src/api/client.ts"), /delivery\.kind === "plus-code" && options\.proposedDeliveryPriceKobo !== undefined/);
  assert.match(auction, /selectTripAuctionOffer\(run\.id, offerId, refs\)/);
  assert.match(auction, /offer\.expiresAt <= now/);
  assert.match(auction, /EXPIRED · NO AUTOMATIC WINNER/);
  assert.match(auction, /payment-top-up-required/);
  assert.match(auction, /AuctionFundingRequirementSchema\.safeParse/);
  assert.match(auction, /confirmCharge\(/);
  assert.match(auction, /pending\.funding\.requiredTopUpKobo/);
  for (const field of ["transportMode", "mobilityVerification", "reputationBps", "completedRunCount", "currentWorkload"]) assert.ok(auction.includes(field));
  assert.doesNotMatch(auction, /sort\(|runnerId.*contact|precise|phone/);
});

test("Gig discovery keeps eligible auctions and assigned Runs on the scoped active-Runs contract", () => {
  const client = read("src/api/client.ts");
  const hooks = read("src/features/run/hooks.ts");
  assert.match(client, /export async function listActiveRuns[\s\S]*\/runs\/active\$\{query\}/);
  assert.match(hooks, /export function useRunnerPool[\s\S]*usePoll\(listActiveRuns, intervalMs\)/);
  assert.match(runner, /run\.available\.map/);
  assert.match(runner, /run\.claimed\.map/);
  assert.match(work, /run\.kind === "buyer-location"/);
  assert.doesNotMatch(runner, /Gig.{0,100}(?:unavailable|blocked|not supported|not available)/i);
});

test("Runner work requires fresh Presence, 50% battery, and no active Run", () => {
  assert.equal(batteryPercent(0.5), 50);
  assert.equal(batteryPercent(0.494), 49);
  assert.equal(batteryPercent(-1), null);
  assert.match(work, /hasActiveRun \|\| !presence\.fresh/);
  assert.match(work, /offerTripAuction/);
  assert.match(work, /acceptMusterRun/);
  assert.match(work, /claimRun/);
  assert.match(presence, /batteryAllowsNewWork\(batteryLevel\)/);
  assert.match(presence, /batteryCrossedBelowMinimum/);
  assert.match(presence, /requestBackgroundPermissionsAsync/);
  assert.match(presence, /startLocationUpdatesAsync/);
  assert.match(presence, /startGeofencingAsync/);
  assert.match(presence, /server expiry covers missing signals and geofence exit detection is not guaranteed/);
  assert.match(presence, /Foreground Presence remains available/);
  assert.doesNotMatch(work, /RunMap|plusCode|buyerId|phone|contact/);
});

test("Muster Receipt, Buyer Collection, and measurement remain separate participant states", () => {
  assert.match(muster, /AWAITING POINT RECEIPT/);
  assert.match(muster, /READY FOR BUYER COLLECTION/);
  assert.match(muster, /MEASUREMENT PENDING/);
  assert.match(muster, /Calibrated scale/);
  assert.match(muster, /never reprices this Run or changes Settlement/);
  assert.match(muster, /24 hours/);
  assert.match(muster, /72 hours/);
  assert.doesNotMatch(muster, /auto-confirm|autoConfirmed|deliveryCode/);
  assert.match(buyerRun, /currentKind === "muster-point"/);
  assert.match(buyerRun, /MusterRunStatus/);
});

test("participant-facing routes never expose pool account details", () => {
  for (const source of [api, capabilities, runner, work, auction, muster]) {
    assert.doesNotMatch(source, /poolSettlementAccount|PoolSettlementAccount|accountNumber|accountName|bankCode/);
  }
});
