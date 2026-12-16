import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadAuth({ platform = "ios", secureStore = {}, asyncStorage = {}, fetchImpl, setTimeoutImpl } = {}) {
  const source = readFileSync(new URL("../src/api/auth.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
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
      if (id === "react") return { useEffect() {}, useState: (value) => [value, () => undefined] };
      if (id === "react-native") return { Platform: { OS: platform } };
      if (id === "./config") return { EDGE_URL: "http://identity.test" };
      if (id === "./participant-credential-store") return {
        clearParticipantCredential: async () => platform === "web"
          ? storage.removeItem("market-runs:participant-credential-INSECURE-dev-web")
          : secure.deleteItemAsync("market-runs.participant-credential"),
      };
      throw new Error(`Unexpected auth dependency: ${id}`);
    },
    fetch: fetchImpl ?? (async () => { throw new Error("Unexpected fetch"); }),
    queueMicrotask,
    setTimeout: setTimeoutImpl ?? setTimeout,
    clearTimeout,
    AbortController,
    console,
  });
  vm.runInContext(compiled, context, { filename: "auth.ts" });
  return { auth: module.exports, storage, secure };
}

function successfulFetch(body = { credentialId: "credential:one" }) {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => body,
  });
}

test("native device registration fails closed when SecureStore is unavailable", async () => {
  let insecureWrites = 0;
  let requests = 0;
  const { auth } = loadAuth({
    platform: "ios",
    secureStore: { getItemAsync: async () => { throw new Error("keychain locked"); } },
    asyncStorage: { setItem: async () => { insecureWrites += 1; } },
    fetchImpl: async () => {
      requests += 1;
      return successfulFetch()();
    },
  });

  await assert.rejects(
    auth.registerDeviceKey({ participantId: "participant:one" }),
    (error) => error?.code === "secure-store-unavailable",
  );
  assert.equal(insecureWrites, 0);
  assert.equal(requests, 0);
});

test("native sign-out fails closed and preserves auth state when SecureStore deletion fails", async () => {
  const removed = [];
  const session = { token: "bearer-token", tokenId: "token:one", expiresAt: Date.now() + 60_000 };
  const credential = { participantId: "participant:one", credentialId: "credential:one" };
  const { auth } = loadAuth({
    platform: "android",
    secureStore: { deleteItemAsync: async () => { throw new Error("keystore locked"); } },
    asyncStorage: {
      getItem: async (key) => key === "market-runs:auth-session" ? JSON.stringify(session) : key === "market-runs:device-credential" ? JSON.stringify(credential) : null,
      removeItem: async (key) => { removed.push(key); },
    },
  });
  await auth.loadSession();
  await auth.loadDeviceCredential();

  await assert.rejects(auth.signOut(), (error) => error?.code === "secure-store-unavailable");
  assert.equal(auth.getSession()?.token, "bearer-token");
  assert.equal(auth.getCachedDeviceCredential()?.credentialId, "credential:one");
  assert.deepEqual(removed, []);
});

test("native device authentication never reads the insecure web fallback", async () => {
  let fallbackReads = 0;
  let requests = 0;
  const credential = { participantId: "participant:one", credentialId: "credential:one" };
  const { auth } = loadAuth({
    platform: "ios",
    secureStore: { getItemAsync: async () => { throw new Error("keychain locked"); } },
    asyncStorage: {
      getItem: async (key) => {
        if (key === "market-runs:device-secret-INSECURE-dev-web") fallbackReads += 1;
        return key === "market-runs:device-credential" ? JSON.stringify(credential) : key === "market-runs:device-secret-INSECURE-dev-web" ? "insecure-secret" : null;
      },
    },
    fetchImpl: async () => { requests += 1; return successfulFetch()(); },
  });
  await auth.loadDeviceCredential();

  await assert.rejects(auth.authenticateDeviceKey("participant:one"), (error) => error?.code === "secure-store-unavailable");
  assert.equal(fallbackReads, 0);
  assert.equal(requests, 0);
});

test("web development keeps the flagged AsyncStorage device-secret fallback", async () => {
  let registeredSecret = null;
  const { auth } = loadAuth({
    platform: "web",
    secureStore: { getItemAsync: async () => { throw new Error("unsupported on web"); } },
    asyncStorage: {
      getItem: async (key) => key === "market-runs:device-secret-INSECURE-dev-web" ? "web-dev-secret" : null,
    },
    fetchImpl: async (_url, init) => {
      registeredSecret = JSON.parse(init.body).secret;
      return successfulFetch()();
    },
  });

  await auth.registerDeviceKey({ participantId: "participant:one" });
  assert.equal(registeredSecret, "web-dev-secret");
});

test("identity requests abort instead of leaving the participant stuck", async () => {
  const { auth } = loadAuth({
    setTimeoutImpl: (callback) => { callback(); return 0; },
    fetchImpl: async (_url, init) => {
      if (init.signal.aborted) throw new Error("aborted");
      return successfulFetch()();
    },
  });
  await assert.rejects(
    auth.pollFaceJob({ jobId: "job:one", participantId: "participant:one", enrollmentProof: "proof-secret" }),
    (error) => error?.code === "identity-timeout",
  );
});

