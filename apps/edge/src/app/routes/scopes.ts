import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { validateLocationWithinFence } from "@market-runs/domain";
import { CONSUMER_POLICY_VERSION, ConsumerPolicyAcceptanceRequestSchema, KoboSchema, LocationFixSchema, ParticipantSelfResponseSchema, ParticipantSelfSchema, ProductOfferedSchema, RunSchema, type ProductOffered, type Run } from "@market-runs/proto";
import type { Env } from "../../config/env.js";
import { errorResponse, expectCommand, parseClientCommand, refusal } from "../../do/runtime/index.js";
import { LEGACY_REGISTRY_NAME, participantObjectName } from "../../do/participant-do.js";
import {
  DisputeRunRequestSchema,
  HandoffRefRequestSchema,
  InitiateHandoffRequestSchema,
  MarketConfigSchema,
} from "../../do/schemas.js";
import { internalPost } from "../../do/transport.js";
import { forwardTo } from "./markets.js";
import { correlationHeaders } from "../middleware/request-id.js";
import { coreRegistry } from "../../registry/index.js";
import { requireRunnerEligibility, requireTransactionRole } from "../middleware/participant.js";
import { preAssignmentRunProjection, retiredRunIncludesParticipant, runForParticipant, runnerMayReadUnassignedRun } from "../run-access.js";
import { captureObjectKey } from "../../media.js";
import { participantInternalRunnerApplicationRoutes } from "./command.js";

/**
 * The per-object scopes: /products/:productId, /carts/:cartId, /runs/:runId.
 * Each scope forwards to its Durable Object, which owns the object's routes
 * (including WebSocket upgrades — the 101 passes straight through). The run
 * scope intercepts the wire-facing handoff/delivery/dispute operations to
 * validate their bodies before they reach the RunDO.
 */


/**
 * The remainder of the path after the scope prefix (e.g. "/intents" for
 * /markets/Balogun/intents). Hono does not expose wildcard segments as
 * params, so slice the pathname after the second slash. DOs normalise
 * trailing slashes themselves.
 */
function scopeRest(c: Context<{ Bindings: Env }>, prefixSegments: number): string {
  const path = new URL(c.req.url).pathname;
  let idx = 0;
  for (let i = 0; i < prefixSegments; i += 1) idx = path.indexOf("/", idx + 1);
  if (idx === -1) return "/";
  return path.slice(idx) || "/";
}

function productStub(c: Context<{ Bindings: Env }>): DurableObjectStub {
  return c.env.PRODUCT_DO.get(c.env.PRODUCT_DO.idFromName(decodeURIComponent(c.req.param("productId") ?? "")));
}
function cartStub(c: Context<{ Bindings: Env }>): DurableObjectStub {
  return c.env.CART_DO.get(c.env.CART_DO.idFromName(decodeURIComponent(c.req.param("cartId") ?? "")));
}
function runStub(c: Context<{ Bindings: Env }>): DurableObjectStub {
  return c.env.RUN_DO.get(c.env.RUN_DO.idFromName(decodeURIComponent(c.req.param("runId") ?? "")));
}

type EdgeContext = Context<{ Bindings: Env }>;

const AuctionOfferInput = z.object({
  offerId: z.string().min(1),
  runnerId: z.string().min(1).optional(),
  deliveryPriceKobo: KoboSchema,
}).strict();
const AuctionSelectionInput = z.object({
  offerId: z.string().min(1),
  buyerId: z.string().min(1).optional(),
  paymentRefs: z.array(z.string().min(1)).max(20).default([]),
}).strict();
const MusterAcceptInput = z.object({ runnerId: z.string().min(1).optional() }).strict();

async function liveRun(c: EdgeContext): Promise<Run | Response> {
  const response = await runStub(c).fetch(new Request("http://do/", { headers: correlationHeaders(c) }));
  if (!response.ok) return response;
  const parsed = RunSchema.safeParse((await response.json() as { run?: unknown }).run);
  return parsed.success ? parsed.data : errorResponse(502, "bad-run-response", "run read returned an invalid projection");
}

