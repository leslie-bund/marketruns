import { Hono } from "hono";
import type { Context } from "hono";
import {
  CONSUMER_POLICY_VERSION,
  ConsumerPolicyAcceptanceRequestSchema,
  ParticipantSelfResponseSchema,
  ParticipantSelfSchema,
  ProductOfferedSchema,
  type ProductOffered,
} from "@market-runs/proto";
import type { Env } from "../../config/env.js";
import { errorResponse } from "../../do/runtime/index.js";
import { LEGACY_REGISTRY_NAME, participantObjectName } from "../../do/participant-do.js";
import { forwardTo } from "./markets.js";
import { correlationHeaders } from "../middleware/request-id.js";
import { coreRegistry } from "../../registry/index.js";
import { captureObjectKey } from "../../media.js";
import { participantInternalRunnerApplicationRoutes } from "./command.js";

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

type ProductAccess = { body: ProductOffered } | { denied: Response };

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
