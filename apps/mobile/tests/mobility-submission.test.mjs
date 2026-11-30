import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const participantId = "runner:one/with slash";
const participant = { id: participantId, role: "runner" };
const input = {
  marketId: "Balogun",
  transportMode: "motorcycle",
  evidenceRefs: ["r2://archive/captures/vehicle-one.jpg", "r2://archive/captures/vehicle-two.jpg"],
};
const mobilityVerification = {
  participantId,
  transportMode: "motorcycle",
  status: "pending",
  submittedAt: 1_700_000_000_000,
  revalidationDueAt: null,
  updatedAt: 1_700_000_000_000,
};

class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function loadAdr({ fetchImpl, session = { token: "session-token" }, activeParticipant = participant, clearSession } = {}) {
  const source = readFileSync(new URL("../src/api/adr.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  const context = vm.createContext({
    module,
    exports: module.exports,
    require(id) {
      if (id === "./config") return { EDGE_URL: "http://edge.test", newId: (prefix) => `${prefix}:test` };
      if (id === "./client") return {
        ApiError,
        assertAuthenticatedWrite(method) {
          const verb = (method ?? "GET").toUpperCase();
          if (!["GET", "HEAD", "OPTIONS"].includes(verb) && (!activeParticipant || !session)) {
            throw new Error("Sign in with your verified participant account before making changes.");
          }
        },
      };
      if (id === "./auth") return {
        clearSession: clearSession ?? (async () => undefined),
        sessionHeaders: () => session ? { authorization: `Bearer ${session.token}` } : {},
      };
      if (id === "./participant") return {
        getActiveParticipant: () => activeParticipant,
        participantHeaders: () => activeParticipant ? { "x-participant-id": activeParticipant.id, "x-participant-role": activeParticipant.role } : {},
      };
      throw new Error(`Unexpected ADR dependency: ${id}`);
    },
    fetch: fetchImpl ?? (async () => { throw new Error("Unexpected fetch"); }),
    console,
  });
  vm.runInContext(compiled, context, { filename: "adr.ts" });
  return module.exports;
}

function response(body, { ok = true, status = 200, statusText = "OK" } = {}) {
  return { ok, status, statusText, json: async () => body };
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test("Mobility evidence posts the exact self-only request and returns only participant-safe response fields", async () => {
  let seen;
  const api = loadAdr({ fetchImpl: async (url, init) => {
    seen = { url, init };
    return response({ mobilityVerification: {
      ...mobilityVerification,
      evidenceRefs: input.evidenceRefs,
      reviewedBy: "ops:private",
      reviewedAt: 1_700_000_000_100,
    } });
  } });

  const result = await api.submitMobilityEvidence(input);

  assert.equal(seen.url, `http://edge.test/command/capabilities/${encodeURIComponent(participantId)}/mobility-verification/evidence`);
  assert.equal(seen.init.method, "POST");
  assert.deepEqual(JSON.parse(seen.init.body), input);
  assert.equal(seen.init.headers.authorization, "Bearer session-token");
  assert.equal(seen.init.headers["x-participant-id"], participantId);
  assert.equal(seen.init.headers["x-participant-role"], "runner");
  assert.deepEqual(plain(result), mobilityVerification);
  assert.equal("evidenceRefs" in result, false);
  assert.equal("reviewedBy" in result, false);
  assert.equal("reviewedAt" in result, false);
});

test("Mobility revalidation uses its dedicated route with the same exact pending-review payload", async () => {
  let seen;
  const api = loadAdr({ fetchImpl: async (url, init) => {
    seen = { url, init };
    return response({ mobilityVerification });
  } });

  const result = await api.submitMobilityRevalidation(input);

  assert.equal(seen.url, `http://edge.test/command/capabilities/${encodeURIComponent(participantId)}/mobility-verification/revalidation`);
  assert.equal(seen.init.method, "POST");
  assert.deepEqual(JSON.parse(seen.init.body), input);
  assert.deepEqual(plain(result), mobilityVerification);
});

test("Mobility submission preserves the exact server error without turning a refusal into approval", async () => {
  const details = { error: "mobility-revalidation-required", message: "Use revalidation for approved Mobility Verification" };
  const api = loadAdr({ fetchImpl: async () => response(details, { ok: false, status: 409, statusText: "Conflict" }) });

  await assert.rejects(api.submitMobilityEvidence(input), (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.code, "mobility-revalidation-required");
    assert.equal(error.message, details.message);
    assert.deepEqual(plain(error.details), details);
    return true;
  });
});

test("Mobility submission clears a rejected session and blocks unauthenticated writes before fetch", async () => {
  let cleared = 0;
  const unauthorized = loadAdr({
    fetchImpl: async () => response({ error: "session-expired", message: "Sign in again" }, { ok: false, status: 401, statusText: "Unauthorized" }),
    clearSession: async () => { cleared += 1; },
  });
  await assert.rejects(unauthorized.submitMobilityRevalidation(input), (error) => error.status === 401 && error.code === "session-expired");
  assert.equal(cleared, 1);

  let requests = 0;
  const signedOut = loadAdr({ session: null, fetchImpl: async () => { requests += 1; return response({ mobilityVerification }); } });
  await assert.rejects(signedOut.submitMobilityEvidence(input), /Sign in with your verified participant account/);
  assert.equal(requests, 0);
});
