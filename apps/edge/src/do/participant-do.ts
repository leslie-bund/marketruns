import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { TelemetryReporter } from "./telemetry.js";
import type { Participant, ParticipantCapability, ParticipantOnboarded, ServerEvent } from "@market-runs/proto";
import {
  IdentityKycRequestSchema, IdentityProfileRequestSchema, NotificationSchema, ParticipantCapabilitySchema,
  ParticipantRoleSchema, type IdentityKycRequest, type IdentityProfileRequest, type NotificationCreated,
} from "@market-runs/proto";
import type { Env } from "../config/env.js";
import {
  acceptHibernatedWebSocket,
  broadcast,
  expectCommand,
  handleWebSocketClose,
  handleWebSocketError,
  handleWebSocketMessage,
  internalErrorGuard,
  isWebSocketUpgrade,
  jsonResponse,
  notFound,
  parseClientCommand,
  safeSend,
} from "./runtime/index.js";
import { STATE_KEY } from "./state.js";
import { devIdentityVerifier, hashIdDocument } from "../kyc/verifier.js";
import { canTransact, preverifiedTransactionsAllowed } from "../registry/index.js";

const CapabilityProjectionSchema = z.object({
  participantId: z.string().min(1),
  role: ParticipantRoleSchema,
  capabilities: z.array(ParticipantCapabilitySchema).min(1),
  allowSuspendedActiveRole: z.literal(true).optional(),
}).strict();

type CapabilityProjection = z.infer<typeof CapabilityProjectionSchema>;

/**
 * The Durable Object name for one participant's registry record. Every
 * ParticipantDO call site must key through this — the pre-rekey world
 * registry lived in a single object named "participants" (see below).
 */
export function participantObjectName(participantId: string): string {
  return `participant:${participantId}`;
}

/**
 * The pre-rekey single world registry. Dev-stage state only (ADR-0016):
 * GET reads fall back to it so participants onboarded before per-participant
 * keying stay readable; no writes ever target it again.
 */
export const LEGACY_REGISTRY_NAME = "participants";

/** The pre-rekey storage shape, kept only so the legacy object stays readable. */
interface LegacyRegistryState {
  participants: Participant[];
}

function asLegacyRegistry(stored: unknown): LegacyRegistryState | null {
  if (stored !== null && typeof stored === "object" && Array.isArray((stored as LegacyRegistryState).participants)) {
    return stored as LegacyRegistryState;
  }
  return null;
}

function withVerifiedCapabilities(participant: Participant, allowPreverified: boolean, at: number): Participant {
  if (!canTransact(participant.kycStatus, allowPreverified)) return participant;
  const capabilities = [...(participant.capabilities ?? [])];
  const ensure = (capability: ParticipantCapability["capability"]) => {
    if (capabilities.some((entry) => entry.capability === capability)) return;
    capabilities.push({
      participantId: participant.id,
      capability,
      admission: "admitted",
      ...(capability === "runner" ? { runnerKind: "gig" as const } : {}),
      createdAt: participant.createdAt,
      updatedAt: at,
    });
  };
  ensure("buyer");
  ensure(participant.role);
  return { ...participant, capabilities };
}

/**
 * One participant's registry record (ADR-0016 dev-stage home): onboarding,
 * KYC verification through the identity-verifier seam (ADR-0009), and the
 * joined-markets list.
 *
 * Keyed one object per participant (`participant:<participantId>`). The
 * single-object registry it replaces put every participant in one JSON blob
 * (O(N) read-modify-write per onboard/join, hard failure at the 2 MB DO
 * value limit around a few thousand participants) and parked the whole world
 * registry on the vendor KYC await. Per-participant keying makes onboarding
 * and joins O(1), and vendor KYC latency isolation is now per-participant:
 * the verifier await below stalls only the caller's own object.
 *
 * Storage shape: a single `Participant` under STATE_KEY. One legacy shape is
 * recognised on reads — the pre-rekey `{ participants: [...] }` blob in the
 * object named "participants" — so dev state onboarded before the rekey
 * stays readable without a migration script (clean break per ADR-0016;
 * Postgres-anchoring remains deferred to the auth/KYC decision block).
 */
