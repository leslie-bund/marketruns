import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";
import * as nativeCore from "../src/api/native-auth-core.ts";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

function compile(path) {
  return ts.transpileModule(read(path), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
}

function loadCredentialStore({ platform = "ios", secureStore = {}, asyncStorage = {}, nodeEnv = "development" } = {}) {
  const storage = {
    getItem: async () => null,
    setItem: async () => undefined,
    removeItem: async () => undefined,
    ...asyncStorage,
  };
  const secure = {
    getItemAsync: async () => null,
    setItemAsync: async () => undefined,
    deleteItemAsync: async () => undefined,
    ...secureStore,
  };
  const module = { exports: {} };
  const context = vm.createContext({
    module,
    exports: module.exports,
    require(id) {
      if (id === "@react-native-async-storage/async-storage") return { __esModule: true, default: storage };
      if (id === "expo-secure-store") return secure;
      if (id === "react-native") return { Platform: { OS: platform } };
      throw new Error(`Unexpected credential-store dependency: ${id}`);
    },
    process: { env: { NODE_ENV: nodeEnv } },
  });
  vm.runInContext(compile("src/api/participant-credential-store.ts"), context, { filename: "participant-credential-store.ts" });
  return { store: module.exports, storage, secure };
}

class StubAuthError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function response(body, { status = 200, headers = {} } = {}) {
  const normalized = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "ERROR",
    headers: { get: (name) => normalized[name.toLowerCase()] ?? null },
    json: async () => body,
  };
}

function loadParticipantAuth({ fetchImpl, initialCredential = null, initialPending = null } = {}) {
  let credential = initialCredential;
  let pending = initialPending;
  const module = { exports: {} };
  const context = vm.createContext({
    module,
    exports: module.exports,
    require(id) {
      if (id === "./config") return { EDGE_URL: "http://identity.test" };
      if (id === "./auth") return { AuthError: StubAuthError };
      if (id === "./participant-credential-store") return {
        getParticipantCredential: async () => credential,
        saveParticipantCredential: async (value) => { credential = value; },
        clearParticipantCredential: async () => { credential = null; },
      };
      if (id === "./native-auth-core") return nativeCore;
      if (id === "./participant-native-store") return {
        savePendingNativeAuth: async (value) => { pending = { ...value }; },
        loadPendingNativeAuth: async () => pending ? { ...pending } : null,
        clearPendingNativeAuth: async () => { pending = null; },
      };
      throw new Error(`Unexpected participant-auth dependency: ${id}`);
    },
    fetch: fetchImpl ?? (async () => { throw new Error("Unexpected fetch"); }),
    URL,
  });
  vm.runInContext(compile("src/api/participant-auth.ts"), context, { filename: "participant-auth.ts" });
  return { auth: module.exports, getCredential: () => credential, getPending: () => pending, setPending: (value) => { pending = value; } };
}

const link = {
  participantId: "prt_participant_one",
  linkedAt: 1000,
  participantBearerRequired: true,
  freshFacePath: "/auth/face/verify",
};

test("native participant credentials use SecureStore only and never fall back to AsyncStorage", async () => {
  const secureWrites = [];
  let insecureWrites = 0;
  const { store } = loadCredentialStore({
    secureStore: {
      setItemAsync: async (key, value) => { secureWrites.push([key, value]); },
      getItemAsync: async (key) => key === "market-runs.participant-credential" ? "credential-secret" : null,
    },
    asyncStorage: {
      setItem: async () => { insecureWrites += 1; },
      getItem: async () => { throw new Error("native credential must not use AsyncStorage"); },
    },
  });
  await store.saveParticipantCredential("credential-secret");
  assert.equal(await store.getParticipantCredential(), "credential-secret");
  assert.deepEqual(secureWrites, [["market-runs.participant-credential", "credential-secret"]]);
  assert.equal(insecureWrites, 0);
});

