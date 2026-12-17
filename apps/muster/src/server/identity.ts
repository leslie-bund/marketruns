import { identityUrl } from "./env";

export class IdentityRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function authHeaders(headers: Headers): Headers {
  const forwarded = new Headers({ accept: "application/json" });
  const cookie = headers.get("cookie");
  const contentType = headers.get("content-type");
  const origin = headers.get("origin");
  if (cookie) forwarded.set("cookie", cookie);
  if (contentType) forwarded.set("content-type", contentType);
  if (origin) forwarded.set("origin", origin);
  return forwarded;
}

export async function forwardIdentityAuth(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const target = `${identityUrl()}${url.pathname}${url.search}`;
  const method = request.method.toUpperCase();
  const headers = authHeaders(request.headers);
  headers.set("x-forwarded-host", request.headers.get("host") ?? url.host);
  headers.set("x-forwarded-proto", url.protocol.replace(":", ""));
  try {
    const response = await fetch(target, {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? null : await request.arrayBuffer(),
      redirect: "manual",
      cache: "no-store",
    });
    const responseHeaders = new Headers(response.headers);
    responseHeaders.set("cache-control", "no-store");
    return new Response(response.body, { status: response.status, headers: responseHeaders });
  } catch {
    return Response.json({ error: "identity-unavailable", message: "Credential authentication is temporarily unavailable." }, { status: 503 });
  }
}

export async function identityResponse(headers: Headers, path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  const requestHeaders = authHeaders(headers);
  if (init.body !== undefined) requestHeaders.set("content-type", "application/json");
  try {
    return await fetch(`${identityUrl()}${path}`, {
      method: init.method ?? "GET",
      headers: requestHeaders,
      body: init.body === undefined ? null : JSON.stringify(init.body),
      redirect: "manual",
      cache: "no-store",
    });
  } catch {
    throw new IdentityRequestError(503, "Credential authentication is temporarily unavailable.");
  }
}

export async function identityJson<T>(headers: Headers, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await identityResponse(headers, path, init);
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string; error?: string } | null;
    throw new IdentityRequestError(response.status, body?.message ?? body?.error ?? `Identity request failed with status ${response.status}.`);
  }
  return await response.json() as T;
}