async function musterParticipantRead(c: EdgeContext, path: "/muster" | "/muster/measurements"): Promise<Response> {
  const who = c.get("participant");
  if (who.role !== "buyer" && who.role !== "runner") return errorResponse(403, "forbidden", "Muster custody reads are limited to the Buyer and Runner");
  if (who.source === "session" || who.source === "unauthenticated") {
    const denied = await requireTransactionRole(c, who.role);
    if (denied) return denied;
  }
  const runId = decodeURIComponent(c.req.param("runId") ?? "");
  const access = await runForParticipant(c.env, runId, who);
  if ("denied" in access) {
    if (access.denied.status !== 404 || !(await retiredRunIncludesParticipant(c.env, runId, who, correlationHeaders(c)))) return access.denied;
  }
  const target = new URL(`http://do${path}`);
  target.searchParams.set("runId", runId);
  return runStub(c).fetch(new Request(target, { headers: correlationHeaders(c, { "x-run-id": runId, ...resolvedHeaders(c) }) }));
}

function participantRouteNotFound(c: EdgeContext): Response {
  return errorResponse(404, "not-found", `no route: ${c.req.method} ${new URL(c.req.url).pathname}`);
}

type ProductAccess = { body: ProductOffered } | { denied: Response };

/** Only the intent's buyer or the selling owner may read a product and its media. */
async function productForParticipant(c: Context<{ Bindings: Env }>): Promise<ProductAccess> {
  const who = c.get("participant");
  if (who.source === "anonymous" || who.source === "unauthenticated") {
    return { denied: errorResponse(401, "unauthorized", "a participant identity is required to read products") };
  }
  const response = await productStub(c).fetch(new Request("http://do/", { headers: correlationHeaders(c) }));
  if (!response.ok) return { denied: response };
  const parsed = ProductOfferedSchema.safeParse(await response.json());
  if (!parsed.success) return { denied: errorResponse(502, "bad-product-response", "product read returned an invalid projection") };
  const allowed = who.role === "buyer"
    ? parsed.data.buyerId === who.id
    : who.role === "seller" && parsed.data.product.sellerParticipantId === who.id;
  return allowed ? { body: parsed.data } : { denied: errorResponse(403, "forbidden", "product is visible only to its buyer and selling owner") };
}

export function productsRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.get("/:productId/capture", async (c) => {
    const access = await productForParticipant(c);
    if ("denied" in access) return access.denied;
    const media = c.req.query("media") ?? "photo";
    if (media !== "photo" && media !== "video") return errorResponse(400, "invalid-query", "media must be photo or video");
    const ref = media === "video" ? access.body.product.videoCaptureRef : access.body.product.photoCaptureRef;
    const key = ref ? captureObjectKey(ref) : null;
    if (!key) return errorResponse(404, "not-found", "product has no capture");
    const object = await c.env.ARCHIVE_BUCKET.get(key);
    if (!object) return errorResponse(404, "not-found", "unknown capture");
    return new Response(object.body, {
      headers: {
        "content-type": object.httpMetadata?.contentType ?? "application/octet-stream",
        "cache-control": "private, no-store",
      },
    });
  });
  app.get("/:productId", async (c) => {
    const access = await productForParticipant(c);
    if ("denied" in access) return access.denied;
    if (c.req.header("upgrade")?.toLowerCase() === "websocket") return forwardTo(c, productStub(c), "/");
    return c.json(access.body);
  });
  app.all("/:productId", (c) => forwardTo(c, productStub(c), "/"));
  app.all("/:productId/*", (c) => forwardTo(c, productStub(c), scopeRest(c, 2)));
  return app;
}

async function minimizedParticipantResponse(c: Context<{ Bindings: Env }>, response: Response): Promise<Response> {
  if (!response.ok) return response;
  const parsed = ParticipantSelfResponseSchema.safeParse(await response.json());
  if (!parsed.success) return errorResponse(502, "bad-participant-response", "participant read returned an invalid self-profile");
  return c.json(parsed.data);
}

