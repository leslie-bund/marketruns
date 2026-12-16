import { z } from "zod";
import { OperatorCaptureSchema } from "../../../../src/lib/logistics";
import { proxyOperatorContract } from "../../../../src/server/edge";
import type { OperatorContract } from "../../../../src/server/operator-contracts";
import { getOperatorSession, identityErrorResponse } from "../../../../src/server/session";

const MAX_CAPTURE_BYTES = 10 * 1024 * 1024;
const CAPTURE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const ScopeSchema = z.object({
  organizationId: z.string().min(1).max(200),
  pointId: z.string().min(1).max(200),
}).strip();
const captureContract: OperatorContract = {
  method: "POST",
  permission: "custody:confirm",
  path: () => "/operator/logistics/captures",
};

function failure(status: number, error: string, message: string): Response {
  return Response.json({ error, message }, { status });
}

export async function POST(request: Request): Promise<Response> {
  const form = await request.formData().catch(() => null);
  if (!form) return failure(400, "invalid-request", "A multipart capture request is required.");
  const scopeResult = ScopeSchema.safeParse({
    organizationId: form.get("organizationId"),
    pointId: form.get("pointId"),
  });
  if (!scopeResult.success) return failure(400, "invalid-request", "organizationId and pointId are required.");
  const photo = form.get("photo");
  if (!(photo instanceof File)) return failure(400, "invalid-request", "A photo file is required.");
  const contentType = photo.type.toLowerCase();
  if (!CAPTURE_TYPES.has(contentType)) return failure(415, "invalid-capture-type", "Custody evidence must be a JPEG, PNG, or WebP image.");
  if (photo.size === 0 || photo.size > MAX_CAPTURE_BYTES) {
    return failure(413, "invalid-capture-size", "Custody evidence must contain between 1 byte and 10 MB.");
  }
  try {
    const session = await getOperatorSession(request.headers, scopeResult.data.organizationId);
    if (!session) return failure(401, "unauthenticated", "Sign in to continue.");
    if (!session.membership) return failure(403, "forbidden", "Operator membership is required.");
    const response = await proxyOperatorContract({
      contract: captureContract,
      scope: scopeResult.data,
      headers: new Headers(request.headers),
      body: await photo.arrayBuffer(),
      contentType,
      contentLength: photo.size,
      userId: session.user.id,
      role: session.membership.role,
    });
    if (!response.ok) return response;
    const parsed = OperatorCaptureSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) return failure(502, "invalid-edge-response", "The edge returned an invalid capture reference.");
    return Response.json(parsed.data, { status: response.status, headers: { "cache-control": "no-store" } });
  } catch (cause) {
    return identityErrorResponse(cause);
  }
}

export const runtime = "nodejs";
