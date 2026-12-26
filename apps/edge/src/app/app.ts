import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { IdentityKycRequestSchema, IdentityKycResponseSchema, IdentityProfileRequestSchema, IdentityProfileResponseSchema } from "@market-runs/proto";
import type { Env } from "../config/env.js";
import { validateEdgeTopology } from "../config/topology.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { participantObjectName } from "../do/participant-do.js";
import { internalPost } from "../do/transport.js";
import { coreRegistry, headerAuthAllowed } from "../registry/index.js";
import { participant } from "./middleware/participant.js";
import { correlationHeaders, requestId } from "./middleware/request-id.js";
import { opsConsole } from "../ops-console/index.js";
import { handleOpsAuth, withOpsAuth } from "../ops-console/auth.js";
import { commandRoute, opsParticipantCapabilityRoute, recordCapabilityAdmissions } from "./routes/command.js";
import { authRoute, callbacksRoute, participantAuthRoute } from "./routes/auth.js";
import { paymentsRoute, webhooksRoute } from "./routes/payments.js";
import { capturesRoute } from "./routes/captures.js";
import { historyRoute } from "./routes/history.js";
import { marketsRoute } from "./routes/markets.js";
import { cartsRoute, participantsRoute, productsRoute, runsRoute } from "./routes/scopes.js";
import { internalNotificationsRoute, notificationContactRoute, notificationsRoute } from "./routes/notifications.js";
import { storeGovernanceRoutes } from "./routes/store-governance.js";
import { musterOperationRoutes } from "./routes/muster-operations.js";
import { fulfillmentListingRoutes, internalRecommerceRoutes } from "./routes/listings.js";
import { fulfillmentCheckoutRoutes } from "../logistics/checkout.js";
import { fulfillmentLogisticsRoutes, operatorLogisticsRoutes, operatorOrganizationRoutes, opsLogisticsRoutes } from "../logistics/routes.js";
import { linkedCaptureOperatorRoutes } from "../logistics/linked-captures.js";
import { operatorVerificationRoutes, opsVerificationRoutes } from "../logistics/verification.js";
import { fulfillmentOrderDisputeRoutes, opsFinalOrderRoutes } from "../logistics/order-disputes.js";
import { opsPerformanceRoutes } from "../logistics/performance.js";
import { secondMileOperatorRoutes } from "../logistics/second-mile.js";

/** Hash both values first so token comparison has a fixed-length, constant-work loop. */
async function identityTokenMatches(provided: string | undefined, expected: string): Promise<boolean> {
  if (provided === undefined) return false;
  const encoder = new TextEncoder();
  const [providedDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(providedDigest);
  const right = new Uint8Array(expectedDigest);
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index]! ^ right[index]!;
  return difference === 0;
}

async function identityAuthorizationFailure(c: Context<{ Bindings: Env }>): Promise<Response | null> {
  const configured = c.env.IDENTITY_INTERNAL_TOKEN;
  const deployed = c.env.EDGE_ENV === "staging" || c.env.EDGE_ENV === "production";
  if (!configured && (deployed || !headerAuthAllowed(c.env))) {
    return errorResponse(503, "identity-auth-unconfigured", "IDENTITY_INTERNAL_TOKEN is required");
  }
  if (configured && !(await identityTokenMatches(c.req.header("x-identity-internal"), configured))) {
    return errorResponse(403, "unauthorized-internal", "valid identity internal authentication is required");
  }
  return null;
}

/** Identity-worker-only KYC and self-profile reconciliation. These are DO write seams, not /auth proxy routes. */
export function internalIdentityKycRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.post("/kyc", async (c) => {
    const denied = await identityAuthorizationFailure(c); if (denied) return denied;
    const parsed = IdentityKycRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-request", "identity KYC reconciliation failed schema validation");
    const recorded = await c.env.PARTICIPANT_DO.get(
      c.env.PARTICIPANT_DO.idFromName(participantObjectName(parsed.data.participantId)),
    ).fetch(internalPost("/kyc", parsed.data, correlationHeaders(c)));
    if (!recorded.ok) return recorded;
    const body = IdentityKycResponseSchema.safeParse(await recorded.json());
    if (!body.success) return errorResponse(502, "bad-internal-response", "participant reconciliation response was invalid");
    await coreRegistry(c.env).saveParticipant(body.data.participant);
    await recordCapabilityAdmissions(coreRegistry(c.env), body.data.participant);
    for (const market of body.data.participant.markets) {
      const joined = await c.env.MARKET_DO.get(c.env.MARKET_DO.idFromName(market)).fetch(internalPost("/join", {
        type: "market.joined", market, participantId: body.data.participant.id, role: body.data.participant.role,
      }, correlationHeaders(c)));
      if (!joined.ok) return joined;
    }
    return jsonResponse(body.data);
  });
  app.post("/profile", async (c) => {
    const denied = await identityAuthorizationFailure(c); if (denied) return denied;
    const parsed = IdentityProfileRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-request", "identity profile reconciliation failed schema validation");
    const recorded = await c.env.PARTICIPANT_DO.get(
      c.env.PARTICIPANT_DO.idFromName(participantObjectName(parsed.data.participantId)),
    ).fetch(internalPost("/profile", parsed.data, correlationHeaders(c)));
    if (!recorded.ok) return recorded;
    const body = IdentityProfileResponseSchema.safeParse(await recorded.json());
    if (!body.success) return errorResponse(502, "bad-internal-response", "participant profile response was invalid");
    await coreRegistry(c.env).saveParticipant(body.data.participant);
    return jsonResponse(body.data);
  });
  return app;
}

