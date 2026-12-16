import { Hono } from "hono";
import type { Context } from "hono";
import { CAPTURE_BODY_LIMIT_BYTES } from "@market-runs/proto";
import type { Env } from "../../config/env.js";
import { errorResponse } from "../../do/runtime/index.js";
import { correlationHeaders } from "../middleware/request-id.js";

/**
 * /auth/* proxy → the identity worker (apps/identity), which owns all
 * credential/biometric state in Postgres (ADR-0011: the edge never touches
 * the database). Same posture as the ops console's archive proxies
 * (OPS_ARCHIVE_URL): 503 identity-unavailable when the service is down or
 * unconfigured; upstream bodies pass through untouched — the client holds
 * the proto auth schemas and login failures (401 face-mismatch etc.) are
 * the identity worker's own wire shapes, not proxy errors.
 *
 * When IDENTITY_INTERNAL_TOKEN is set, the proxy injects it as
 * `x-identity-internal` on the identity worker's requireInternal routes
 * ONLY (face enrollment and its SDK capture configuration, the device-reset queue read, device-reset
 * decisions — ADR-0022): scoped, so the shared secret never rides unrelated
 * /auth/* routes. Unset is the dev posture — nothing is injected and the
 * upstream routes stay open.
 */

const DEFAULT_IDENTITY_URL = "http://localhost:8789";

export function authRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.all("/*", (c) => proxyIdentity(c));

  return app;
}

export function participantAuthRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.all("/*", (c) => proxyIdentity(c, { forwardInboundHeaders: true }));
  return app;
}

/**
 * /callbacks/* proxy → the identity worker's provider-callback route
 * (POST /callbacks/:provider, e.g. Smile ID). Mounted separately from /auth/*
 * so provider servers can reach the worker through the ONE edge tunnel — no
 * second tunnel for identity callbacks.
 *
 * The edge is a DUMB PIPE here: callback signature verification stays at the
 * identity worker (AsyncFaceVerifier.handleCallback reads the raw request —
 * the signature IS the auth). The proxy therefore forwards the inbound
 * headers VERBATIM (minus host/content-length) so that check sees the request
 * exactly as the provider sent it.
 *
 * Server-to-server POSTs with no participant headers: requestId() generates a
 * correlation id and participant() falls through to anonymous, so no
 * route-level guard is needed.
 */
export function callbacksRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.all("/*", (c) => proxyIdentity(c, { forwardInboundHeaders: true }));

  return app;
}

/** Inbound headers safe to forward verbatim to an upstream on a different host. */
function forwardableHeaders(inbound: Headers): Headers {
  const headers = new Headers(inbound);
  headers.delete("host");
  headers.delete("content-length"); // the body is re-read into an ArrayBuffer
  return headers;
}

/**
 * The identity worker's requireInternal routes (ADR-0022). /auth/* is proxied
 * path-verbatim, so the edge path IS the upstream path. Public device-reset
 * creation is blocked below; only the internal queue read and decisions receive
 * the shared credential.
 */
function isInternalRoute(pathname: string, method: string): boolean {
  return (
    pathname === "/auth/face/enroll" ||
    pathname === "/auth/face/capture-config" ||
    (pathname === "/auth/device-reset" && method === "GET") ||
    (pathname.startsWith("/auth/device-reset/") && pathname.endsWith("/decision")) ||
    pathname === "/participant-auth/internal/link"
  );
}

function isCaptureRoute(pathname: string): boolean {
  return pathname === "/auth/face/enroll" || pathname === "/auth/face/verify" || pathname === "/auth/recovery";
}

async function proxyIdentity(
  c: Context<{ Bindings: Env }>,
  options?: { forwardInboundHeaders?: boolean },
): Promise<Response> {
  const base = c.env.IDENTITY_URL ?? DEFAULT_IDENTITY_URL;
  const url = new URL(c.req.url);
  const target = new URL(url.pathname + url.search, base);
  let upstream: Response;
  if (url.pathname === "/auth/device-reset" && c.req.method === "POST") {
    return errorResponse(404, "not-found", "public device-reset creation is unavailable");
  }
  const hasBody = c.req.method !== "GET" && c.req.method !== "HEAD";
  const capture = isCaptureRoute(url.pathname);
  if (capture) {
    const declared = Number(c.req.header("content-length"));
    if (Number.isFinite(declared) && declared > CAPTURE_BODY_LIMIT_BYTES) {
      return errorResponse(413, "capture-too-large", "capture request body exceeds the size limit");
    }
  }
  const authorization = c.req.header("authorization");
  const headers = options?.forwardInboundHeaders
    ? correlationHeaders(c, forwardableHeaders(c.req.raw.headers))
    : correlationHeaders(c, {
        "content-type": c.req.header("content-type") ?? "application/json",
        ...(authorization ? { authorization } : {}),
      });
  const internalToken = c.env.IDENTITY_INTERNAL_TOKEN;
  if (internalToken && isInternalRoute(url.pathname, c.req.method)) {
    headers.set("x-identity-internal", internalToken);
  }
  const body = hasBody ? await c.req.raw.clone().arrayBuffer() : null;
  if (capture && body && body.byteLength > CAPTURE_BODY_LIMIT_BYTES) {
    return errorResponse(413, "capture-too-large", "capture request body exceeds the size limit");
  }
  const init = {
    method: c.req.method,
    headers,
    body,
  };
  try {
    upstream = c.env.IDENTITY_SERVICE ? await c.env.IDENTITY_SERVICE.fetch(target, init) : await fetch(target, init);
  } catch {
    return errorResponse(503, "identity-unavailable", `identity service at ${base} did not respond`);
  }
  const responseHeaders = new Headers(upstream.headers);
  responseHeaders.delete("content-length");
  responseHeaders.set("x-request-id", upstream.headers.get("x-request-id") ?? c.get("requestId"));
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}
