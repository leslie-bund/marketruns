import { signSessionToken } from "@market-runs/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveIntegrationDatabase } from "@market-runs/test-db";
import { createIdentityApp } from "../src/app.js";
import { createDatabase } from "../src/db.js";
import { StubFaceVerifier } from "../src/face-verifier.js";
import type { ParticipantAuthEnv } from "../src/participant-auth/config.js";
import { OPS_PROVISIONING_USER_ID } from "../src/participant-auth/organizations.js";
import { handleParticipantAuthRequest } from "../src/participant-auth/service.js";
import { createDrizzleStore } from "../src/store.js";

const tables = [
  "participant_auth_native_grant",
  "participant_auth_native_request",
  "participant_auth_participant_link",
  "operator_invitation",
  "operator_member",
  "operator_organization",
  "participant_auth_verification",
  "participant_auth_account",
  "participant_auth_session",
  "participant_auth_user",
];
const dropTables = `DROP TABLE IF EXISTS ${tables.join(", ")} CASCADE`;
const createTables = `
  CREATE TABLE participant_auth_user (
    id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE,
    email_verified boolean NOT NULL DEFAULT false, image text,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE participant_auth_session (
    id text PRIMARY KEY, expires_at timestamptz NOT NULL, token text NOT NULL UNIQUE,
    ip_address text, user_agent text, active_organization_id text,
    user_id text NOT NULL REFERENCES participant_auth_user(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE participant_auth_account (
    id text PRIMARY KEY, account_id text NOT NULL, provider_id text NOT NULL,
    user_id text NOT NULL REFERENCES participant_auth_user(id) ON DELETE CASCADE,
    access_token text, refresh_token text, id_token text,
    access_token_expires_at timestamptz, refresh_token_expires_at timestamptz,
    scope text, password text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE participant_auth_verification (
    id text PRIMARY KEY, identifier text NOT NULL, value text NOT NULL, expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE operator_organization (
    id text PRIMARY KEY, name text NOT NULL, slug text NOT NULL UNIQUE, logo text, metadata text,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE operator_member (
    id text PRIMARY KEY, organization_id text NOT NULL REFERENCES operator_organization(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES participant_auth_user(id) ON DELETE CASCADE,
    role text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE operator_invitation (
    id text PRIMARY KEY, organization_id text NOT NULL REFERENCES operator_organization(id) ON DELETE CASCADE,
    email text NOT NULL, role text NOT NULL, status text NOT NULL DEFAULT 'pending', expires_at timestamptz NOT NULL,
    inviter_id text NOT NULL REFERENCES participant_auth_user(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE participant_auth_native_request (
    id text PRIMARY KEY, code_challenge text NOT NULL,
    method text NOT NULL DEFAULT 'unspecified', callback_mode text NOT NULL DEFAULT 'app',
    redirect_uri text NOT NULL, expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE participant_auth_native_grant (
    request_id text PRIMARY KEY REFERENCES participant_auth_native_request(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES participant_auth_user(id) ON DELETE CASCADE,
    code_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL,
    consumed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE participant_auth_participant_link (
    user_id text PRIMARY KEY REFERENCES participant_auth_user(id) ON DELETE CASCADE,
    participant_id text NOT NULL UNIQUE, linked_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now()
  );
`;

let url: string;
beforeAll(async () => {
  url = await resolveIntegrationDatabase({ envVar: "IDENTITY_TEST_DATABASE_URL" });
}, 6 * 60_000);

