import { z, type ZodType } from "zod";
import { OperatorCaptureSchema, type OperatorCapture } from "./logistics";
import {
  PremisesEvidenceUploadSchema,
  VerificationDocumentUploadSchema,
  type PremisesEvidenceUpload,
  type PropertyDocumentKind,
  type VerificationDocumentUpload,
} from "./verification";

export interface OperatorScope {
  organizationId: string;
  pointId: string;
}

export class OperatorApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const ApiErrorSchema = z.object({ error: z.string().optional(), message: z.string().optional() });

async function responseJson<T>(response: Response, schema: ZodType<T>): Promise<T> {
  const body = await response.json().catch(() => null) as unknown;
  if (!response.ok) {
    const error = ApiErrorSchema.safeParse(body);
    throw new OperatorApiError(
      response.status,
      error.success ? error.data.error ?? "request-failed" : "request-failed",
      error.success ? error.data.message ?? "The operator request failed." : "The operator request failed.",
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new OperatorApiError(response.status, "invalid-edge-response", "The edge returned data that does not match its logistics contract.");
  }
  return parsed.data;
}

function scopeQuery(scope: OperatorScope): string {
  return `?organizationId=${encodeURIComponent(scope.organizationId)}&pointId=${encodeURIComponent(scope.pointId)}`;
}

export async function operatorGet<T>(operation: string, scope: OperatorScope, schema: ZodType<T>): Promise<T> {
  const response = await fetch(`/api/operator/${operation}${scopeQuery(scope)}`, { credentials: "same-origin", cache: "no-store" });
  return responseJson(response, schema);
}

export async function operatorPost<T>(
  operation: string,
  scope: OperatorScope,
  input: Record<string, unknown>,
  schema: ZodType<T>,
  idempotencyKey = crypto.randomUUID(),
): Promise<T> {
  const response = await fetch(`/api/operator/${operation}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
    body: JSON.stringify({ ...input, ...scope }),
  });
  return responseJson(response, schema);
}

export async function operatorCapture(scope: OperatorScope, photo: File): Promise<OperatorCapture> {
  const form = new FormData();
  form.set("organizationId", scope.organizationId);
  form.set("pointId", scope.pointId);
  form.set("photo", photo);
  const response = await fetch("/api/operator/captures", {
    method: "POST",
    credentials: "same-origin",
    body: form,
  });
  return responseJson(response, OperatorCaptureSchema);
}

export async function operatorVerificationDocumentUpload(
  scope: OperatorScope,
  file: File,
  kind: PropertyDocumentKind,
  validUntil?: number,
): Promise<VerificationDocumentUpload> {
  const form = new FormData();
  form.set("organizationId", scope.organizationId);
  form.set("pointId", scope.pointId);
  form.set("file", file);
  form.set("kind", kind);
  if (validUntil !== undefined) form.set("validUntil", String(validUntil));
  const response = await fetch("/api/operator/verification/documents/upload", {
    method: "POST",
    credentials: "same-origin",
    body: form,
  });
  return responseJson(response, VerificationDocumentUploadSchema);
}

export async function operatorPremisesEvidenceUpload(
  scope: OperatorScope,
  file: File,
): Promise<PremisesEvidenceUpload> {
  const form = new FormData();
  form.set("organizationId", scope.organizationId);
  form.set("pointId", scope.pointId);
  form.set("file", file);
  const response = await fetch("/api/operator/verification/premises/upload", {
    method: "POST",
    credentials: "same-origin",
    body: form,
  });
  return responseJson(response, PremisesEvidenceUploadSchema);
}
