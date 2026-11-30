import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { TelemetryReporter } from "../telemetry.js";
import { DISPUTE_WINDOW_MS, HANDOFF_AUTO_CONFIRM_MS, PRESENCE_HEARTBEAT_TTL_MS, runnerPresence, runnerRiskCrossings, settle, settlementRecordIdForRun, validateLocationWithinFence } from "@market-runs/domain";
import type { GeoFence, LocationFix, SettlementInput } from "@market-runs/domain";
import { buildSettlementInput } from "./settlement.js";
import {
  DELIVERY_CODE_MAX_ATTEMPTS,
  DELIVERY_CODE_TTL_MS,
  MUSTER_COLLECTION_CHALLENGE_ACTION,
  hashDeliveryCode,
  issueDeliveryCode,
  issueMusterChallenge,
  pickupChallenge,
  secretsEqual,
} from "./delivery-security.js";
import type { InternalHandoff, RunState } from "./state.js";
import type {
  HandoffChallengeScanned,
  HandoffPhotoCaptured,
  OpsRunDetail,
  RunnerLocationUpdated,
  Run,
  RunDeliveryPricing,
  RunHandoff,
  RunRecipientSnapshot,
  RunnerRiskAlert,
  ServerEvent,
  TripAuctionOffer,
  TripAuctionSelection,
  MusterAssignment,
  MusterPointReceipt,
  BuyerCollection,
  PlatformDeliveryPayable,
} from "@market-runs/proto";
import { auctionFundingRequirement, musterEvidenceDeleteAfter, notificationSourceEnvelope, tripAuctionOfferExpiry } from "@market-runs/proto";
import type { Env } from "../../config/env.js";
import {
  acceptHibernatedWebSocket,
  broadcast,
  conflict,
  errorResponse,
  expectCommand,
  handleWebSocketClose,
  handleWebSocketError,
  handleWebSocketMessage,
  internalErrorGuard,
  isWebSocketUpgrade,
  jsonResponse,
  notFound,
  parseClientCommand,
  parseInternal,
  refusal,
  serializeEvent,
} from "../runtime/index.js";
import { STATE_KEY } from "../state.js";
import { coreRegistry } from "../../registry/index.js";
import { internalPost } from "../transport.js";
import { fetchInternal } from "../transport.js";
import { bindAuctionHold, gigRunnerRecipient, readAuctionHold, readBoundHolds } from "./payments.js";
import { ensureMusterEvidence, MUSTER_EVIDENCE_FRESHNESS_MS, musterCollectionChallengeIssuance, musterCustodyContext, validateMusterPhoto } from "./muster-custody.js";
import type {
  ClaimRunRequest,
  DisputeRunRequest,
  HandoffRefRequest,
  InitiateHandoffRequest,
  OpsSettleRequest,
  SeedRunRequest,
  RunnerAssignmentResponse,
  TripAuctionOfferRequest,
  TripAuctionSelectionRequest,
  MusterAcceptRequest,
  MusterReceiptRequest,
  BuyerCollectionRequest,
  MusterMeasurementRequest,
  RunTelemetryRequest,
} from "../schemas.js";
import {
  ClaimRunRequestSchema,
  DisputeRunRequestSchema,
  HandoffRefRequestSchema,
  InitiateHandoffRequestSchema,
  MarketConfigSchema,
  OpsSettleRequestSchema,
  SeedRunRequestSchema,
  RunnerAssignmentResponseSchema,
  TripAuctionOfferRequestSchema,
  TripAuctionSelectionRequestSchema,
  MusterAcceptRequestSchema,
  MusterReceiptRequestSchema,
  BuyerCollectionRequestSchema,
  MusterMeasurementRequestSchema,
  RunTelemetryRequestSchema,
} from "../schemas.js";

const MusterCustodyExceptionRequestSchema = z.object({
  event: z.enum(["receipt", "collection"]),
  pointId: z.string().min(1),
  challengeId: z.string().min(1),
  challenge: z.string().min(6).max(1000),
  photoCaptureRef: z.string().min(1),
  reason: z.string().trim().min(1).max(2000),
  operatorId: z.string().min(1),
  collectedByParticipantId: z.string().min(1).optional(),
  designatedReceiverName: z.string().trim().min(1).max(100).optional(),
});
type MusterCustodyExceptionRequest = z.infer<typeof MusterCustodyExceptionRequestSchema>;

function serializeSettlementArchive(
  event: ServerEvent,
  input: SettlementInput,
  outcome: ReturnType<typeof settle>,
  payable?: PlatformDeliveryPayable,
): string {
  const wire = JSON.parse(serializeEvent(event)) as Record<string, unknown>;
  const inputs = wire.inputs as Record<string, unknown>;
  return JSON.stringify({
    ...wire,
    ...(outcome.excessHoldRefundKobo !== undefined ? { excessHoldRefundKobo: outcome.excessHoldRefundKobo } : {}),
    ...(outcome.platformDeliveryPayableKobo !== undefined ? { platformDeliveryPayableKobo: outcome.platformDeliveryPayableKobo } : {}),
    ...(outcome.platformDeliveryRetainedKobo !== undefined ? { platformDeliveryRetainedKobo: outcome.platformDeliveryRetainedKobo } : {}),
    ...(payable ? { platformDeliveryPayable: payable } : {}),
    inputs: {
      ...inputs,
      ...(input.buyerHoldKobo !== undefined ? { buyerHoldKobo: input.buyerHoldKobo } : {}),
    },
  });
}

function pickupStop(
  run: Run,
  handoff: { storeId?: string | undefined; exchangePointId: string },
  incompleteOnly = false,
): Run["stops"][number] | undefined {
  return run.stops.find((stop) =>
    (!incompleteOnly || stop.status !== "completed") &&
    (handoff.storeId !== undefined
      ? stop.storeId === handoff.storeId
      : stop.exchangePoint === handoff.exchangePointId));
}

/**
 * Per run: stops, handoffs, location, and the settlement trigger. Holds live
 * trip state only; at close the settlement and the final snapshot leave
 * through the archive queue, then DO storage is deleted (ADR-0010).
 */
