import { ParticipantHistorySchema, RunSchema, type Run } from "@market-runs/proto";
import type { Env } from "../config/env.js";
import { errorResponse } from "../do/runtime/index.js";
import { internalPost } from "../do/transport.js";
import { gigRunnerRecipient } from "../do/run/payments.js";
import { coreRegistry } from "../registry/index.js";
import type { Participant } from "./middleware/participant.js";

export type RunAccess = { run: Run } | { denied: Response };

export function preAssignmentRunProjection(run: Run) {
  const stops = run.stops.map((stop) => ({
    ...(stop.storeId ? { storeId: stop.storeId } : {}),
    sellerName: stop.sellerName,
    exchangePoint: stop.exchangePoint,
    shopItems: stop.shopItems,
    status: stop.status,
    ...(stop.legDistanceMeters !== undefined ? { legDistanceMeters: stop.legDistanceMeters } : {}),
    ...(stop.legDurationSeconds !== undefined ? { legDurationSeconds: stop.legDurationSeconds } : {}),
    ...(stop.location ? { location: stop.location } : {}),
  }));
  const route = run.route ? {
    distanceMeters: run.route.distanceMeters,
    durationSeconds: run.route.durationSeconds,
  } : undefined;
  return {
    id: run.id,
    market: run.market,
    status: run.status,
    ...(run.kind ? { kind: run.kind } : {}),
    floorRateKobo: run.floorRateKobo,
    ...(run.auctionExpiresAt !== undefined ? { auctionExpiresAt: run.auctionExpiresAt } : {}),
    cart: {
      items: stops.map((stop) => ({
        ...(stop.storeId ? { storeId: stop.storeId } : {}),
        shopItems: stop.shopItems,
      })),
    },
    stops,
    ...(route ? { route, distanceMeters: route.distanceMeters, durationSeconds: route.durationSeconds } : {}),
    approximateArea: run.market,
  };
}

export async function runnerMayReadUnassignedRun(env: Env, run: Run, who: Participant): Promise<Response | null> {
  if (who.role !== "runner" || who.source === "anonymous" || who.source === "unauthenticated" || run.runnerId || run.status !== "unassigned") {
    return errorResponse(403, "forbidden", "Runner is not eligible to read this unassigned Run");
  }
  const destination = run.kind === "muster-point" ? "muster-point" : "buyer-location";
  const eligible = await env.MARKET_DO.get(env.MARKET_DO.idFromName(run.market)).fetch(internalPost("/runner/eligibility", {
    runnerId: who.id,
    runId: run.id,
    destination,
  })).catch(() => null);
  if (!eligible) return errorResponse(503, "runner-eligibility-unavailable", "Runner eligibility could not be resolved");
  if (!eligible.ok) return eligible;
  if (destination === "buyer-location" && (run.auctionExpiresAt === undefined || run.auctionExpiresAt <= Date.now())) {
    return errorResponse(409, "auction-expired", "the Trip Auction is no longer open");
  }
  const capability = (await coreRegistry(env).participantCapabilities(who.id)).find((entry) => entry.capability === "runner");
  if (capability?.runnerKind === "gig") {
    const recipient = await gigRunnerRecipient(env, who.id);
    if (recipient instanceof Response) return recipient;
  }
  return null;
}

/** Central participant-membership check for run reads, disputes, evidence, and scoped secrets. */
export async function runForParticipant(env: Env, runId: string, who: Participant): Promise<RunAccess> {
  if (who.source === "unauthenticated") return { denied: errorResponse(401, "unauthorized", "a Bearer session is required") };
  const response = await env.RUN_DO.get(env.RUN_DO.idFromName(runId)).fetch(new Request("http://do/"));
  if (!response.ok) return { denied: response };
  const parsed = RunSchema.safeParse(await response.clone().json().then((body) => (body as { run?: unknown }).run));
  if (!parsed.success) return { denied: errorResponse(502, "bad-run-response", "run read returned an invalid projection") };
  const run = parsed.data;
  if (who.source === "anonymous") {
    return run.buyerId === "buyer:anonymous" ? { run } : { denied: errorResponse(401, "unauthorized", "a participant identity is required") };
  }

  let member = false;
  if (who.role === "buyer") member = run.buyerId === who.id;
  else if (who.role === "runner") {
    member = run.runnerId === who.id;
  } else if (who.role === "seller") {
    member = run.sellerParticipantIds?.includes(who.id) === true || run.stops.some((stop) => stop.sellerParticipantId === who.id);
  }
  return member ? { run } : { denied: errorResponse(403, "forbidden", "participant is not a member of this run") };
}

export async function retiredRunIncludesParticipant(
  env: Env,
  runId: string,
  who: Participant,
  headers = new Headers(),
): Promise<boolean> {
  if (!env.OPS_ARCHIVE_URL || (who.source !== "session" && who.source !== "header") ||
      (who.role !== "buyer" && who.role !== "seller" && who.role !== "runner")) return false;
  const target = new URL("/participant/history", env.OPS_ARCHIVE_URL);
  target.search = new URLSearchParams({ participantId: who.id, role: who.role }).toString();
  const requestHeaders = new Headers(headers);
  if (env.ARCHIVE_INTERNAL_TOKEN) requestHeaders.set("x-archive-internal", env.ARCHIVE_INTERNAL_TOKEN);
  try {
    const response = await (env.ARCHIVE_SERVICE ?? { fetch }).fetch(target, { headers: requestHeaders });
    if (!response.ok) return false;
    const history = ParticipantHistorySchema.safeParse(await response.json());
    return history.success && history.data.runs.some((run) => run.runId === runId);
  } catch {
    return false;
  }
}