test("face-job polling sends its participant-bound proof in a POST body, never the URL", async () => {
  let seen;
  const { auth } = loadAuth({
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return successfulFetch({ jobId: "job:one", participantId: "participant:one", kind: "enrollment", status: "pending", completedAt: null })();
    },
  });
  await auth.pollFaceJob({ jobId: "job:one", participantId: "participant:one", enrollmentProof: "proof-secret" });
  assert.equal(seen.url, "http://identity.test/auth/face/job");
  assert.equal(seen.init.method, "POST");
  assert.deepEqual(JSON.parse(seen.init.body), { jobId: "job:one", participantId: "participant:one", enrollmentProof: "proof-secret" });
  assert.doesNotMatch(seen.url, /job:one|proof-secret/);
});

test("successful native sign-out removes device auth and bearer session state", async () => {
  const removed = [];
  const deletedSecrets = [];
  const session = { token: "bearer-token", tokenId: "token:one", expiresAt: Date.now() + 60_000 };
  const credential = { participantId: "participant:one", credentialId: "credential:one" };
  const { auth } = loadAuth({
    platform: "android",
    secureStore: { deleteItemAsync: async (key) => { deletedSecrets.push(key); } },
    asyncStorage: {
      getItem: async (key) => key === "market-runs:auth-session" ? JSON.stringify(session) : key === "market-runs:device-credential" ? JSON.stringify(credential) : null,
      removeItem: async (key) => { removed.push(key); },
    },
  });
  await auth.loadSession();
  await auth.loadDeviceCredential();

  await auth.signOut();
  assert.deepEqual(deletedSecrets, ["market-runs.participant-credential", "market-runs.device-secret"]);
  assert.equal(auth.getSession(), null);
  assert.equal(auth.getCachedDeviceCredential(), null);
  assert.deepEqual(new Set(removed), new Set(["market-runs:device-credential", "market-runs:auth-session"]));
});


test("face sign-in and recovery send one fresh image without a liveness sequence", async () => {
  const bodies = [];
  const session = { token: "bearer-token", tokenId: "token:one", expiresAt: Date.now() + 60_000 };
  const { auth } = loadAuth({
    secureStore: { getItemAsync: async () => "device-secret-at-least-32-characters" },
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return successfulFetch({ credentialId: "credential:one", recovered: true, session })();
    },
  });

  await auth.verifyFace({ participantId: "participant:one", image: "fresh-image" });
  await auth.recoverDevice({ participantId: "participant:one", image: "fresh-image" });
  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    assert.equal(body.image, "fresh-image");
    assert.equal(body.livenessImages, undefined);
  }
});

test("provider user details preserve the separately collected identity names", () => {
  const { auth } = loadAuth();
  const details = auth.providerUserDetails("  Amina Fatou  ", "  Clearwater  ", "  amina.clearwater@example.com  ");
  assert.deepEqual(JSON.parse(JSON.stringify(details)), {
    givenNames: "Amina Fatou", lastName: "Clearwater", email: "amina.clearwater@example.com",
  });
  assert.throws(() => auth.providerUserDetails("Amina Fatou", "", "amina.clearwater@example.com"), /last name/i);
});

test("hybrid enrollment sends pending provider details without persisting them", async () => {
  let request;
  let storageWrites = 0;
  const userDetails = { givenNames: "Amina", lastName: "Yusuf", email: "amina@example.com" };
  const { auth } = loadAuth({
    asyncStorage: { setItem: async () => { storageWrites += 1; } },
    fetchImpl: async (url, init) => {
      request = { url, body: JSON.parse(init.body) };
      return {
        ok: true,
        status: 202,
        json: async () => ({ participantId: "participant:one", kind: "enrollment", status: "pending", jobId: "job:one", submittedAt: 1 }),
      };
    },
  });
  auth.setPendingEnrollment({
    participantId: "participant:one", enrollmentProof: "proof-secret", userDetails,
    identityDocument: { country: "NG", idType: "BVN", idNumber: "12345678901" },
  });
  const pending = auth.getPendingEnrollment("participant:one");
  await auth.enrollFace({
    ...pending, image: "selfie", livenessImages: ["1", "2", "3", "4", "5", "6"],
    consent: { version: "biometric-capture-v2", granted: true, grantedAt: 1 },
  });
  assert.equal(request.url, "http://identity.test/auth/face/enroll");
  assert.deepEqual(request.body.userDetails, userDetails);
  assert.equal(storageWrites, 0);
});

test("pending enrollment job handles stay in memory for resume", async () => {
  let storageWrites = 0;
  const { auth } = loadAuth({ asyncStorage: { setItem: async () => { storageWrites += 1; } } });
  auth.setPendingEnrollment({
    participantId: "participant:one", enrollmentProof: "proof-secret",
    userDetails: { givenNames: "Amina", lastName: "Yusuf", email: "amina@example.com" },
  });
  auth.setPendingEnrollment({ ...auth.getPendingEnrollment("participant:one"), jobId: "job:one" });
  assert.equal(auth.getPendingEnrollment("participant:one").jobId, "job:one");
  assert.equal(auth.getPendingEnrollment("participant:two"), null);
  assert.equal(storageWrites, 0);
  auth.clearPendingEnrollment();
});
