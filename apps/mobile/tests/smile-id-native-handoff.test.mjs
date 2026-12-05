import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadCapturedJob(deleted) {
  const source = readFileSync(new URL("../src/features/identity/captured-job.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  const context = vm.createContext({
    module,
    exports: module.exports,
    require(id) {
      if (id === "expo-file-system/legacy") return {
        EncodingType: { Base64: "base64" },
        readAsStringAsync: async (uri) => Buffer.from(`bytes:${uri}`).toString("base64"),
        deleteAsync: async (uri) => { deleted.push(uri); },
      };
      throw new Error(`Unexpected captured-job dependency: ${id}`);
    },
    Buffer,
  });
  vm.runInContext(compiled, context, { filename: "captured-job.ts" });
  return module.exports;
}

test("native captured jobs forward the sealed SDK package and delete every temporary capture", async () => {
  const deleted = [];
  const { forwardCapturedJob } = loadCapturedJob(deleted);
  const job = {
    selfieImage: "file:selfie",
    livenessImages: ["file:liveness-1", "file:liveness-2"],
    sessionDirectory: "file:session",
    headers: {
      "smileid-token": "capture-token",
      "smileid-source-sdk": "react-native",
      "smileid-source-sdk-version": "12.4.1",
    },
    encryptedPackage: "ab12",
    packageNonce: "01".repeat(12),
    packageTag: "23".repeat(16),
    capturedAt: "2026-12-05T10:00:00.000Z",
  };
  const consent = { version: "biometric-capture-v2", granted: true, grantedAt: 1 };
  let captured;
  await forwardCapturedJob(job, consent, async (input) => { captured = input; });

  assert.equal(captured.image, Buffer.from("bytes:file:selfie").toString("base64"));
  assert.deepEqual(Array.from(captured.livenessImages), [
    Buffer.from("bytes:file:liveness-1").toString("base64"),
    Buffer.from("bytes:file:liveness-2").toString("base64"),
  ]);
  assert.equal(captured.consent, consent);
  assert.deepEqual(JSON.parse(JSON.stringify(captured.sealedJob)), {
    headers: job.headers,
    encryptedPackage: job.encryptedPackage,
    packageNonce: job.packageNonce,
    packageTag: job.packageTag,
    capturedAt: job.capturedAt,
  });
  assert.deepEqual(deleted, ["file:selfie", "file:liveness-1", "file:liveness-2", "file:session"]);
});
