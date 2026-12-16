import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [role, deviceId] = process.argv.slice(2);
if (!["buyer", "seller", "runner"].includes(role ?? "") || !deviceId) {
  throw new Error("Usage: MAESTRO_SYNTHETIC_AUTH=1 node scripts/provision-maestro-session.mjs <buyer|seller|runner> <simulator-udid>");
}
if (process.env.MAESTRO_SYNTHETIC_AUTH !== "1") {
  throw new Error("Synthetic session provisioning requires MAESTRO_SYNTHETIC_AUTH=1 and a disposable simulator");
}

const edge = "http://localhost:8787";
const participantId = `e2e-${role}-${Date.now()}`;
const document = String(Date.now()).slice(-11).padStart(11, "0");
const post = async (path, body) => {
  const response = await fetch(`${edge}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(`${path} returned ${response.status}: ${JSON.stringify(json)}`);
  return json;
};

const recorded = await post("/command", {
  type: "participant.onboarded",
  participantId,
  role,
  displayName: `Maestro Error ${role}`,
  email: `${participantId}@example.com`,
  consentAt: Date.now(),
  consentVersion: "kyc-onboarding-v1",
  consumerPolicyVersion: "consumer-refund-v1",
  idDocumentType: "bvn",
  idDocument: document,
  market: "Balogun",
});
if (!recorded.enrollmentProof) throw new Error("The local identity service returned no enrollment proof");

const enrolled = await post("/auth/face/enroll", {
  participantId,
  enrollmentProof: recorded.enrollmentProof,
  image: Buffer.from(`selfie-${participantId}`).toString("base64"),
  livenessImages: Array.from({ length: 6 }, (_, index) => Buffer.from(`frame-${participantId}-${index}`).toString("base64")),
  consent: { version: "biometric-capture-v2", granted: true, grantedAt: Date.now() },
});
if (enrolled.modelVersion !== "stub-sha512-dev" || !enrolled.session) {
  throw new Error("Authenticated error flows require the local stub face verifier");
}

const profileResponse = await fetch(`${edge}/participants/${participantId}`, {
  headers: { authorization: `Bearer ${enrolled.session.token}` },
});
const profile = await profileResponse.json();
if (!profileResponse.ok) throw new Error(`Participant read returned ${profileResponse.status}: ${JSON.stringify(profile)}`);

try {
  execFileSync("xcrun", ["simctl", "terminate", deviceId, "ng.marketruns.app"], { stdio: "ignore" });
} catch {}
const data = execFileSync("xcrun", ["simctl", "get_app_container", deviceId, "ng.marketruns.app", "data"], { encoding: "utf8" }).trim();
const storage = join(data, "Library", "Application Support", "ng.marketruns.app", "RCTAsyncLocalStorage_V1");
mkdirSync(storage, { recursive: true });
writeFileSync(join(storage, "manifest.json"), JSON.stringify({
  "market-runs:active-participant": JSON.stringify(profile.participant),
  "market-runs:auth-session": JSON.stringify(enrolled.session),
  "market-runs:active-market": "Balogun",
}), { mode: 0o600 });
console.log(`Provisioned synthetic ${role} ${participantId} on the disposable simulator`);
