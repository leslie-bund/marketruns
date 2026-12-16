import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";
import {
  base64UrlBytes,
  createCodeVerifier,
  matchNativeAuthCallback,
  parseNativeAuthCallback,
  sha256Base64Url,
  sha256Bytes,
  validatedHttpsUrl,
} from "../src/api/native-auth-core.ts";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

function loadPendingStore(secureStore) {
  const source = readFileSync(new URL("../src/api/participant-native-store.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  const context = vm.createContext({
    module,
    exports: module.exports,
    require(id) {
      if (id === "expo-secure-store") return secureStore;
      throw new Error(`Unexpected pending-store dependency: ${id}`);
    },
  });
  vm.runInContext(compiled, context, { filename: "participant-native-store.ts" });
  return module.exports;
}

test("pure SHA-256 matches standard vectors including multi-block input", () => {
  const vectors = [
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    ["The quick brown fox jumps over the lazy dog", "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592"],
    ["a".repeat(1000), "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3"],
  ];
  for (const [input, expected] of vectors) assert.equal(hex(sha256Bytes(input)), expected);
});

test("S256 challenge matches the RFC 7636 vector with and without WebCrypto", async () => {
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const expected = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
  assert.equal(await sha256Base64Url(verifier, {}), expected);
  assert.equal(await sha256Base64Url(verifier, globalThis.crypto), expected);
});

test("base64url has no padding or base64-only alphabet", () => {
  assert.equal(base64UrlBytes(new Uint8Array([0xff, 0xff, 0xff])), "____");
  assert.equal(base64UrlBytes(new Uint8Array([0xfb, 0xef, 0xff])), "--__");
  assert.equal(base64UrlBytes(new Uint8Array([0x00])), "AA");
  assert.equal(base64UrlBytes(new Uint8Array([0x00, 0x00])), "AAA");
});

test("secure verifiers use cryptographic randomness and meet 43–128 character bounds", () => {
  const deterministic = {
    getRandomValues(array) {
      for (let index = 0; index < array.length; index += 1) array[index] = index % 256;
      return array;
    },
  };
  const shortest = createCodeVerifier(deterministic, 32);
  const longest = createCodeVerifier(deterministic, 96);
  assert.equal(shortest.length, 43);
  assert.equal(longest.length, 128);
  assert.match(shortest, /^[A-Za-z0-9_-]+$/);
  assert.match(longest, /^[A-Za-z0-9_-]+$/);
  assert.throws(() => createCodeVerifier({}, 32), /Secure randomness is unavailable/);
  assert.throws(() => createCodeVerifier(deterministic, 31), /32 and 96 bytes/);
  assert.doesNotMatch(readFileSync(new URL("../src/api/native-auth-core.ts", import.meta.url), "utf8"), /Math\.random|\bBuffer\b|\bbtoa\(/);
});

test("callback parsing requires the exact app route, valid values, and matching request", () => {
  const requestId = `nar_${"r".repeat(24)}`;
  const code = "c".repeat(43);
  const url = `marketruns://auth/callback?request=${requestId}&code=${code}`;
  assert.deepEqual(parseNativeAuthCallback(url), { requestId, code });
  assert.deepEqual(matchNativeAuthCallback(url, requestId), { requestId, code });
  assert.equal(parseNativeAuthCallback("https://example.com/auth/callback?request=x&code=y"), null);
  assert.throws(() => matchNativeAuthCallback(url, `nar_${"x".repeat(24)}`), (error) => error?.code === "native-request-mismatch");
  assert.throws(() => parseNativeAuthCallback(`${url}&code=${code}`), (error) => error?.code === "invalid-native-callback");
  assert.throws(() => parseNativeAuthCallback(`marketruns://auth/callback?request=${requestId}&code=short`), /invalid request or authorization code/);
});

test("only credential-free HTTPS provider and callback URLs are accepted", () => {
  assert.equal(validatedHttpsUrl("https://accounts.google.com/auth", "Provider"), "https://accounts.google.com/auth");
  assert.throws(() => validatedHttpsUrl("http://accounts.google.com/auth", "Provider"), /must be an HTTPS URL/);
  assert.throws(() => validatedHttpsUrl("https://user:secret@accounts.google.com/auth", "Provider"), /without embedded credentials/);
});

test("pending verifier state round-trips only through SecureStore and clears invalid state", async () => {
  const values = new Map();
  const deleted = [];
  const store = loadPendingStore({
    setItemAsync: async (key, value) => { values.set(key, value); },
    getItemAsync: async (key) => values.get(key) ?? null,
    deleteItemAsync: async (key) => { deleted.push(key); values.delete(key); },
  });
  const pending = { requestId: `nar_${"r".repeat(24)}`, verifier: "v".repeat(43), expiresAt: Date.now() + 60_000 };
  await store.savePendingNativeAuth(pending);
  assert.deepEqual(JSON.parse(JSON.stringify(await store.loadPendingNativeAuth())), pending);
  assert.match(values.get("market-runs.participant-auth-native-pending"), /verifier/);
  values.set("market-runs.participant-auth-native-pending", "not-json");
  assert.equal(await store.loadPendingNativeAuth(), null);
  assert.ok(deleted.includes("market-runs.participant-auth-native-pending"));
});

test("pending verifier persistence fails closed when SecureStore is unavailable", async () => {
  const store = loadPendingStore({ setItemAsync: async () => { throw new Error("keychain locked"); } });
  await assert.rejects(store.savePendingNativeAuth({ requestId: `nar_${"r".repeat(24)}`, verifier: "v".repeat(43), expiresAt: 1 }), /verifier was not persisted/);
});
