import { z } from "zod";
import { OpsRunDetailSchema, PaymentRefundResolutionRequestSchema, PaymentRefundResolutionSchema } from "@market-runs/proto";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { Env } from "../config/env.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { OpsSettleRequestSchema } from "../do/schemas.js";
import { fetchInternal } from "../do/transport.js";
import { cartIdForBuyer, runIdForCart } from "../config/ids.js";
import { correlationHeaders } from "../app/middleware/request-id.js";
import { archiveAdminRoutes } from "./archive-proxy.js";
import { identityAdminRoutes } from "./identity-admin.js";
import { managementRoutes } from "./management.js";
import { requireOpsRole } from "./auth.js";
import { auditOps, listOpsAudit } from "./audit.js";
import { telemetryRoutes } from "./telemetry.js";
import { marketsAdminRoutes } from "./markets-admin.js";
import { databaseConfigured } from "./db.js";
import { paymentsAuthConfigured, paymentsServiceHeaders } from "../config/payments-auth.js";
import { opsMusterEvidenceAllowed } from "../app/routes/captures.js";
import { storeGovernanceAdminRoutes } from "../app/routes/store-governance-admin.js";
import { payableProxyRoutes } from "../app/routes/payable-proxy.js";
import { musterAdminRoutes } from "../app/routes/muster-admin.js";
import { runnerAdminRoutes } from "./runner-admin.js";
import { runnerOversightRoutes } from "./runner-oversight.js";
import { biometricDiagnosticRoutes } from "./biometric-diagnostics.js";
import { maskRunRecipient } from "../app/recipient-privacy.js";
import { musterOrganizationRoutes } from "./muster-organizations.js";

/**
 * Operator JSON API mounted at /ops. The dedicated apps/ops Worker owns every
 * HTML surface; the edge owns only authenticated operations and authorization.
 * Settlement adjustments still choose a mode and evidence shape, never move
 * money directly (ADR-0007).
 */
