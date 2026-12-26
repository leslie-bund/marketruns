import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { BagCategorySchema } from "@market-runs/proto";
import type { SlidingWindowLimiter, SlidingWindowResult } from "@market-runs/redis";
import type { Env } from "../config/env.js";
import { edgeRedis } from "../config/redis.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { participant, requireTransactionRole, requireVerifiedParticipant } from "../app/middleware/participant.js";
import { requireOpsFinance, requireOpsRole } from "../ops-console/auth.js";
import { createCachedLogisticsDatabase, createLogisticsDatabase, logisticsDatabaseConfigured } from "./db.js";
import { PostgresLogisticsRepository, LogisticsError } from "./repository.js";
import { PostgresLogisticsRouteCache } from "./postgres-route-cache.js";
import { planProposedRunnerRoute, ProposedRouteUnavailableError, type LogisticsRouteCache } from "./route-planner.js";
import {
  operatorOrganizationIdentity,
  operatorOrganizationProxyAuth,
  operatorProxyAuth,
  operatorProxyIdentity,
} from "./operator-auth.js";
import { opsGovernanceRoutes, type GovernanceStore } from "./governance.js";
import {
  CustodyChallengeMutationSchema,
  CustodyConfirmMutationSchema,
  CustodyVerifyMutationSchema,
  DispatchOfferMutationSchema,
  DispatchPolicyMutationSchema,
  InventoryMovementMutationSchema,
  LogisticsPointCommandSchema,
  LogisticsPointPatchSchema,
  LogisticsPointWriteSchema,
  LogisticsRouteWriteSchema,
  LogisticsService,
  ManualWorksheetSubmissionSchema,
  OfferDeclineSchema,
  PackagingDiscrepancyMutationSchema,
  PackagingDiscrepancyReviewSchema,
  RunnerContractMutationSchema,
  RunnerPreferenceMutationSchema,
  type LogisticsDisplayRuntime,
  type LogisticsParticipant,
} from "./service.js";

export interface LogisticsEnvironment extends Env {
  LOGISTICS_CUSTODY_SECRET?: string;
  MUSTER_INTERNAL_TOKEN?: string;
  RATE_LIMIT_RUNNER_TRIPS_PARTICIPANT?: string;
  RATE_LIMIT_RUNNER_TRIPS_IP?: string;
}

export type LogisticsHonoEnvironment = { Bindings: LogisticsEnvironment };

