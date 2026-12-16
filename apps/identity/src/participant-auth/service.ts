import { z } from "zod";
import { isDeployed } from "../env.js";
import type { IdentityStore } from "../store.js";
import { createParticipantAuth, type ParticipantAuthDependencies } from "./auth.js";
import { participantAuthEnabled, type ParticipantAuthEnv } from "./config.js";
import { ParticipantExchangeError, exchangeFreshFaceForParticipantBearer } from "./exchange.js";
import { createWebhookEmailSender } from "./mailer.js";
import {
  NativeAuthError,
  NativeAuthExchangeSchema,
  NativeAuthRequestSchema,
  completeNativeAuthRequest,
  createNativeAuthRequest,
  exchangeNativeAuthCode,
} from "./native.js";
import {
  OperatorProvisioningError,
  OperatorProvisioningRequestSchema,
  provisionOperatorOrganization,
} from "./organizations.js";
import {
  ParticipantLinkError,
  bindExistingParticipant,
  findParticipantLink,
  getOrCreateParticipantLink,
  type ParticipantAuthDatabase,
} from "./links.js";

const InternalLinkSchema = z.object({
  userId: z.string().min(1).max(128),
  participantId: z.string().min(1).max(128),
}).strict();

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function internalAuthorized(request: Request, env: ParticipantAuthEnv): Response | null {
  if (!env.IDENTITY_INTERNAL_TOKEN && isDeployed(env)) {
    return json({ error: "identity-unavailable", message: "IDENTITY_INTERNAL_TOKEN is required" }, 503);
  }
  if (env.IDENTITY_INTERNAL_TOKEN && request.headers.get("x-identity-internal") !== env.IDENTITY_INTERNAL_TOKEN) {
    return json({ error: "unauthorized-internal", message: "valid internal token required" }, 403);
  }
  return null;
}

export function faceProofAuthorization(headers: Headers): string | null {
  const dedicated = headers.get("x-face-authorization");
  if (dedicated) return dedicated;
  return headers.get("cookie") ? headers.get("authorization") : null;
}

function noStore(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function handleParticipantAuthRequest(
  request: Request,
  env: ParticipantAuthEnv,
  db: ParticipantAuthDatabase,
  store: IdentityStore,
  dependencies: ParticipantAuthDependencies = {},
): Promise<Response> {
  if (!participantAuthEnabled(env)) {
    return json({ error: "participant-auth-unavailable", message: "participant credential auth is not enabled" }, 503);
  }
  const auth = createParticipantAuth(env, db, dependencies);
  const path = new URL(request.url).pathname;
  try {
    if (path === "/participant-auth/native/requests" && request.method === "POST") {
      const parsed = NativeAuthRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return json({ error: "invalid-request", message: "a valid S256 codeChallenge and optional email or provider are required" }, 400);
      const nativeRequest = await createNativeAuthRequest(db, env, parsed.data);
      return Response.json({
        requestId: nativeRequest.requestId,
        callbackUrl: nativeRequest.callbackUrl,
        redirectUri: nativeRequest.redirectUri,
        expiresAt: nativeRequest.expiresAt.getTime(),
      }, { status: 201, headers: { "cache-control": "no-store" } });
    }
    if (path === "/participant-auth/native/callback" && request.method === "GET") {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) return json({ error: "credential-session-required", message: "complete magic-link or OAuth authentication before the native callback" }, 401);
      const requestId = new URL(request.url).searchParams.get("request") ?? "";
      const location = await completeNativeAuthRequest(db, requestId, session.user.id);
      return new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } });
    }
    if (path === "/participant-auth/native/exchange" && request.method === "POST") {
      const parsed = NativeAuthExchangeSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return json({ error: "invalid-request", message: "requestId, code, and verifier are required" }, 400);
      const credential = await exchangeNativeAuthCode(db, env, parsed.data);
      return Response.json({ expiresAt: credential.expiresAt.getTime() }, {
        headers: {
          "cache-control": "no-store",
          "set-auth-token": credential.credential,
          "access-control-expose-headers": "set-auth-token",
        },
      });
    }
    if (path === "/participant-auth/participant" && request.method === "GET") {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) return json({ error: "unauthenticated" }, 401);
      const link = await getOrCreateParticipantLink(db, session.user.id);
      return json({
        participantId: link.participantId,
        linkedAt: link.linkedAt.getTime(),
        participantBearerRequired: true,
        freshFacePath: "/auth/face/verify",
      });
    }
    if (path === "/participant-auth/exchange" && request.method === "POST") {
      const session = await auth.api.getSession({ headers: request.headers });
      const exchanged = await exchangeFreshFaceForParticipantBearer(env, session, faceProofAuthorization(request.headers), {
        store,
        findLink: (userId) => findParticipantLink(db, userId),
      });
      return Response.json({ ...exchanged, trustedDeviceRegistrationPath: "/auth/device-key/register" }, {
        headers: { "cache-control": "no-store" },
      });
    }
    if (path === "/participant-auth/internal/organizations" && request.method === "POST") {
      const denied = internalAuthorized(request, env);
      if (denied) return denied;
      const parsed = OperatorProvisioningRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return json({ error: "invalid-request", message: "name, slug, and a valid ownerEmail are required" }, 400);
      const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();
      try {
        const result = await provisionOperatorOrganization(
          db,
          parsed.data,
          dependencies.sendEmail ?? createWebhookEmailSender(env),
          env.PARTICIPANT_AUTH_BASE_URL!,
          requestId,
        );
        return json({ ...result.body, requestId }, result.status);
      } catch (cause) {
        if (cause instanceof OperatorProvisioningError) {
          return json({ error: cause.code, message: cause.message, ...cause.details, requestId }, cause.status);
        }
        console.error(JSON.stringify({
          event: "identity.operator_organization.provisioning_failed",
          requestId,
          error: "organization-provisioning-unavailable",
        }));
        return json({ error: "organization-provisioning-unavailable", message: "operator provisioning could not be completed; retry or reconcile by requestId", requestId }, 503);
      }
    }
    if (path === "/participant-auth/internal/link" && request.method === "POST") {
      const denied = internalAuthorized(request, env);
      if (denied) return denied;
      const parsed = InternalLinkSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return json({ error: "invalid-request", message: "userId and participantId are required" }, 400);
      const participant = await store.getIdentityParticipant(parsed.data.participantId);
      if (!participant) return json({ error: "participant-not-found", message: "canonical identity participant does not exist" }, 404);
      const link = await bindExistingParticipant(db, parsed.data.userId, parsed.data.participantId);
      return json({ participantId: link.participantId, userId: link.userId, linkedAt: link.linkedAt.getTime() });
    }
    if (path === "/participant-auth/participant" || path === "/participant-auth/exchange" ||
        path === "/participant-auth/internal/link" || path === "/participant-auth/internal/organizations" ||
        path === "/participant-auth/native/requests" || path === "/participant-auth/native/callback" ||
        path === "/participant-auth/native/exchange") {
      return json({ error: "method-not-allowed" }, 405);
    }
    return noStore(await auth.handler(request));
  } catch (cause) {
    if (cause instanceof NativeAuthError) return json({ error: cause.code, message: cause.message }, cause.status);
    if (cause instanceof ParticipantExchangeError) return json({ error: cause.code, message: cause.message }, cause.status);
    if (cause instanceof ParticipantLinkError) return json({ error: cause.code, message: cause.message }, 409);
    if (path.startsWith("/participant-auth/native/")) {
      return json({ error: "native-auth-unavailable", message: "native authorization is not configured or is temporarily unavailable" }, 503);
    }
    throw cause;
  }
}
