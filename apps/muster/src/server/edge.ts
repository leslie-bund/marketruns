import { edgeApiUrl, edgeSharedSecret } from "./env";
import type { OperatorContract, OperatorPathParameters, OperatorScope } from "./operator-contracts";

export async function proxyOperatorContract(input: {
  contract: OperatorContract;
  scope: OperatorScope;
  headers: Headers;
  body?: BodyInit | undefined;
  contentType?: string | undefined;
  contentLength?: number | undefined;
  extraHeaders?: Record<string, string> | undefined;
  pathParameters?: OperatorPathParameters | undefined;
  userId: string;
  role: string;
}): Promise<Response> {
  const baseUrl = edgeApiUrl();
  const sharedSecret = edgeSharedSecret();
  if (!baseUrl || !sharedSecret) {
    return Response.json({
      error: "edge-proxy-not-configured",
      message: "The edge operator API connection is not configured. No changes were made.",
    }, { status: 503 });
  }
  const headers = new Headers({ accept: "application/json", authorization: `Bearer ${sharedSecret}` });
  headers.set("x-muster-organization-id", input.scope.organizationId);
  headers.set("x-muster-point-id", input.scope.pointId);
  headers.set("x-muster-user-id", input.userId);
  headers.set("x-muster-role", input.role);
  headers.set("x-request-id", input.headers.get("x-request-id") ?? crypto.randomUUID());
  const idempotencyKey = input.headers.get("idempotency-key");
  if (idempotencyKey) headers.set("idempotency-key", idempotencyKey);
  if (input.contentType) headers.set("content-type", input.contentType);
  if (input.contentLength !== undefined) headers.set("content-length", String(input.contentLength));
  for (const [name, value] of Object.entries(input.extraHeaders ?? {})) headers.set(name, value);
  const endpoint = input.contract.path(input.scope, input.pathParameters);
  try {
    const response = await fetch(`${baseUrl}${endpoint}`, {
      method: input.contract.method,
      headers,
      body: input.body ?? null,
      cache: "no-store",
      redirect: "manual",
    });
    return new Response(response.body, {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return Response.json({
      error: "edge-unavailable",
      message: "The edge operator API could not be reached. No changes were made.",
    }, { status: 503 });
  }
}