export function opsConsole(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.get("/api/session", (c) => c.json({ operator: c.get("opsIdentity") }));
  app.get("/api/audit", listOpsAudit);

  // Evidence links stay inside the ops authorization boundary. Participant
  // capture reads intentionally do not recognize an ops token or browser session.
  app.get("/api/captures/:key{.+}", async (c) => {
    const key = decodeURIComponent(c.req.param("key"));
    if (!["captures/", "products/captures/", "intents/captures/", "evidence/runs/"].some((prefix) => key.startsWith(prefix))) {
      return errorResponse(404, "not-found", "unknown capture");
    }
    const object = await c.env.ARCHIVE_BUCKET.get(key);
    if (!object) return errorResponse(404, "not-found", "unknown capture");
    if (object.customMetadata?.musterEvidenceKind) {
      const denied = await opsMusterEvidenceAllowed(c, key, object);
      if (denied) return denied;
    }
    return new Response(object.body, {
      headers: {
        "content-type": object.httpMetadata?.contentType ?? "application/octet-stream",
        "cache-control": "private, no-store",
      },
    });
  });

  app.get("/api/overview", async (c) => {
    const market = c.req.query("market") ?? "Balogun";
    if (!market) return errorResponse(400, "invalid-query", "bad market");
    // Carts/runs are per buyer (cart:<market>:<buyerId>): pass ?buyerId= to
    // inspect a specific buyer's cart and run; without it the legacy shared
    // derivation is tried (null on a per-buyer deployment).
    return opsOverview(c.env, market, c.req.query("buyerId"), c.get("requestId"));
  });

  app.get("/api/runs/:runId", async (c) => {
    const runId = decodeURIComponent(c.req.param("runId"));
    const stub = c.env.RUN_DO.get(c.env.RUN_DO.idFromName(runId));
    // The RunDO's /ops projection: the wire run PLUS the live dispute block
    // (reason, raiser, merged evidence refs) — ops-only, since clients never
    // enumerate dispute evidence refs (ADR-0019). This is the evidence review
    // surface for the settle control below.
    const response = await stub.fetch(new Request("http://do/ops", { headers: correlationHeaders(c) }));
    if (response.status === 404) return jsonResponse({ run: null });
    if (!response.ok) return new Response(response.body, { status: response.status, headers: { "content-type": "application/json" } });
    const detail = OpsRunDetailSchema.safeParse(await response.json().catch(() => null));
    if (!detail.success) return errorResponse(502, "bad-run-response", "Run detail failed validation");
    return jsonResponse({
      ...detail.data,
      ...(detail.data.recipient ? { recipient: maskRunRecipient(detail.data.recipient) } : {}),
    });
  });

  app.post("/api/runs/:runId/settle", requireOpsRole("admin"), async (c) => {
    const runId = decodeURIComponent(c.req.param("runId"));
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return errorResponse(400, "invalid-body", "request body is not valid JSON");
    }
    const parsed = OpsSettleRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return errorResponse(400, "invalid-body", "request body failed ops-settle validation", { issues: parsed.error.issues });
    }
    const stub = c.env.RUN_DO.get(c.env.RUN_DO.idFromName(runId));
    const response = await stub.fetch(
      new Request("http://do/ops/settle", {
        method: "POST",
        headers: correlationHeaders(c, { "content-type": "application/json" }),
        body: JSON.stringify(parsed.data),
      }),
    );
    if (response.ok) await auditOps(c, { action: "run.settle", entityType: "run", entityId: runId, summary: `Applied ${parsed.data.mode} settlement decision to ${runId}`, metadata: { mode: parsed.data.mode, reason: parsed.data.reason ?? null } });
    return new Response(response.body, { status: response.status, headers: { "content-type": "application/json" } });
  });

  app.post("/api/admin/payments/:dispatchId/replay", requireOpsRole("admin"), async (c) => {
    const id = decodeURIComponent(c.req.param("dispatchId"));
    const base = c.env.PAYMENTS_URL ?? "http://localhost:8790";
    if (!paymentsAuthConfigured(c.env)) return errorResponse(503, "payments-auth-unconfigured", "PAYMENTS_INTERNAL_TOKEN is required");
    const headers = paymentsServiceHeaders(c.env, correlationHeaders(c));
    const response = await (c.env.PAYMENTS_SERVICE ?? { fetch }).fetch(new URL(`/dispatches/${encodeURIComponent(id)}/replay`, base), { method: "POST", headers }).catch(() => null);
    if (!response) return errorResponse(503, "payments-unavailable", "payments service did not respond");
    if (response.ok) await auditOps(c, { action: "payment-dispatch.replay", entityType: "payment-dispatch", entityId: id, summary: `Replayed failed dispatch ${id} through the existing dispatcher` });
    return new Response(response.body, { status: response.status, headers: { "content-type": "application/json" } });
  });

  app.post("/api/admin/payments/:dispatchId/sync", requireOpsRole("admin"), async (c) => {
    const id = decodeURIComponent(c.req.param("dispatchId"));
    const base = c.env.PAYMENTS_URL ?? "http://localhost:8790";
    if (!paymentsAuthConfigured(c.env)) return errorResponse(503, "payments-auth-unconfigured", "PAYMENTS_INTERNAL_TOKEN is required");
    const headers = paymentsServiceHeaders(c.env, correlationHeaders(c));
    const response = await (c.env.PAYMENTS_SERVICE ?? { fetch }).fetch(new URL(`/dispatches/${encodeURIComponent(id)}/sync`, base), { method: "POST", headers }).catch(() => null);
    if (!response) return errorResponse(503, "payments-unavailable", "payments service did not respond");
    if (response.ok) await auditOps(c, { action: "payment-dispatch.sync", entityType: "payment-dispatch", entityId: id, summary: `Synced current provider status for dispatch ${id} without a new transfer` });
    return new Response(response.body, {
      status: response.status,
      headers: {
        "content-type": response.headers.get("content-type") ?? "application/json",
        "x-request-id": response.headers.get("x-request-id") ?? c.get("requestId"),
      },
    });
  });

  app.post("/api/admin/refunds/:refundId/resolution", requireOpsRole("admin"), async (c) => {
    const id = decodeURIComponent(c.req.param("refundId"));
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return errorResponse(400, "invalid-body", "request body is not valid JSON");
    }
    const parsed = PaymentRefundResolutionSchema.safeParse(raw);
    if (!parsed.success) {
      return errorResponse(400, "invalid-body", "request body failed refund-resolution validation", { issues: parsed.error.issues });
    }
    const request = PaymentRefundResolutionRequestSchema.parse({
      resolvedBy: c.get("opsIdentity").id,
      resolution: parsed.data,
    });
    const base = c.env.PAYMENTS_URL ?? "http://localhost:8790";
    if (!paymentsAuthConfigured(c.env)) return errorResponse(503, "payments-auth-unconfigured", "PAYMENTS_INTERNAL_TOKEN is required");
    const headers = paymentsServiceHeaders(c.env, correlationHeaders(c, { "content-type": "application/json" }));
    const response = await (c.env.PAYMENTS_SERVICE ?? { fetch }).fetch(new URL(`/payments/refunds/${encodeURIComponent(id)}/resolution`, base), {
      method: "POST",
      headers,
      body: JSON.stringify(request),
    }).catch(() => null);
    if (!response) return errorResponse(503, "payments-unavailable", "payments service did not respond");
    let resolutionCommitted = response.ok;
    if (!resolutionCommitted && parsed.data.action === "allow-retry" && response.status === 502) {
      const failure = await response.clone().json().catch(() => null) as { resolutionCommitted?: unknown } | null;
      resolutionCommitted = failure?.resolutionCommitted === true;
    }
    if (resolutionCommitted) {
      await auditOps(c, {
        action: `payment-refund.${parsed.data.action}`,
        entityType: "payment-refund",
        entityId: id,
        summary: `Resolved refund ${id} with ${parsed.data.action}`,
        metadata: {
          action: parsed.data.action,
          status: "status" in parsed.data ? parsed.data.status : parsed.data.action === "complete-manual" ? "completed" : "failed",
          providerRef: "providerRef" in parsed.data ? parsed.data.providerRef : null,
          evidenceRef: parsed.data.evidenceRef,
          note: parsed.data.note,
        },
      });
    }
    return new Response(response.body, {
      status: response.status,
      headers: {
        "content-type": response.headers.get("content-type") ?? "application/json",
        "x-request-id": response.headers.get("x-request-id") ?? c.get("requestId"),
      },
    });
  });

  app.post("/api/admin/settlements/:settlementRecordId/redrive", requireOpsRole("admin"), async (c) => {
    const id = decodeURIComponent(c.req.param("settlementRecordId"));
    const base = c.env.PAYMENTS_URL ?? "http://localhost:8790";
    if (!paymentsAuthConfigured(c.env)) return errorResponse(503, "payments-auth-unconfigured", "PAYMENTS_INTERNAL_TOKEN is required");
    const headers = paymentsServiceHeaders(c.env, correlationHeaders(c));
    const response = await (c.env.PAYMENTS_SERVICE ?? { fetch }).fetch(new URL(`/settlements/${encodeURIComponent(id)}/redrive`, base), { method: "POST", headers }).catch(() => null);
    if (!response) return errorResponse(503, "payments-unavailable", "payments service did not respond");
    if (response.ok) await auditOps(c, { action: "settlement.redrive", entityType: "settlement", entityId: id, summary: `Re-drove payment execution for settlement ${id}` });
    return new Response(response.body, { status: response.status, headers: { "content-type": "application/json" } });
  });

  app.get("/api/reputation", async (c) => {
    if (!c.env.OPS_ARCHIVE_URL) {
      return errorResponse(503, "archive-unavailable", "OPS_ARCHIVE_URL is not configured on the edge worker");
    }
    const target = new URL("/reputation", c.env.OPS_ARCHIVE_URL);
    target.search = new URL(c.req.url).search;
    try {
      const upstream = await (c.env.ARCHIVE_SERVICE ?? { fetch }).fetch(target, {
        headers: correlationHeaders(c, {
          ...(c.env.ARCHIVE_INTERNAL_TOKEN ? { "x-archive-internal": c.env.ARCHIVE_INTERNAL_TOKEN } : {}),
        }),
      });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          "content-type": "application/json",
          "x-request-id": upstream.headers.get("x-request-id") ?? c.get("requestId"),
        },
      });
    } catch {
      return errorResponse(503, "archive-unavailable", `archive service at ${c.env.OPS_ARCHIVE_URL} did not respond`);
    }
  });

  app.route("/api/logistics", musterOrganizationRoutes());
  app.route("/api", archiveAdminRoutes());
  app.route("/api", identityAdminRoutes());
  app.route("/api", biometricDiagnosticRoutes());
  app.route("/api", storeGovernanceAdminRoutes());
  app.route("/api", payableProxyRoutes());
  app.route("/api", musterAdminRoutes());
  app.route("/api", runnerAdminRoutes());
  app.route("/api", runnerOversightRoutes());

  // Explicit no-database development keeps the original DO market admin
  // usable. Deployed Better Auth always has Postgres and takes the audited
  // management routes below instead.
  const legacyMarkets = marketsAdminRoutes();
  const marketFallback = async (c: Context<{ Bindings: Env }>, next: Next) => {
    if (databaseConfigured(c.env)) return next();
    const url = new URL(c.req.url);
    const api = url.pathname.indexOf("/api/");
    const rebased = `${url.origin}${url.pathname.slice(api + 4)}${url.search}`;
    return legacyMarkets.fetch(new Request(rebased, c.req.raw), c.env);
  };
  app.use("/api/markets", marketFallback);
  app.use("/api/markets/*", marketFallback);
  app.route("/api", managementRoutes());
  app.route("/api", telemetryRoutes());

  // Trailing-slash grace: the console is mounted exactly at /ops, so /ops/
  // (and any other trailing-slash variant) used to fall through to the app
  // 404. Redirect to the canonical slash-less path instead.
  app.get("*", (c) => {
    const url = new URL(c.req.url);
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
      return c.redirect(url.pathname.replace(/\/+$/, "") + url.search, 308);
    }
    return errorResponse(404, "not-found", `no route: ${c.req.method} ${url.pathname}`);
  });

  return app;
}