export class ParticipantDO extends DurableObject<Env> {
  private participant: Participant | null = null;
  private legacy: LegacyRegistryState | null = null;
  private telemetry: TelemetryReporter;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.telemetry = new TelemetryReporter(ctx, "ParticipantDO");
  }

  async fetch(request: Request): Promise<Response> {
    // Doctrine: load state from storage at the start of every fetch.
    const stored = await this.ctx.storage.get<unknown>(STATE_KEY);
    this.legacy = asLegacyRegistry(stored);
    this.participant = this.legacy === null ? ((stored as Participant | undefined) ?? null) : null;
    const url = new URL(request.url);
    const path = url.pathname.endsWith("/") && url.pathname.length > 1 ? url.pathname.slice(0, -1) : url.pathname;

    const objectName = this.ctx.id.name ?? "unknown";
    this.telemetry.beat(this.env, objectName);
    if (isWebSocketUpgrade(request)) return acceptHibernatedWebSocket(this.ctx, request);
    if (request.method === "GET" && path === "/ops/telemetry") return this.telemetry.snapshot(this.env, objectName);

    if (request.method === "POST" && path === "/onboard") {
      const parsed = await parseClientCommand(request);
      const command = expectCommand(parsed, "participant.onboarded");
      if (command instanceof Response) return command;
      return internalErrorGuard(() => this.onboard(command));
    }
    if (request.method === "POST" && path === "/kyc") {
      const parsed = IdentityKycRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return jsonResponse({ error: "invalid-request", message: "identity KYC reconciliation failed schema validation" }, 400);
      return internalErrorGuard(() => this.reconcileKyc(parsed.data));
    }
    if (request.method === "POST" && path === "/profile") {
      const parsed = IdentityProfileRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return jsonResponse({ error: "invalid-request", message: "identity profile reconciliation failed schema validation" }, 400);
      return internalErrorGuard(() => this.reconcileProfile(parsed.data));
    }
    if (request.method === "POST" && path === "/capabilities") {
      const parsed = CapabilityProjectionSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return jsonResponse({ error: "invalid-request", message: "capability projection failed schema validation" }, 400);
      return internalErrorGuard(() => this.replaceCapabilities(parsed.data));
    }
    if (request.method === "POST" && path === "/join") {
      const parsed = await parseClientCommand(request);
      const command = expectCommand(parsed, "market.joined");
      if (command instanceof Response) return command;
      return internalErrorGuard(() => this.join(command.market, command.participantId));
    }
    if (request.method === "POST" && path === "/notify") {
      let body: unknown;
      try { body = await request.json(); } catch { return jsonResponse({ delivered: 0 }); }
      const parsed = NotificationSchema.safeParse(body);
      if (!parsed.success) return notFound("notification failed validation");
      const frame: NotificationCreated = { type: "notification.created", notification: parsed.data };
      const payload = JSON.stringify(frame);
      let delivered = 0;
      for (const socket of this.ctx.getWebSockets()) {
        safeSend(socket, payload);
        delivered += 1;
      }
      return jsonResponse({ delivered });
    }
    if (request.method === "GET" && path.startsWith("/participant/")) {
      const id = decodeURIComponent(path.slice("/participant/".length));
      const participant =
        this.participant !== null && this.participant.id === id
          ? this.participant
          : (this.legacy?.participants.find((candidate) => candidate.id === id) ?? null);
      if (!participant) return notFound("participant is unknown");
      return jsonResponse({ participant });
    }
    return notFound(`ParticipantDO route not found: ${request.method} ${path}`);
  }

  /** Create one identity; only the same pending document may retry verification. */
  private async onboard(command: ParticipantOnboarded): Promise<Response> {
    const idDocumentSecret = this.env.ID_DOCUMENT_HMAC_SECRET ??
      (this.env.ALLOW_HEADER_AUTH === "true" ? "market-runs-dev-document-hmac-key" : undefined);
    if (!idDocumentSecret) {
      return jsonResponse(
        { error: "participant-document-auth-unconfigured", message: "ID_DOCUMENT_HMAC_SECRET is required" },
        503,
      );
    }
    const idDocumentHash = await hashIdDocument(command.idDocument, idDocumentSecret);
    const existing = this.participant;
    if (existing && (
      existing.kycStatus !== "pending" ||
      existing.role !== command.role ||
      existing.idDocumentType !== command.idDocumentType ||
      existing.idDocumentHash !== idDocumentHash ||
      !existing.markets.includes(command.market)
    )) {
      return jsonResponse({ error: "participant-exists", message: "participant onboarding has already been recorded" }, 409);
    }

    // Only this participant's object waits on the verifier. Shape checks are
    // preverification only in explicit staging; real KYC remains pending.
    const kycStatus = await devIdentityVerifier.verify({
      participantId: command.participantId,
      idDocumentType: command.idDocumentType,
      idDocument: command.idDocument,
    }, preverifiedTransactionsAllowed(this.env));

    const participant: Participant = existing ?? {
      id: command.participantId,
      role: command.role,
      displayName: command.displayName,
      email: command.email,
      kycStatus,
      idDocumentType: command.idDocumentType,
      idDocumentHash,
      consentAt: command.consentAt,
      consentVersion: command.consentVersion,
      consumerPolicyAcceptedAt: Date.now(),
      consumerPolicyVersion: command.consumerPolicyVersion,
      markets: [command.market],
      createdAt: Date.now(),
    };
    participant.kycStatus = kycStatus;
    const recorded = withVerifiedCapabilities(participant, preverifiedTransactionsAllowed(this.env), Date.now());
    await this.ctx.storage.put(STATE_KEY, recorded);
    this.participant = recorded;

    const event: ServerEvent = { type: "participant.recorded", participant: recorded };
    broadcast(this.ctx, this.env,event);
    return jsonResponse(event);
  }

  /** Reconcile completed identity KYC without replacing any other participant field. */
  private async reconcileKyc(input: IdentityKycRequest): Promise<Response> {
    const current = this.participant;
    if (!current || current.id !== input.participantId) return notFound(`participant ${input.participantId} is unknown`);
    const verifiedLegalName = current.verifiedLegalName ?? input.verifiedLegalName ?? undefined;
    const participant = withVerifiedCapabilities({
      ...current,
      kycStatus: "verified",
      ...(verifiedLegalName === undefined ? {} : { verifiedLegalName }),
    }, preverifiedTransactionsAllowed(this.env), Date.now());
    await this.ctx.storage.put(STATE_KEY, participant);
    this.participant = participant;
    const event: ServerEvent = { type: "participant.recorded", participant };
    broadcast(this.ctx, this.env, event);
    return jsonResponse(event);
  }

  private async replaceCapabilities(input: CapabilityProjection): Promise<Response> {
    const current = this.participant;
    if (!current || current.id !== input.participantId) return notFound(`participant ${input.participantId} is unknown`);
    if (!canTransact(current.kycStatus, preverifiedTransactionsAllowed(this.env))) {
      return jsonResponse({ error: "kyc-required", message: "verified identity is required before selecting a capability" }, 403);
    }
    if (input.capabilities.some((capability) => capability.participantId !== current.id)) {
      return jsonResponse({ error: "forbidden", message: "capability projection cannot cross participant identities" }, 403);
    }
    const active = input.capabilities.find((capability) => capability.capability === input.role);
    if (!active || active.admission !== "admitted" || (active.suspendedAt != null && !input.allowSuspendedActiveRole)) {
      return jsonResponse({ error: "capability-unavailable", message: "the selected capability is not admitted and active" }, 403);
    }
    const participant: Participant = { ...current, role: input.role, capabilities: input.capabilities };
    await this.ctx.storage.put(STATE_KEY, participant);
    this.participant = participant;
    const event: ServerEvent = { type: "participant.recorded", participant };
    broadcast(this.ctx, this.env, event);
    return jsonResponse(event);
  }

  private async reconcileProfile(input: IdentityProfileRequest): Promise<Response> {
    const current = this.participant;
    if (!current || current.id !== input.participantId) return notFound(`participant ${input.participantId} is unknown`);
    const participant: Participant = { ...current, displayName: input.displayName };
    await this.ctx.storage.put(STATE_KEY, participant);
    this.participant = participant;
    const event: ServerEvent = { type: "participant.recorded", participant };
    broadcast(this.ctx, this.env, event);
    return jsonResponse(event);
  }

  /** Join another market (idempotent per participant). */
  private async join(market: string, participantId: string): Promise<Response> {
    if (!this.participant || this.participant.id !== participantId) {
      return notFound(`participant ${participantId} is unknown`);
    }
    if (!this.participant.markets.includes(market)) {
      this.participant.markets.push(market);
      await this.ctx.storage.put(STATE_KEY, this.participant);
    }
    const event: ServerEvent = { type: "participant.recorded", participant: this.participant };
    broadcast(this.ctx, this.env,event);
    return jsonResponse(event);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    handleWebSocketMessage(ws, message);
    this.telemetry.beat(this.env, this.ctx.id.name ?? "unknown", undefined, true);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    handleWebSocketClose(ws, code, reason);
    this.telemetry.beat(this.env, this.ctx.id.name ?? "unknown", undefined, true);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    handleWebSocketError(ws);
  }
}