/**
 * The edge application: Hono app, explicit routes, one visible auth seam.
 *
 *   app.use("*", participant())        — who is calling (ADR-0015)
 *   app.route("/ops", opsConsole())    — authenticated operator JSON API only
 *
 * Everything under a scope forwards to the owning Durable Object.
 */
export function createApp(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  // Browser clients (Expo web) call cross-origin; native apps don't care.
  // Dev allows any origin — restrict per deployment (ADR-0015 follow-up).
  app.use("*", cors());
  // Correlation id first: it wraps everything downstream so the one log line
  // per request measures the whole handling and the id is on the context for
  // every DO fetch / proxy below.
  app.use("*", requestId());
  app.use("*", participant());

  app.onError((error) =>
    errorResponse(500, "internal-error", error instanceof Error ? error.message : String(error)),
  );
  app.notFound((c) => errorResponse(404, "not-found", `no route: ${c.req.method} ${new URL(c.req.url).pathname}`));

  app.use("*", async (c, next) => {
    try {
      validateEdgeTopology(c.env);
      await next();
    } catch (error) {
      return errorResponse(503, "edge-topology-unconfigured", error instanceof Error ? error.message : String(error));
    }
  });

  app.get("/", (c) => c.json({ ok: true, service: "market-runs-edge" }));
  app.get("/healthz", (c) => c.json({ ok: true, service: "market-runs-edge" }));

  app.route("/command", commandRoute());
  app.route("/auth", authRoute()); // → identity worker (apps/identity), IDENTITY_URL
  app.route("/participant-auth", participantAuthRoute());
  app.route("/payments", paymentsRoute()); // → payments worker (apps/payments), PAYMENTS_URL
  // Provider server-to-server callbacks, edge-proxied so one tunnel suffices.
  // The edge is a dumb pipe for both — signature/hash verification stays at
  // the owning worker (verif-hash at payments, provider signature at identity).
  app.route("/webhooks", webhooksRoute()); // → payments worker, PAYMENTS_URL
  app.route("/callbacks", callbacksRoute()); // → identity worker, IDENTITY_URL
  app.route("/captures", capturesRoute());
  app.route("/notifications", notificationsRoute());
  app.route("/internal/notifications", internalNotificationsRoute());
  app.route("/internal/notification-contact", notificationContactRoute());
  app.route("/internal/identity", internalIdentityKycRoute());
  app.route("/markets", storeGovernanceRoutes());
  app.route("/markets", marketsRoute());
  app.route("/history", historyRoute());
  app.route("/participants", participantsRoute());
  app.route("/products", productsRoute());
  app.route("/carts", cartsRoute());
  app.route("/runs", runsRoute());
  app.route("/fulfillment", fulfillmentListingRoutes());
  app.route("/fulfillment", fulfillmentCheckoutRoutes());
  app.route("/fulfillment", fulfillmentLogisticsRoutes());
  app.route("/fulfillment", fulfillmentOrderDisputeRoutes());
  app.route("/operator/logistics/organization", operatorOrganizationRoutes());
  app.route("/operator/logistics", linkedCaptureOperatorRoutes());
  app.route("/operator/logistics", operatorVerificationRoutes());
  app.route("/operator/logistics", secondMileOperatorRoutes());
  app.route("/operator/logistics", operatorLogisticsRoutes());
  app.route("/internal/recommerce", internalRecommerceRoutes());

  const ops = new Hono<{ Bindings: Env }>();
  // Dedicated apps/ops serves the UI. Only allow-listed auth endpoints are
  // public here; every operator API route requires the established ops guard.
  ops.all("/auth/*", handleOpsAuth);
  ops.use("/api/*", withOpsAuth());
  ops.route("/api/participant-capabilities", opsParticipantCapabilityRoute());
  ops.route("/api/logistics", opsLogisticsRoutes());
  ops.route("/api/logistics", opsVerificationRoutes());
  ops.route("/api/logistics", opsFinalOrderRoutes());
  ops.route("/api/logistics", opsPerformanceRoutes());
  ops.route("/api/runs", musterOperationRoutes());
  ops.route("/", opsConsole());
  app.route("/ops", ops);

  return app;
}
