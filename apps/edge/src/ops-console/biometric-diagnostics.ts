import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import {
  BiometricDiagnosticArtifactSchema, BiometricDiagnosticCreateRequestSchema,
  BiometricDiagnosticListResponseSchema, BiometricDiagnosticResponseSchema,
} from "@market-runs/proto";
import type { Env } from "../config/env.js";
import { errorResponse } from "../do/runtime/index.js";
import { correlationHeaders } from "../app/middleware/request-id.js";
import { requireOpsRole } from "./auth.js";
import { auditOps } from "./audit.js";

function headers(c: Context<{ Bindings: Env }>): Headers {
  const result = correlationHeaders(c, { "content-type": "application/json" });
  if (c.env.IDENTITY_INTERNAL_TOKEN) result.set("x-identity-internal", c.env.IDENTITY_INTERNAL_TOKEN);
  return result;
}
async function proxy(c: Context<{ Bindings: Env }>, path: string, init: RequestInit = {}): Promise<Response> {
  const target = new URL(path, c.env.IDENTITY_URL ?? "http://localhost:8789");
  try { return await (c.env.IDENTITY_SERVICE ?? { fetch }).fetch(target, { ...init, headers: headers(c) }); }
  catch { return errorResponse(503, "identity-unavailable", "identity service did not respond"); }
}
function jsonHeaders(c: Context<{ Bindings: Env }>, upstream: Response) {
  return { "content-type": "application/json", "x-request-id": upstream.headers.get("x-request-id") ?? c.get("requestId") };
}
async function validated(c: Context<{ Bindings: Env }>, upstream: Response, schema: z.ZodType): Promise<Response> {
  if (!upstream.ok) return new Response(upstream.body, { status: upstream.status, headers: jsonHeaders(c, upstream) });
  const parsed = schema.safeParse(await upstream.json().catch(() => null));
  if (!parsed.success) return errorResponse(502, "bad-identity-response", "identity diagnostic response failed validation");
  return new Response(JSON.stringify(parsed.data), { status: upstream.status, headers: jsonHeaders(c, upstream) });
}

export function biometricDiagnosticRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("/admin/biometric-diagnostics", requireOpsRole("admin"));
  app.use("/admin/biometric-diagnostics/*", requireOpsRole("admin"));
  app.use("/admin/biometric-diagnostics", async (c, next) => c.env.EDGE_ENV === "production" ? errorResponse(404, "not-found", "unknown route") : next());
  app.use("/admin/biometric-diagnostics/*", async (c, next) => c.env.EDGE_ENV === "production" ? errorResponse(404, "not-found", "unknown route") : next());

  app.get("/admin/biometric-diagnostics", async (c) => validated(c, await proxy(c, "/internal/biometric-diagnostics"), BiometricDiagnosticListResponseSchema));
  app.post("/admin/biometric-diagnostics", async (c) => {
    const parsed = BiometricDiagnosticCreateRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-body", "participant and confirmed consent are required");
    const upstream = await proxy(c, "/internal/biometric-diagnostics", { method: "POST", body: JSON.stringify({
      ...parsed.data, requestedBy: c.get("opsIdentity").id,
    }) });
    if (upstream.ok) await auditOps(c, {
      action: "biometric-diagnostic.create", entityType: "participant", entityId: parsed.data.participantId,
      summary: "Started one-attempt biometric diagnostic with consent attestation",
    });
    return validated(c, upstream, BiometricDiagnosticResponseSchema);
  });
  app.get("/admin/biometric-diagnostics/:id", async (c) => validated(c,
    await proxy(c, `/internal/biometric-diagnostics/${encodeURIComponent(c.req.param("id"))}`), BiometricDiagnosticResponseSchema));
  app.delete("/admin/biometric-diagnostics/:id/artifacts", async (c) => {
    const id = c.req.param("id");
    const upstream = await proxy(c, `/internal/biometric-diagnostics/${encodeURIComponent(id)}/artifacts`, { method: "DELETE" });
    if (upstream.ok) await auditOps(c, { action: "biometric-diagnostic.delete-images", entityType: "biometric-diagnostic", entityId: id, summary: "Deleted diagnostic images before automatic expiry" });
    return validated(c, upstream, z.object({ deleted: z.boolean() }));
  });
  app.get("/admin/biometric-diagnostics/:id/artifacts/:artifact", async (c) => {
    const artifact = BiometricDiagnosticArtifactSchema.safeParse(c.req.param("artifact"));
    if (!artifact.success) return errorResponse(404, "not-found", "unknown diagnostic artifact");
    const upstream = await proxy(c, `/internal/biometric-diagnostics/${encodeURIComponent(c.req.param("id"))}/artifacts/${artifact.data}`);
    if (!upstream.ok || !upstream.headers.get("content-type")?.startsWith("image/")) {
      return new Response(upstream.body, { status: upstream.status, headers: jsonHeaders(c, upstream) });
    }
    return new Response(upstream.body, { headers: {
      "content-type": upstream.headers.get("content-type")!, "cache-control": "private, no-store",
      "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'",
      "x-request-id": upstream.headers.get("x-request-id") ?? c.get("requestId"),
    } });
  });
  return app;
}
