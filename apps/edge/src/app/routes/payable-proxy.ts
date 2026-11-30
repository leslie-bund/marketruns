import { Hono } from "hono";
import { z } from "zod";
import { PlatformDeliveryPayableResolutionSchema, PlatformDeliveryPayableViewSchema } from "@market-runs/proto";
import type { Env } from "../../config/env.js";
import { errorResponse, jsonResponse } from "../../do/runtime/index.js";
import { coreRegistry, headerAuthAllowed } from "../../registry/index.js";
import { paymentsAuthConfigured, paymentsServiceHeaders } from "../../config/payments-auth.js";
import { correlationHeaders } from "../middleware/request-id.js";
import { auditOps } from "../../ops-console/audit.js";
import { requireOpsRole } from "../../ops-console/auth.js";
import { appendStoreGovernanceAudit } from "./store-governance.js";
import { maskPlatformDeliveryPayable } from "../recipient-privacy.js";

const ResolutionInput = z.object({
  externalReference: z.string().trim().min(1).max(255),
  evidenceRef: z.string().trim().min(1).max(2048),
  note: z.string().trim().min(1).max(2000),
}).strict();

export function payableProxyRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  for (const path of ["/admin/platform-delivery-payables", "/admin/platform-delivery-payables/*"]) {
    app.use(path, async (c, next) => {
      if (c.req.method === "GET") return next();
      return requireOpsRole("operator")(c, next);
    });
  }

  app.get("/admin/platform-delivery-payables", async (c) => {
    const items = await coreRegistry(c.env).listPlatformDeliveryPayables(c.req.query("runId") || undefined);
    return jsonResponse({ items: items.map(maskPlatformDeliveryPayable), total: items.length });
  });

  app.get("/admin/platform-delivery-payables/:payableId", async (c) => {
    const payable = await coreRegistry(c.env).platformDeliveryPayable(decodeURIComponent(c.req.param("payableId")));
    if (!payable) return errorResponse(404, "unknown-platform-delivery-payable", "Platform Delivery Payable is unknown");
    return jsonResponse({ payable: maskPlatformDeliveryPayable(payable) });
  });

  app.post("/admin/platform-delivery-payables/:payableId/resolution", requireOpsRole("admin"), async (c) => {
    const parsed = ResolutionInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return errorResponse(400, "invalid-body", "manual resolution accepts only externalReference, evidenceRef, and note", { issues: parsed.error.issues });
    }
    const payableId = decodeURIComponent(c.req.param("payableId"));
    const registry = coreRegistry(c.env);
    if (c.env.PAYMENTS_SERVICE || !headerAuthAllowed(c.env)) {
      if (!paymentsAuthConfigured(c.env)) return errorResponse(503, "payments-auth-unconfigured", "PAYMENTS_INTERNAL_TOKEN is required");
      const base = c.env.PAYMENTS_URL ?? "http://localhost:8790";
      const headers = paymentsServiceHeaders(c.env, correlationHeaders(c, {
        "content-type": "application/json",
        "x-ops-role": "admin",
        "x-ops-operator-id": c.get("opsIdentity").id,
      }));
      const upstream = await (c.env.PAYMENTS_SERVICE ?? { fetch }).fetch(
        new URL(`/payments/platform-delivery-payables/${encodeURIComponent(payableId)}/resolution`, base),
        { method: "POST", headers, body: JSON.stringify(parsed.data) },
      ).catch(() => null);
      if (!upstream) return errorResponse(503, "payments-unavailable", "payments service did not respond");
      if (!upstream.ok) return new Response(upstream.body, { status: upstream.status, headers: { "content-type": "application/json", "x-request-id": upstream.headers.get("x-request-id") ?? c.get("requestId") } });
      const result = z.object({ payable: PlatformDeliveryPayableViewSchema }).passthrough().safeParse(await upstream.json().catch(() => null));
      if (!result.success) return errorResponse(502, "bad-payments-response", "manual payable resolution response failed validation");
      const storedResolution = result.data.payable.resolution;
      if (storedResolution) {
        await appendStoreGovernanceAudit(registry, storedResolution.resolvedBy, "platform-delivery-payable", payableId, "resolved", storedResolution.resolvedAt, [storedResolution.evidenceRef], {
          externalReference: storedResolution.externalReference,
          note: storedResolution.note,
        });
      }
      await auditOps(c, {
        action: "platform-delivery-payable.resolve",
        entityType: "platform-delivery-payable",
        entityId: payableId,
        summary: `Recorded reviewed external payment evidence for ${payableId}`,
        metadata: parsed.data,
      });
      return jsonResponse({ ...result.data, payable: maskPlatformDeliveryPayable(result.data.payable) }, upstream.status);
    }
    if (!(await registry.platformDeliveryPayable(payableId))) {
      return errorResponse(404, "unknown-platform-delivery-payable", "Platform Delivery Payable is unknown");
    }
    const resolution = PlatformDeliveryPayableResolutionSchema.parse({
      payableId,
      ...parsed.data,
      resolvedBy: c.get("opsIdentity").id,
      resolvedAt: Date.now(),
    });
    try {
      const payable = PlatformDeliveryPayableViewSchema.parse(await registry.resolvePlatformDeliveryPayable(resolution));
      await appendStoreGovernanceAudit(
        registry,
        resolution.resolvedBy,
        "platform-delivery-payable",
        payableId,
        "resolved",
        resolution.resolvedAt,
        [resolution.evidenceRef],
        { externalReference: resolution.externalReference, note: resolution.note },
      );
      await auditOps(c, {
        action: "platform-delivery-payable.resolve",
        entityType: "platform-delivery-payable",
        entityId: payableId,
        summary: `Recorded reviewed external payment evidence for ${payableId}`,
        metadata: parsed.data,
      });
      return jsonResponse({ payable: maskPlatformDeliveryPayable(payable) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return errorResponse(409, "payable-resolution-conflict", message);
    }
  });

  return app;
}
