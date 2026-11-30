import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const kyc = read("app/onboarding/kyc.tsx");
const face = read("app/onboarding/face.tsx");
const launch = read("app/index.tsx");
const participant = read("src/api/participant.ts");
const client = read("src/api/client.ts");

test("raw documents and enrollment credentials never ride onboarding route params", () => {
  assert.doesNotMatch(kyc, /params:\s*\{[^}]*enrollmentProof/);
  assert.doesNotMatch(kyc, /docNumber\s*:/);
  assert.doesNotMatch(face, /docNumber|docType/);
  assert.match(face, /getPendingEnrollment/);
});

test("the participant cache uses the minimized self-profile contract", () => {
  assert.match(participant, /ParticipantSelfSchema/);
  assert.match(client, /Promise<ParticipantSelf \| null>/);
  assert.match(client, /ParticipantSelfSchema/);
});

test("preverified staging identity is never labeled verified and a completed enrollment can be recovered", () => {
  assert.match(launch, /PREVERIFIED/);
  assert.doesNotMatch(launch, /kycEligible \? "✓ VERIFIED"/);
  assert.match(launch, /Already completed face enrollment\? Sign in/);
});

test("loading and writing the active participant removes legacy sensitive fields from storage", async () => {
  const require = createRequire(import.meta.url);
  const ts = require("typescript");
  const selfKeys = ["id", "role", "displayName", "email", "verifiedLegalName", "kycStatus", "idDocumentType", "consumerPolicyAcceptedAt", "consumerPolicyVersion", "markets", "createdAt"];
  const ParticipantSelfSchema = {
    parse(value) {
      if (!value || typeof value.id !== "string" || typeof value.role !== "string") throw new Error("invalid self-profile");
      return Object.fromEntries(selfKeys.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]));
    },
    safeParse(value) {
      try { return { success: true, data: this.parse(value) }; } catch { return { success: false }; }
    },
  };
  const values = new Map();
  const legacy = {
    id: "participant:one", role: "buyer", displayName: "Amina", email: "amina@example.com",
    kycStatus: "verified", idDocumentType: "bvn", idDocumentHash: "sensitive-hash",
    facialCaptureRef: "r2://archive/captures/private.jpg", consentAt: 1, consentVersion: "kyc-onboarding-v1",
    markets: ["Balogun"], createdAt: 1,
  };
  values.set("market-runs:active-participant", JSON.stringify(legacy));
  const storage = {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => { values.set(key, value); },
    removeItem: async (key) => { values.delete(key); },
  };
  const module = { exports: {} };
  const context = vm.createContext({
    module, exports: module.exports,
    require(id) {
      if (id === "@react-native-async-storage/async-storage") return { __esModule: true, default: storage };
      if (id === "@market-runs/proto") return { ParticipantSelfSchema };
      if (id === "react") return { useEffect() {}, useState: (value) => [value, () => undefined] };
      if (id === "./auth") return { clearSession: async () => undefined };
      throw new Error(`Unexpected participant dependency: ${id}`);
    },
  });
  const compiled = ts.transpileModule(read("src/api/participant.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInContext(compiled, context, { filename: "participant.ts" });
  const cached = await module.exports.loadActiveParticipant();
  assert.equal(cached.idDocumentHash, undefined);
  assert.equal(cached.facialCaptureRef, undefined);
  assert.equal(JSON.parse(values.get("market-runs:active-participant")).consentAt, undefined);
  await module.exports.setActiveParticipant({ ...legacy, displayName: "Mina" });
  const rewritten = JSON.parse(values.get("market-runs:active-participant"));
  assert.equal(rewritten.displayName, "Mina");
  assert.equal(rewritten.idDocumentHash, undefined);
  assert.equal(rewritten.facialCaptureRef, undefined);
});