async function opsOverview(env: Env, market: string, buyerId?: string, requestId?: string): Promise<Response> {
  const correlation = requestId !== undefined ? { headers: { "x-request-id": requestId } } : {};
  const marketStub = env.MARKET_DO.get(env.MARKET_DO.idFromName(market));
  // No buyer picked: fall back to the anonymous shared cart — the legacy
  // `cart:<market>` shape is written by nothing since ADR-0018.
  const cartId = cartIdForBuyer(market, buyerId ?? "buyer:anonymous");
  const cartStub = env.CART_DO.get(env.CART_DO.idFromName(cartId));
  const [config, intents, cart] = await Promise.all([
    fetchInternal(marketStub, new Request("http://do/config", correlation), z.object({}).passthrough()),
    fetchInternal(marketStub, new Request("http://do/intents", correlation), z.object({ intents: z.array(z.unknown()) })),
    cartStub.fetch(new Request("http://do/", correlation)).then(async (response) => {
      if (response.status === 404) return null;
      return response.json();
    }),
  ]);
  if (config instanceof Response) return config;
  if (intents instanceof Response) return intents;
  const runId = runIdForCart(cartId);
  const runResponse = await env.RUN_DO.get(env.RUN_DO.idFromName(runId)).fetch(new Request("http://do/", correlation));
  const run = runResponse.status === 404 ? null : await runResponse.json();
  return jsonResponse({ market, config, intents: intents.intents, cart, run });
}