/** /participants/:participantId — self-only minimized participant registry reads. */
export function participantsRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.route("/:participantId/internal-runner-applications", participantInternalRunnerApplicationRoutes());
  app.post("/:participantId/consumer-policy-acceptance", async (c) => {
    const participantId = decodeURIComponent(c.req.param("participantId") ?? "");
    const who = c.get("participant");
    if (who.source === "unauthenticated" || who.source === "anonymous") {
      return errorResponse(401, "unauthorized", "a participant session is required");
    }
    if (who.id !== participantId) return errorResponse(403, "forbidden", "participants may accept policy only for themselves");
    const parsed = ConsumerPolicyAcceptanceRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-request", "consumer policy acceptance failed schema validation");
    if (parsed.data.policyVersion !== CONSUMER_POLICY_VERSION) {
      return errorResponse(409, "consumer-policy-version-required", "review and accept the current consumer and refund policy");
    }
    const registry = coreRegistry(c.env);
    const acceptance = await registry.acceptConsumerPolicy(participantId, parsed.data.policyVersion);
    if (!acceptance) return errorResponse(404, "not-found", "participant is unknown");
    const durable = await registry.participant(participantId);
    if (!durable) return errorResponse(404, "not-found", "participant is unknown");
    return c.json({ acceptance, participant: ParticipantSelfSchema.parse(durable) });
  });
  app.get("/:participantId", async (c) => {
    const participantId = decodeURIComponent(c.req.param("participantId") ?? "");
    const who = c.get("participant");
    if (who.source === "unauthenticated" || who.source === "anonymous") {
      return errorResponse(401, "unauthorized", "a participant identity is required to read a self-profile");
    }
    if (who.id !== participantId) {
      return errorResponse(403, "forbidden", "participants may read only their own durable profile");
    }
    const durable = await coreRegistry(c.env).participant(participantId);
    if (durable) return c.json({ participant: ParticipantSelfSchema.parse(durable) });
    const target = `http://do/participant/${encodeURIComponent(participantId)}`;
    const stub = c.env.PARTICIPANT_DO.get(c.env.PARTICIPANT_DO.idFromName(participantObjectName(participantId)));
    const response = await stub.fetch(new Request(target, { headers: correlationHeaders(c) }));
    if (response.status !== 404) return minimizedParticipantResponse(c, response);
    const legacy = c.env.PARTICIPANT_DO.get(c.env.PARTICIPANT_DO.idFromName(LEGACY_REGISTRY_NAME));
    return minimizedParticipantResponse(c, await legacy.fetch(new Request(target, { headers: correlationHeaders(c) })));
  });
  return app;
}

export function cartsRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.all("/:cartId", (c) => forwardTo(c, cartStub(c), "/"));
  app.all("/:cartId/*", (c) => forwardTo(c, cartStub(c), scopeRest(c, 2)));
  return app;
}