export interface LogisticsRouteOptions {
  service?: LogisticsService;
  custodySecret?: string;
  musterInternalToken?: string;
  now?: () => number;
  governanceStore?: GovernanceStore;
  redis?: LogisticsDisplayRuntime | null;
  waitUntil?: (promise: Promise<unknown>) => void;
  routeCache?: LogisticsRouteCache;
  osrmBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface FulfillmentLogisticsRouteOptions extends LogisticsRouteOptions {
  rateLimiter?: Pick<SlidingWindowLimiter, "limit"> | null;
}

type LogisticsContext = Context<LogisticsHonoEnvironment>;
type ServiceHandler = (c: LogisticsContext, service: LogisticsService, resources?: ReturnType<typeof createLogisticsDatabase>) => Promise<Response>;

function failure(error: unknown): Response {
  if (error instanceof LogisticsError) return errorResponse(error.status, error.code, error.message);
  if (error instanceof ProposedRouteUnavailableError) return errorResponse(503, "route-unavailable", "No current OSRM road route is available; choose different Points or retry when routing is available");
  if (error instanceof z.ZodError) return errorResponse(400, "invalid-request", "Request failed validation", { issues: error.issues });
  return errorResponse(503, "logistics-unavailable", error instanceof Error ? error.message : String(error));
}

function handle(options: LogisticsRouteOptions, handler: ServiceHandler) {
  return async (c: LogisticsContext): Promise<Response> => {
    let resources: ReturnType<typeof createLogisticsDatabase> | undefined;
    try {
      let service = options.service;
      if (!service) {
        if (!logisticsDatabaseConfigured(c.env)) {
          return errorResponse(503, "logistics-database-unconfigured", "Configure HYPERDRIVE or local DATABASE_URL for logistics");
        }
        resources = createLogisticsDatabase(c.env);
        const custodySecret = options.custodySecret ?? c.env.CUSTODY_CHALLENGE_SECRET ?? c.env.LOGISTICS_CUSTODY_SECRET;
        const redis = options.redis === undefined ? edgeRedis(c.env) : options.redis;
        const waitUntil = options.waitUntil ?? ((promise: Promise<unknown>) => c.executionCtx.waitUntil(promise));
        service = new LogisticsService({
          repository: new PostgresLogisticsRepository(resources.db, redis),
          ...(custodySecret !== undefined ? { custodySecret } : {}),
          ...(options.now !== undefined ? { now: options.now } : {}),
          redis,
          waitUntil,
        });
      }
      return await handler(c, service, resources);
    } catch (error) {
      return failure(error);
    } finally {
      if (resources) await resources.client.end().catch(() => undefined);
    }
  };
}

function handleCached(options: LogisticsRouteOptions, handler: ServiceHandler) {
  const fallback = handle(options, handler);
  return async (c: LogisticsContext): Promise<Response> => {
    if (options.service || !c.env.HYPERDRIVE_CACHED) return fallback(c);
    let resources: ReturnType<typeof createCachedLogisticsDatabase> | undefined;
    try {
      resources = createCachedLogisticsDatabase(c.env);
      const service = new LogisticsService({
        repository: new PostgresLogisticsRepository(resources.db),
        ...(options.now !== undefined ? { now: options.now } : {}),
      });
      return await handler(c, service);
    } catch (error) {
      return failure(error);
    } finally {
      if (resources) await resources.client.end().catch(() => undefined);
    }
  };
}

async function jsonBody<T>(c: LogisticsContext, schema: z.ZodType<T>): Promise<T> {
  const raw = await c.req.json().catch(() => null);
  return schema.parse(raw);
}

async function optionalJsonBody<T>(c: LogisticsContext, schema: z.ZodType<T>): Promise<T> {
  const raw = await c.req.json().catch(() => ({}));
  return schema.parse(raw ?? {});
}

const opsAuthenticated: MiddlewareHandler<LogisticsHonoEnvironment> = async (c, next) => {
  const identity = c.get("opsIdentity");
  if (!identity) return errorResponse(401, "unauthenticated", "Existing Ops authentication is required");
  if (identity.mustChangePassword) return errorResponse(403, "password-change-required", "Change the bootstrap password before using logistics");
  await next();
};

const participantAuthenticated: MiddlewareHandler<LogisticsHonoEnvironment> = async (c, next) => {
  const who = c.get("participant");
  if (!who || who.source === "anonymous" || who.source === "unauthenticated") {
    return errorResponse(401, "unauthorized", "An authenticated Participant is required");
  }
  await next();
};

const buyerOnly: MiddlewareHandler<LogisticsHonoEnvironment> = async (c, next) => {
  const denied = await requireTransactionRole(c as Context<{ Bindings: Env }>, "buyer");
  if (denied) return denied;
  await next();
};

const runnerOnly: MiddlewareHandler<LogisticsHonoEnvironment> = async (c, next) => {
  const denied = await requireTransactionRole(c as Context<{ Bindings: Env }>, "runner");
  if (denied) return denied;
  await next();
};

const verifiedParticipant: MiddlewareHandler<LogisticsHonoEnvironment> = async (c, next) => {
  const denied = await requireVerifiedParticipant(c as Context<{ Bindings: Env }>);
  if (denied) return denied;
  await next();
};

function pathParam(c: LogisticsContext, name: string): string {
  return z.string().min(1).max(200).parse(c.req.param(name));
}

function participantIdentity(c: LogisticsContext): LogisticsParticipant {
  return c.get("participant");
}

function opsIdentity(c: LogisticsContext): string {
  const identity = c.get("opsIdentity");
  if (!identity) throw new LogisticsError(401, "unauthenticated", "Existing Ops authentication is required");
  return identity.id;
}

const RoutePreviewInputSchema = z.object({
  originPointId: z.string().trim().min(1).max(200),
  destinationPointId: z.string().trim().min(1).max(200),
}).strict().refine((input) => input.originPointId !== input.destinationPointId, {
  message: "Choose distinct origin and destination Points",
});
const RoutePreviewPointSchema = z.object({
  id: z.string().min(1),
  candidateForNewRoutes: z.boolean(),
  location: z.object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
  }).strict(),
  marketIds: z.array(z.string().min(1)),
});

