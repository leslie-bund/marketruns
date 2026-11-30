import { Hono } from "hono";
import type { Context } from "hono";
import {
  OpsRunDetailSchema,
  ParticipantHistorySchema,
  type TripAuctionOffer,
} from "@market-runs/proto";
import type { Env } from "../config/env.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { coreRegistry } from "../registry/index.js";
import { correlationHeaders } from "../app/middleware/request-id.js";

type EdgeContext = Context<{ Bindings: Env }>;

function offerView(offer: TripAuctionOffer): TripAuctionOffer {
  return offer.status === "open" && Date.now() >= offer.expiresAt ? { ...offer, status: "expired" } : offer;
}

async function auctionView(c: EdgeContext): Promise<Response> {
  const runId = decodeURIComponent(c.req.param("runId") ?? "");
  const response = await c.env.RUN_DO.get(c.env.RUN_DO.idFromName(runId)).fetch(new Request("http://do/ops", {
    headers: correlationHeaders(c),
  }));
  if (response.status !== 404 && !response.ok) return errorResponse(502, "run-read-failed", "the Run auction read failed");
  const detail = response.ok ? OpsRunDetailSchema.safeParse(await response.json().catch(() => null)) : null;
  if (response.ok && !detail?.success) return errorResponse(502, "bad-run-response", "the Run auction projection failed validation");
  const run = detail?.success ? detail.data.run : null;
  if (run?.kind === "muster-point") return errorResponse(409, "not-a-trip-auction", "Muster Point Runs do not have Runner offers");
  const registry = coreRegistry(c.env);
  const [offers, selection] = await Promise.all([
    registry.listTripAuctionOffers(runId), registry.tripAuctionSelection(runId),
  ]);
  if (!run && offers.length === 0) return errorResponse(404, "not-found", "Trip Auction is unknown");
  return jsonResponse({
    runId,
    auctionExpiresAt: run?.auctionExpiresAt ?? null,
    offers: offers.map(offerView),
    ...(selection ? {
      selection: {
        runId: selection.runId,
        offerId: selection.offerId,
        buyerId: selection.buyerId,
        runnerId: selection.runnerId,
        runnerKind: selection.runnerKind,
        deliveryPriceKobo: selection.deliveryPriceKobo,
        funding: selection.funding,
        selectedAt: selection.selectedAt,
      },
    } : {}),
  });
}

async function runnerContributions(c: EdgeContext): Promise<Response> {
  const runnerId = c.req.query("runnerId");
  if (!runnerId) return errorResponse(400, "invalid-query", "runnerId is required");
  if (!c.env.OPS_ARCHIVE_URL) return errorResponse(503, "archive-unavailable", "OPS_ARCHIVE_URL is not configured on the edge worker");
  const target = new URL("/participant/history", c.env.OPS_ARCHIVE_URL);
  target.search = new URLSearchParams({ participantId: runnerId, role: "runner" }).toString();
  const response = await (c.env.ARCHIVE_SERVICE ?? { fetch }).fetch(target, {
    headers: correlationHeaders(c, {
      ...(c.env.ARCHIVE_INTERNAL_TOKEN ? { "x-archive-internal": c.env.ARCHIVE_INTERNAL_TOKEN } : {}),
    }),
  }).catch(() => null);
  if (!response) return errorResponse(503, "archive-unavailable", "archive service did not respond");
  if (!response.ok) return new Response(response.body, {
    status: response.status,
    headers: { "content-type": "application/json", "x-request-id": response.headers.get("x-request-id") ?? c.get("requestId") },
  });
  const history = ParticipantHistorySchema.safeParse(await response.json().catch(() => null));
  if (!history.success) return errorResponse(502, "bad-archive-response", "Runner Contribution history failed validation");
  const poolId = c.req.query("poolId");
  const items = (history.data.runnerContributions ?? []).filter((entry) => !poolId || entry.poolId === poolId);
  return jsonResponse({ items, total: items.length });
}

export function runnerOversightRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.get("/runs/:runId/auction", auctionView);
  app.get("/runs/:runId/offers", auctionView);
  app.get("/runs/:runId/offers/:offerId", async (c) => {
    const offer = await coreRegistry(c.env).tripAuctionOffer(decodeURIComponent(c.req.param("offerId")));
    if (!offer || offer.runId !== decodeURIComponent(c.req.param("runId"))) return errorResponse(404, "not-found", "Trip Auction offer is unknown");
    return jsonResponse({ offer: offerView(offer), operationalStatus: offer.operationalStatus });
  });
  app.get("/runs/:runId/runners/:runnerId/operational-status", async (c) => {
    const runId = decodeURIComponent(c.req.param("runId"));
    const runnerId = decodeURIComponent(c.req.param("runnerId"));
    const offer = (await coreRegistry(c.env).listTripAuctionOffers(runId))
      .filter((entry) => entry.runnerId === runnerId)
      .sort((left, right) => right.createdAt - left.createdAt)[0];
    if (!offer) return errorResponse(404, "not-found", "Runner Operational Status is unavailable for this Run");
    return jsonResponse({ runId, offerId: offer.id, observedAt: offer.createdAt, operationalStatus: offer.operationalStatus });
  });
  app.get("/runner-contributions", runnerContributions);
  return app;
}