export function runsRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.get("/:runId/auction", async (c) => {
    const who = c.get("participant");
    if (who.role !== "buyer" && who.role !== "runner") return errorResponse(403, "forbidden", "Trip Auctions are limited to buyers and Runners");
    const denied = await requireTransactionRole(c, who.role);
    if (denied) return denied;
    if (who.role === "buyer") {
      const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), who);
      if ("denied" in access) return access.denied;
    }
    return forwardTo(c, runStub(c), "/auction");
  });
  const offerAuction = async (c: EdgeContext): Promise<Response> => {
    const denied = await requireTransactionRole(c, "runner");
    if (denied) return denied;
    const run = await liveRun(c);
    if (run instanceof Response) return run;
    const ineligible = await requireRunnerEligibility(c, run.market);
    if (ineligible) return ineligible;
    const parsed = AuctionOfferInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-body", "auction offer failed validation", { issues: parsed.error.issues });
    const runnerId = c.get("participant").id;
    if (parsed.data.runnerId !== undefined && parsed.data.runnerId !== runnerId) {
      return errorResponse(403, "forbidden", "a Runner may offer only for themselves");
    }
    return runStub(c).fetch(internalPost("/auction/offer", {
      offerId: parsed.data.offerId,
      runnerId,
      deliveryPriceKobo: parsed.data.deliveryPriceKobo,
    }, correlationHeaders(c, resolvedHeaders(c))));
  };
  app.post("/:runId/auction/offer", offerAuction);
  app.post("/:runId/auction/offers", offerAuction);
  app.post("/:runId/auction/select", async (c) => {
    const denied = await requireTransactionRole(c, "buyer");
    if (denied) return denied;
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), c.get("participant"));
    if ("denied" in access) return access.denied;
    const parsed = AuctionSelectionInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-body", "auction selection failed validation", { issues: parsed.error.issues });
    const buyerId = c.get("participant").id;
    if (parsed.data.buyerId !== undefined && parsed.data.buyerId !== buyerId) {
      return errorResponse(403, "forbidden", "only this Run's buyer may select an offer");
    }
    return runStub(c).fetch(internalPost("/auction/select", {
      offerId: parsed.data.offerId,
      buyerId,
      paymentRefs: parsed.data.paymentRefs,
    }, correlationHeaders(c, resolvedHeaders(c))));
  });
  app.post("/:runId/muster/accept", async (c) => {
    const denied = await requireTransactionRole(c, "runner");
    if (denied) return denied;
    const run = await liveRun(c);
    if (run instanceof Response) return run;
    const ineligible = await requireRunnerEligibility(c, run.market);
    if (ineligible) return ineligible;
    const parsed = MusterAcceptInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-body", "Muster acceptance failed validation", { issues: parsed.error.issues });
    const runnerId = c.get("participant").id;
    if (parsed.data.runnerId !== undefined && parsed.data.runnerId !== runnerId) {
      return errorResponse(403, "forbidden", "a Runner may accept only for themselves");
    }
    return runStub(c).fetch(internalPost("/muster/accept", { runnerId }, correlationHeaders(c, resolvedHeaders(c))));
  });
  app.get("/:runId/risks", async (c) => {
    const denied = await requireTransactionRole(c, "runner");
    if (denied) return denied;
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), c.get("participant"));
    if ("denied" in access) return access.denied;
    return forwardTo(c, runStub(c), "/risks");
  });
  app.get("/:runId/muster", (c) => musterParticipantRead(c, "/muster"));
  app.get("/:runId/muster/measurements", (c) => musterParticipantRead(c, "/muster/measurements"));

  app.all("/:runId/muster/receipt", participantRouteNotFound);
  app.all("/:runId/muster/receipt/challenge", participantRouteNotFound);
  app.all("/:runId/muster/collection", participantRouteNotFound);
  app.all("/:runId/muster/collection/challenge", participantRouteNotFound);
  app.all("/:runId/muster/measurements", participantRouteNotFound);
  app.all("/:runId/telemetry", participantRouteNotFound);

  app.post("/:runId/claim", async (c) => {
    const denied = await requireTransactionRole(c, "runner");
    if (denied) return denied;
    const runId = decodeURIComponent(c.req.param("runId"));
    const runResponse = await runStub(c).fetch(new Request("http://do/", { headers: correlationHeaders(c) }));
    if (!runResponse.ok) return runResponse;
    const current = (await runResponse.json()) as { run?: { market?: string } };
    const market = current.run?.market;
    if (!market) return errorResponse(404, "not-found", "run is unknown or retired");
    if (!(await coreRegistry(c.env).isInternalRunner(market, c.get("participant").id))) {
      return errorResponse(403, "forbidden", "runner is not in this market's internal pool");
    }
    let raw: unknown = {};
    try { raw = await c.req.json(); } catch { return errorResponse(400, "invalid-body", "request body is not valid JSON"); }
    const parsed = z.object({ location: LocationFixSchema.optional() }).safeParse(raw);
    if (!parsed.success) return errorResponse(400, "invalid-body", "claim requires a valid GPS fix", { issues: parsed.error.issues });
    if (c.get("participant").source === "session") {
      const configResponse = await c.env.MARKET_DO.get(c.env.MARKET_DO.idFromName(market)).fetch(new Request("http://do/config", { headers: correlationHeaders(c) }));
      const config = MarketConfigSchema.safeParse(await configResponse.json());
      if (!configResponse.ok || !config.success) return errorResponse(502, "market-config-unreadable", "market geofence config is unavailable");
      const checked = validateLocationWithinFence(parsed.data.location, config.data.geo, Date.now());
      if (!checked.ok) return refusal(checked.code, checked.message);
    }
    return runStub(c).fetch(internalPost("/claim", { participantId: c.get("participant").id, ...parsed.data }, correlationHeaders(c, resolvedHeaders(c))));
  });

  app.get("/:runId/delivery-code", async (c) => {
    const who = c.get("participant");
    if (who.role !== "buyer") return errorResponse(403, "forbidden", "only the buyer may read the delivery code");
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), who);
    if ("denied" in access) return access.denied;
    return runStub(c).fetch(new Request("http://do/delivery-code", { headers: correlationHeaders(c) }));
  });
  app.post("/:runId/delivery-code/rotate", async (c) => {
    const who = c.get("participant");
    if (who.role !== "buyer") return errorResponse(403, "forbidden", "only the buyer may rotate the delivery code");
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), who);
    if ("denied" in access) return access.denied;
    return runStub(c).fetch(internalPost("/delivery-code/rotate", {}, correlationHeaders(c, resolvedHeaders(c))));
  });
  app.get("/:runId/handoffs/:handoffId/challenge", async (c) => {
    const who = c.get("participant");
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), who);
    if ("denied" in access) return access.denied;
    const handoffId = decodeURIComponent(c.req.param("handoffId"));
    const handoff = access.run.handoffs.find((candidate) => candidate.id === handoffId && candidate.type === "pickup");
    if (!handoff || who.role !== "seller") return errorResponse(403, "forbidden", "only the pickup seller may read this QR challenge");
    const stop = handoff.storeId !== undefined
      ? access.run.stops.find((candidate) => candidate.storeId === handoff.storeId)
      : access.run.stops.find((candidate) => candidate.exchangePoint === handoff.exchangePoint && candidate.sellerName === handoff.counterparty);
    if (stop?.sellerParticipantId !== who.id) {
      return errorResponse(403, "forbidden", "only the seller who owns this pickup stop may read its QR challenge");
    }
    const target = new URL("http://do/handoff/challenge");
    target.searchParams.set("handoffId", handoffId);
    return runStub(c).fetch(new Request(target, { headers: correlationHeaders(c) }));
  });
  app.post("/:runId/handoffs", async (c) => {
    const denied = await requireRunnerForSession(c);
    if (denied) return denied;
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), c.get("participant"));
    if ("denied" in access) return access.denied;
    return forwardValidated(c, "/handoff/initiate", InitiateHandoffRequestSchema);
  });
  app.post("/:runId/handoffs/:handoffId/confirm", async (c) => {
    const who = c.get("participant");
    if (who.role !== "buyer" && who.role !== "runner") return errorResponse(403, "forbidden", "only the runner or receiving buyer may confirm");
    if (who.source === "session" || who.source === "unauthenticated") {
      const denied = await requireTransactionRole(c, who.role);
      if (denied) return denied;
    }
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), who);
    if ("denied" in access) return access.denied;
    const body = {
      handoffId: decodeURIComponent(c.req.param("handoffId")),
      confirmedBy: who.role === "buyer" ? who.id : access.run.receiver?.kind === "designated" ? "receiver" : who.id,
    };
    const check = HandoffRefRequestSchema.safeParse(body);
    if (!check.success) return errorResponse(400, "invalid-body", "bad handoff confirmation", { issues: check.error.issues });
    return runStub(c).fetch(internalPost("/handoff/confirm", check.data, correlationHeaders(c, resolvedHeaders(c))));
  });
  app.post("/:runId/handoffs/:handoffId/photo", async (c) => {
    const denied = await requireRunnerForSession(c);
    if (denied) return denied;
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), c.get("participant"));
    if ("denied" in access) return access.denied;
    return forwardPhoto(c, decodeURIComponent(c.req.param("handoffId")));
  });
  app.post("/:runId/delivery/final", async (c) => {
    const denied = await requireRunnerForSession(c);
    if (denied) return denied;
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), c.get("participant"));
    if ("denied" in access) return access.denied;
    return runStub(c).fetch(internalPost("/delivery/final", {}, correlationHeaders(c, resolvedHeaders(c))));
  });
  app.post("/:runId/dispute", async (c) => {
    const who = c.get("participant");
    if (who.source === "unauthenticated") return errorResponse(401, "unauthorized", "a Bearer session is required");
    if (who.source === "session") {
      if (who.role !== "buyer" && who.role !== "seller" && who.role !== "runner") return errorResponse(403, "forbidden", "invalid participant role");
      const denied = await requireTransactionRole(c, who.role);
      if (denied) return denied;
    }
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), who);
    if ("denied" in access) return access.denied;
    let raw: unknown;
    try { raw = await c.req.json(); } catch { return errorResponse(400, "invalid-body", "request body is not valid JSON"); }
    const parsed = DisputeRunRequestSchema.safeParse(raw);
    if (!parsed.success) return errorResponse(400, "invalid-body", "request body failed schema validation", { issues: parsed.error.issues });
    const body = who.source === "header" || who.source === "session" ? { ...parsed.data, raisedByParticipantId: who.id } : parsed.data;
    return runStub(c).fetch(internalPost("/dispute", body, correlationHeaders(c, resolvedHeaders(c))));
  });

  /**
   * The RunDO's /ops subtree (the ops-console run detail with its merged
   * dispute evidence, and ops settle) is console-internal: the console
   * reaches it on the stub directly, guarded by requireOps at /ops/api. The
   * wildcard below would forward these paths to ANY caller unguarded, and
   * ADR-0019 is unconditional — participants never enumerate dispute
   * evidence refs — so the subtree is refused here in every posture.
   */
  app.all("/:runId/ops", (c) => errorResponse(404, "not-found", `no route: ${c.req.method} ${new URL(c.req.url).pathname}`));
  app.all("/:runId/ops/*", (c) => errorResponse(404, "not-found", `no route: ${c.req.method} ${new URL(c.req.url).pathname}`));

  app.get("/:runId", async (c) => {
    const who = c.get("participant");
    if (who.role === "runner") {
      const denied = await requireTransactionRole(c, "runner");
      if (denied) return denied;
      const run = await liveRun(c);
      if (run instanceof Response) return run;
      if (run.runnerId === who.id) {
        if (c.req.header("upgrade")?.toLowerCase() === "websocket") return forwardTo(c, runStub(c), "/");
        return c.json({ run });
      }
      const ineligible = await runnerMayReadUnassignedRun(c.env, run, who);
      if (ineligible) return ineligible;
      return c.json({ run: preAssignmentRunProjection(run) });
    }
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), who);
    if ("denied" in access) return access.denied;
    return forwardTo(c, runStub(c), "/");
  });
  app.all("/:runId", async (c) => {
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), c.get("participant"));
    if ("denied" in access) return access.denied;
    return forwardTo(c, runStub(c), "/");
  });
  app.all("/:runId/*", async (c) => {
    const access = await runForParticipant(c.env, decodeURIComponent(c.req.param("runId")), c.get("participant"));
    if ("denied" in access) return access.denied;
    return forwardTo(c, runStub(c), scopeRest(c, 2));
  });

  return app;
}