export function opsLogisticsRoutes(options: LogisticsRouteOptions = {}): Hono<LogisticsHonoEnvironment> {
  const app = new Hono<LogisticsHonoEnvironment>();
  app.use("*", opsAuthenticated);

  app.get("/network", handle(options, async (_c, service) => jsonResponse(await service.network())));
  app.get("/points", handle(options, async (_c, service) => jsonResponse({ items: await service.points() })));
  app.get("/routes", handle(options, async (_c, service) => jsonResponse({ routes: await service.routes() })));
  app.get("/bag-categories", handleCached(options, async (_c, service) => jsonResponse({ items: await service.bagCategories() })));
  app.get("/runner-contracts", handle(options, async (_c, service) => jsonResponse({ items: await service.runnerContracts() })));
  app.get("/dispatch-policies", handle(options, async (_c, service) => jsonResponse({ items: await service.dispatchPolicies() })));
  app.get("/discrepancies", handle(options, async (_c, service) => jsonResponse({ discrepancies: await service.discrepancies() })));
  app.get("/payout-worksheets", handle(options, async (_c, service) => jsonResponse({ worksheets: await service.manualWorksheets() })));

  app.post("/points", requireOpsRole("admin"), handle(options, async (c, service) =>
    jsonResponse(await service.savePoint(opsIdentity(c), await jsonBody(c, LogisticsPointWriteSchema)), 201)));
  app.put("/points/:pointId", requireOpsRole("admin"), handle(options, async (c, service) =>
    jsonResponse(await service.patchPoint(opsIdentity(c), pathParam(c, "pointId"), await jsonBody(c, LogisticsPointPatchSchema)))));
  app.post("/points/:pointId/state", requireOpsRole("admin"), handle(options, async (c, service) =>
    jsonResponse(await service.commandPoint(opsIdentity(c), pathParam(c, "pointId"), await jsonBody(c, LogisticsPointCommandSchema)))));
  app.delete("/points/:pointId", requireOpsRole("admin"), handle(options, async (c, service) => {
    await service.closePoint(opsIdentity(c), pathParam(c, "pointId"));
    return jsonResponse({ pointId: pathParam(c, "pointId"), operationalState: "closed" });
  }));

  app.post("/routes/preview", requireOpsRole("admin"), handle(options, async (c, service, resources) => {
    const input = await jsonBody(c, RoutePreviewInputSchema);
    const points = z.array(RoutePreviewPointSchema).parse(await service.points());
    const origin = points.find((point) => point.id === input.originPointId);
    const destination = points.find((point) => point.id === input.destinationPointId);
    if (!origin || !destination) throw new LogisticsError(404, "unknown-point", "Every Route endpoint must exist");
    if (!origin.candidateForNewRoutes || !destination.candidateForNewRoutes) {
      throw new LogisticsError(409, "point-not-operational", "Route previews require operational, verified Points");
    }
    const destinationMarkets = new Set(destination.marketIds);
    const marketIds = origin.marketIds.filter((marketId) => destinationMarkets.has(marketId));
    if (marketIds.length === 0) throw new LogisticsError(409, "route-market-mismatch", "The endpoints need an explicitly shared Market mapping");
    const cache = options.routeCache ?? (resources ? new PostgresLogisticsRouteCache(resources.db) : undefined);
    if (!cache) throw new LogisticsError(503, "route-cache-unconfigured", "A Postgres logistics route cache is required");
    const now = options.now?.() ?? Date.now();
    const route = await planProposedRunnerRoute({
      baseUrl: options.osrmBaseUrl ?? c.env.OSRM_BASE_URL ?? "",
      origin: { id: origin.id, location: origin.location },
      stops: [{ id: destination.id, location: destination.location }],
      cache,
      now,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
    return jsonResponse({
      originPointId: origin.id,
      destinationPointId: destination.id,
      marketIds,
      geometry: { type: "LineString", coordinates: route.geometry.map((point) => [point.longitude, point.latitude]) },
      distanceMeters: route.distanceMeters,
      durationMs: route.durationMs,
      calculatedAt: route.calculatedAt,
      expiresAt: route.expiresAt,
    });
  }));
  app.post("/routes", requireOpsRole("admin"), handle(options, async (c, service) =>
    jsonResponse(await service.saveRoute(opsIdentity(c), await jsonBody(c, LogisticsRouteWriteSchema)), 201)));
  app.put("/routes/:routeId", requireOpsRole("admin"), handle(options, async (c, service) =>
    jsonResponse(await service.patchRoute(opsIdentity(c), pathParam(c, "routeId"), await c.req.json().catch(() => null)))));
  app.delete("/routes/:routeId", requireOpsRole("admin"), handle(options, async (c, service) => {
    await service.retireRoute(opsIdentity(c), pathParam(c, "routeId"));
    return jsonResponse({ routeId: pathParam(c, "routeId"), active: false });
  }));
  app.post("/routes/:routeId/legs/:legId/runner-preference", requireOpsRole("admin"), handle(options, async (c, service) => {
    const input = await jsonBody(c, RunnerPreferenceMutationSchema);
    await service.setRouteRunnerPreference(opsIdentity(c), pathParam(c, "routeId"), pathParam(c, "legId"), input.channel);
    return jsonResponse({ routeId: pathParam(c, "routeId"), legId: pathParam(c, "legId"), preferredChannel: input.channel });
  }));

  app.post("/bag-categories", requireOpsRole("admin"), handle(options, async (c, service) =>
    jsonResponse(await service.saveBagCategory(opsIdentity(c), await jsonBody(c, BagCategorySchema)), 201)));
  app.put("/bag-categories/:categoryId", requireOpsRole("admin"), handle(options, async (c, service) => {
    const raw = await c.req.json().catch(() => null) as Record<string, unknown>;
    return jsonResponse(await service.saveBagCategory(opsIdentity(c), BagCategorySchema.parse({ ...raw, id: pathParam(c, "categoryId") })));
  }));
  app.delete("/bag-categories/:categoryId", requireOpsRole("admin"), handle(options, async (c, service) => {
    await service.retireBagCategory(opsIdentity(c), pathParam(c, "categoryId"));
    return jsonResponse({ categoryId: pathParam(c, "categoryId"), active: false });
  }));

  app.post("/runner-contracts", requireOpsRole("admin"), handle(options, async (c, service) =>
    jsonResponse(await service.saveRunnerContract(opsIdentity(c), await jsonBody(c, RunnerContractMutationSchema)), 201)));
  app.put("/runner-contracts/:contractId", requireOpsRole("admin"), handle(options, async (c, service) => {
    const raw = await c.req.json().catch(() => null) as Record<string, unknown>;
    return jsonResponse(await service.saveRunnerContract(opsIdentity(c), RunnerContractMutationSchema.parse({ ...raw, id: pathParam(c, "contractId") })));
  }));
  app.delete("/runner-contracts/:contractId", requireOpsRole("admin"), handle(options, async (c, service) => {
    await service.retireRunnerContract(opsIdentity(c), pathParam(c, "contractId"));
    return jsonResponse({ contractId: pathParam(c, "contractId"), active: false });
  }));

  app.post("/dispatch-policies", requireOpsRole("admin"), handle(options, async (c, service) =>
    jsonResponse(await service.saveDispatchPolicy(opsIdentity(c), await jsonBody(c, DispatchPolicyMutationSchema)), 201)));
  app.put("/dispatch-policies/:policyId", requireOpsRole("admin"), handle(options, async (c, service) => {
    const raw = await c.req.json().catch(() => null) as Record<string, unknown>;
    return jsonResponse(await service.saveDispatchPolicy(opsIdentity(c), DispatchPolicyMutationSchema.parse({ ...raw, id: pathParam(c, "policyId") })));
  }));

  app.delete("/dispatch-policies/:policyId", requireOpsRole("admin"), handle(options, async (c, service) =>
    jsonResponse(await service.retireDispatchPolicy(opsIdentity(c), pathParam(c, "policyId")))));

  app.post("/discrepancies/:discrepancyId/review", requireOpsRole("admin"), handle(options, async (c, service) => {
    const input = await jsonBody(c, PackagingDiscrepancyReviewSchema);
    return jsonResponse(await service.reviewDiscrepancy(opsIdentity(c), pathParam(c, "discrepancyId"), input.status));
  }));
  app.post("/delivery-groups/:deliveryGroupId/lock", requireOpsRole("admin"), handle(options, async (c, service) =>
    jsonResponse(await service.lockDeliveryGroup(opsIdentity(c), pathParam(c, "deliveryGroupId")))));
  app.get("/rehearsal-provisioning", handle(options, async (c, service) => {
    const query = z.object({
      marketIds: z.string().min(1),
      sortationPointIds: z.string().min(1).optional(),
      sharedSortationPointId: z.string().min(1).optional(),
    }).strict().refine((value) => value.sortationPointIds !== undefined || value.sharedSortationPointId !== undefined, {
      message: "Supply ordered sortationPointIds or the backwards-compatible sharedSortationPointId",
    }).parse({
      marketIds: c.req.query("marketIds"),
      sortationPointIds: c.req.query("sortationPointIds"),
      sharedSortationPointId: c.req.query("sharedSortationPointId"),
    });
    const marketIds = z.tuple([z.string().min(1), z.string().min(1)]).parse(query.marketIds.split(",").map((id) => id.trim()).filter(Boolean));
    const sortationPointIds = query.sortationPointIds === undefined ? undefined : z.tuple([z.string().min(1), z.string().min(1)])
      .parse(query.sortationPointIds.split(",").map((id) => id.trim()).filter(Boolean));
    return jsonResponse(await service.checkRehearsalProvisioning({
      marketIds,
      ...(sortationPointIds ? { sortationPointIds } : {}),
      ...(query.sharedSortationPointId ? { expectedSharedSortationPointId: query.sharedSortationPointId } : {}),
    }));
  }));

  app.post("/payout-worksheets/:worksheetId/submission", requireOpsFinance(), handle(options, async (c, service) =>
    jsonResponse(await service.reviewManualWorksheet(opsIdentity(c), pathParam(c, "worksheetId"), await jsonBody(c, ManualWorksheetSubmissionSchema)))));

  app.route("/", opsGovernanceRoutes({ ...(options.governanceStore ? { store: options.governanceStore } : {}), ...(options.now !== undefined ? { now: options.now } : {}) }));
  return app;
}

function configuredLimit(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit <= 0) throw new Error(`${name} must be a positive integer`);
  return limit;
}

function retryAfterSeconds(results: SlidingWindowResult[]): number {
  const retryAfterMs = Math.max(...results.map((result) => result.retryAfterMs));
  return Math.max(1, Math.ceil(retryAfterMs / 1_000));
}

function runnerTripsRateLimit(options: FulfillmentLogisticsRouteOptions): MiddlewareHandler<LogisticsHonoEnvironment> {
  return async (c, next) => {
    let limiter: Pick<SlidingWindowLimiter, "limit"> | null | undefined;
    let participantLimit: number;
    let ipLimit: number;
    try {
      limiter = options.rateLimiter === undefined ? edgeRedis(c.env)?.limiter : options.rateLimiter;
      participantLimit = configuredLimit(c.env.RATE_LIMIT_RUNNER_TRIPS_PARTICIPANT, 30, "RATE_LIMIT_RUNNER_TRIPS_PARTICIPANT");
      ipLimit = configuredLimit(c.env.RATE_LIMIT_RUNNER_TRIPS_IP, 120, "RATE_LIMIT_RUNNER_TRIPS_IP");
    } catch (error) {
      return errorResponse(503, "rate-limit-unconfigured", error instanceof Error ? error.message : String(error));
    }
    if (!limiter) {
      await next();
      return;
    }
    const results = await Promise.all([
      limiter.limit(`participant:${participantIdentity(c).id}`, {
        policy: "fulfillment.runner-trips.participant",
        limit: participantLimit,
        window: "1 m",
        outage: "fail-open",
      }),
      limiter.limit(`ip:${c.req.header("cf-connecting-ip") ?? "unknown"}`, {
        policy: "fulfillment.runner-trips.ip",
        limit: ipLimit,
        window: "1 m",
        outage: "fail-open",
      }),
    ]);
    if (results.some((result) => result.status === "limited")) {
      const response = errorResponse(429, "rate-limited", "Too many Runner Trip requests; retry later");
      response.headers.set("retry-after", String(retryAfterSeconds(results)));
      return response;
    }
    await next();
  };
}

export function fulfillmentLogisticsRoutes(options: FulfillmentLogisticsRouteOptions = {}): Hono<LogisticsHonoEnvironment> {
  const app = new Hono<LogisticsHonoEnvironment>();
  app.use("*", participant());
  app.use("*", participantAuthenticated);

  app.get("/delivery-groups/:deliveryGroupId", buyerOnly, handle(options, async (c, service) =>
    jsonResponse(await service.buyerDeliveryGroup(participantIdentity(c), pathParam(c, "deliveryGroupId")))));

  app.get("/delivery-groups/:deliveryGroupId/buyer-status", buyerOnly, handle(options, async (c, service) =>
    jsonResponse(await service.buyerDeliveryGroupStatus(participantIdentity(c), pathParam(c, "deliveryGroupId")))));

  app.get("/runner/trips", runnerTripsRateLimit(options), runnerOnly, handle(options, async (c, service) => {
    const query = z.object({ leg: z.enum(["first-mile", "second-mile", "last-mile"]).optional() }).strict().parse({ leg: c.req.query("leg") });
    return jsonResponse({ trips: await service.runnerTripOffers(participantIdentity(c), query.leg) });
  }));
  app.get("/runner/trips/:tripId/seller-contacts", runnerOnly, handle(options, async (c, service) =>
    jsonResponse(await service.runnerTripSellerContacts(participantIdentity(c), pathParam(c, "tripId")))));
  app.post("/runner/trips/:tripId/accept", runnerOnly, handle(options, async (c, service) =>
    jsonResponse(await service.acceptRunnerTrip(participantIdentity(c), pathParam(c, "tripId")))));
  app.post("/runner/trips/:tripId/decline", runnerOnly, handle(options, async (c, service) =>
    jsonResponse(await service.declineRunnerTrip(participantIdentity(c), pathParam(c, "tripId")))));
  app.post("/runner/trips/:tripId/custody-captures", runnerOnly, verifiedParticipant, handle(options, async (c, service) => {
    const contentType = (c.req.header("content-type") ?? "").split(";")[0]!.toLowerCase();
    const extensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
    const extension = extensions[contentType];
    if (!extension) throw new LogisticsError(415, "invalid-capture-type", "Custody evidence must be a JPEG, PNG, or WebP image");
    const declared = Number(c.req.header("content-length"));
    if (Number.isFinite(declared) && declared > 10 * 1024 * 1024) {
      throw new LogisticsError(413, "capture-too-large", "Custody evidence exceeds 10 MB");
    }
    const tripId = pathParam(c, "tripId");
    const participant = participantIdentity(c);
    const bytes = await c.req.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength > 10 * 1024 * 1024) {
      throw new LogisticsError(413, "invalid-capture-size", "Custody evidence must contain between 1 byte and 10 MB");
    }
    await service.assertRunnerCustodyCapture(participant, tripId);
    const capturedAt = (options.now ?? Date.now)();
    const key = `evidence/runs/logistics/participants/${encodeURIComponent(tripId)}/${crypto.randomUUID()}.${extension}`;
    await c.env.ARCHIVE_BUCKET.put(key, bytes, {
      httpMetadata: { contentType },
      customMetadata: {
        logisticsTripId: tripId,
        capturedByParticipantId: participant.id,
        capturedAt: String(capturedAt),
        mediaPurpose: "custody-evidence",
      },
    });
    return jsonResponse({ ref: `r2://archive/${key}`, capturedAt }, 201);
  }));

  app.get("/runner/offers", runnerOnly, handle(options, async (c, service) => {
    const query = z.object({ leg: z.enum(["first-mile", "second-mile", "last-mile"]).optional() }).strict().parse({
      leg: c.req.query("leg"),
    });
    return jsonResponse({ offers: await service.runnerOffers(participantIdentity(c), query.leg) });
  }));
  app.get("/runner/offers/:offerId", runnerOnly, handle(options, async (c, service) =>
    jsonResponse(await service.runnerOffer(participantIdentity(c), pathParam(c, "offerId")))));
  app.post("/runner/offers/:offerId/accept", runnerOnly, handle(options, async (c, service) =>
    jsonResponse(await service.acceptRunnerOffer(participantIdentity(c), pathParam(c, "offerId")))));
  app.post("/runner/offers/:offerId/decline", runnerOnly, handle(options, async (c, service) => {
    await optionalJsonBody(c, OfferDeclineSchema);
    return jsonResponse(await service.declineRunnerOffer(participantIdentity(c), pathParam(c, "offerId")));
  }));

  app.post("/custody/challenges", verifiedParticipant, handle(options, async (c, service) =>
    jsonResponse(await service.issueParticipantCustodyChallenge(participantIdentity(c), await jsonBody(c, CustodyChallengeMutationSchema)), 201)));
  app.post("/custody/verify", verifiedParticipant, handle(options, async (c, service) => {
    const input = await jsonBody(c, CustodyVerifyMutationSchema);
    return jsonResponse(await service.verifyParticipantCustody(participantIdentity(c), input.proof));
  }));
  app.post("/custody/confirm", verifiedParticipant, handle(options, async (c, service) => {
    const input = await jsonBody(c, CustodyConfirmMutationSchema);
    return jsonResponse(await service.confirmParticipantCustody(participantIdentity(c), input, c.req.header("idempotency-key")), 201);
  }));
  app.post("/custody/pending", verifiedParticipant, handle(options, async (c, service) => {
    const parsed = await jsonBody(c, CustodyConfirmMutationSchema);
    return jsonResponse(await service.confirmParticipantCustody(participantIdentity(c), { ...parsed, connectivity: "offline" }, c.req.header("idempotency-key")), 202);
  }));

  return app;
}