export class RunDO extends DurableObject<Env> {
  private state: RunState = { legs: [], handoffs: [], settlementReleased: false, disputed: false };
  private telemetry: TelemetryReporter;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.telemetry = new TelemetryReporter(ctx, "RunDO");
  }

  private now(): number {
    return Date.now() + (this.state.timeOffsetMs ?? 0);
  }

  async fetch(request: Request): Promise<Response> {
    // Doctrine: load state from storage at the start of every fetch.
    this.state =
      (await this.ctx.storage.get<RunState>(STATE_KEY)) ?? { legs: [], handoffs: [], settlementReleased: false, disputed: false };
    const url = new URL(request.url);
    const path = url.pathname.endsWith("/") && url.pathname.length > 1 ? url.pathname.slice(0, -1) : url.pathname;

    const objectName = this.ctx.id.name ?? "unknown";
    const requestedRunId = request.headers.get("x-run-id") ?? url.searchParams.get("runId") ?? this.state.run?.id ?? this.ctx.id.name ?? "";
    this.telemetry.beat(this.env, objectName, this.state.run?.market);
    if (isWebSocketUpgrade(request)) return acceptHibernatedWebSocket(this.ctx, request);
    if (request.method === "GET" && path === "/ops/telemetry") return this.telemetry.snapshot(this.env, objectName, this.state.run?.market);

    if (request.method === "POST" && path === "/seed") {
      const parsed = await parseInternal(request, SeedRunRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.seed(parsed.data, request.headers.get("x-request-id") ?? undefined));
    }
    if (request.method === "GET" && path === "/auction") {
      return internalErrorGuard(() => this.auction(
        request.headers.get("x-resolved-participant-id"),
        request.headers.get("x-resolved-participant-role"),
      ));
    }
    if (request.method === "POST" && path === "/auction/offer") {
      const parsed = await parseInternal(request, TripAuctionOfferRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.ctx.blockConcurrencyWhile(async () => {
        await this.reload();
        return this.offerAuction(parsed.data, request.headers.get("x-resolved-participant-id"));
      }));
    }
    if (request.method === "POST" && path === "/auction/select") {
      const parsed = await parseInternal(request, TripAuctionSelectionRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.ctx.blockConcurrencyWhile(async () => {
        await this.reload();
        return this.selectAuction(parsed.data, request.headers.get("x-resolved-participant-id"));
      }));
    }
    if (request.method === "POST" && path === "/muster/accept") {
      const parsed = await parseInternal(request, MusterAcceptRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.ctx.blockConcurrencyWhile(async () => {
        await this.reload();
        return this.acceptMuster(parsed.data, request.headers.get("x-resolved-participant-id"));
      }));
    }
    if (request.method === "GET" && path === "/muster/receipt/challenge") {
      return internalErrorGuard(() => this.musterReceiptChallenge(url.searchParams.get("operatorId") ?? ""));
    }
    if (request.method === "POST" && path === "/muster/receipt") {
      const parsed = await parseInternal(request, MusterReceiptRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.receiveMuster(parsed.data));
    }
    if (request.method === "GET" && path === "/muster/collection/challenge") {
      return internalErrorGuard(() => this.buyerCollectionChallenge(url.searchParams.get("operatorId") ?? "", requestedRunId));
    }
    if (request.method === "POST" && path === "/muster/collection") {
      const parsed = await parseInternal(request, BuyerCollectionRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.collectMuster(parsed.data, requestedRunId));
    }
    if (request.method === "GET" && path === "/muster/measurements") {
      return internalErrorGuard(() => this.musterMeasurements(requestedRunId));
    }
    if (request.method === "POST" && path === "/muster/measurements") {
      const parsed = await parseInternal(request, MusterMeasurementRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.measureMuster(parsed.data, requestedRunId));
    }
    if (request.method === "POST" && path === "/ops/muster/custody-exception") {
      const parsed = await parseInternal(request, MusterCustodyExceptionRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.ctx.blockConcurrencyWhile(async () => {
        await this.reload();
        return this.musterCustodyException(parsed.data, requestedRunId);
      }));
    }
    if (request.method === "GET" && path === "/muster") {
      return internalErrorGuard(() => this.musterView(requestedRunId));
    }
    if (request.method === "POST" && path === "/telemetry") {
      const parsed = await parseInternal(request, RunTelemetryRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.runnerTelemetry(parsed.data));
    }
    if (request.method === "GET" && path === "/risks") {
      const participantId = request.headers.get("x-resolved-participant-id");
      if (!participantId || participantId !== this.state.runnerId || request.headers.get("x-resolved-participant-role") !== "runner") {
        return errorResponse(403, "forbidden", "only the assigned Runner may read operational risk alerts");
      }
      return jsonResponse({ alerts: this.state.riskAlerts ?? [] });
    }
    const enforceLocation = request.headers.get("x-resolved-participant-source") === "session";
    if (request.method === "POST" && path === "/claim") {
      const parsed = await parseInternal(request, ClaimRunRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.ctx.blockConcurrencyWhile(async () => {
        await this.reload();
        return this.claim(parsed.data, enforceLocation);
      }));
    }
    if (request.method === "POST" && enforceLocation &&
        (path.startsWith("/handoff/") || path === "/location" || path === "/delivery/final")) {
      const participantId = request.headers.get("x-resolved-participant-id");
      const role = request.headers.get("x-resolved-participant-role");
      if (path === "/handoff/confirm" && role === "buyer" && this.state.buyerId === participantId) {
        // The buyer may explicitly confirm their own typed delivery handoff.
      } else if (role !== "runner" || this.state.runnerId !== participantId) {
        return conflict("only the assigned runner or receiving buyer may mutate this handoff");
      }
    }
    if (request.method === "POST" && path === "/handoff/initiate") {
      const parsed = await parseInternal(request, InitiateHandoffRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.initiate(parsed.data));
    }
    if (request.method === "POST" && path === "/handoff/scan") {
      const parsed = await parseClientCommand(request);
      const command = expectCommand(parsed, "handoff.challenge-scanned");
      if (command instanceof Response) return command;
      return internalErrorGuard(() => this.scan(command, enforceLocation));
    }
    if (request.method === "POST" && path === "/handoff/confirm") {
      const parsed = await parseInternal(request, HandoffRefRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.confirm(parsed.data, enforceLocation));
    }
    if (request.method === "POST" && path === "/handoff/photo") {
      const parsed = await parseClientCommand(request);
      const command = expectCommand(parsed, "handoff.photo-captured");
      if (command instanceof Response) return command;
      return internalErrorGuard(() => this.photo(command, enforceLocation));
    }
    if (request.method === "POST" && path === "/location") {
      const parsed = await parseClientCommand(request);
      const command = expectCommand(parsed, "run.location-updated");
      if (command instanceof Response) return command;
      return internalErrorGuard(() => this.location(command));
    }
    if (request.method === "POST" && path === "/delivery/final") {
      return internalErrorGuard(() => this.finalDelivery(enforceLocation));
    }
    if (request.method === "POST" && path === "/dispute") {
      const parsed = await parseInternal(request, DisputeRunRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.dispute(parsed.data));
    }
    if (request.method === "POST" && path === "/ops/settle") {
      const parsed = await parseInternal(request, OpsSettleRequestSchema);
      if (!parsed.ok) return parsed.response;
      return internalErrorGuard(() => this.opsSettle(parsed.data));
    }
    if (request.method === "GET" && path === "/delivery-code") {
      return internalErrorGuard(() => this.deliveryCode());
    }
    if (request.method === "POST" && path === "/delivery-code/rotate") {
      return internalErrorGuard(() => this.rotateDeliveryCode());
    }
    if (request.method === "GET" && path === "/handoff/challenge") {
      const handoffId = url.searchParams.get("handoffId") ?? "";
      return internalErrorGuard(() => this.handoffChallenge(handoffId));
    }
    if (request.method === "GET" && path === "/") {
      const run = this.state.run;
      if (!run) return notFound("run is unknown or retired");
      const event: ServerEvent = { type: "run.updated", run: this.wireRun() };
      return jsonResponse(event);
    }
    /**
     * Ops console run detail (GET /ops/api/runs/:runId): the wire run PLUS
     * the live dispute block — reason, raiser, and the server-merged evidence
     * refs. Ops-only by construction (ADR-0019): participants never enumerate
     * dispute evidence refs, so this projection has its own route and never
     * rides the broadcast wire. This is the evidence review that precedes an
     * ops settle.
     */
    if (request.method === "GET" && path === "/ops") {
      if (!this.state.run) return notFound("run is unknown or retired");
      const registry = coreRegistry(this.env);
      const [musterReceipt, buyerCollection, measurements] = this.state.run.kind === "muster-point"
        ? await Promise.all([
            registry.musterPointReceipt(this.state.run.id),
            registry.buyerCollection(this.state.run.id),
            registry.listMusterPointMeasurements(this.state.run.id),
          ])
        : [null, null, []];
      const detail: OpsRunDetail = {
        run: this.wireRun(),
        dispute: this.state.disputed
          ? {
              reason: this.state.disputeReason ?? "disputed",
              raisedByParticipantId: this.state.disputeRaisedByParticipantId ?? null,
              evidenceRefs: this.state.disputeEvidenceRefs ?? [],
            }
          : null,
        ...(this.state.recipient ? { recipient: this.state.recipient } : {}),
        ...(musterReceipt ? { musterReceipt } : {}),
        ...(buyerCollection ? { buyerCollection } : {}),
        ...(this.state.run.kind === "muster-point" ? { measurements } : {}),
      };
      return jsonResponse({
        ...detail,
        riskAlerts: this.state.riskAlerts ?? [],
        ...(this.state.run.kind === "muster-point" ? { measurementStatus: measurements.length > 0 ? "recorded" : "measurement-pending" } : {}),
      });
    }
    return notFound(`RunDO route not found: ${request.method} ${path}`);
  }

  private async reload(): Promise<void> {
    this.state =
      (await this.ctx.storage.get<RunState>(STATE_KEY)) ?? { legs: [], handoffs: [], settlementReleased: false, disputed: false };
  }

  private requireRun(): Run | Response {
    const run = this.state.run;
    if (!run) return notFound("run is unknown or retired");
    return run;
  }

  /**
   * The wire run: the live Run projection plus the durable dispute state and
   * the final-delivery stamp (additive optional fields on RunSchema — older
   * clients ignore them). Dispute state lives on RunState, not inside the
   * stored run, so it is merged here at every emission point.
   */
  private wireRun(): Run {
    const run = this.state.run;
    if (!run) throw new Error("wireRun called before seed");
    return {
      ...run,
      ...(this.state.buyerId ? { buyerId: this.state.buyerId } : {}),
      ...(this.state.runnerId ? { runnerId: this.state.runnerId } : {}),
      ...(this.state.runnerKind ? { runnerKind: this.state.runnerKind } : {}),
      ...(this.state.runnerPoolId ? { runnerPoolId: this.state.runnerPoolId } : {}),
      ...(this.state.sellerParticipantIds?.length ? { sellerParticipantIds: this.state.sellerParticipantIds } : {}),
      disputed: this.state.disputed,
      disputeRaisedByParticipantId: this.state.disputeRaisedByParticipantId ?? null,
      finalDeliveryAt: this.state.finalDeliveryAt ?? null,
    };
  }

  /** Trusted recipient attribution attached to handoff events at the source. */
  private participantAttribution(): Pick<Run, "buyerId" | "runnerId" | "sellerParticipantIds"> {
    return {
      ...(this.state.buyerId ? { buyerId: this.state.buyerId } : {}),
      ...(this.state.runnerId ? { runnerId: this.state.runnerId } : {}),
      ...(this.state.sellerParticipantIds?.length ? { sellerParticipantIds: this.state.sellerParticipantIds } : {}),
    };
  }

  /** CartDO seeds the run at checkout: stops, settlement legs, coefficients. */
  private async seed(data: SeedRunRequest, requestId?: string): Promise<Response> {
    if (this.state.run) {
      await this.reconcileLiveRun();
      const event: ServerEvent = { type: "run.updated", run: this.wireRun() };
      const issued = await issueDeliveryCode(this.env, this.state.run.id, this.state.deliveryCodeIssuedAt ?? this.state.startedAt ?? this.now());
      return jsonResponse({ ...event, deliveryCode: issued.code, deliveryCodeExpiresAt: this.state.deliveryCodeExpiresAt });
    }
    const issuedAt = this.now();
    const issued = await issueDeliveryCode(this.env, data.run.id, issuedAt);
    const run: Run = {
      id: data.run.id,
      market: data.run.market,
      status: data.run.status,
      ...(data.run.kind ? { kind: data.run.kind } : {}),
      floorRateKobo: data.run.floorRateKobo,
      ...(data.run.deliveryPricing ? { deliveryPricing: data.run.deliveryPricing } : {}),
      ...(data.run.musterPoint ? { musterPoint: data.run.musterPoint } : {}),
      ...(data.run.auctionExpiresAt !== undefined ? { auctionExpiresAt: data.run.auctionExpiresAt } : {}),
      delivery: data.run.delivery,
      receiver: data.run.receiver,
      ...(data.run.delegatedByParticipantId ? { delegatedByParticipantId: data.run.delegatedByParticipantId } : {}),
      stops: data.run.stops,
      handoffs: [],
      ...(data.run.route !== undefined ? { route: data.run.route } : {}),
    };
    this.state.run = run;
    this.state.legs = data.legs.map(({ storeId, ...leg }) => ({
      ...leg,
      ...(storeId !== undefined ? { storeId } : {}),
    }));
    this.state.settlementConfig = data.settlement;
    this.state.buyerId = data.buyerId;
    this.state.runnerId = data.runnerId;
    if (data.buyerHoldKobo !== undefined) this.state.buyerHoldKobo = data.buyerHoldKobo;
    if (data.proposedDeliveryPriceKobo !== undefined) this.state.proposedDeliveryPriceKobo = data.proposedDeliveryPriceKobo;
    this.state.initialPaymentRefs = [...data.paymentRefs];
    this.state.auctionTopUps = {};
    this.state.riskAlerts = [];
    this.state.startedAt = issuedAt;
    this.state.deliveryCodeIssuedAt = issuedAt;
    this.state.deliveryCodeExpiresAt = issuedAt + DELIVERY_CODE_TTL_MS;
    this.state.deliveryCodeHash = issued.hash;
    this.state.storeIds = [...new Set(run.stops.map((stop) => stop.storeId ?? stop.sellerName))];
    if (data.sellerParticipantIds !== undefined) this.state.sellerParticipantIds = data.sellerParticipantIds;
    if (requestId !== undefined) this.state.requestId = requestId;
    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.scheduleAlarm();
    const event: ServerEvent = { type: "run.updated", run: this.wireRun() };
    broadcast(this.ctx, this.env, event);
    return jsonResponse({ ...event, deliveryCode: issued.code, deliveryCodeExpiresAt: this.state.deliveryCodeExpiresAt });
  }

  /** Legacy direct claims remain available; new Runs use explicit auction/Muster assignment. */
  private async claim(data: ClaimRunRequest, enforceLocation: boolean): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    if (this.state.runnerId === data.participantId) {
      const event: ServerEvent = { type: "run.updated", run: this.wireRun() };
      return jsonResponse({ ...event, runnerId: data.participantId });
    }
    if (this.state.runnerId && this.state.runnerId !== data.participantId) return conflict("run was already claimed by another runner");
    if (run.kind === "muster-point") return this.acceptMuster({ runnerId: data.participantId }, data.participantId);
    if (run.kind === "buyer-location" && this.env.ALLOW_HEADER_AUTH !== "true") {
      return conflict("buyer-location Runs require explicit buyer selection of a valid auction offer");
    }
    if (run.status !== "unassigned") return conflict(`run is ${run.status} and cannot be claimed`);
    if (enforceLocation && !data.location) return refusal("location-required", "Share a current in-perimeter GPS fix before claiming this run.");
    this.state.runnerId = data.participantId;
    this.state.locationRequired = enforceLocation;
    if (data.location) run.location = data.location;
    run.status = "assigned";
    await this.ctx.storage.put(STATE_KEY, this.state);
    const started = this.runStarted(run, data.participantId);
    await this.env.ARCHIVE_QUEUE.send(serializeEvent(started));
    const event: ServerEvent = { type: "run.updated", run: this.wireRun() };
    broadcast(this.ctx, this.env, event);
    return jsonResponse({ ...event, runnerId: data.participantId });
  }

  private runStarted(run: Run, runnerId: string | null): Extract<ServerEvent, { type: "run.started" }> {
    return {
      type: "run.started",
      runId: run.id,
      market: run.market,
      status: run.status,
      ...(run.kind ? { runKind: run.kind } : {}),
      runnerId,
      ...(this.state.runnerKind ? { runnerKind: this.state.runnerKind } : {}),
      ...(this.state.runnerPoolId ? { runnerPoolId: this.state.runnerPoolId } : {}),
      ...(run.deliveryPricing ? { deliveryPricing: run.deliveryPricing } : {}),
      ...(run.musterPoint ? { musterPoint: run.musterPoint } : {}),
      ...(run.auctionExpiresAt !== undefined ? { auctionExpiresAt: run.auctionExpiresAt } : {}),
      buyerId: this.state.buyerId ?? "buyer:anonymous",
      startedAt: this.state.startedAt ?? this.now(),
      stopCount: run.stops.length,
      storeIds: this.state.storeIds ?? [],
      ...(this.state.sellerParticipantIds?.length ? { sellerParticipantIds: this.state.sellerParticipantIds } : {}),
      ...(this.state.requestId ? { requestId: this.state.requestId } : {}),
    };
  }

  private async reconcileLiveRun(): Promise<void> {
    const run = this.state.run;
    if (!run) return;
    const started = this.runStarted(run, this.state.runnerId ?? null);
    await this.env.ARCHIVE_QUEUE.send(serializeEvent(started)).catch((error: unknown) => {
      console.error("run.started reconciliation failed", error);
    });
  }

  private cartId(run: Run): string {
    return run.id.startsWith("run:") ? run.id.slice(4) : run.id;
  }

  private goodsKobo(): number {
    return this.state.legs.reduce((sum, leg) => sum + leg.amountKobo, 0);
  }

  private async reconcileBoundHolds(run: Run): Promise<void> {
    if (this.state.buyerHoldKobo === undefined) return;
    const holds = await readBoundHolds(this.env, run.id);
    if (holds instanceof Response) throw new Error(`bound hold reconciliation failed: ${await holds.text()}`);
    const initialRefs = new Set(this.state.initialPaymentRefs ?? []);
    const auctionTopUps: Record<string, number> = {};
    let buyerHoldKobo = 0;
    for (const hold of holds) {
      if (hold.cartId !== this.cartId(run) || hold.buyerId !== this.state.buyerId || hold.status !== "held") {
        throw new Error(`bound hold ${hold.id} does not match this Run's refundable buyer funds`);
      }
      buyerHoldKobo += hold.amountKobo;
      if (!initialRefs.has(hold.txRef)) auctionTopUps[hold.txRef] = hold.amountKobo;
    }
    if (buyerHoldKobo === 0) throw new Error("bound hold reconciliation found no refundable buyer funds");
    this.state.buyerHoldKobo = buyerHoldKobo;
    this.state.auctionTopUps = auctionTopUps;
    await this.ctx.storage.put(STATE_KEY, this.state);
  }

  private async runnerEligibility(run: Run, runnerId: string, assign: boolean): Promise<RunnerAssignmentResponse | Response> {
    const destination = run.kind === "muster-point" ? "muster-point" : "buyer-location";
    const stub = this.env.MARKET_DO.get(this.env.MARKET_DO.idFromName(run.market));
    return fetchInternal(
      stub,
      internalPost(assign ? "/runner/assign" : "/runner/eligibility", { runnerId, runId: run.id, destination }),
      RunnerAssignmentResponseSchema,
    );
  }

  private async recipientFor(eligible: RunnerAssignmentResponse): Promise<RunRecipientSnapshot | Response> {
    if (eligible.recipient) return eligible.recipient;
    return gigRunnerRecipient(this.env, eligible.runnerId);
  }

  private auctionOfferView(offer: TripAuctionOffer, now: number): TripAuctionOffer {
    return offer.status === "open" && now >= offer.expiresAt ? { ...offer, status: "expired" } : offer;
  }

  private async auction(participantId: string | null, role: string | null): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    if (run.kind !== "buyer-location") return conflict("only buyer-location Runs have Trip Auctions");
    const buyer = participantId !== null && participantId === this.state.buyerId && role === "buyer";
    const runner = participantId !== null && role === "runner";
    if (!buyer && !runner) return errorResponse(403, "forbidden", "auction offers are private to the buyer and each offering Runner");
    const now = this.now();
    const registry = coreRegistry(this.env);
    const offers = (await registry.listTripAuctionOffers(run.id))
      .filter((offer) => buyer || offer.runnerId === participantId)
      .map((offer) => this.auctionOfferView(offer, now));
    let pendingSelection: {
      offerId: string;
      funding: ReturnType<typeof auctionFundingRequirement>;
    } | null = null;
    if (buyer && this.state.pendingAuctionOfferId) {
      const pendingOffer = await registry.tripAuctionOffer(this.state.pendingAuctionOfferId);
      const pendingValid = pendingOffer?.runId === run.id && pendingOffer.status === "open" &&
        now < pendingOffer.expiresAt && run.status === "unassigned" &&
        run.auctionExpiresAt !== undefined && now < run.auctionExpiresAt;
      if (pendingOffer && pendingValid) {
        const boundTopUps = Object.values(this.state.auctionTopUps ?? {}).reduce((sum, amount) => sum + amount, 0);
        const heldDeliveryKobo = this.state.buyerHoldKobo !== undefined
          ? this.state.buyerHoldKobo - this.goodsKobo()
          : (run.deliveryPricing?.buyerDeliveryChargeKobo ?? this.state.proposedDeliveryPriceKobo ?? run.floorRateKobo) + boundTopUps;
        pendingSelection = {
          offerId: pendingOffer.id,
          funding: auctionFundingRequirement(pendingOffer.deliveryPriceKobo, heldDeliveryKobo),
        };
      } else {
        delete this.state.pendingAuctionOfferId;
        await this.ctx.storage.put(STATE_KEY, this.state);
      }
    }
    return jsonResponse({
      runId: run.id,
      auctionExpiresAt: run.auctionExpiresAt ?? null,
      ...(buyer ? {
        proposedPriceKobo: this.state.proposedDeliveryPriceKobo ?? run.floorRateKobo,
        standingInternalOption: { deliveryPriceKobo: run.floorRateKobo, requiresBuyerSelection: true },
        pendingSelection,
      } : {}),
      offers,
    });
  }

  private async offerAuction(data: TripAuctionOfferRequest, resolvedRunnerId: string | null): Promise<Response> {
    if (resolvedRunnerId !== null && resolvedRunnerId !== data.runnerId) {
      return errorResponse(403, "forbidden", "a Runner may offer only for themselves");
    }
    const now = this.now();
    const registry = coreRegistry(this.env);
    const existing = await registry.tripAuctionOffer(data.offerId);
    const currentRunId = this.state.run?.id ?? this.ctx.id.name;
    if (existing && (currentRunId === undefined || existing.runId === currentRunId)) {
      if (existing.runnerId !== data.runnerId || existing.deliveryPriceKobo !== data.deliveryPriceKobo) {
        return conflict("auction offer ids are not replaceable");
      }
      const offer = !this.state.run && existing.status === "open"
        ? { ...existing, status: "expired" as const }
        : this.auctionOfferView(existing, now);
      return jsonResponse({ offer });
    }
    const run = this.requireRun();
    if (run instanceof Response) return run;
    if (run.kind !== "buyer-location") return conflict("Muster Point Runs do not have buyer-visible Runner offers");
    if (existing) return conflict("auction offer ids are not replaceable");
    if (run.status !== "unassigned" || run.auctionExpiresAt === undefined || now >= run.auctionExpiresAt) {
      return conflict("the Trip Auction is not open");
    }
    await this.reconcileLiveRun();
    if ((await registry.listTripAuctionOffers(run.id)).some((offer) => offer.runnerId === data.runnerId)) {
      return conflict("each Runner has one binding offer for this Run; withdrawal and replacement are not available");
    }
    const eligible = await this.runnerEligibility(run, data.runnerId, false);
    if (eligible instanceof Response) return eligible;
    const recipient = await this.recipientFor(eligible);
    if (recipient instanceof Response) return recipient;
    const offer: TripAuctionOffer = {
      id: data.offerId,
      runId: run.id,
      runnerId: data.runnerId,
      runnerKind: eligible.runnerKind,
      deliveryPriceKobo: data.deliveryPriceKobo,
      operationalStatus: eligible.operationalStatus,
      status: "open",
      createdAt: now,
      expiresAt: tripAuctionOfferExpiry(now, run.auctionExpiresAt),
    };
    await registry.saveTripAuctionOffer(offer, run.auctionExpiresAt, this.runStarted(run, null));
    return jsonResponse({ offer });
  }

  private async applyAuctionSelection(
    selection: TripAuctionSelection,
    eligible: RunnerAssignmentResponse,
    onCommitted: () => void,
  ): Promise<void> {
    const run = this.state.run!;
    const margin = Math.min(this.state.settlementConfig?.deliveryMarginKobo ?? 0, selection.deliveryPriceKobo);
    const deliveryPricing: RunDeliveryPricing = {
      runnerDeliveryBasisKobo: selection.deliveryPriceKobo,
      buyerDeliveryChargeKobo: selection.deliveryPriceKobo,
      platformDeliveryFundingKobo: 0,
      deliveryMarginKobo: margin,
      netRunnerPayableKobo: selection.deliveryPriceKobo - margin,
    };
    run.status = "assigned";
    run.deliveryPricing = deliveryPricing;
    this.state.runnerId = selection.runnerId;
    this.state.runnerKind = selection.runnerKind;
    if (selection.recipient.kind === "pool") this.state.runnerPoolId = selection.recipient.poolId;
    else delete this.state.runnerPoolId;
    this.state.recipient = selection.recipient;
    delete this.state.pendingAuctionOfferId;
    if (this.state.buyerHoldKobo !== undefined) this.state.buyerHoldKobo = this.goodsKobo() + selection.funding.heldDeliveryKobo;
    this.state.runnerTelemetry = {
      location: eligible.telemetry.location,
      heartbeatAt: eligible.telemetry.heartbeatAt,
      batteryLevel: eligible.telemetry.batteryLevel,
      batteryObservedAt: eligible.telemetry.batteryObservedAt,
    };
    this.state.runnerRiskSnapshot = { present: true, batteryPercent: eligible.batteryLevel };
    await this.ctx.storage.put(STATE_KEY, this.state);
    onCommitted();
    await this.scheduleAlarm();
    await this.env.ARCHIVE_QUEUE.send(serializeEvent(this.runStarted(run, selection.runnerId)));
    broadcast(this.ctx, this.env, { type: "run.updated", run: this.wireRun() });
  }

  private async selectAuction(data: TripAuctionSelectionRequest, resolvedBuyerId: string | null): Promise<Response> {
    let retainPending = false;
    let reservedRunnerId: string | null = null;
    let assignmentCommitted = false;
    try {
      const run = this.requireRun();
      if (run instanceof Response) return run;
      if (run.kind !== "buyer-location") return conflict("Muster Point Runs never use buyer Runner selection");
      if (resolvedBuyerId !== null && resolvedBuyerId !== data.buyerId) return errorResponse(403, "forbidden", "only this Run's buyer may select an offer");
      if (data.buyerId !== this.state.buyerId) return errorResponse(403, "forbidden", "only this Run's buyer may select an offer");
      const registry = coreRegistry(this.env);
      await this.reconcileLiveRun();
      const existingSelection = await registry.tripAuctionSelection(run.id);
      if (existingSelection) {
        if (existingSelection.offerId !== data.offerId) return conflict("this Run already has a different selected offer");
        if (this.state.runnerId === existingSelection.runnerId) return jsonResponse({ selected: true, offerId: data.offerId, run: this.wireRun() });
        const eligible = await this.runnerEligibility(run, existingSelection.runnerId, true);
        if (eligible instanceof Response) {
          await this.releaseRunnerAssignment(run, existingSelection.runnerId);
          return eligible;
        }
        reservedRunnerId = existingSelection.runnerId;
        await this.applyAuctionSelection(existingSelection, eligible, () => { assignmentCommitted = true; });
        return jsonResponse({ selected: true, offerId: data.offerId, run: this.wireRun() });
      }
      const now = this.now();
      if (run.status !== "unassigned" || run.auctionExpiresAt === undefined || now >= run.auctionExpiresAt) {
        return conflict("the Trip Auction has expired without an automatic winner");
      }
      const offer = await registry.tripAuctionOffer(data.offerId);
      if (!offer || offer.runId !== run.id || offer.status !== "open" || now >= offer.expiresAt) {
        return conflict("the selected offer is unknown, no longer open, or expired");
      }
      this.state.initialPaymentRefs ??= [];
      this.state.auctionTopUps ??= {};
      const recordedTopUps = Object.values(this.state.auctionTopUps).reduce((sum, amount) => sum + amount, 0);
      const initialDeliveryHold = this.state.buyerHoldKobo !== undefined
        ? this.state.buyerHoldKobo - this.goodsKobo() - recordedTopUps
        : run.deliveryPricing?.buyerDeliveryChargeKobo ?? this.state.proposedDeliveryPriceKobo ?? run.floorRateKobo;
      const verifiedTopUps = { ...this.state.auctionTopUps };
      const refsToBind: string[] = [];
      for (const paymentRef of [...new Set(data.paymentRefs)]) {
        if (this.state.initialPaymentRefs.includes(paymentRef)) return conflict("an initial checkout hold cannot be counted again as a top-up");
        if (verifiedTopUps[paymentRef] !== undefined) continue;
        const hold = await readAuctionHold(this.env, paymentRef);
        if (hold instanceof Response) return hold;
        if (hold.cartId !== this.cartId(run) || hold.buyerId !== data.buyerId || (hold.runId !== null && hold.runId !== run.id)) {
          return conflict("the additional hold belongs to a different cart, buyer, or Run");
        }
        verifiedTopUps[paymentRef] = hold.amountKobo;
        if (hold.runId === run.id) {
          this.state.auctionTopUps[paymentRef] = hold.amountKobo;
          this.state.buyerHoldKobo = this.goodsKobo() + initialDeliveryHold
            + Object.values(this.state.auctionTopUps).reduce((sum, amount) => sum + amount, 0);
          await this.ctx.storage.put(STATE_KEY, this.state);
        } else {
          refsToBind.push(paymentRef);
        }
      }
      const topUps = Object.values(verifiedTopUps).reduce((sum, amount) => sum + amount, 0);
      const heldDeliveryKobo = initialDeliveryHold + topUps;
      const funding = auctionFundingRequirement(offer.deliveryPriceKobo, heldDeliveryKobo);
      this.state.pendingAuctionOfferId = offer.id;
      await this.ctx.storage.put(STATE_KEY, this.state);
      if (funding.requiredTopUpKobo > 0) {
        retainPending = true;
        return errorResponse(409, "payment-top-up-required", "the selected price requires a confirmed top-up before assignment", {
          selectionPending: true,
          offerId: offer.id,
          funding,
        });
      }
      const exactTopUpKobo = Math.max(0, offer.deliveryPriceKobo - initialDeliveryHold);
      const newTopUpKobo = refsToBind.reduce((sum, paymentRef) => sum + verifiedTopUps[paymentRef]!, 0);
      if (newTopUpKobo > Math.max(0, exactTopUpKobo - recordedTopUps)) {
        return errorResponse(409, "payment-top-up-exact-required", "a higher selection requires top-ups totalling exactly its verified shortfall", {
          selectionPending: true,
          offerId: offer.id,
          funding,
          exactTopUpKobo,
        });
      }
      for (const paymentRef of refsToBind) {
        const bound = await bindAuctionHold(this.env, paymentRef, run.id);
        if (bound) return bound;
        this.state.auctionTopUps[paymentRef] = verifiedTopUps[paymentRef]!;
        this.state.buyerHoldKobo = this.goodsKobo() + initialDeliveryHold
          + Object.values(this.state.auctionTopUps).reduce((sum, amount) => sum + amount, 0);
        await this.ctx.storage.put(STATE_KEY, this.state);
      }
      const eligible = await this.runnerEligibility(run, offer.runnerId, true);
      if (eligible instanceof Response) {
        await this.releaseRunnerAssignment(run, offer.runnerId);
        return eligible;
      }
      reservedRunnerId = offer.runnerId;
      if (eligible.runnerKind !== offer.runnerKind) {
        const refused = conflict("runner kind changed after the binding offer; buyer selection cannot be completed");
        await this.releaseRunnerAssignment(run, offer.runnerId);
        reservedRunnerId = null;
        return refused;
      }
      const recipient = await this.recipientFor(eligible);
      if (recipient instanceof Response) {
        await this.releaseRunnerAssignment(run, offer.runnerId);
        reservedRunnerId = null;
        return recipient;
      }
      const selection: TripAuctionSelection = {
        runId: run.id,
        offerId: offer.id,
        buyerId: data.buyerId,
        runnerId: offer.runnerId,
        runnerKind: offer.runnerKind,
        deliveryPriceKobo: offer.deliveryPriceKobo,
        funding,
        recipient,
        selectedAt: now,
      };
      await registry.saveTripAuctionSelection(selection, this.runStarted(run, null));
      await this.applyAuctionSelection(selection, eligible, () => { assignmentCommitted = true; });
      return jsonResponse({ selected: true, offerId: offer.id, funding, run: this.wireRun() });
    } catch (error) {
      const run = this.state.run;
      if (run && reservedRunnerId && !assignmentCommitted) await this.releaseRunnerAssignment(run, reservedRunnerId);
      throw error;
    } finally {
      if (!retainPending && this.state.pendingAuctionOfferId !== undefined) {
        delete this.state.pendingAuctionOfferId;
        await this.ctx.storage.put(STATE_KEY, this.state);
      }
    }
  }

  private async releaseRunnerAssignment(run: Run, runnerId: string, completed = false): Promise<void> {
    const stub = this.env.MARKET_DO.get(this.env.MARKET_DO.idFromName(run.market));
    const response = await stub.fetch(internalPost(completed ? "/runner/complete" : "/runner/release", { runnerId, runId: run.id }));
    if (!response.ok) throw new Error("runner assignment release failed");
  }

  private async restoreRunnerReservation(run: Run, runnerId: string): Promise<void> {
    for (const objectName of ["runner-assignments", run.market]) {
      const stub = this.env.MARKET_DO.get(this.env.MARKET_DO.idFromName(objectName));
      const response = await stub.fetch(internalPost("/runner/reserve", { runnerId, runId: run.id }));
      if (!response.ok) throw new Error("runner assignment reservation restore failed");
    }
  }

  private async acceptMuster(data: MusterAcceptRequest, resolvedRunnerId: string | null): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    if (run.kind !== "muster-point") return conflict("only Muster Point Runs use first-valid-acceptance assignment");
    if (resolvedRunnerId !== null && resolvedRunnerId !== data.runnerId) return errorResponse(403, "forbidden", "a Runner may accept only for themselves");
    await this.reconcileLiveRun();
    if (this.state.runnerId === data.runnerId && run.status !== "unassigned") {
      return jsonResponse({ accepted: true, run: this.wireRun() });
    }
    const registry = coreRegistry(this.env);
    const saveAssignment = async (assignment: MusterAssignment): Promise<void> => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          await registry.saveMusterAssignment(assignment, this.runStarted({ ...run, status: "unassigned" }, null));
          return;
        } catch (error) {
          const indexNotReady = error instanceof Error && error.message === "Muster assignment requires an unassigned Muster Point Run";
          if (!indexNotReady || attempt === 5) throw error;
          await this.reconcileLiveRun();
          await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt));
        }
      }
    };
    const existing = await registry.musterAssignment(run.id);
    if (existing) {
      if (existing.runnerId !== data.runnerId || (this.state.runnerId && this.state.runnerId !== data.runnerId) ||
          !["unassigned", "assigned", "collecting", "delivering", "delivered"].includes(run.status)) {
        return conflict("the first valid Muster acceptance already assigned this Run");
      }
      let reserved = false;
      let assignmentCommitted = false;
      try {
        await saveAssignment(existing);
        reserved = true;
        await this.restoreRunnerReservation(run, data.runnerId);
        if (run.status === "unassigned") run.status = "assigned";
        this.state.runnerId = data.runnerId;
        this.state.runnerKind = existing.runnerKind;
        if (existing.poolId) this.state.runnerPoolId = existing.poolId;
        else delete this.state.runnerPoolId;
        this.state.recipient = existing.recipient;
        await this.ctx.storage.put(STATE_KEY, this.state);
        assignmentCommitted = true;
        await this.scheduleAlarm();
        await this.env.ARCHIVE_QUEUE.send(serializeEvent(this.runStarted(run, data.runnerId)));
        broadcast(this.ctx, this.env, { type: "run.updated", run: this.wireRun() });
        return jsonResponse({ accepted: true, acceptedAt: existing.acceptedAt, run: this.wireRun() });
      } catch (error) {
        if (reserved && !assignmentCommitted) await this.releaseRunnerAssignment(run, data.runnerId);
        throw error;
      }
    }
    if (this.state.runnerId || run.status !== "unassigned") return conflict("the first valid Muster acceptance already assigned this Run");
    let reserved = false;
    let assignmentCommitted = false;
    try {
      const eligible = await this.runnerEligibility(run, data.runnerId, true);
      if (eligible instanceof Response) {
        await this.releaseRunnerAssignment(run, data.runnerId);
        return eligible;
      }
      reserved = true;
      const resolvedRecipient = await this.recipientFor(eligible);
      if (resolvedRecipient instanceof Response) {
        await this.releaseRunnerAssignment(run, data.runnerId);
        reserved = false;
        return resolvedRecipient;
      }
      const acceptedAt = this.now();
      const assignment: MusterAssignment = {
        runId: run.id,
        marketId: run.market,
        runnerId: data.runnerId,
        runnerKind: eligible.runnerKind,
        ...(eligible.poolId ? { poolId: eligible.poolId } : {}),
        routedFloorRateKobo: run.floorRateKobo,
        runnerDeliveryBasisKobo: run.floorRateKobo,
        recipient: resolvedRecipient,
        acceptedAt,
      };
      await saveAssignment(assignment);
      run.status = "assigned";
      this.state.runnerId = data.runnerId;
      this.state.runnerKind = assignment.runnerKind;
      if (assignment.poolId) this.state.runnerPoolId = assignment.poolId;
      else delete this.state.runnerPoolId;
      this.state.recipient = assignment.recipient;
      this.state.runnerTelemetry = {
        location: eligible.telemetry.location,
        heartbeatAt: eligible.telemetry.heartbeatAt,
        batteryLevel: eligible.telemetry.batteryLevel,
        batteryObservedAt: eligible.telemetry.batteryObservedAt,
      };
      this.state.runnerRiskSnapshot = { present: true, batteryPercent: eligible.batteryLevel };
      await this.ctx.storage.put(STATE_KEY, this.state);
      assignmentCommitted = true;
      await this.scheduleAlarm();
      await this.env.ARCHIVE_QUEUE.send(serializeEvent(this.runStarted(run, data.runnerId)));
      broadcast(this.ctx, this.env, { type: "run.updated", run: this.wireRun() });
      return jsonResponse({ accepted: true, acceptedAt, run: this.wireRun() });
    } catch (error) {
      if (reserved && !assignmentCommitted) await this.releaseRunnerAssignment(run, data.runnerId);
      throw error;
    }
  }

  private async runnerTelemetry(data: RunTelemetryRequest): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    const runnerId = this.state.runnerId;
    if (!runnerId || !["assigned", "collecting", "delivering"].includes(run.status)) return jsonResponse({ recorded: false, alerts: [] });
    let fence;
    try {
      const stub = this.env.MARKET_DO.get(this.env.MARKET_DO.idFromName(run.market));
      const response = await stub.fetch(new Request("http://do/config"));
      const config = MarketConfigSchema.safeParse(await response.json());
      if (response.ok && config.success) fence = config.data.geo;
    } catch { /* missing geography means Presence is not established */ }
    const now = this.now();
    const presence = runnerPresence({ now, location: data.location, fence, heartbeatAt: data.heartbeatAt });
    const previous = this.state.runnerRiskSnapshot ?? { present: presence.present, batteryPercent: data.batteryLevel };
    const batteryFresh = data.batteryObservedAt <= now + 5_000 && now - data.batteryObservedAt <= PRESENCE_HEARTBEAT_TTL_MS;
    const batteryPercent = batteryFresh ? data.batteryLevel : previous.batteryPercent;
    const crossings = runnerRiskCrossings(previous, {
      present: presence.present,
      ...(batteryPercent !== undefined ? { batteryPercent } : {}),
    });
    this.state.runnerTelemetry = {
      ...(data.location ? { location: data.location } : {}),
      heartbeatAt: data.heartbeatAt,
      batteryLevel: data.batteryLevel,
      batteryObservedAt: data.batteryObservedAt,
    };
    this.state.runnerRiskSnapshot = {
      present: presence.present,
      ...(batteryPercent !== undefined ? { batteryPercent } : {}),
    };
    this.state.riskAlerts ??= [];
    const alerts: RunnerRiskAlert[] = crossings.map((risk) => ({
      id: `${run.id}:${risk}`,
      runId: run.id,
      runnerId,
      kind: risk === "battery-low" ? "battery-below-50" : "presence-lost",
      observedAt: now,
    }));
    this.state.riskAlerts.push(...alerts);
    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.scheduleAlarm();
    if (this.env.NOTIFICATION_QUEUE) {
      for (const alert of alerts) {
        const envelope = notificationSourceEnvelope("edge", {
          type: "runner.risk-alerted",
          alert,
          runnerContactParticipantId: runnerId,
          opsRecipientIds: [],
        });
        this.ctx.waitUntil(this.env.NOTIFICATION_QUEUE.send(envelope).catch((error: unknown) => {
          console.error(JSON.stringify({ event: "runner.risk_notification_failed", alertId: alert.id, error: String(error) }));
        }));
      }
    }
    return jsonResponse({ recorded: true, alerts });
  }

  /**
   * A handoff opens: the 3-min auto-confirm clock starts (buyer silence =
   * consent) — but the confirm, manual or automatic, lands only once photo
   * evidence is attached (photo-required, ADR-0019 as amended).
   */
  private async initiate(data: InitiateHandoffRequest): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    if (run.status === "closed" || run.status === "aborted" || run.status === "delivered") {
      return conflict(`run is ${run.status}; no new handoffs`);
    }
    if (this.state.handoffs.some((handoff) => handoff.id === data.handoffId)) {
      return conflict(`handoff ${data.handoffId} already exists`);
    }
    const stop = data.handoffType === "pickup" ? pickupStop(run, data, true) : undefined;
    if (run.kind === "muster-point" && data.handoffType === "delivery") {
      return conflict("Muster Point Receipt requires the point-staff challenge and fresh photo path");
    }
    if (data.handoffType === "pickup") {
      if (!stop) return conflict("pickup handoff must address an incomplete seller stop");
      if (stop.exchangePoint !== data.exchangePointId) return conflict("pickup handoff location does not match its Store");
    } else {
      const destination = run.delivery.kind === "plus-code" ? run.delivery.plusCode : run.delivery.name;
      if (data.exchangePointId !== destination) return conflict("delivery handoff must address the run destination");
      if (!run.stops.every((stop) => stop.status === "completed")) return conflict("every seller stop must complete before delivery");
      if (this.state.handoffs.some((handoff) => handoff.type === "delivery")) return conflict("this run already has a delivery handoff");
    }
    const now = this.now();
    this.state.handoffs.push({
      id: data.handoffId,
      type: data.handoffType,
      ...(stop?.storeId !== undefined ? { storeId: stop.storeId } : {}),
      exchangePointId: stop?.exchangePoint ?? data.exchangePointId,
      counterparty: stop?.sellerName ?? data.counterparty,
      status: "pending",
      requestedAt: now,
    });
    if (data.handoffType === "pickup" && run.status === "assigned") run.status = "collecting";
    run.handoffs = this.wireHandoffs();
    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.scheduleAlarm();

    const event: ServerEvent = {
      type: "handoff.initiated",
      handoffId: data.handoffId,
      handoffType: data.handoffType,
      runId: run.id,
      exchangePointId: stop?.exchangePoint ?? data.exchangePointId,
      ...(stop?.storeId !== undefined ? { storeId: stop.storeId } : {}),
      counterparty: stop?.sellerName ?? data.counterparty,
      requestedAt: now,
      deadline: now + HANDOFF_AUTO_CONFIRM_MS,
      ...this.participantAttribution(),
    };
    broadcast(this.ctx, this.env, event);
    broadcast(this.ctx, this.env, { type: "run.updated", run: this.wireRun() });
    return jsonResponse(event);
  }

  /**
   * Narrow geofence seam for the handoff/receiver integration: seller pickup
   * targets the checkout-resolved stop; final delivery targets route.destination
   * (the buyer destination), never the market center. The receiver branch keeps
   * owning route.destination; this helper only consumes it.
   */
  private async validateActionLocation(handoff?: InternalHandoff, final = false): Promise<Response | null> {
    const run = this.state.run;
    if (!run) return notFound("run is unknown or retired");
    const target = final || handoff?.type === "delivery" || handoff === undefined
      ? run.route?.destination
      : pickupStop(run, handoff)?.location;
    let radiusMeters: number | undefined;
    try {
      const stub = this.env.MARKET_DO.get(this.env.MARKET_DO.idFromName(run.market));
      const response = await stub.fetch(new Request("http://do/config"));
      const config = MarketConfigSchema.safeParse(await response.json());
      if (response.ok && config.success) radiusMeters = config.data.geo?.radiusMeters;
    } catch { /* unresolved below; enforcement fails closed */ }
    const stored = run.location;
    const fix: LocationFix | undefined = stored?.accuracyMeters === undefined ? undefined : {
      latitude: stored.latitude, longitude: stored.longitude, observedAt: stored.observedAt, accuracyMeters: stored.accuracyMeters,
    };
    const fence: GeoFence | undefined = target && radiusMeters ? { center: target, radiusMeters } : undefined;
    const checked = validateLocationWithinFence(fix, fence, this.now());
    return checked.ok ? null : refusal(checked.code, checked.message);
  }

  /**
   * The one-time challenge was scanned. Photo-required confirm (owner decision
   * amending ADR-0019): the scan records `scannedAt` but does NOT confirm —
   * a handoff confirms only once photo evidence is attached. Photoless scans
   * are persisted (the scan happened) and answered 409 `photo-required`.
   */
  private async scan(command: HandoffChallengeScanned, enforceLocation: boolean): Promise<Response> {
    const handoff = this.findHandoff(command.handoffId);
    if (handoff instanceof Response) return handoff;
    const run = this.state.run;
    if (!run) return notFound("run is unknown or retired");
    if (command.runId !== run.id) return conflict("challenge addresses a different run");
    if (handoff.status === "confirmed") return this.confirmedEvent(handoff);
    const now = this.now();

    if (handoff.type === "delivery") {
      if (handoff.codeVerifiedAt !== undefined) return jsonResponse({ type: "handoff.challenge-verified", handoffId: handoff.id, runId: run.id, scannedAt: handoff.scannedAt });
      if ((handoff.failedCodeAttempts ?? 0) >= DELIVERY_CODE_MAX_ATTEMPTS) return refusal("code-attempt-limit", "delivery code is locked after too many failed attempts");
      if (this.state.deliveryCodeExpiresAt === undefined || now >= this.state.deliveryCodeExpiresAt) return refusal("code-expired", "delivery code has expired");
      const suppliedHash = await hashDeliveryCode(this.env, run.id, command.challenge);
      if (!this.state.deliveryCodeHash || !secretsEqual(suppliedHash, this.state.deliveryCodeHash)) {
        handoff.failedCodeAttempts = (handoff.failedCodeAttempts ?? 0) + 1;
        await this.ctx.storage.put(STATE_KEY, this.state);
        return refusal("invalid-code", `delivery code is incorrect (${DELIVERY_CODE_MAX_ATTEMPTS - handoff.failedCodeAttempts} attempts remaining)`);
      }
      handoff.codeVerifiedAt = now;
    } else {
      const expected = await pickupChallenge(this.env, run.id, handoff);
      if (!secretsEqual(command.challenge, expected)) return refusal("invalid-challenge", "QR challenge is not valid for this handoff");
    }

    handoff.scannedAt = now;
    if (handoff.type === "delivery" || handoff.photoCaptureRef === undefined) {
      run.handoffs = this.wireHandoffs();
      await this.ctx.storage.put(STATE_KEY, this.state);
      await this.scheduleAlarm();
      broadcast(this.ctx, this.env, { type: "run.updated", run: this.wireRun() });
      if (handoff.type === "delivery") return jsonResponse({ type: "handoff.challenge-verified", handoffId: handoff.id, runId: run.id, scannedAt: now });
      return refusal("photo-required", "scan recorded; capture photo evidence to complete the pickup");
    }
    if (enforceLocation) {
      const refused = await this.validateActionLocation(handoff);
      if (refused) return refused;
    }
    this.confirmHandoff(handoff, false, now, this.state.runnerId ?? "runner");
    run.handoffs = this.wireHandoffs();
    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.scheduleAlarm();
    const event = this.handoffConfirmed(handoff);
    broadcast(this.ctx, this.env, event);
    broadcast(this.ctx, this.env, { type: "run.updated", run: this.wireRun() });
    return jsonResponse(event);
  }

  /**
   * Explicit confirm (internal — e.g. the buyer's delivery receipt). Idempotent:
   * confirming twice is a no-op replay. Photo-required like every confirm path:
   * without `photoCaptureRef` this stalls with 409 `photo-required`.
   */
  private async confirm(data: HandoffRefRequest, enforceLocation: boolean): Promise<Response> {
    const handoff = this.findHandoff(data.handoffId);
    if (handoff instanceof Response) return handoff;
    const run = this.state.run;
    if (!run) return notFound("run is unknown or retired");
    if (handoff.status === "confirmed") return this.confirmedEvent(handoff);
    if (handoff.photoCaptureRef === undefined || handoff.photoCapturedAt === undefined) return refusal("photo-required", "photo evidence is required before confirmation");
    if (handoff.type === "delivery") {
      if (handoff.codeVerifiedAt === undefined) return refusal("code-required", "the buyer or receiver must verify the delivery code first");
      if (handoff.photoCapturedAt < handoff.codeVerifiedAt) return refusal("fresh-photo-required", "capture a new photo after delivery code verification");
      const expectedConfirmer = run.receiver?.kind === "designated" ? "receiver" : this.state.buyerId;
      if (data.confirmedBy !== expectedConfirmer) return conflict("delivery must be explicitly confirmed by the selected buyer or designated receiver");
    } else if (data.confirmedBy !== this.state.runnerId) {
      return conflict("only the assigned runner may confirm a pickup handoff");
    }
    if (enforceLocation) {
      const refused = await this.validateActionLocation(handoff);
      if (refused) return refused;
    }
    const confirmedAt = this.now();
    this.confirmHandoff(handoff, false, confirmedAt, data.confirmedBy);
    run.handoffs = this.wireHandoffs();
    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.scheduleAlarm();
    const event = this.handoffConfirmed(handoff);
    broadcast(this.ctx, this.env, event);
    broadcast(this.ctx, this.env, { type: "run.updated", run: this.wireRun() });
    return jsonResponse(event);
  }

  /**
   * Photo evidence: store the R2 reference string only. The photo IS the
   * confirm act (the runner photographs at the exchange): attaching a photo to
   * a scanned-but-unconfirmed handoff confirms it. A photo landing before the
   * scan just attaches — the scan confirms it when it arrives.
   */
  private async photo(command: HandoffPhotoCaptured, enforceLocation: boolean): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    const handoff = this.findHandoff(command.handoffId);
    if (handoff instanceof Response) return handoff;
    if (handoff.status === "confirmed") return conflict("confirmed handoff evidence is immutable");
    const confirms = handoff.type === "pickup" && handoff.scannedAt !== undefined;
    if (confirms && enforceLocation) {
      const refused = await this.validateActionLocation(handoff);
      if (refused) return refused;
    }
    handoff.photoCaptureRef = command.photoCaptureRef;
    handoff.photoCapturedAt = this.now();
    if (confirms) this.confirmHandoff(handoff, false, this.now(), this.state.runnerId ?? "runner");
    run.handoffs = this.wireHandoffs();
    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.scheduleAlarm();
    if (confirms) broadcast(this.ctx, this.env, this.handoffConfirmed(handoff));
    const event: ServerEvent = { type: "run.updated", run: this.wireRun() };
    broadcast(this.ctx, this.env, event);
    return jsonResponse(event);
  }

  /** Throttled fire-and-forget location stream: keep the latest fix. */
  private async location(command: RunnerLocationUpdated): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    if (command.runId !== run.id) {
      return conflict(`location update addresses run ${command.runId}, not this run`);
    }
    if (this.env.ALLOW_HEADER_AUTH !== "true" && (command.observedAt === undefined || command.accuracyMeters === undefined)) {
      return conflict("location update requires device accuracy and observation time");
    }
    run.location = {
      latitude: command.latitude,
      longitude: command.longitude,
      observedAt: command.observedAt ?? this.now(),
      ...(command.accuracyMeters !== undefined ? { accuracyMeters: command.accuracyMeters } : {}),
    };
    await this.ctx.storage.put(STATE_KEY, this.state);
    const event: ServerEvent = { type: "run.updated", run: this.wireRun() };
    // Live sockets receive the throttled fix; durable notifications do not flood on GPS updates.
    broadcast(this.ctx, event);
    return jsonResponse(event);
  }

  private async requireMusterStaff(pointId: string, operatorId: string): Promise<Response | null> {
    const staff = await coreRegistry(this.env).listMusterPointStaff(pointId);
    return staff.some((entry) => entry.operatorId === operatorId && entry.active && entry.revokedAt == null)
      ? null
      : errorResponse(403, "forbidden", "active point-scoped staff authorization is required");
  }

  private async musterReceiptChallenge(operatorId: string): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    if (run.kind !== "muster-point" || !run.musterPoint) return conflict("this Run has no Muster Point snapshot");
    const denied = await this.requireMusterStaff(run.musterPoint.pointId, operatorId);
    if (denied) return denied;
    if (this.state.finalDeliveryAt !== undefined) return conflict("Muster Point Receipt is already confirmed");
    if (!run.stops.every((stop) => stop.status === "completed")) return conflict("every seller stop must complete before Muster Point Receipt");
    this.state.musterReceiptChallengeIssuedAt ??= this.now();
    await this.ctx.storage.put(STATE_KEY, this.state);
    const challenge = await issueMusterChallenge(this.env, run.id, "receipt", this.state.musterReceiptChallengeIssuedAt);
    return jsonResponse({ challengeId: challenge.challengeId, challenge: challenge.challenge });
  }

  private async receiveMuster(data: MusterReceiptRequest): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    if (run.kind !== "muster-point" || !run.musterPoint) return conflict("this Run has no Muster Point snapshot");
    const pointId = run.musterPoint.pointId;
    const denied = await this.requireMusterStaff(pointId, data.receivedByOperatorId);
    if (denied) return denied;
    const registry = coreRegistry(this.env);
    let receipt = await registry.musterPointReceipt(run.id);
    if (receipt) {
      if (receipt.pointId !== pointId || receipt.challengeId !== data.challengeId ||
          receipt.photoCaptureRef !== data.photoCaptureRef || receipt.receivedByOperatorId !== data.receivedByOperatorId) {
        return conflict("Muster Point Receipt is write-once");
      }
    } else {
      if (this.state.finalDeliveryAt !== undefined) return conflict("receipt state is unavailable; refuse a duplicate custody transfer");
      if (!run.stops.every((stop) => stop.status === "completed")) return conflict("every seller stop must complete before Muster Point Receipt");
      const issuedAt = this.state.musterReceiptChallengeIssuedAt;
      if (issuedAt === undefined) return refusal("challenge-required", "point staff must issue a fresh Receipt challenge");
      const expected = await issueMusterChallenge(this.env, run.id, "receipt", issuedAt);
      if (expected.challengeId !== data.challengeId || !secretsEqual(expected.challenge, data.challenge)) {
        return refusal("invalid-challenge", "the Receipt challenge is not valid for this transfer");
      }
      const receivedAt = this.now();
      const photo = await validateMusterPhoto(this.env, {
        runId: run.id,
        pointId,
        eventId: data.challengeId,
        kind: "receipt",
        capturerId: data.receivedByOperatorId,
        captureRef: data.photoCaptureRef,
        notBefore: issuedAt,
        now: receivedAt,
      });
      if (photo instanceof Response) return photo;
      receipt = {
        runId: run.id,
        cartId: this.cartId(run),
        pointId,
        challengeId: data.challengeId,
        photoCaptureRef: data.photoCaptureRef,
        receivedByOperatorId: data.receivedByOperatorId,
        receivedAt,
      };
      try {
        await registry.saveMusterPointReceipt(receipt);
      } catch (error) {
        return conflict(error instanceof Error ? error.message : "Muster Point Receipt could not be saved");
      }
    }
    const evidenceRefusal = await ensureMusterEvidence(registry, {
      id: `muster-receipt:${run.id}`,
      runId: run.id,
      kind: "receipt",
      captureRef: receipt.photoCaptureRef,
      capturedAt: receipt.receivedAt,
      receiptAt: receipt.receivedAt,
      deleteAfter: musterEvidenceDeleteAfter(receipt.receivedAt),
      status: "retained",
    });
    if (evidenceRefusal) return evidenceRefusal;
    await registry.appendGovernanceAudit({
      id: `muster-run-receipt:${run.id}`,
      actorId: data.receivedByOperatorId,
      entityType: "muster-point",
      entityId: pointId,
      action: "muster-run-receipt",
      evidenceRefs: [receipt.photoCaptureRef],
      metadata: {
        runId: run.id,
        buyerId: this.state.buyerId ?? "buyer:anonymous",
        ...(run.receiver?.kind === "designated" ? { designatedReceiverName: run.receiver.name } : {}),
      },
      occurredAt: receipt.receivedAt,
    });
    this.state.finalDeliveryAt = receipt.receivedAt;
    run.status = "delivered";
    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.scheduleAlarm();
    const market = this.env.MARKET_DO.get(this.env.MARKET_DO.idFromName(run.market));
    const followUp = await market.fetch(internalPost("/muster/receipt", {
      runId: run.id,
      pointId,
      receivedAt: receipt.receivedAt,
    }));
    if (!followUp.ok) return errorResponse(502, "muster-follow-up-unscheduled", "Receipt is durable but its collection follow-up must be retried");
    broadcast(this.ctx, this.env, { type: "run.updated", run: this.wireRun() });
    return jsonResponse({ receipt, run: this.wireRun() });
  }

  private async buyerCollectionChallenge(operatorId: string, runId: string): Promise<Response> {
    const registry = coreRegistry(this.env);
    const receipt = await registry.musterPointReceipt(runId);
    if (!receipt) return conflict("Buyer Collection requires a prior durable Muster Point Receipt");
    const denied = await this.requireMusterStaff(receipt.pointId, operatorId);
    if (denied) return denied;
    if (await registry.buyerCollection(runId)) return conflict("Buyer Collection is already confirmed");
    let issuance = await musterCollectionChallengeIssuance(registry, runId, receipt.pointId);
    if (!issuance || this.now() >= issuance.issuedAt + DELIVERY_CODE_TTL_MS) {
      const issuedAt = this.now();
      const challengeId = `collection:${issuedAt}:${crypto.randomUUID()}`;
      const challenge = await issueMusterChallenge(this.env, runId, "collection", issuedAt, challengeId);
      issuance = { issuedAt, challengeId, challengeHash: challenge.challengeHash };
      try {
        await registry.appendGovernanceAudit({
          id: `muster-collection-challenge:${runId}:${challengeId}`,
          actorId: operatorId,
          entityType: "muster-point",
          entityId: receipt.pointId,
          action: MUSTER_COLLECTION_CHALLENGE_ACTION,
          evidenceRefs: [],
          metadata: { runId, ...issuance },
          occurredAt: issuedAt,
        });
      } catch (error) {
        issuance = await musterCollectionChallengeIssuance(registry, runId, receipt.pointId);
        if (!issuance) throw error;
      }
    }
    const challenge = await issueMusterChallenge(this.env, runId, "collection", issuance.issuedAt, issuance.challengeId);
    return jsonResponse({ challengeId: challenge.challengeId, challenge: challenge.challenge });
  }

  private async collectMuster(data: BuyerCollectionRequest, runId: string): Promise<Response> {
    const registry = coreRegistry(this.env);
    const receipt = await registry.musterPointReceipt(runId);
    if (!receipt) return conflict("Buyer Collection requires a prior durable Muster Point Receipt");
    const denied = await this.requireMusterStaff(receipt.pointId, data.confirmedByOperatorId);
    if (denied) return denied;
    const context = await musterCustodyContext(registry, runId, receipt.pointId);
    if (!context) return conflict("durable custody context is unavailable; collection is refused");
    if (context.designatedReceiverName !== undefined) {
      if (data.collectedByParticipantId != null || data.designatedReceiverName !== context.designatedReceiverName) {
        return errorResponse(403, "forbidden", "this Run requires its designated receiver");
      }
    } else if (data.collectedByParticipantId !== context.buyerId || data.designatedReceiverName != null) {
      return errorResponse(403, "forbidden", "this Run requires its buyer");
    }
    const existing = await registry.buyerCollection(runId);
    if (existing && (existing.challengeId !== data.challengeId || existing.photoCaptureRef !== data.photoCaptureRef ||
        existing.confirmedByOperatorId !== data.confirmedByOperatorId ||
        existing.collectedByParticipantId !== data.collectedByParticipantId ||
        existing.designatedReceiverName !== data.designatedReceiverName)) {
      return conflict("Buyer Collection is write-once");
    }
    const issuance = await musterCollectionChallengeIssuance(registry, runId, receipt.pointId);
    if (!issuance) return refusal("challenge-required", "point staff must issue a fresh Buyer Collection challenge");
    const collectedAt = existing?.collectedAt ?? this.now();
    if (collectedAt >= issuance.issuedAt + DELIVERY_CODE_TTL_MS) {
      return refusal("challenge-expired", "the Buyer Collection challenge expired; issue a fresh challenge and capture a new photo");
    }
    const expected = await issueMusterChallenge(this.env, runId, "collection", issuance.issuedAt, issuance.challengeId);
    if (expected.challengeId !== data.challengeId || !secretsEqual(expected.challenge, data.challenge) ||
        !secretsEqual(expected.challengeHash, issuance.challengeHash)) {
      return refusal("invalid-challenge", "the Buyer Collection challenge is not valid for this transfer");
    }
    const photo = await validateMusterPhoto(this.env, {
      runId,
      pointId: receipt.pointId,
      eventId: data.challengeId,
      kind: "collection",
      capturerId: data.confirmedByOperatorId,
      captureRef: data.photoCaptureRef,
      notBefore: issuance.issuedAt,
      now: collectedAt,
      maxAgeMs: MUSTER_EVIDENCE_FRESHNESS_MS,
    });
    if (photo instanceof Response) return photo;
    const collection: BuyerCollection = existing ?? {
      runId,
      pointId: receipt.pointId,
      challengeId: data.challengeId,
      photoCaptureRef: data.photoCaptureRef,
      ...(data.collectedByParticipantId !== undefined ? { collectedByParticipantId: data.collectedByParticipantId } : {}),
      ...(data.designatedReceiverName !== undefined ? { designatedReceiverName: data.designatedReceiverName } : {}),
      confirmedByOperatorId: data.confirmedByOperatorId,
      collectedAt,
    };
    if (!existing) {
      try {
        await registry.saveBuyerCollection(collection);
      } catch (error) {
        return conflict(error instanceof Error ? error.message : "Buyer Collection could not be saved");
      }
    }
    const evidenceRefusal = await ensureMusterEvidence(registry, {
      id: `muster-collection:${runId}`,
      runId,
      kind: "collection",
      captureRef: collection.photoCaptureRef,
      capturedAt: collection.collectedAt,
      receiptAt: receipt.receivedAt,
      deleteAfter: musterEvidenceDeleteAfter(receipt.receivedAt),
      status: "retained",
    });
    if (evidenceRefusal) return evidenceRefusal;
    return jsonResponse({ collection });
  }

  private async musterCustodyException(data: MusterCustodyExceptionRequest, runId: string): Promise<Response> {
    const registry = coreRegistry(this.env);
    if (data.event === "receipt") {
      const run = this.requireRun();
      if (run instanceof Response) return run;
      if (run.id !== runId || run.kind !== "muster-point" || !run.musterPoint || run.musterPoint.pointId !== data.pointId) {
        return conflict("custody exception must address the live Run's Muster Point snapshot");
      }
      if (this.state.finalDeliveryAt !== undefined || await registry.musterPointReceipt(runId)) {
        return conflict("Muster Point Receipt is write-once");
      }
      if (!run.stops.every((stop) => stop.status === "completed")) return conflict("every seller stop must complete before Muster Point Receipt");
      const issuedAt = this.state.musterReceiptChallengeIssuedAt;
      if (issuedAt === undefined) return refusal("challenge-required", "the custody exception requires an actual Receipt challenge");
      const expected = await issueMusterChallenge(this.env, runId, "receipt", issuedAt);
      if (expected.challengeId !== data.challengeId || !secretsEqual(expected.challenge, data.challenge)) {
        return refusal("invalid-challenge", "the Receipt challenge is not valid for this custody exception");
      }
      const receivedAt = this.now();
      const photo = await validateMusterPhoto(this.env, {
        runId,
        pointId: data.pointId,
        eventId: data.challengeId,
        kind: "receipt",
        capturerId: data.operatorId,
        captureRef: data.photoCaptureRef,
        notBefore: issuedAt,
        now: receivedAt,
      });
      if (photo instanceof Response) return photo;
      const receipt: MusterPointReceipt = {
        runId,
        cartId: this.cartId(run),
        pointId: data.pointId,
        challengeId: data.challengeId,
        photoCaptureRef: data.photoCaptureRef,
        receivedByOperatorId: data.operatorId,
        receivedAt,
      };
      await registry.saveMusterCustodyException({
        event: "receipt",
        receipt,
        adminId: data.operatorId,
        reason: data.reason,
        occurredAt: receivedAt,
      });
      await registry.appendGovernanceAudit({
        id: `muster-run-receipt:${runId}`,
        actorId: data.operatorId,
        entityType: "muster-point",
        entityId: data.pointId,
        action: "muster-run-receipt",
        evidenceRefs: [data.photoCaptureRef],
        metadata: {
          runId,
          buyerId: this.state.buyerId ?? "buyer:anonymous",
          ...(run.receiver?.kind === "designated" ? { designatedReceiverName: run.receiver.name } : {}),
          custodyException: true,
          reason: data.reason,
        },
        occurredAt: receivedAt,
      });
      this.state.finalDeliveryAt = receivedAt;
      run.status = "delivered";
      await this.ctx.storage.put(STATE_KEY, this.state);
      await this.scheduleAlarm();
      const market = this.env.MARKET_DO.get(this.env.MARKET_DO.idFromName(run.market));
      const followUp = await market.fetch(internalPost("/muster/receipt", { runId, pointId: data.pointId, receivedAt }));
      if (!followUp.ok) return errorResponse(502, "muster-follow-up-unscheduled", "Receipt is durable but its collection follow-up must be retried");
      broadcast(this.ctx, this.env, { type: "run.updated", run: this.wireRun() });
      return jsonResponse({ receipt, exception: { event: data.event, reason: data.reason, operatorId: data.operatorId } });
    }

    const receipt = await registry.musterPointReceipt(runId);
    if (!receipt || receipt.pointId !== data.pointId) return conflict("Buyer Collection exception requires the Run's prior Muster Point Receipt");
    if (await registry.buyerCollection(runId)) return conflict("Buyer Collection is write-once");
    const context = await musterCustodyContext(registry, runId, receipt.pointId);
    if (!context) return conflict("durable custody context is unavailable; collection is refused");
    if (context.designatedReceiverName !== undefined) {
      if (data.collectedByParticipantId !== undefined || data.designatedReceiverName !== context.designatedReceiverName) {
        return errorResponse(403, "forbidden", "this Run requires its designated receiver");
      }
    } else if (data.collectedByParticipantId !== context.buyerId || data.designatedReceiverName !== undefined) {
      return errorResponse(403, "forbidden", "this Run requires its buyer");
    }
    const issuance = await musterCollectionChallengeIssuance(registry, runId, receipt.pointId);
    if (!issuance) return refusal("challenge-required", "the custody exception requires an actual Buyer Collection challenge");
    const collectedAt = this.now();
    if (collectedAt >= issuance.issuedAt + DELIVERY_CODE_TTL_MS) {
      return refusal("challenge-expired", "the Buyer Collection challenge expired; issue a fresh challenge and capture a new photo");
    }
    const expected = await issueMusterChallenge(this.env, runId, "collection", issuance.issuedAt, issuance.challengeId);
    if (expected.challengeId !== data.challengeId || !secretsEqual(expected.challenge, data.challenge) ||
        !secretsEqual(expected.challengeHash, issuance.challengeHash)) {
      return refusal("invalid-challenge", "the Buyer Collection challenge is not valid for this custody exception");
    }
    const photo = await validateMusterPhoto(this.env, {
      runId,
      pointId: data.pointId,
      eventId: data.challengeId,
      kind: "collection",
      capturerId: data.operatorId,
      captureRef: data.photoCaptureRef,
      notBefore: issuance.issuedAt,
      now: collectedAt,
      maxAgeMs: MUSTER_EVIDENCE_FRESHNESS_MS,
    });
    if (photo instanceof Response) return photo;
    const collection: BuyerCollection = {
      runId,
      pointId: data.pointId,
      challengeId: data.challengeId,
      photoCaptureRef: data.photoCaptureRef,
      ...(data.collectedByParticipantId !== undefined ? { collectedByParticipantId: data.collectedByParticipantId } : {}),
      ...(data.designatedReceiverName !== undefined ? { designatedReceiverName: data.designatedReceiverName } : {}),
      confirmedByOperatorId: data.operatorId,
      collectedAt,
    };
    await registry.saveMusterCustodyException({
      event: "collection",
      collection,
      adminId: data.operatorId,
      reason: data.reason,
      occurredAt: collectedAt,
    });
    return jsonResponse({ collection, exception: { event: data.event, reason: data.reason, operatorId: data.operatorId } });
  }

  private async musterMeasurements(runId: string): Promise<Response> {
    const registry = coreRegistry(this.env);
    const receipt = await registry.musterPointReceipt(runId);
    if (!receipt) return notFound("Muster Point Receipt is unknown");
    const measurements = await registry.listMusterPointMeasurements(runId);
    return jsonResponse({ measurements, measurementStatus: measurements.length > 0 ? "recorded" : "measurement-pending" });
  }

  private async measureMuster(data: MusterMeasurementRequest, runId: string): Promise<Response> {
    const registry = coreRegistry(this.env);
    const receipt = await registry.musterPointReceipt(runId);
    if (!receipt || receipt.pointId !== data.pointId) return conflict("measurement requires the Run's prior Receipt at this Muster Point");
    const denied = await this.requireMusterStaff(data.pointId, data.measuredByOperatorId);
    if (denied) return denied;
    const existing = (await registry.listMusterPointMeasurements(runId)).find((entry) => entry.id === data.id);
    if (existing && (existing.pointId !== data.pointId || existing.scaleId !== data.scaleId ||
        existing.measuredByOperatorId !== data.measuredByOperatorId ||
        JSON.stringify(existing.packages) !== JSON.stringify(data.packages) ||
        existing.totalActualWeightKg !== data.totalActualWeightKg ||
        JSON.stringify(existing.scaleDisplayCaptureRefs) !== JSON.stringify(data.scaleDisplayCaptureRefs) ||
        existing.notes !== data.notes)) {
      return conflict("measurement ids are not replaceable");
    }
    const measuredAt = existing?.measuredAt ?? this.now();
    const captured: number[] = [];
    for (const captureRef of [...new Set(data.scaleDisplayCaptureRefs)]) {
      const photo = await validateMusterPhoto(this.env, {
        runId,
        pointId: data.pointId,
        eventId: data.id,
        kind: "scale-display",
        capturerId: data.measuredByOperatorId,
        captureRef,
        notBefore: receipt.receivedAt,
        now: measuredAt,
        maxAgeMs: MUSTER_EVIDENCE_FRESHNESS_MS,
      });
      if (photo instanceof Response) return photo;
      captured.push(photo.capturedAt);
    }
    if (!existing) {
      try {
        await registry.saveMusterPointMeasurement({
          ...data,
          runId,
          measuredAt,
        });
      } catch (error) {
        return conflict(error instanceof Error ? error.message : "measurement could not be saved");
      }
    }
    for (const [index, captureRef] of [...new Set(data.scaleDisplayCaptureRefs)].entries()) {
      const evidenceRefusal = await ensureMusterEvidence(registry, {
        id: `muster-scale:${runId}:${data.id}:${index}`,
        runId,
        kind: "scale-display",
        captureRef,
        capturedAt: captured[index]!,
        receiptAt: receipt.receivedAt,
        deleteAfter: musterEvidenceDeleteAfter(receipt.receivedAt),
        status: "retained",
      });
      if (evidenceRefusal) return evidenceRefusal;
    }
    const measurement = existing ?? { ...data, runId, measuredAt };
    return jsonResponse({ measurement, measurementStatus: "recorded" });
  }

  private async musterView(runId: string): Promise<Response> {
    const registry = coreRegistry(this.env);
    const receipt = await registry.musterPointReceipt(runId);
    if (!receipt) return notFound("Muster Point Receipt is unknown");
    const [collection, measurements] = await Promise.all([
      registry.buyerCollection(runId),
      registry.listMusterPointMeasurements(runId),
    ]);
    return jsonResponse({
      ...(this.state.run ? { run: this.wireRun() } : { runId }),
      receipt,
      collection,
      measurements,
      measurementStatus: measurements.length > 0 ? "recorded" : "measurement-pending",
    });
  }

  /** Direct buyer delivery retains its code/photo confirmation path. */
  private async finalDelivery(enforceLocation: boolean): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    if (run.kind === "muster-point") return conflict("Muster Point Receipt is the only Run completion path");
    if (this.state.finalDeliveryAt !== undefined) {
      // Idempotent replay.
      const event: ServerEvent = { type: "run.updated", run: this.wireRun() };
      return jsonResponse(event);
    }
    if (!run.stops.every((stop) => stop.status === "completed")) {
      return conflict("every seller stop must be confirmed before final delivery");
    }
    if (this.state.handoffs.some((handoff) => handoff.status !== "confirmed")) {
      return refusal("handoff-required", "every pickup and delivery handoff must be confirmed before final delivery");
    }
    const delivery = this.state.handoffs.find((handoff) => handoff.type === "delivery");
    if (!delivery || delivery.status !== "confirmed" || delivery.autoConfirmed === true ||
        delivery.codeVerifiedAt === undefined || delivery.confirmedBy === undefined ||
        delivery.photoCapturedAt === undefined || delivery.photoCapturedAt < delivery.codeVerifiedAt) {
      return refusal("delivery-confirmation-required", "final delivery requires a code-verified, freshly photographed, explicitly confirmed delivery handoff");
    }
    if (enforceLocation) {
      const refused = await this.validateActionLocation(undefined, true);
      if (refused) return refused;
    }
    const now = this.now();
    this.state.finalDeliveryAt = now;
    run.status = "delivered";
    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.scheduleAlarm();
    const event: ServerEvent = { type: "run.updated", run: this.wireRun() };
    broadcast(this.ctx, this.env,event);
    return jsonResponse(event);
  }

  /** A dispute stops the automatic release; settlement then needs human evidence. */
  private async dispute(data: DisputeRunRequest): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    if (this.state.settlementReleased) return conflict("settlement was already released");
    if (this.state.disputed) return conflict("run is already disputed");
    this.state.disputed = true;
    this.state.disputeReason = data.reason;
    if (data.raisedByParticipantId !== undefined) {
      this.state.disputeRaisedByParticipantId = data.raisedByParticipantId;
    }
    // Evidence-first (ADR-0007): the dispute record gathers every handoff
    // photo reference this run already holds, plus whatever the raiser
    // attached — mismatch-of-images is the canonical dispute trigger.
    const refs = new Set<string>(data.evidenceRefs ?? []);
    for (const handoff of this.state.handoffs) {
      if (handoff.photoCaptureRef !== undefined) refs.add(handoff.photoCaptureRef);
    }
    this.state.disputeEvidenceRefs = [...refs];
    await this.ctx.storage.put(STATE_KEY, this.state);
    const event: ServerEvent = { type: "run.updated", run: this.wireRun() };
    broadcast(this.ctx, this.env,event);
    return jsonResponse({
      disputed: true,
      reason: data.reason,
      raisedByParticipantId: this.state.disputeRaisedByParticipantId ?? null,
      evidenceRefs: this.state.disputeEvidenceRefs,
    });
  }

  /**
   * Ops console adjustment — expressed ONLY through the settlement function
   * (ADR-0013): the mode and dispute evidence shape the SettlementInput; ops
   * can never move money any other way. Resolves open runs (e.g. an aborted
   * trip or an evidence-reviewed dispute) without waiting for the timers.
   */
  private async opsSettle(data: OpsSettleRequest): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    if (this.state.settlementReleased) return conflict("settlement was already released");
    const dispute: SettlementInput["dispute"] =
      data.mode === "disputed"
        ? {
            ambiguous: data.ambiguous ?? true,
            ...(data.requestedPlatformLossKobo !== undefined
              ? { requestedPlatformLossKobo: data.requestedPlatformLossKobo }
              : {}),
          }
        : undefined;
    const response = await this.releaseSettlement(
      buildSettlementInput(this.state, data.mode, dispute),
      this.now(),
    );
    return jsonResponse({
      adjusted: true,
      reason: data.reason ?? null,
      settlement: await response.json(),
    });
  }

  private findHandoff(handoffId: string): InternalHandoff | Response {
    const handoff = this.state.handoffs.find((candidate) => candidate.id === handoffId);
    if (!handoff) return notFound(`handoff ${handoffId} is unknown`);
    return handoff;
  }

  private async deliveryCode(): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    const issuedAt = this.state.deliveryCodeIssuedAt;
    const expiresAt = this.state.deliveryCodeExpiresAt;
    if (issuedAt === undefined || expiresAt === undefined) return notFound("delivery code is unavailable");
    if (this.now() >= expiresAt) return refusal("code-expired", "delivery code has expired");
    const issued = await issueDeliveryCode(this.env, run.id, issuedAt);
    return jsonResponse({ code: issued.code, expiresAt });
  }

  /** Rotate a delayed run's buyer-only secret; old codes and failed-attempt locks are invalidated together. */
  private async rotateDeliveryCode(): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    if (run.status === "closed" || run.status === "aborted" || run.status === "delivered") {
      return conflict(`run is ${run.status}; delivery code cannot be rotated`);
    }
    if (this.state.handoffs.some((handoff) => handoff.type === "delivery" && handoff.codeVerifiedAt !== undefined)) {
      return conflict("delivery code was already verified and cannot be rotated");
    }
    const issuedAt = this.now();
    const issued = await issueDeliveryCode(this.env, run.id, issuedAt);
    this.state.deliveryCodeIssuedAt = issuedAt;
    this.state.deliveryCodeExpiresAt = issuedAt + DELIVERY_CODE_TTL_MS;
    this.state.deliveryCodeHash = issued.hash;
    for (const handoff of this.state.handoffs) {
      if (handoff.type === "delivery") handoff.failedCodeAttempts = 0;
    }
    run.handoffs = this.wireHandoffs();
    await this.ctx.storage.put(STATE_KEY, this.state);
    broadcast(this.ctx, this.env, { type: "run.updated", run: this.wireRun() });
    return jsonResponse({ code: issued.code, expiresAt: this.state.deliveryCodeExpiresAt });
  }

  private async handoffChallenge(handoffId: string): Promise<Response> {
    const run = this.requireRun();
    if (run instanceof Response) return run;
    const handoff = this.findHandoff(handoffId);
    if (handoff instanceof Response) return handoff;
    if (handoff.type !== "pickup") return conflict("delivery uses the buyer-only delivery code endpoint");
    return jsonResponse({ challenge: await pickupChallenge(this.env, run.id, handoff) });
  }

  private handoffConfirmed(handoff: InternalHandoff): ServerEvent {
    return {
      type: "handoff.confirmed",
      handoffId: handoff.id,
      runId: this.state.run?.id ?? "unknown",
      ...(handoff.storeId !== undefined ? { storeId: handoff.storeId } : {}),
      confirmedAt: handoff.confirmedAt ?? this.now(),
      ...(handoff.confirmedBy ? { confirmedBy: handoff.confirmedBy } : {}),
      autoConfirmed: handoff.autoConfirmed ?? false,
      ...this.participantAttribution(),
    };
  }

  private confirmedEvent(handoff: InternalHandoff): Response {
    return jsonResponse(this.handoffConfirmed(handoff));
  }

  /** Mark the handoff confirmed; only pickup handoffs complete seller stops. */
  private confirmHandoff(handoff: InternalHandoff, auto: boolean, at: number, confirmedBy: string): void {
    const run = this.state.run;
    if (!run) return;
    handoff.status = "confirmed";
    handoff.autoConfirmed = auto;
    handoff.confirmedAt = at;
    handoff.confirmedBy = confirmedBy;
    if (handoff.type === "delivery") return;

    const stop = pickupStop(run, handoff, true);
    if (stop) stop.status = "completed";

    let nextAssigned = false;
    for (const candidate of run.stops) {
      if (candidate.status === "completed") continue;
      if (!nextAssigned) {
        candidate.status = "next";
        nextAssigned = true;
      } else {
        candidate.status = "upcoming";
      }
    }
    if (run.status === "collecting" && run.stops.every((candidate) => candidate.status === "completed")) {
      run.status = "delivering";
    }
  }

  private async expireAuction(run: Run, now: number): Promise<void> {
    if (run.kind !== "buyer-location" || run.status !== "unassigned" || this.state.runnerId || run.auctionExpiresAt === undefined) return;
    run.status = "expired";
    const expired: ServerEvent = {
      type: "run.expired",
      runId: run.id,
      cartId: this.cartId(run),
      market: run.market,
      buyerId: this.state.buyerId ?? "buyer:anonymous",
      status: "expired",
      reason: "auction-expired",
      storeIds: this.state.storeIds ?? [],
      startedAt: this.state.startedAt ?? now,
      auctionExpiresAt: run.auctionExpiresAt,
      expiredAt: now,
      ...(this.state.requestId ? { requestId: this.state.requestId } : {}),
    };
    await this.releaseSettlement(buildSettlementInput(this.state, "expired"), now, expired);
  }

  private async scheduleAlarm(): Promise<void> {
    const now = this.now();
    const candidates: number[] = [];
    for (const handoff of this.state.handoffs) {
      if (handoff.type === "pickup" && handoff.status === "pending") {
        const deadline = handoff.requestedAt + HANDOFF_AUTO_CONFIRM_MS;
        // Photoless past the deadline: auto-confirm never fires without
        // evidence — re-arm a short clock so the awaiting-photo state is
        // re-broadcast and re-checked until the photo lands.
        candidates.push(deadline > now ? deadline : now + HANDOFF_AUTO_CONFIRM_MS);
      }
    }
    const run = this.state.run;
    if (run?.kind === "buyer-location" && run.status === "unassigned" && run.auctionExpiresAt !== undefined) {
      candidates.push(run.auctionExpiresAt);
    }
    if (run && this.state.runnerId && ["assigned", "collecting", "delivering"].includes(run.status) &&
        !(this.state.riskAlerts ?? []).some((alert) => alert.kind === "presence-lost")) {
      const telemetry = this.state.runnerTelemetry;
      if (telemetry) {
        const locationExpiry = telemetry.location ? telemetry.location.observedAt + PRESENCE_HEARTBEAT_TTL_MS : now;
        const heartbeatExpiry = telemetry.heartbeatAt + PRESENCE_HEARTBEAT_TTL_MS;
        candidates.push(Math.max(now + 1_000, Math.min(locationExpiry, heartbeatExpiry)));
      }
    }
    if (
      this.state.finalDeliveryAt !== undefined &&
      !this.state.settlementReleased &&
      !this.state.disputed
    ) {
      const releaseAt = this.state.finalDeliveryAt + DISPUTE_WINDOW_MS;
      if (releaseAt > now) candidates.push(releaseAt);
    }
    if (candidates.length === 0) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.min(...candidates));
  }

  async alarm(): Promise<void> {
    // Doctrine: load state from storage at the start of the alarm.
    this.state =
      (await this.ctx.storage.get<RunState>(STATE_KEY)) ?? { legs: [], handoffs: [], settlementReleased: false, disputed: false };
    const run = this.state.run;
    if (!run) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const now = this.now();
    if (run.kind === "buyer-location" && run.status === "unassigned" && run.auctionExpiresAt !== undefined && now >= run.auctionExpiresAt) {
      await this.expireAuction(run, now);
      return;
    }
    if (this.state.runnerId && ["assigned", "collecting", "delivering"].includes(run.status) &&
        this.state.runnerRiskSnapshot?.present === true && this.state.runnerTelemetry &&
        !(this.state.riskAlerts ?? []).some((alert) => alert.kind === "presence-lost")) {
      const telemetry = this.state.runnerTelemetry;
      const locationExpired = !telemetry.location || now - telemetry.location.observedAt > PRESENCE_HEARTBEAT_TTL_MS;
      if (locationExpired || now - telemetry.heartbeatAt > PRESENCE_HEARTBEAT_TTL_MS) {
        await this.runnerTelemetry({
          ...(telemetry.location ? { location: telemetry.location } : {}),
          heartbeatAt: telemetry.heartbeatAt,
          batteryLevel: telemetry.batteryLevel,
          batteryObservedAt: telemetry.batteryObservedAt,
        });
      }
    }

    // Pickup silence may auto-confirm with evidence. Delivery never does:
    // it always needs code verification, fresh evidence, and explicit receipt.
    let handoffsChanged = false;
    for (const handoff of this.state.handoffs) {
      if (handoff.type !== "pickup" || handoff.status !== "pending") continue;
      const deadline = handoff.requestedAt + HANDOFF_AUTO_CONFIRM_MS;
      if (now < deadline) continue;
      if (handoff.photoCaptureRef === undefined) {
        handoffsChanged = true;
        continue;
      }
      if (this.state.locationRequired) {
        const refused = await this.validateActionLocation(handoff);
        if (refused) { handoffsChanged = true; continue; }
      }
      this.confirmHandoff(handoff, true, deadline, "pickup-auto-confirm");
      handoffsChanged = true;
      broadcast(this.ctx, this.env, this.handoffConfirmed(handoff));
    }
    if (handoffsChanged) {
      run.handoffs = this.wireHandoffs();
      broadcast(this.ctx, this.env,{ type: "run.updated", run: this.wireRun() });
    }

    // Dispute window lapsed with no dispute: run the settlement function with
    // the run's actual legs, release it, and archive both the settlement and
    // the retirement snapshot.
    if (
      this.state.finalDeliveryAt !== undefined &&
      !this.state.settlementReleased &&
      !this.state.disputed &&
      now >= this.state.finalDeliveryAt + DISPUTE_WINDOW_MS
    ) {
      if (!this.state.settlementConfig) {
        await this.ctx.storage.put(STATE_KEY, this.state);
        await this.scheduleAlarm();
        return;
      }
      await this.releaseSettlement(buildSettlementInput(this.state, "completed"), now);
      return;
    }

    await this.ctx.storage.put(STATE_KEY, this.state);
    await this.scheduleAlarm();
  }

  /**
   * The ONLY way money leaves a run: call the settlement function, broadcast
   * the release, archive the settlement + retirement snapshot, delete DO
   * storage. Shared by the dispute-window alarm and the ops console's
   * settle-only adjustment path (ADR-0007, ADR-0013).
   */
  private async releaseSettlement(
    input: SettlementInput,
    now: number,
    expiredNotification?: Extract<ServerEvent, { type: "run.expired" }>,
  ): Promise<Response> {
    if ((input.mode === "expired") !== (expiredNotification !== undefined)) {
      throw new Error("expired Settlement and its run.expired notification must be emitted together");
    }
    const run = this.state.run;
    if (!run) return notFound("run is unknown or retired");
    if (run.kind === "muster-point") {
      const receipt = await coreRegistry(this.env).musterPointReceipt(run.id);
      if (input.mode === "completed" && !receipt) throw new Error("completed Muster Settlement requires its durable point Receipt");
      if (receipt && run.musterPoint) {
        const market = this.env.MARKET_DO.get(this.env.MARKET_DO.idFromName(run.market));
        const followUp = await market.fetch(internalPost("/muster/receipt", {
          runId: run.id,
          pointId: run.musterPoint.pointId,
          receivedAt: receipt.receivedAt,
        }));
        if (!followUp.ok) throw new Error("Muster collection follow-up must be durable before RunDO close");
      }
    }
    if (input.mode === "expired" && (run.kind !== "buyer-location" || run.status !== "expired" || this.state.runnerId || this.state.handoffs.length > 0 || this.state.finalDeliveryAt !== undefined)) {
      throw new Error("expired Settlement requires an unassigned, no-work buyer-location Run");
    }
    await this.reconcileBoundHolds(run);
    input = {
      ...input,
      ...(this.state.buyerHoldKobo !== undefined ? { buyerHoldKobo: this.state.buyerHoldKobo } : {}),
    };
    const outcome = settle(input);
    let platformDeliveryPayable: PlatformDeliveryPayable | undefined;
    if (outcome.platformDeliveryPayableKobo !== undefined && outcome.platformDeliveryPayableKobo > 0) {
      if (!this.state.recipient || !this.state.runnerId || !this.state.runnerKind) {
        throw new Error("platform-funded Settlement requires the assigned Runner recipient snapshot");
      }
      this.state.platformDeliveryPayableCreatedAt ??= now;
      await this.ctx.storage.put(STATE_KEY, this.state);
      const payableCreatedAt = this.state.platformDeliveryPayableCreatedAt;
      platformDeliveryPayable = {
        id: `platform-delivery:${run.id}`,
        settlementRecordId: settlementRecordIdForRun(run.id),
        runId: run.id,
        runnerId: this.state.runnerId,
        runnerKind: this.state.runnerKind,
        ...(this.state.runnerPoolId ? { poolId: this.state.runnerPoolId } : {}),
        recipient: this.state.recipient,
        amountKobo: outcome.platformDeliveryPayableKobo,
        status: "unpaid",
        createdAt: payableCreatedAt,
        updatedAt: payableCreatedAt,
      };
    }
    this.state.settlementReleased = true;
    run.status = input.mode === "expired" ? "expired" : input.mode === "aborted" ? "aborted" : "closed";
    const archiveRunnerId = this.state.runnerId ?? (input.mode === "expired" ? "runner:unassigned" : "runner:internal");

    const released: ServerEvent = {
      type: "settlement.released",
      runId: run.id,
      buyerId: this.state.buyerId ?? "buyer:anonymous",
      runnerId: archiveRunnerId,
      mode: input.mode,
      sellers: outcome.sellers,
      runnerKobo: outcome.runnerKobo,
      platformKobo: outcome.platformKobo,
      buyerRefundKobo: outcome.buyerRefundKobo,
      platformLossKobo: outcome.platformLossKobo,
      ...(run.deliveryPricing ? { deliveryPricing: run.deliveryPricing } : {}),
      releasedAt: now,
      inputs: { ...input, mode: input.mode },
      // Correlation: the seeding checkout's request id (x-request-id), carried
      // through DO state so timer-driven closes join the same trace.
      ...(this.state.requestId !== undefined ? { requestId: this.state.requestId } : {}),
    };
    Object.assign(released, {
      ...(outcome.excessHoldRefundKobo !== undefined ? { excessHoldRefundKobo: outcome.excessHoldRefundKobo } : {}),
      ...(outcome.platformDeliveryPayableKobo !== undefined ? { platformDeliveryPayableKobo: outcome.platformDeliveryPayableKobo } : {}),
      ...(outcome.platformDeliveryRetainedKobo !== undefined ? { platformDeliveryRetainedKobo: outcome.platformDeliveryRetainedKobo } : {}),
    });
    const retirementSnapshot: Extract<ServerEvent, { type: "run.retired" }> = {
      type: "run.retired",
      runId: run.id,
      cartId: run.id.startsWith("run:") ? run.id.slice(4) : run.id,
      market: run.market,
      buyerId: this.state.buyerId ?? "buyer:anonymous",
      runnerId: archiveRunnerId,
      status: run.status,
      ...(run.kind ? { runKind: run.kind } : {}),
      ...(this.state.runnerKind ? { runnerKind: this.state.runnerKind } : {}),
      ...(this.state.runnerPoolId ? { runnerPoolId: this.state.runnerPoolId } : {}),
      ...(this.state.recipient ? { recipient: this.state.recipient } : {}),
      ...(run.deliveryPricing ? { deliveryPricing: run.deliveryPricing } : {}),
      ...(run.musterPoint ? { musterPoint: run.musterPoint } : {}),
      floorRateKobo: run.floorRateKobo,
      delivery: run.delivery,
      stops: run.stops,
      ...(this.state.startedAt !== undefined ? { startedAt: this.state.startedAt } : {}),
      mode: input.mode,
      settlementLegs: outcome.sellers,
      runnerKobo: outcome.runnerKobo,
      platformKobo: outcome.platformKobo,
      buyerRefundKobo: outcome.buyerRefundKobo,
      platformLossKobo: outcome.platformLossKobo,
      ...(platformDeliveryPayable ? { platformDeliveryPayable } : {}),
      closedAt: now,
      // The durable evidence layer (ADR-0007): handoffs carry their signed
      // photo refs and scan/confirm timestamps into the archive snapshot.
      handoffs: this.wireHandoffs(),
      ...(this.state.disputed
        ? {
            dispute: {
              reason: this.state.disputeReason ?? "disputed",
              raisedByParticipantId: this.state.disputeRaisedByParticipantId ?? null,
              evidenceRefs: this.state.disputeEvidenceRefs ?? [],
            },
          }
        : {}),
      ...(this.state.requestId !== undefined ? { requestId: this.state.requestId } : {}),
    };
    if (expiredNotification) broadcast(this.ctx, this.env, expiredNotification);
    broadcast(this.ctx, this.env,released);
    const { recipient: _recipient, platformDeliveryPayable: _payable, ...participantRetirement } = retirementSnapshot;
    broadcast(this.ctx, this.env, participantRetirement);
    // Archive order matters: run.expired/run.retired precede settlement.released
    // so the live index, archive Run, and canonical Settlement commit together.
    await this.env.ARCHIVE_QUEUE.sendBatch([
      ...(expiredNotification ? [{ body: serializeEvent(expiredNotification) }] : []),
      { body: serializeEvent(retirementSnapshot) },
      { body: serializeSettlementArchive(released, input, outcome, platformDeliveryPayable) },
    ]);
    if (this.state.runnerId) await this.releaseRunnerAssignment(run, this.state.runnerId, input.mode === "completed");
    await this.ctx.storage.deleteAll();
    return jsonResponse(released);
  }

  /**
   * The wire handoff: the live status plus the evidence layer (ADR-0007) —
   * the runner's photo reference and the scan/confirm timestamps — so every
   * counterparty (seller at pickup, buyer at delivery) can SEE the evidence
   * while deciding whether to confirm or dispute. `awaitingPhoto` marks a
   * handoff past its auto-confirm deadline with no photo yet (photo-required
   * confirm, ADR-0019 as amended). All fields additive.
   */
  private wireHandoffs(): RunHandoff[] {
    const now = this.now();
    return this.state.handoffs.map((handoff) => ({
      id: handoff.id,
      type: handoff.type,
      ...(handoff.storeId !== undefined ? { storeId: handoff.storeId } : {}),
      exchangePoint: handoff.exchangePointId,
      counterparty: handoff.counterparty,
      status: handoff.status,
      requestedAt: handoff.requestedAt,
      ...(handoff.photoCaptureRef !== undefined ? { photoCaptureRef: handoff.photoCaptureRef } : {}),
      ...(handoff.photoCapturedAt !== undefined ? { photoCapturedAt: handoff.photoCapturedAt } : {}),
      ...(handoff.scannedAt !== undefined ? { scannedAt: handoff.scannedAt } : {}),
      ...(handoff.confirmedAt !== undefined ? { confirmedAt: handoff.confirmedAt } : {}),
      ...(handoff.confirmedBy !== undefined ? { confirmedBy: handoff.confirmedBy } : {}),
      ...(handoff.autoConfirmed !== undefined ? { autoConfirmed: handoff.autoConfirmed } : {}),
      ...(handoff.type === "delivery" && this.state.deliveryCodeExpiresAt !== undefined ? { codeExpiresAt: this.state.deliveryCodeExpiresAt } : {}),
      ...(handoff.type === "pickup" && handoff.status === "pending" &&
      handoff.photoCaptureRef === undefined &&
      now >= handoff.requestedAt + HANDOFF_AUTO_CONFIRM_MS
        ? { awaitingPhoto: true }
        : {}),
    }));
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    handleWebSocketMessage(ws, message);
    this.telemetry.beat(this.env, this.ctx.id.name ?? "unknown", this.state.run?.market, true);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    handleWebSocketClose(ws, code, reason);
    this.telemetry.beat(this.env, this.ctx.id.name ?? "unknown", this.state.run?.market, true);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    handleWebSocketError(ws);
  }
}