function resolvedHeaders(c: Context<{ Bindings: Env }>): Record<string, string> {
  const who = c.get("participant");
  return {
    "x-resolved-participant-id": who.id,
    "x-resolved-participant-role": who.role,
    "x-resolved-participant-source": who.source,
  };
}

async function requireRunnerForSession(c: Context<{ Bindings: Env }>): Promise<Response | null> {
  const source = c.get("participant").source;
  return source === "session" || source === "unauthenticated" ? requireTransactionRole(c, "runner") : null;
}

/** Validate an internal body in the worker, then forward to the DO route. */
async function forwardValidated<S extends z.ZodTypeAny>(
  c: Context<{ Bindings: Env }>,
  path: string,
  schema: S,
): Promise<Response> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return errorResponse(400, "invalid-body", "request body is not valid JSON");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return errorResponse(400, "invalid-body", "request body failed schema validation", { issues: parsed.error.issues });
  }
  return runStub(c).fetch(internalPost(path, parsed.data, correlationHeaders(c, resolvedHeaders(c))));
}

/**
 * handoff.photo-captured is part of the client command union, so the body is
 * validated against ClientCommandSchema; the runId comes from the route
 * (the command itself has no runId — proto gap).
 */
async function forwardPhoto(
  c: Context<{ Bindings: Env }>,
  handoffId: string,
): Promise<Response> {
  const parsed = await parseClientCommand(c.req.raw);
  if (!parsed.ok) return parsed.response;
  const command = expectCommand(parsed, "handoff.photo-captured");
  if (command instanceof Response) return command;
  if (command.handoffId !== handoffId) {
    return errorResponse(400, "invalid-body", `photo addresses handoff ${command.handoffId}, not ${handoffId}`);
  }
  return runStub(c).fetch(internalPost("/handoff/photo", command, correlationHeaders(c, resolvedHeaders(c))));
}