test("native SecureStore failure cannot silently persist a credential insecurely", async () => {
  let insecureWrites = 0;
  const { store } = loadCredentialStore({
    secureStore: { setItemAsync: async () => { throw new Error("keychain locked"); } },
    asyncStorage: { setItem: async () => { insecureWrites += 1; } },
  });
  await assert.rejects(store.saveParticipantCredential("credential-secret"), (error) => error?.code === "secure-store-unavailable");
  assert.equal(insecureWrites, 0);
});

test("web development fallback is explicitly marked insecure and production web refuses it", async () => {
  const writes = [];
  const { store } = loadCredentialStore({
    platform: "web",
    secureStore: { setItemAsync: async () => { throw new Error("web fallback must not use SecureStore shim"); } },
    asyncStorage: { setItem: async (key, value) => { writes.push([key, value]); } },
  });
  await store.saveParticipantCredential("web-credential");
  assert.equal(writes[0][0], "market-runs:participant-credential-INSECURE-dev-web");
  assert.match(writes[0][0], /INSECURE-dev-web/);

  const production = loadCredentialStore({ platform: "web", nodeEnv: "production" });
  await assert.rejects(production.store.saveParticipantCredential("web-credential"), /native development build/);
  assert.equal(await production.store.getParticipantCredential(), null);
});

test("set-auth-token parsing requires a single usable credential", () => {
  const { auth } = loadParticipantAuth();
  assert.equal(auth.parseSetAuthToken({ get: (name) => name === "set-auth-token" ? "credential-token" : null }), "credential-token");
  assert.throws(() => auth.parseSetAuthToken({ get: () => null }), (error) => error?.code === "missing-participant-credential");
  assert.throws(() => auth.parseSetAuthToken({ get: () => "token with spaces" }), /usable set-auth-token/);
});

test("email sign-up and sign-in store the header credential and resolve the canonical Participant", async () => {
  const calls = [];
  const { auth, getCredential } = loadParticipantAuth({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/participant-auth/participant")) return response(link);
      return response({ user: { id: "credential-user" } }, { headers: { "set-auth-token": "credential-token" } });
    },
  });

  assert.equal((await auth.signUpWithEmail({ name: "Amina", email: "amina@example.com", password: "correct-horse-12" })).participantId, link.participantId);
  assert.equal(getCredential(), "credential-token");
  await auth.signInWithEmail({ email: "amina@example.com", password: "correct-horse-12" });
  assert.equal(calls.length, 4);
  assert.ok(calls.every((call) => call.init.headers.origin === "marketruns://"));
  assert.deepEqual(JSON.parse(calls[0].init.body), { name: "Amina", email: "amina@example.com", password: "correct-horse-12" });
  assert.equal(calls[0].init.headers.authorization, undefined);
  assert.equal(calls[1].init.method, "GET");
  assert.equal(calls[1].init.headers.authorization, "Bearer credential-token");
  assert.equal(calls[2].init.headers.authorization, undefined);
  assert.equal(calls[3].init.headers.authorization, "Bearer credential-token");
});

test("credential, face proof, and Participant bearer headers stay separate during exchange", async () => {
  let seen;
  const session = { token: "short-participant-bearer", tokenId: "token:one", expiresAt: 5000 };
  const { auth } = loadParticipantAuth({
    initialCredential: "credential-token",
    fetchImpl: async (_url, init) => {
      seen = init;
      return response({ participantId: link.participantId, session, trustedDeviceRegistrationPath: "/auth/device-key/register" });
    },
  });
  const exchanged = await auth.exchangeParticipantCredential({ faceToken: "short-participant-bearer" });
  assert.equal(seen.headers.authorization, "Bearer credential-token");
  assert.equal(seen.headers["x-face-authorization"], "Bearer short-participant-bearer");
  assert.equal(exchanged.session.token, "short-participant-bearer");
  assert.equal(exchanged.trustedDeviceRegistrationPath, "/auth/device-key/register");
  assert.doesNotMatch(read("src/api/participant-auth.ts"), /sessionHeaders|participantHeaders/);
});

