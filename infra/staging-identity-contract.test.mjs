import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const rehearsal = read("infra/staging-paid-rehearsal.mjs");
const stagingCheck = read("infra/staging-check.sh");
const identityConfig = read("infra/wrangler.identity.toml");

test("staging face threshold is explicit without changing the production fallback", () => {
  const production = identityConfig.split("[env.production]")[1].split("[env.staging]")[0];
  const staging = identityConfig.split("[env.staging]")[1];
  assert.match(staging, /^FACE_MATCH_THRESHOLD = "0\.4"$/m);
  assert.doesNotMatch(production, /^FACE_MATCH_THRESHOLD =/m);
});

test("paid rehearsal polls jobs with an authenticated POST body and canonical pickup Store id", () => {
  assert.match(rehearsal, /request\("POST", `\$\{edge\}\/auth\/face\/job`/);
  assert.match(rehearsal, /body: \{ jobId: role\.jobId, participantId: role\.participantId, enrollmentProof: role\.enrollmentProof \}/);
  assert.doesNotMatch(rehearsal, /request\("GET", `\$\{edge\}\/auth\/face\/job\//);
  assert.match(rehearsal, /storeId: stop\.storeId/);
});

test("paid rehearsal output and evidence exclude job handles and enrollment proofs", () => {
  assert.match(rehearsal, /enrollmentproof\|jobid\|image/i);
  assert.doesNotMatch(rehearsal, /jobIds=|jobId=\$\{|jobId: role\.jobId \?\? null/);
  assert.doesNotMatch(rehearsal, /(?:log|console\.(?:log|error))\([^\n]*(?:role\.jobId|enrollmentProof)/);
});

test("staging live gate requires authentication on the current job-poll route", () => {
  assert.match(stagingCheck, /edge identity job poll rejects anonymous synthetic job" http_status_is 401/);
  assert.match(stagingCheck, /\$EDGE_PUBLIC_URL\/auth\/face\/job" --request POST/);
  assert.doesNotMatch(stagingCheck, /auth\/face\/job\/00000000/);
});