async function scopedOperator(c: LogisticsContext, service: LogisticsService, pointId: string, organizationId?: string) {
  const identity = operatorProxyIdentity(c);
  const queryOrganization = c.req.query("organizationId");
  if (identity.pointId !== pointId || (organizationId !== undefined && identity.organizationId !== organizationId) ||
      (queryOrganization !== undefined && queryOrganization !== identity.organizationId)) {
    throw new LogisticsError(403, "proxy-scope-mismatch", "Authenticated proxy headers must match the requested Organization and Point");
  }
  return service.operatorScope(identity.userId, identity.organizationId, pointId);
}

export function operatorOrganizationRoutes(options: LogisticsRouteOptions = {}): Hono<LogisticsHonoEnvironment> {
  const app = new Hono<LogisticsHonoEnvironment>();
  app.use("*", operatorOrganizationProxyAuth(options.musterInternalToken !== undefined ? { token: options.musterInternalToken } : {}));
  app.get("/points", handle(options, async (c, service) => {
    const identity = operatorOrganizationIdentity(c);
    return jsonResponse({ points: await service.operatorPoints(identity.userId, identity.organizationId) });
  }));
  return app;
}

export function operatorLogisticsRoutes(options: LogisticsRouteOptions = {}): Hono<LogisticsHonoEnvironment> {
  const app = new Hono<LogisticsHonoEnvironment>();
  app.use("*", operatorProxyAuth(options.musterInternalToken !== undefined ? { token: options.musterInternalToken } : {}));

  app.get("/points/:pointId/dashboard", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    return jsonResponse(await service.operatorDashboard(await scopedOperator(c, service, pointId), pointId));
  }));
  app.get("/points/:pointId/carts/incoming", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    return jsonResponse({ items: await service.operatorIncomingCarts(await scopedOperator(c, service, pointId), pointId) });
  }));
  app.get("/points/:pointId/inventory", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    return jsonResponse(await service.operatorInventory(await scopedOperator(c, service, pointId), pointId));
  }));
  app.post("/points/:pointId/inventory/movements", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    const scope = await scopedOperator(c, service, pointId);
    return jsonResponse(await service.operatorInventoryMovement(scope, pointId, await jsonBody(c, InventoryMovementMutationSchema), c.req.header("idempotency-key")), 201);
  }));
  for (const path of ["/points/:pointId/routes", "/points/:pointId/runs"]) {
    app.get(path, handle(options, async (c, service) => {
      const pointId = pathParam(c, "pointId");
      const routes = await service.operatorRoutes(await scopedOperator(c, service, pointId), pointId);
      return jsonResponse(path.endsWith("/runs") ? { runs: routes.flatMap((route) => route.legs as unknown[]) } : { routes });
    }));
  }
  app.get("/points/:pointId/runner-associations", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    return jsonResponse({ associations: await service.operatorRunnerAssociations(await scopedOperator(c, service, pointId), pointId) });
  }));
  app.get("/organizations/:organizationId/runner-associations", handle(options, async (c, service) => {
    const pointId = z.string().min(1).parse(c.req.query("pointId"));
    const scope = await scopedOperator(c, service, pointId, pathParam(c, "organizationId"));
    return jsonResponse({ associations: await service.operatorRunnerAssociations(scope, pointId) });
  }));
  app.post("/points/:pointId/dispatch/offers", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    const scope = await scopedOperator(c, service, pointId);
    return jsonResponse(await service.operatorDispatchOffer(scope, pointId, await jsonBody(c, DispatchOfferMutationSchema), c.req.header("idempotency-key")), 201);
  }));
  app.get("/points/:pointId/discrepancies", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    return jsonResponse({ discrepancies: await service.operatorDiscrepancies(await scopedOperator(c, service, pointId), pointId) });
  }));
  app.post("/points/:pointId/discrepancies", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    const scope = await scopedOperator(c, service, pointId);
    return jsonResponse(await service.operatorRecordDiscrepancy(scope, pointId, await jsonBody(c, PackagingDiscrepancyMutationSchema)), 201);
  }));
  app.post("/points/:pointId/delivery-groups/:deliveryGroupId/lock", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    const scope = await scopedOperator(c, service, pointId);
    return jsonResponse(await service.operatorLockDeliveryGroup(scope, pointId, pathParam(c, "deliveryGroupId")));
  }));
  app.get("/points/:pointId/permissions", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    const scope = await scopedOperator(c, service, pointId);
    return jsonResponse({ participantId: scope.participantId, organizationId: scope.organizationId, pointId, role: scope.role });
  }));

  app.post("/points/:pointId/custody/challenges", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    const scope = await scopedOperator(c, service, pointId);
    return jsonResponse(await service.issueOperatorCustodyChallenge(scope, pointId, await jsonBody(c, CustodyChallengeMutationSchema)), 201);
  }));
  app.post("/points/:pointId/custody/verify", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    const scope = await scopedOperator(c, service, pointId);
    const input = await jsonBody(c, CustodyVerifyMutationSchema);
    return jsonResponse(await service.verifyOperatorCustody(scope, input.proof));
  }));
  app.post("/points/:pointId/custody/confirm", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    const scope = await scopedOperator(c, service, pointId);
    const input = await jsonBody(c, CustodyConfirmMutationSchema);
    return jsonResponse(await service.confirmOperatorCustody(scope, input, c.req.header("idempotency-key")), 201);
  }));
  app.post("/points/:pointId/custody/pending", handle(options, async (c, service) => {
    const pointId = pathParam(c, "pointId");
    const scope = await scopedOperator(c, service, pointId);
    const parsed = await jsonBody(c, CustodyConfirmMutationSchema);
    return jsonResponse(await service.confirmOperatorCustody(scope, { ...parsed, connectivity: "offline" }, c.req.header("idempotency-key")), 202);
  }));

  return app;
}