test("credential-only exchange refusal propagates without registering a trusted device", async () => {
  let seen;
  const { auth } = loadParticipantAuth({
    initialCredential: "credential-token",
    fetchImpl: async (_url, init) => {
      seen = init;
      return response({ error: "fresh-face-required", message: "complete face verification" }, { status: 403 });
    },
  });
  await assert.rejects(auth.exchangeParticipantCredential({}), (error) => error?.code === "fresh-face-required" && error?.status === 403);
  assert.equal(seen.headers.authorization, "Bearer credential-token");
  assert.equal(seen.headers["x-face-authorization"], undefined);
  assert.doesNotMatch(read("src/api/participant-auth.ts"), /registerDeviceKey|device-key\/register"\s*,/);
});

test("magic-link and social functions create native PKCE requests and use the returned callback", async () => {
  const calls = [];
  const requestId = `nar_${"r".repeat(24)}`;
  const callbackUrl = `https://identity.test/participant-auth/native/callback?request=${requestId}`;
  const { auth, getPending } = loadParticipantAuth({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/participant-auth/native/requests")) {
        return response({ requestId, callbackUrl, redirectUri: "marketruns://auth/callback", expiresAt: Date.now() + 60_000 }, { status: 201 });
      }
      return response(url.endsWith("/sign-in/social") ? { url: "https://accounts.google.com/o/oauth2/auth" } : { status: true });
    },
  });
  const magicRequest = await auth.requestParticipantMagicLink("amina@example.com");
  const { url, request: socialRequest } = await auth.startParticipantSocialSignIn("google");
  assert.equal(url, "https://accounts.google.com/o/oauth2/auth");
  assert.equal(magicRequest.callbackUrl, callbackUrl);
  assert.equal(socialRequest.requestId, requestId);
  assert.match(calls[0].url, /\/participant-auth\/native\/requests$/);
  assert.match(calls[2].url, /\/participant-auth\/native\/requests$/);
  const nativeBody = JSON.parse(calls[0].init.body);
  assert.match(nativeBody.codeChallenge, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(nativeBody.redirectUri, "marketruns://auth/callback");
  assert.equal(nativeBody.email, "amina@example.com");
  assert.equal(nativeBody.verifier, undefined);
  assert.deepEqual(JSON.parse(calls[1].init.body), { email: "amina@example.com", callbackURL: callbackUrl });
  assert.deepEqual(JSON.parse(calls[3].init.body), { provider: "google", callbackURL: callbackUrl });
  assert.equal(getPending().requestId, requestId);
  assert.match(getPending().verifier, /^[A-Za-z0-9_-]{43,128}$/);
});

test("deep-link exchange uses the private verifier, stores only the header credential, and resolves Participant", async () => {
  const requestId = `nar_${"r".repeat(24)}`;
  const code = "c".repeat(43);
  const verifier = "v".repeat(43);
  const calls = [];
  const { auth, getCredential, getPending } = loadParticipantAuth({
    initialPending: { requestId, verifier, expiresAt: Date.now() + 60_000 },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/participant-auth/native/exchange")) {
        return response({ expiresAt: Date.now() + 60_000 }, { headers: { "set-auth-token": "native-credential" } });
      }
      return response(link);
    },
  });
  const resolved = await auth.completeParticipantNativeAuth(`marketruns://auth/callback?request=${requestId}&code=${code}`);
  assert.equal(resolved.participantId, link.participantId);
  assert.equal(getCredential(), "native-credential");
  assert.equal(getPending(), null);
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[0].init.body), { requestId, code, verifier });
  assert.equal(calls[0].init.body.includes("native-credential"), false);
  assert.equal(calls[0].url.includes("native-credential"), false);
  assert.equal(calls[1].init.headers.authorization, "Bearer native-credential");
});

