import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const runnerHome = read("app/runner/trips.tsx");
const payoutCard = read("src/features/seller/payout.tsx");
const payments = read("src/api/payments.ts");

test("runner home exposes payout setup for the resolved runner in every run state", () => {
  assert.match(runnerHome, /const \{ participant \} = useActiveParticipant\(\)/);
  assert.match(runnerHome, /<PayoutAccountCard participantId=\{participant\.id\} recipientRole="runner" \/>/);
  assert.equal(runnerHome.match(/<PayoutAccountCard/g)?.length, 1);
  assert.doesNotMatch(runnerHome, /savePayoutAccount|resolvePayoutAccount|revokePayoutAccount/);
});

test("runner setup reuses verify-then-save and session-scoped participant APIs", () => {
  for (const api of ["getPayoutAccount", "resolvePayoutAccount", "savePayoutAccount", "revokePayoutAccount"]) {
    assert.match(payoutCard, new RegExp(`\\b${api}\\b`));
  }
  assert.match(payoutCard, /receive \{recipientRole\} payouts/);
  assert.match(payoutCard, /PAYOUT ACCOUNT SAVED/);
  assert.match(payoutCard, /maskAccountNumber\(account\.accountNumber\)/);
  assert.match(payments, /headers: \{ "content-type": "application\/json", \.\.\.authorization, \.\.\.participantHeaders\(\)/);
  assert.match(payments, /const authorization = sessionHeaders\(\)/);
});