describe("participant credential auth against local Postgres", () => {
  let resources: ReturnType<typeof createDatabase>;
  let env: ParticipantAuthEnv;

  beforeAll(async () => {
    resources = createDatabase({ DATABASE_URL: url });
    env = {
      DATABASE_URL: url,
      IDENTITY_ENV: "test",
      IDENTITY_INTERNAL_TOKEN: "i".repeat(32),
      IDENTITY_SESSION_SECRET: "s".repeat(32),
      PARTICIPANT_AUTH_ENABLED: "true",
      PARTICIPANT_AUTH_BASE_URL: "http://localhost:8796",
      PARTICIPANT_AUTH_SECRET: "p".repeat(32),
    };
    await resources.client.unsafe(dropTables);
    await resources.client.unsafe(createTables);
  }, 60_000);

  afterAll(async () => {
    await resources.client.unsafe(dropTables);
    await resources.client.end();
  });

  it("enforces invitation-only organizations and separates native credential and face bearers", async () => {
    const sent: Array<{ kind: string; email: string; url: string }> = [];
    const call = (path: string, body?: unknown, options: {
      cookie?: string | undefined;
      authorization?: string;
      faceAuthorization?: string;
      internal?: string;
      requestId?: string;
    } = {}) => handleParticipantAuthRequest(new Request(`http://identity.test${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(options.cookie ? { cookie: options.cookie } : {}),
        ...(options.authorization ? { authorization: options.authorization } : {}),
        ...(options.faceAuthorization ? { "x-face-authorization": options.faceAuthorization } : {}),
        ...(options.internal ? { "x-identity-internal": options.internal } : {}),
        ...(options.requestId ? { "x-request-id": options.requestId } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), env, resources.db, createDrizzleStore(resources.db), {
      sendEmail: async (message) => { sent.push({ kind: message.kind, email: message.email, url: message.url }); },
    });
    const internal = env.IDENTITY_INTERNAL_TOKEN!;
    const provisioningInput = { name: "Amina Logistics", slug: "amina-logistics", ownerEmail: "Amina.Operator@example.com" };

    expect((await call("/participant-auth/internal/organizations", { ...provisioningInput, ownerEmail: "invalid" }, { internal })).status).toBe(400);
    expect((await call("/participant-auth/internal/organizations", provisioningInput, { internal: "wrong" })).status).toBe(403);
    const provisioned = await call("/participant-auth/internal/organizations", provisioningInput, { internal, requestId: "ops-provision-1" });
    expect(provisioned.status).toBe(201);
    const provision = await provisioned.json() as {
      organization: { id: string; name: string; slug: string };
      invitation: { id: string; status: string };
      delivery: string;
    };
    expect(provision).toMatchObject({
      organization: { name: "Amina Logistics", slug: "amina-logistics" },
      invitation: { status: "pending" },
      delivery: "sent",
    });
    expect(sent).toHaveLength(1);
    const repeated = await call("/participant-auth/internal/organizations", provisioningInput, { internal });
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({
      organization: { id: provision.organization.id },
      invitation: { id: provision.invitation.id },
      delivery: "not-requested",
    });
    expect(sent).toHaveLength(1);
    expect((await call("/participant-auth/internal/organizations", { ...provisioningInput, name: "Different Business" }, { internal })).status).toBe(409);
    const ownerBeforeInvite = await resources.client.unsafe("SELECT id FROM participant_auth_user WHERE email = 'amina.operator@example.com'");
    expect(ownerBeforeInvite).toHaveLength(0);
    const systemUsers = await resources.client.unsafe(
      "SELECT u.id, u.email, i.id AS invitation_id FROM participant_auth_user u JOIN operator_invitation i ON i.inviter_id = u.id WHERE u.id = $1",
      [OPS_PROVISIONING_USER_ID],
    );
    expect(systemUsers).toEqual([expect.objectContaining({ id: OPS_PROVISIONING_USER_ID, invitation_id: provision.invitation.id })]);

    const signup = await call("/participant-auth/sign-up/email", {
      name: "Amina Operator",
      email: "amina.operator@example.com",
      password: "correct-horse-12",
    });
    expect(signup.status).toBe(200);
    expect(signup.headers.get("set-auth-token")).toBeTruthy();
    const cookie = signup.headers.get("set-cookie")?.split(";")[0];
    expect(cookie).toBeTruthy();
    const signIn = await call("/participant-auth/sign-in/email", {
      email: "amina.operator@example.com",
      password: "correct-horse-12",
    });
    expect(signIn.status).toBe(200);
    const credentialToken = signIn.headers.get("set-auth-token");
    expect(credentialToken).toBeTruthy();
    expect(signIn.headers.get("access-control-expose-headers")).toContain("set-auth-token");
    expect(signIn.headers.get("cache-control")).toBe("no-store");
    const signInBody = await signIn.text();
    expect(signInBody).not.toContain(credentialToken!);
    const credentialBearer = `Bearer ${credentialToken}`;

    for (const options of [{ cookie }, { authorization: credentialBearer }]) {
      const publicCreate = await call("/participant-auth/organization/create", {
        name: "Unauthorized Business",
        slug: "unauthorized-business",
      }, options);
      expect(publicCreate.status).toBe(403);
    }

    const linked = await call("/participant-auth/participant", undefined, { authorization: credentialBearer });
    expect(linked.status).toBe(200);
    const link = await linked.json() as { participantId: string; freshFacePath: string };
    expect(link.participantId).toMatch(/^prt_/);
    expect(link.freshFacePath).toBe("/auth/face/verify");

    const credentialOnly = await call("/participant-auth/exchange", {}, { authorization: credentialBearer });
    expect(credentialOnly.status).toBe(403);
    expect(await credentialOnly.json()).toMatchObject({ error: "fresh-face-required" });
    const identityApp = createIdentityApp({
      store: createDrizzleStore(resources.db),
      faceVerifier: new StubFaceVerifier(),
      passkeyVerifier: null,
    });
    const credentialOnlyRegistration = await identityApp.fetch(new Request("http://identity.test/auth/device-key/register", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: credentialBearer },
      body: JSON.stringify({ participantId: link.participantId, credentialType: "device-key", secret: "d".repeat(32) }),
    }), env);
    expect(credentialOnlyRegistration.status).toBe(401);

    const accepted = await call("/participant-auth/organization/accept-invitation", {
      invitationId: provision.invitation.id,
    }, { authorization: credentialBearer });
    expect(accepted.status).toBe(200);
    const full = await call(`/participant-auth/organization/get-full-organization?organizationId=${encodeURIComponent(provision.organization.id)}`, undefined, { authorization: credentialBearer });
    expect(full.status).toBe(200);
    const detail = await full.json() as { members: Array<{ role: string; user: { email: string } }> };
    expect(detail.members).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "owner", user: expect.objectContaining({ email: "amina.operator@example.com" }) }),
    ]));
    const acceptedProvisioning = await call("/participant-auth/internal/organizations", provisioningInput, { internal });
    expect(acceptedProvisioning.status).toBe(200);
    expect(await acceptedProvisioning.json()).toMatchObject({ invitation: { id: provision.invitation.id, status: "accepted" }, delivery: "not-required" });

    const invited = await call("/participant-auth/organization/invite-member", {
      organizationId: provision.organization.id,
      email: "receiver@example.com",
      role: "receiver",
    }, { authorization: credentialBearer });
    expect(invited.status).toBe(200);
    const invitation = await invited.json() as { id: string };
    const inviteeSignup = await call("/participant-auth/sign-up/email", {
      name: "Receiver One",
      email: "receiver@example.com",
      password: "correct-horse-12",
    });
    const inviteeCookie = inviteeSignup.headers.get("set-cookie")?.split(";")[0];
    expect((await call("/participant-auth/organization/accept-invitation", { invitationId: invitation.id }, { cookie: inviteeCookie })).status).toBe(200);

    const store = createDrizzleStore(resources.db);
    const now = new Date();
    const faceTokenId = crypto.randomUUID();
    const faceToken = await signSessionToken({
      tokenId: faceTokenId,
      participantId: link.participantId,
      role: "buyer",
      iat: now.getTime(),
      exp: now.getTime() + 15 * 60_000,
    }, env.IDENTITY_SESSION_SECRET!);
    await store.insertAuthSession({
      tokenId: faceTokenId,
      participantId: link.participantId,
      issuedAt: now,
      expiresAt: new Date(now.getTime() + 15 * 60_000),
      revokedAt: null,
    });
    await store.upsertFaceEnrollment({
      participantId: link.participantId,
      role: "buyer",
      embeddingEncrypted: new Uint8Array([1]),
      iv: new Uint8Array([2]),
      authTag: new Uint8Array([3]),
      modelVersion: "test",
      providerRef: null,
      captureObjectKey: null,
      captureSha256: null,
      captureConsentVersion: null,
      captureConsentGrantedAt: null,
      captureRetainedAt: null,
      createdAt: now,
      lastVerifiedAt: now,
    });
    const exchanged = await call("/participant-auth/exchange", {}, {
      authorization: credentialBearer,
      faceAuthorization: `Bearer ${faceToken}`,
    });
    expect(exchanged.status).toBe(200);
    expect(exchanged.headers.get("cache-control")).toBe("no-store");
    expect(await exchanged.json()).toMatchObject({
      participantId: link.participantId,
      session: { tokenId: faceTokenId, token: faceToken },
    });
    const browserFallback = await call("/participant-auth/exchange", {}, {
      cookie,
      authorization: `Bearer ${faceToken}`,
    });
    expect(browserFallback.status).toBe(200);

    const otherTokenId = crypto.randomUUID();
    const otherFaceToken = await signSessionToken({
      tokenId: otherTokenId,
      participantId: "participant-other",
      role: "buyer",
      iat: now.getTime(),
      exp: now.getTime() + 15 * 60_000,
    }, env.IDENTITY_SESSION_SECRET!);
    await store.insertAuthSession({
      tokenId: otherTokenId,
      participantId: "participant-other",
      issuedAt: now,
      expiresAt: new Date(now.getTime() + 15 * 60_000),
      revokedAt: null,
    });
    const mismatch = await call("/participant-auth/exchange", {}, {
      authorization: credentialBearer,
      faceAuthorization: `Bearer ${otherFaceToken}`,
    });
    expect(mismatch.status).toBe(403);
    expect(await mismatch.json()).toMatchObject({ error: "participant-mismatch" });

    const magicLink = await call("/participant-auth/sign-in/magic-link", {
      email: "magic.signup@example.com",
      callbackURL: "/dashboard",
    });
    expect(magicLink.status).toBe(200);
    expect(sent.map(({ kind, email }) => ({ kind, email }))).toEqual([
      { kind: "organization-invitation", email: "amina.operator@example.com" },
      { kind: "organization-invitation", email: "receiver@example.com" },
      { kind: "magic-link", email: "magic.signup@example.com" },
    ]);
    expect(sent.every((message) => !message.url.includes(credentialToken!))).toBe(true);
  }, 30_000);

  it("completes native magic-link authorization with a one-time PKCE code and compatible credential bearer", async () => {
    const nativeEnv: ParticipantAuthEnv = {
      ...env,
      PARTICIPANT_AUTH_NATIVE_CALLBACK_BASE_URL: "https://identity.marketruns.test",
      PARTICIPANT_AUTH_NATIVE_REDIRECT_URIS: "marketruns://auth/callback",
    };
    const sent: Array<{ kind: string; email: string; url: string }> = [];
    const call = (path: string, body?: unknown, options: { cookie?: string | undefined; authorization?: string } = {}) =>
      handleParticipantAuthRequest(new Request(`http://identity.test${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(options.cookie ? { cookie: options.cookie } : {}),
          ...(options.authorization ? { authorization: options.authorization } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), nativeEnv, resources.db, createDrizzleStore(resources.db), {
        sendEmail: async (message) => { sent.push({ kind: message.kind, email: message.email, url: message.url }); },
      });
    const verifier = `native-verifier-${crypto.randomUUID()}`.replace(/[^A-Za-z0-9_-]/g, "_");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    const codeChallenge = Buffer.from(digest).toString("base64url");
    const created = await call("/participant-auth/native/requests", {
      codeChallenge,
      email: "native.person@example.com",
    });
    expect(created.status).toBe(201);
    const nativeRequest = await created.json() as { requestId: string; callbackUrl: string; redirectUri: string; expiresAt: number };
    const callback = new URL(nativeRequest.callbackUrl);
    expect(callback.protocol).toBe("https:");
    expect(callback.pathname).toBe("/participant-auth/native/callback");
    expect(Array.from(callback.searchParams.keys())).toEqual(["request"]);
    expect(nativeRequest.redirectUri).toBe("marketruns://auth/callback");
    expect(nativeRequest.callbackUrl).not.toContain(codeChallenge);
    expect(nativeRequest.callbackUrl).not.toContain("native.person@example.com");

    const magicLink = await call("/participant-auth/sign-in/magic-link", {
      email: "native.person@example.com",
      callbackURL: nativeRequest.callbackUrl,
    });
    expect(magicLink.status).toBe(200);
    expect(sent).toHaveLength(1);
    const magicUrl = new URL(sent[0]!.url);
    expect(magicUrl.searchParams.get("callbackURL")).toBe(nativeRequest.callbackUrl);

    const browserSignup = await call("/participant-auth/sign-up/email", {
      name: "Native Person",
      email: "native.person@example.com",
      password: "correct-horse-12",
    });
    const browserCookie = browserSignup.headers.get("set-cookie")?.split(";")[0];
    expect(browserCookie).toBeTruthy();
    const callbackPath = `${callback.pathname}${callback.search}`;
    expect((await call(callbackPath)).status).toBe(401);
    const authorized = await call(callbackPath, undefined, { cookie: browserCookie });
    expect(authorized.status).toBe(302);
    expect(authorized.headers.get("cache-control")).toBe("no-store");
    const deepLink = new URL(authorized.headers.get("location")!);
    expect(deepLink.protocol).toBe("marketruns:");
    expect(deepLink.host).toBe("auth");
    expect(deepLink.pathname).toBe("/callback");
    expect(deepLink.searchParams.get("request")).toBe(nativeRequest.requestId);
    const code = deepLink.searchParams.get("code")!;
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await call(callbackPath, undefined, { cookie: browserCookie })).status).toBe(409);
    const storedGrant = await resources.client.unsafe("SELECT code_hash FROM participant_auth_native_grant WHERE request_id = $1", [nativeRequest.requestId]);
    expect(storedGrant[0]).toMatchObject({ code_hash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(storedGrant[0]?.code_hash).not.toContain(code);

    const wrongCode = await call("/participant-auth/native/exchange", {
      requestId: nativeRequest.requestId,
      code: "x".repeat(43),
      verifier,
    });
    expect(wrongCode.status).toBe(401);
    const wrongVerifier = await call("/participant-auth/native/exchange", {
      requestId: nativeRequest.requestId,
      code,
      verifier: `wrong-${verifier}`,
    });
    expect(wrongVerifier.status).toBe(403);
    expect(await wrongVerifier.json()).toMatchObject({ error: "verifier-mismatch" });

    const exchanged = await call("/participant-auth/native/exchange", {
      requestId: nativeRequest.requestId,
      code,
      verifier,
    });
    expect(exchanged.status).toBe(200);
    expect(exchanged.headers.get("cache-control")).toBe("no-store");
    expect(exchanged.headers.get("access-control-expose-headers")).toContain("set-auth-token");
    const nativeCredential = exchanged.headers.get("set-auth-token");
    expect(nativeCredential).toBeTruthy();
    const exchangeBody = await exchanged.text();
    expect(exchangeBody).not.toContain(nativeCredential!);
    expect(JSON.parse(exchangeBody)).toEqual({ expiresAt: expect.any(Number) });
    expect(deepLink.href).not.toContain(nativeCredential!);
    const replay = await call("/participant-auth/native/exchange", {
      requestId: nativeRequest.requestId,
      code,
      verifier,
    });
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({ error: "authorization-code-already-used" });

    const nativeSession = await call("/participant-auth/get-session", undefined, { authorization: `Bearer ${nativeCredential}` });
    expect(nativeSession.status).toBe(200);
    expect(await nativeSession.json()).toMatchObject({ user: { email: "native.person@example.com" } });
    const nativeParticipant = await call("/participant-auth/participant", undefined, { authorization: `Bearer ${nativeCredential}` });
    expect(nativeParticipant.status).toBe(200);
    expect(await nativeParticipant.json()).toMatchObject({ participantId: expect.stringMatching(/^prt_/) });
    const browserSession = await call("/participant-auth/get-session", undefined, { cookie: browserCookie });
    expect(browserSession.status).toBe(200);
    expect(await browserSession.json()).toMatchObject({ user: { email: "native.person@example.com" } });

    const secondVerifier = `second-verifier-${crypto.randomUUID()}`.replace(/[^A-Za-z0-9_-]/g, "_");
    const secondChallenge = Buffer.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secondVerifier)))).toString("base64url");
    const secondCreated = await call("/participant-auth/native/requests", { codeChallenge: secondChallenge });
    const second = await secondCreated.json() as { requestId: string; callbackUrl: string };
    const secondCallback = new URL(second.callbackUrl);
    const secondAuthorized = await call(`${secondCallback.pathname}${secondCallback.search}`, undefined, { cookie: browserCookie });
    const secondCode = new URL(secondAuthorized.headers.get("location")!).searchParams.get("code")!;
    await resources.client.unsafe("UPDATE participant_auth_native_grant SET expires_at = now() - interval '1 second' WHERE request_id = $1", [second.requestId]);
    const expiredCode = await call("/participant-auth/native/exchange", {
      requestId: second.requestId,
      code: secondCode,
      verifier: secondVerifier,
    });
    expect(expiredCode.status).toBe(410);

    const thirdCreated = await call("/participant-auth/native/requests", { codeChallenge: secondChallenge, provider: "google" });
    const third = await thirdCreated.json() as { requestId: string; callbackUrl: string };
    expect((await resources.client.unsafe("SELECT method FROM participant_auth_native_request WHERE id = $1", [third.requestId]))[0]).toMatchObject({ method: "google" });
    await resources.client.unsafe("UPDATE participant_auth_native_request SET expires_at = now() - interval '1 second' WHERE id = $1", [third.requestId]);
    const thirdCallback = new URL(third.callbackUrl);
    expect((await call(`${thirdCallback.pathname}${thirdCallback.search}`, undefined, { cookie: browserCookie })).status).toBe(410);
    await call("/participant-auth/native/requests", { codeChallenge: secondChallenge, provider: "apple" });
    expect(await resources.client.unsafe("SELECT id FROM participant_auth_native_request WHERE id = $1", [third.requestId])).toHaveLength(0);
    expect((await call("/participant-auth/native/exchange", {
      requestId: `nar_${"x".repeat(24)}`,
      code: "x".repeat(43),
      verifier,
    })).status).toBe(404);
  }, 60_000);
});