test("wrong-request callbacks fail and clear the pending verifier without an exchange", async () => {
  let requests = 0;
  const requestId = `nar_${"r".repeat(24)}`;
  const { auth, getPending } = loadParticipantAuth({
    initialPending: { requestId, verifier: "v".repeat(43), expiresAt: Date.now() + 60_000 },
    fetchImpl: async () => { requests += 1; return response({}); },
  });
  const wrong = `nar_${"x".repeat(24)}`;
  await assert.rejects(
    auth.completeParticipantNativeAuth(`marketruns://auth/callback?request=${wrong}&code=${"c".repeat(43)}`),
    (error) => error?.code === "native-request-mismatch",
  );
  assert.equal(requests, 0);
  assert.equal(getPending(), null);
});

test("replay and expired exchange errors propagate and clear pending state", async () => {
  const requestId = `nar_${"r".repeat(24)}`;
  const code = "c".repeat(43);
  const replay = loadParticipantAuth({
    initialPending: { requestId, verifier: "v".repeat(43), expiresAt: Date.now() + 60_000 },
    fetchImpl: async () => response({ error: "authorization-code-already-used", message: "already used" }, { status: 409 }),
  });
  await assert.rejects(
    replay.auth.completeParticipantNativeAuth({ requestId, code }),
    (error) => error?.code === "authorization-code-already-used" && error?.status === 409,
  );
  assert.equal(replay.getPending(), null);

  let requests = 0;
  const expired = loadParticipantAuth({
    initialPending: { requestId, verifier: "v".repeat(43), expiresAt: Date.now() - 1 },
    fetchImpl: async () => { requests += 1; return response({}); },
  });
  await assert.rejects(expired.auth.completeParticipantNativeAuth({ requestId, code }), (error) => error?.code === "native-request-expired");
  assert.equal(expired.getPending(), null);
  assert.equal(requests, 0);
});

test("Better Auth request failure clears a newly created pending verifier", async () => {
  const requestId = `nar_${"r".repeat(24)}`;
  const { auth, getPending } = loadParticipantAuth({
    fetchImpl: async (url) => url.endsWith("/participant-auth/native/requests")
      ? response({ requestId, callbackUrl: `https://identity.test/participant-auth/native/callback?request=${requestId}`, redirectUri: "marketruns://auth/callback", expiresAt: Date.now() + 60_000 }, { status: 201 })
      : response({ error: "mail-unavailable", message: "mail unavailable" }, { status: 503 }),
  });
  await assert.rejects(auth.requestParticipantMagicLink("amina@example.com"), (error) => error?.code === "mail-unavailable");
  assert.equal(getPending(), null);
});

test("UI handles deep links, cancellation, and timeout without inferring browser success", () => {
  const signin = read("app/signin.tsx");
  const face = read("app/onboarding/face.tsx");
  const recovery = read("app/device-reset.tsx");
  const launch = read("app/index.tsx");
  const auth = read("src/api/auth.ts");
  assert.match(signin, /signUpWithEmail|signInWithEmail/);
  assert.match(signin, /requestParticipantMagicLink/);
  assert.match(signin, /startParticipantSocialSignIn/);
  assert.match(signin, /Linking\.addEventListener\("url"/);
  assert.match(signin, /Linking\.getInitialURL\(\)/);
  assert.match(signin, /completeParticipantNativeAuth/);
  assert.match(signin, /cancelParticipantNativeAuth/);
  assert.match(signin, /setTimeout\(\(\) => void expire\(\), remaining\)/);
  assert.doesNotMatch(signin, /Native completion is unavailable|\/dashboard/);
  assert.match(signin, /Linking\.openURL/);
  assert.match(signin, /exchangeParticipantCredential/);
  assert.match(signin, /registerDeviceKey/);
  assert.match(face, /Fresh face sign-in required/);
  assert.match(face, /getParticipantCredential/);
  assert.match(recovery, /recoverDevice/);
  assert.match(launch, /Get started — create your account/);
  assert.match(read("app/auth/callback.tsx"), /rememberNativeAuthCallback/);
  assert.equal(JSON.parse(read("app.json")).expo.scheme, "marketruns");
  assert.match(auth, /await clearParticipantCredential\(\);[\s\S]*await clearDeviceCredentialCache\(\);[\s\S]*await clearSession\(\);/);
});
