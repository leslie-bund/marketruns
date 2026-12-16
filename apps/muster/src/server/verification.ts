import { z } from "zod";
import {
  PremisesEvidenceUploadSchema,
  PropertyDocumentKindSchema,
  VerificationDocumentUploadSchema,
} from "../lib/verification";
import { proxyOperatorContract } from "./edge";
import type { OperatorContract } from "./operator-contracts";
import { getOperatorSession, identityErrorResponse } from "./session";

const MAX_PROPERTY_MEDIA_BYTES = 10 * 1024 * 1024;
const PROPERTY_MEDIA_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
const ScopeSchema = z.object({
  organizationId: z.string().min(1).max(200),
  pointId: z.string().min(1).max(200),
}).strip();
const DocumentFieldsSchema = z.object({
  kind: PropertyDocumentKindSchema,
  validUntil: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
}).superRefine((input, context) => {
  if (input.kind === "lease" && input.validUntil === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Lease validity is required" });
  }
  if (input.kind !== "lease" && input.validUntil !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Only a lease has document validity" });
  }
});

function failure(status: number, error: string, message: string): Response {
  return Response.json({ error, message }, { status });
}

export async function handleVerificationUpload(request: Request, target: "documents" | "premises"): Promise<Response> {
  const form = await request.formData().catch(() => null);
  if (!form) return failure(400, "invalid-request", "A multipart property-evidence request is required.");
  const scopeResult = ScopeSchema.safeParse({ organizationId: form.get("organizationId"), pointId: form.get("pointId") });
  if (!scopeResult.success) return failure(400, "invalid-request", "organizationId and pointId are required.");
  const file = form.get("file");
  if (!(file instanceof File)) return failure(400, "invalid-request", "A property-evidence file is required.");
  const contentType = file.type.toLowerCase();
  if (!PROPERTY_MEDIA_TYPES.has(contentType)) {
    return failure(415, "invalid-property-media", "Property evidence accepts PDF, JPEG, PNG, or WebP files.");
  }
  if (file.size === 0) return failure(400, "empty-property-media", "Property evidence file is empty.");
  if (file.size > MAX_PROPERTY_MEDIA_BYTES) return failure(413, "property-media-too-large", "Property evidence exceeds 10 MB.");
  let documentFields: z.infer<typeof DocumentFieldsSchema> | undefined;
  if (target === "documents") {
    const rawValidUntil = form.get("validUntil");
    const parsed = DocumentFieldsSchema.safeParse({
      kind: form.get("kind"),
      validUntil: rawValidUntil === null || rawValidUntil === "" ? undefined : Number(rawValidUntil),
    });
    if (!parsed.success) return failure(400, "invalid-request", "Select a document kind; a lease also requires its validity date.");
    documentFields = parsed.data;
  }
  try {
    const session = await getOperatorSession(request.headers, scopeResult.data.organizationId);
    if (!session) return failure(401, "unauthenticated", "Sign in to continue.");
    if (!session.membership) return failure(403, "forbidden", "Operator membership is required.");
    const suffix = target === "documents" ? "/verification/documents/upload" : "/verification/premises/upload";
    const contract: OperatorContract = {
      method: "POST",
      permission: "point:manage",
      path: (scope) => `/operator/logistics/points/${encodeURIComponent(scope.pointId)}${suffix}?organizationId=${encodeURIComponent(scope.organizationId)}`,
    };
    const response = await proxyOperatorContract({
      contract,
      scope: scopeResult.data,
      headers: new Headers(request.headers),
      body: await file.arrayBuffer(),
      contentType,
      contentLength: file.size,
      extraHeaders: target === "documents" && documentFields ? {
        "x-verification-document-kind": documentFields.kind,
        ...(documentFields.kind === "lease" ? { "x-lease-valid-until": String(documentFields.validUntil) } : {}),
      } : undefined,
      userId: session.user.id,
      role: session.membership.role,
    });
    if (!response.ok) return response;
    const schema = target === "documents" ? VerificationDocumentUploadSchema : PremisesEvidenceUploadSchema;
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) return failure(502, "invalid-edge-response", "The edge returned invalid property-evidence data.");
    return Response.json(parsed.data, { status: response.status, headers: { "cache-control": "no-store" } });
  } catch (cause) {
    return identityErrorResponse(cause);
  }
}
