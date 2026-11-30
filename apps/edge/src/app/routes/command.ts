import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import {
  EnrollmentProofResponseSchema, InternalRunnerApplicationSchema, MobilityVerificationSchema, ParticipantCapabilityKindSchema,
  ParticipantCapabilitySwitchRequestSchema, ParticipantRecordedSchema, ParticipantRoleSchema, ParticipantSelfSchema,
  RunnerKindSchema, RunnerReferralCodeSchema, SessionSchema, TransportModeSchema, type MarketJoined, type MobilityVerification,
  type Participant, type ParticipantCapability, type ParticipantCapabilityHistory, type ParticipantOnboarded,
  type ParticipantRecorded, type Session,
} from "@market-runs/proto";
import type { Env } from "../../config/env.js";
import { errorResponse, internalErrorGuard, jsonResponse, parseClientCommand } from "../../do/runtime/index.js";
import { participantObjectName } from "../../do/participant-do.js";
import { internalPost } from "../../do/transport.js";
import { correlationHeaders } from "../middleware/request-id.js";
import { requireTransactionRole, requireVerifiedParticipant } from "../middleware/participant.js";
import { canTransact, coreRegistry, preverifiedTransactionsAllowed } from "../../registry/index.js";
import type { CoreRegistry } from "../../registry/index.js";
import { requireOpsRole } from "../../ops-console/auth.js";
import { recordStoreRegistration } from "./store-governance.js";
import { approvedInternalRunnerPool } from "../runner-work.js";
import { changeSellerSuspension } from "./store-governance-admin.js";

function identityHeaders(c: Context<{ Bindings: Env }>): Record<string, string> {
  const who = c.get("participant");
  return {
    "x-resolved-participant-id": who.id,
    "x-resolved-participant-role": who.role,
    "x-resolved-participant-source": who.source,
  };
}

async function knownMarket(c: Context<{ Bindings: Env }>, market: string): Promise<boolean> {
  const source = c.get("participant").source;
  if (source === "header" || source === "anonymous") return true; // legacy dev fixtures create ad-hoc zones
  const markets = await coreRegistry(c.env).listMarkets();
  return markets.some((entry) => entry.id.toLowerCase() === market.toLowerCase());
}

async function enrollmentProof(env: Env, recorded: ParticipantRecorded): Promise<string | Response> {
  const { participant } = recorded;
  if (participant.kycStatus !== "verified" && participant.kycStatus !== "preverified" && participant.kycStatus !== "pending") return "";
  try {
    const target = new URL("/auth/enrollment-proof", env.IDENTITY_URL ?? "http://localhost:8789");
    const init = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(env.IDENTITY_INTERNAL_TOKEN ? { "x-identity-internal": env.IDENTITY_INTERNAL_TOKEN } : {}),
      },
      body: JSON.stringify({
        participantId: participant.id,
        role: participant.role,
        displayName: participant.displayName,
        kycStatus: participant.kycStatus,
      }),
    };
    const response = env.IDENTITY_SERVICE ? await env.IDENTITY_SERVICE.fetch(target, init) : await fetch(target, init);
    if (!response.ok) return errorResponse(502, "identity-unavailable", "identity enrollment proof could not be issued");
    const parsed = EnrollmentProofResponseSchema.safeParse(await response.json());
    if (!parsed.success || parsed.data.participantId !== participant.id) {
      return errorResponse(502, "bad-identity-response", "identity enrollment proof response was invalid");
    }
    return parsed.data.enrollmentProof;
  } catch {
    return errorResponse(502, "identity-unavailable", "identity enrollment proof could not be issued");
  }
}

const CapabilityActivationSchema = z.object({
  participantId: z.string().min(1).max(128),
  capability: ParticipantCapabilityKindSchema,
  marketId: z.string().min(1),
  runnerKind: RunnerKindSchema.optional(),
  transportMode: TransportModeSchema.optional(),
  internalRunnerPoolId: z.string().min(1).optional(),
  referralCode: RunnerReferralCodeSchema.shape.code.optional(),
  referrerRunnerId: z.string().min(1).optional(),
}).strict().superRefine((input, context) => {
  if (input.capability === "runner" && !input.transportMode) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Runner activation requires a transport mode" });
  }
  if (input.capability !== "runner" && (input.runnerKind || input.transportMode)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Runner fields require the Runner capability" });
  }
  if (input.capability !== "seller" && (input.referralCode || input.referrerRunnerId)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "referral attribution is only for Seller activation" });
  }
  if ((input.referralCode === undefined) !== (input.referrerRunnerId === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "referral code and referring Runner are required together" });
  }
});

const RunnerReferralCodeRequestSchema = z.object({ marketId: z.string().min(1) }).strict();
const SuspensionRequestSchema = z.object({ reason: z.string().trim().min(1).max(500) }).strict();
const MobilityReviewSchema = z.object({
  transportMode: TransportModeSchema,
  status: z.enum(["approved", "rejected", "revoked"]),
  evidenceRefs: z.array(z.string().min(1)).max(100).default([]),
  revalidationDueAt: z.number().int().nonnegative().optional(),
}).strict();
const MobilitySubmissionSchema = z.object({
  marketId: z.string().min(1),
  transportMode: TransportModeSchema,
  evidenceRefs: z.array(z.string().trim().min(1).max(2048)).min(1).max(100),
}).strict();
const InternalRunnerApplicationInput = z.object({
  applicationId: z.string().trim().min(1).max(200).optional(),
  marketId: z.string().min(1),
  riderAssociationId: z.string().min(1),
  evidenceRefs: z.array(z.string().trim().min(1).max(2048)).min(1).max(100),
}).strict();
const CapabilityAdmissionReviewSchema = z.object({
  admission: z.enum(["admitted", "rejected"]),
  marketId: z.string().min(1).optional(),
  reason: z.string().trim().min(1).max(500).optional(),
}).strict();

type EdgeContext = Context<{ Bindings: Env }>;

async function requireCapabilityChangeRole(c: EdgeContext, next: () => Promise<void>) {
  return requireOpsRole(c.req.param("capability") === "seller" ? "admin" : "operator")(c, next);
}

function activeCapability(capabilities: ParticipantCapability[], kind: ParticipantCapability["capability"]): ParticipantCapability | null {
  const capability = capabilities.find((entry) => entry.capability === kind);
  return capability?.admission === "admitted" && capability.suspendedAt == null ? capability : null;
}

async function appendCapabilityHistory(
  registry: CoreRegistry,
  participantId: string,
  capability: ParticipantCapability["capability"],
  action: ParticipantCapabilityHistory["action"],
  actorId: string,
  occurredAt: number,
  reason?: string,
): Promise<void> {
  await registry.appendParticipantCapabilityHistory({
    id: `capability-history:${participantId}:${capability}:${action}:${occurredAt}`,
    participantId, capability, action, actorId, ...(reason ? { reason } : {}), occurredAt,
  });
}

export async function recordCapabilityAdmissions(registry: CoreRegistry, participant: Participant): Promise<void> {
  const history = await registry.participantCapabilityHistory(participant.id);
  for (const capability of participant.capabilities ?? []) {
    if (capability.admission !== "admitted" || history.some((entry) => entry.capability === capability.capability && entry.action === "admitted")) continue;
    await appendCapabilityHistory(registry, participant.id, capability.capability, "admitted", participant.id, capability.updatedAt);
  }
}

async function approvedInternalPool(registry: CoreRegistry, participantId: string, marketId: string) {
  return approvedInternalRunnerPool(registry, participantId, marketId);
}

async function validateSwitch(
  registry: CoreRegistry,
  profile: Participant,
  from: "seller" | "runner",
  to: "seller" | "runner",
  marketId: string,
  poolId: string,
): Promise<Response | null> {
  const capabilities = profile.capabilities ?? [];
  if (profile.role !== from || !activeCapability(capabilities, from) || !activeCapability(capabilities, to)) {
    return errorResponse(403, "capability-switch-unavailable", "both current and target capabilities must be admitted and unsuspended");
  }
  const runner = capabilities.find((entry) => entry.capability === "runner");
  const pool = runner?.runnerKind === "internal" ? await approvedInternalPool(registry, profile.id, marketId) : null;
  if (!pool || pool.id !== poolId) {
    return errorResponse(403, "internal-runner-pool-required", "Seller and Runner switching requires the named active approved Internal Runner Pool");
  }
  return null;
}

async function saveCapabilityProjection(
  c: EdgeContext,
  profile: Participant,
  role: Participant["role"],
  capabilities: ParticipantCapability[],
  allowSuspendedActiveRole = false,
): Promise<Participant | Response> {
  const response = await c.env.PARTICIPANT_DO.get(
    c.env.PARTICIPANT_DO.idFromName(participantObjectName(profile.id)),
  ).fetch(internalPost("/capabilities", {
    participantId: profile.id, role, capabilities, ...(allowSuspendedActiveRole ? { allowSuspendedActiveRole: true as const } : {}),
  }, correlationHeaders(c)));
  if (!response.ok) return response;
  const recorded = ParticipantRecordedSchema.parse(await response.json());
  await coreRegistry(c.env).saveParticipant(recorded.participant);
  return recorded.participant;
}

async function capabilitySession(env: Env, participantId: string, role: Participant["role"]): Promise<Session | Response> {
  try {
    const target = new URL("/internal/capability-session", env.IDENTITY_URL ?? "http://localhost:8789");
    const response = env.IDENTITY_SERVICE ? await env.IDENTITY_SERVICE.fetch(target, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(env.IDENTITY_INTERNAL_TOKEN ? { "x-identity-internal": env.IDENTITY_INTERNAL_TOKEN } : {}),
      },
      body: JSON.stringify({ participantId, role }),
    }) : await fetch(target, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(env.IDENTITY_INTERNAL_TOKEN ? { "x-identity-internal": env.IDENTITY_INTERNAL_TOKEN } : {}),
      },
      body: JSON.stringify({ participantId, role }),
    });
    if (!response.ok) return errorResponse(502, "identity-unavailable", "selected capability session could not be issued");
    const parsed = z.object({ session: SessionSchema }).safeParse(await response.json());
    if (!parsed.success) return errorResponse(502, "bad-identity-response", "selected capability session response was invalid");
    return parsed.data.session;
  } catch {
    return errorResponse(502, "identity-unavailable", "selected capability session could not be issued");
  }
}

function selectedCapabilityResponse(
  participant: Participant,
  session: Session | null,
): Response {
  return jsonResponse({
    type: "participant.capability-selected",
    participant: ParticipantSelfSchema.parse(participant),
    ...(session ? { session } : {}),
  });
}

async function mobilityForActivation(
  registry: CoreRegistry,
  participantId: string,
  marketId: string,
  transportMode: NonNullable<z.infer<typeof CapabilityActivationSchema>["transportMode"]>,
  at: number,
): Promise<MobilityVerification> {
  const existing = await registry.mobilityVerification(participantId);
  const required = (await registry.transportVerificationPolicies(marketId))
    .find((policy) => policy.transportMode === transportMode)?.requiresMobilityVerification ?? false;
  if (existing?.transportMode === transportMode) {
    if (!required && existing.status === "not-required") return existing;
    if (required && existing.status !== "not-required") return existing;
  }
  return MobilityVerificationSchema.parse({
    participantId, transportMode, status: required ? "pending" : "not-required", evidenceRefs: [], updatedAt: at,
    ...(existing?.transportMode === transportMode ? { submittedAt: existing.submittedAt } : {}),
  });
}

async function attributeSellerReferral(
  registry: CoreRegistry,
  sellerId: string,
  marketId: string,
  input: { referralCode: string; referrerRunnerId: string },
  at: number,
): Promise<Response | null> {
  if (sellerId === input.referrerRunnerId) return errorResponse(409, "self-referral", "Self-referral is invalid");
  const referrer = await registry.participant(input.referrerRunnerId);
  const runner = referrer?.capabilities?.find((entry) => entry.capability === "runner");
  if (!referrer || !canTransact(referrer.kycStatus, false) || runner?.runnerKind !== "internal" || !activeCapability(referrer.capabilities ?? [], "runner") ||
      !(await approvedInternalPool(registry, referrer.id, marketId))) {
    return errorResponse(400, "invalid-referral", "the referral must identify a verified active Internal Runner in this Market");
  }
  const issued = await registry.runnerReferralCode(input.referralCode);
  if (issued?.runnerId !== input.referrerRunnerId) {
    return errorResponse(400, "invalid-referral", "the Runner Referral Code does not belong to the referring Runner");
  }
  const existing = await registry.sellerReferral(sellerId);
  if (existing) {
    return existing.referrerRunnerId === input.referrerRunnerId && existing.referralCode === input.referralCode
      ? null
      : errorResponse(409, "referral-already-attributed", "Seller referral attribution is write-once");
  }
  try {
    await registry.attributeSellerReferral({
      sellerParticipantId: sellerId, referrerRunnerId: input.referrerRunnerId, referralCode: input.referralCode, attributedAt: at,
    });
    return null;
  } catch (error) {
    if (error instanceof Error && error.message.includes("write-once")) {
      return errorResponse(409, "referral-already-attributed", "Seller referral attribution is write-once");
    }
    throw error;
  }
}

async function runnerReferralCode(c: EdgeContext, issue: boolean): Promise<Response> {
  const participantId = decodeURIComponent(c.req.param("participantId") ?? "");
  const who = c.get("participant");
  if (who.source === "anonymous" || who.source === "unauthenticated") return errorResponse(401, "unauthorized", "a participant identity is required");
  if (who.id !== participantId) return errorResponse(403, "forbidden", "Runner Referral Codes are self-only");
  const denied = await requireVerifiedParticipant(c);
  if (denied) return denied;
  const parsed = RunnerReferralCodeRequestSchema.safeParse(issue ? await c.req.json().catch(() => null) : c.req.query());
  if (!parsed.success) return errorResponse(400, "invalid-request", "Runner Referral Code requires a Market");
  if (!(await knownMarket(c, parsed.data.marketId))) return errorResponse(404, "unknown-market", `market ${parsed.data.marketId} is not registered`);
  const registry = coreRegistry(c.env);
  const profile = await registry.participant(participantId);
  if (!profile || !canTransact(profile.kycStatus, preverifiedTransactionsAllowed(c.env)) ||
      !activeCapability(profile.capabilities ?? [], "runner") ||
      profile.capabilities?.find((entry) => entry.capability === "runner")?.runnerKind !== "internal" ||
      !(await approvedInternalPool(registry, participantId, parsed.data.marketId))) {
    return errorResponse(403, "referral-code-unavailable", "an eligible active Internal Runner is required");
  }
  const referralCode = issue
    ? await registry.issueRunnerReferralCode(participantId, Date.now())
    : await registry.runnerReferralCodeForRunner(participantId);
  if (!referralCode) return errorResponse(404, "referral-code-not-issued", "no Runner Referral Code has been issued");
  return jsonResponse({ referralCode });
}

async function activateCapability(c: EdgeContext): Promise<Response> {
  const parsed = CapabilityActivationSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return errorResponse(400, "invalid-request", "capability activation failed schema validation");
  const input = parsed.data;
  const who = c.get("participant");
  if (who.source === "anonymous" || who.source === "unauthenticated") return errorResponse(401, "unauthorized", "a participant identity is required");
  if (who.id !== input.participantId) return errorResponse(403, "forbidden", "participants may activate only their own capabilities");
  if (who.role !== "buyer" && who.role !== "seller" && who.role !== "runner") return errorResponse(403, "forbidden", "participant role cannot select a capability");
  const denied = await requireVerifiedParticipant(c);
  if (denied) return denied;
  if (!(await knownMarket(c, input.marketId))) return errorResponse(404, "unknown-market", `market ${input.marketId} is not registered`);
  const registry = coreRegistry(c.env);
  const profile = await registry.participant(input.participantId);
  if (!profile) return errorResponse(404, "not-found", "participant is unknown");
  if (!canTransact(profile.kycStatus, preverifiedTransactionsAllowed(c.env))) {
    return errorResponse(403, "kyc-required", "verified identity is required before capability activation");
  }
  const at = Date.now();
  const capabilities = [...(profile.capabilities ?? [])];
  if (profile.capabilities === undefined) {
    const legacyRunnerKind = profile.role === "runner" && await registry.isInternalRunner(input.marketId, profile.id) ? "internal" as const : "gig" as const;
    capabilities.push({
      participantId: profile.id, capability: profile.role, admission: "admitted",
      ...(profile.role === "runner" ? { runnerKind: legacyRunnerKind } : {}), createdAt: profile.createdAt, updatedAt: at,
    });
  }
  if (!capabilities.some((entry) => entry.capability === "buyer")) {
    capabilities.push({ participantId: profile.id, capability: "buyer", admission: "admitted", createdAt: profile.createdAt, updatedAt: at });
  }
  let current = capabilities.find((entry) => entry.capability === input.capability);
  if (current?.suspendedAt != null) return errorResponse(403, "capability-suspended", "a suspended capability cannot be activated");
  if (current?.admission === "rejected") return errorResponse(403, "capability-admission-required", "a rejected capability requires a new reviewed admission");
  const previousRunnerKind = current?.runnerKind;
  if (input.capability === "runner") {
    const runnerKind = input.runnerKind ?? current?.runnerKind ?? "gig";
    if (runnerKind === "internal" && !(await approvedInternalPool(registry, profile.id, input.marketId))) {
      return errorResponse(403, "internal-runner-admission-required", "approved application, contracted association, and approved active pool membership are required");
    }
    const updated: ParticipantCapability = {
      participantId: profile.id, capability: "runner", admission: "admitted", runnerKind,
      createdAt: current?.createdAt ?? at, updatedAt: at,
    };
    capabilities.splice(current ? capabilities.indexOf(current) : capabilities.length, current ? 1 : 0, updated);
    current = updated;
  } else {
    const updated: ParticipantCapability = {
      participantId: profile.id, capability: input.capability, admission: "admitted",
      createdAt: current?.createdAt ?? at, updatedAt: current?.admission === "admitted" ? current.updatedAt : at,
    };
    capabilities.splice(current ? capabilities.indexOf(current) : capabilities.length, current ? 1 : 0, updated);
    current = updated;
  }
  if ((profile.role === "seller" && input.capability === "runner") || (profile.role === "runner" && input.capability === "seller")) {
    if (!input.internalRunnerPoolId) return errorResponse(400, "invalid-request", "Seller and Runner switching requires internalRunnerPoolId");
    const refused = await validateSwitch(registry, { ...profile, capabilities }, profile.role, input.capability, input.marketId, input.internalRunnerPoolId);
    if (refused) return refused;
  }
  if (input.capability === "runner") {
    await registry.saveMobilityVerification(await mobilityForActivation(registry, profile.id, input.marketId, input.transportMode!, at));
  }
  if (input.capability === "seller" && input.referralCode && input.referrerRunnerId) {
    const refused = await attributeSellerReferral(registry, profile.id, input.marketId, {
      referralCode: input.referralCode, referrerRunnerId: input.referrerRunnerId,
    }, at);
    if (refused) return refused;
  }
  const session = who.source === "session" ? await capabilitySession(c.env, profile.id, input.capability) : null;
  if (session instanceof Response) return session;
  const participant = await saveCapabilityProjection(c, profile, input.capability, capabilities);
  if (participant instanceof Response) {
    if (session) await capabilitySession(c.env, profile.id, profile.role).catch(() => "");
    return participant;
  }
  await recordCapabilityAdmissions(registry, participant);
  if (input.capability === "runner" && previousRunnerKind && previousRunnerKind !== current.runnerKind) {
    await appendCapabilityHistory(registry, profile.id, "runner", "runner-kind-changed", who.id, at, `Runner kind changed to ${current.runnerKind}`);
  }
  return selectedCapabilityResponse(participant, session);
}

async function switchCapability(c: EdgeContext): Promise<Response> {
  const parsed = ParticipantCapabilitySwitchRequestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return errorResponse(400, "invalid-request", "capability switch failed schema validation");
  const input = parsed.data;
  const who = c.get("participant");
  if (who.source === "anonymous" || who.source === "unauthenticated") return errorResponse(401, "unauthorized", "a participant identity is required");
  if (who.id !== input.participantId || who.role !== input.from) return errorResponse(403, "forbidden", "capability switch must match the resolved caller and current role");
  const denied = await requireTransactionRole(c, input.from);
  if (denied) return denied;
  if (!(await knownMarket(c, input.marketId))) return errorResponse(404, "unknown-market", `market ${input.marketId} is not registered`);
  const registry = coreRegistry(c.env);
  const profile = await registry.participant(input.participantId);
  if (!profile) return errorResponse(404, "not-found", "participant is unknown");
  const refused = await validateSwitch(registry, profile, input.from, input.to, input.marketId, input.internalRunnerPoolId);
  if (refused) return refused;
  const session = who.source === "session" ? await capabilitySession(c.env, profile.id, input.to) : null;
  if (session instanceof Response) return session;
  const participant = await saveCapabilityProjection(c, profile, input.to, profile.capabilities ?? []);
  if (participant instanceof Response) {
    if (session) await capabilitySession(c.env, profile.id, profile.role).catch(() => "");
    return participant;
  }
  return selectedCapabilityResponse(participant, session);
}

function participantMobilityView(verification: MobilityVerification) {
  return {
    participantId: verification.participantId,
    transportMode: verification.transportMode,
    status: verification.status,
    submittedAt: verification.submittedAt ?? null,
    revalidationDueAt: verification.revalidationDueAt ?? null,
    updatedAt: verification.updatedAt,
  };
}

async function submitMobilityVerification(c: EdgeContext, revalidation: boolean): Promise<Response> {
  const participantId = decodeURIComponent(c.req.param("participantId") ?? "");
  const who = c.get("participant");
  if (who.source === "anonymous" || who.source === "unauthenticated") return errorResponse(401, "unauthorized", "a participant identity is required");
  if (who.id !== participantId) return errorResponse(403, "forbidden", "Mobility Verification evidence is self-only");
  const denied = await requireVerifiedParticipant(c);
  if (denied) return denied;
  const input = MobilitySubmissionSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return errorResponse(400, "invalid-request", "Mobility Verification evidence failed schema validation");
  if (!(await knownMarket(c, input.data.marketId))) return errorResponse(404, "unknown-market", `market ${input.data.marketId} is not registered`);
  const registry = coreRegistry(c.env);
  const profile = await registry.participant(participantId);
  if (!profile) return errorResponse(404, "not-found", "participant is unknown");
  const runner = (profile.capabilities ?? await registry.participantCapabilities(participantId))
    .find((entry) => entry.capability === "runner");
  if (runner && (runner.admission !== "admitted" || runner.suspendedAt != null)) {
    return errorResponse(403, "capability-admission-required", "an admitted, active Runner capability is required");
  }
  if (!runner && profile.role !== "runner") return errorResponse(403, "capability-admission-required", "an admitted Runner capability is required");
  const required = (await registry.transportVerificationPolicies(input.data.marketId))
    .find((policy) => policy.transportMode === input.data.transportMode)?.requiresMobilityVerification === true;
  if (!required) return errorResponse(409, "mobility-verification-not-required", "this transport mode does not require Mobility Verification in the Market");
  const existing = await registry.mobilityVerification(participantId);
  if (existing && existing.transportMode !== input.data.transportMode) {
    return errorResponse(409, "transport-mode-change-required", "select the new transport mode before submitting its evidence");
  }
  if (revalidation && (!existing?.submittedAt || existing.status === "not-required")) {
    return errorResponse(409, "mobility-submission-required", "submit initial Mobility Verification evidence before revalidation");
  }
  const evidenceRefs = [...new Set(input.data.evidenceRefs)];
  if (!revalidation && existing?.status === "approved") {
    return errorResponse(409, "mobility-revalidation-required", "use the revalidation endpoint for an approved Mobility Verification");
  }
  if (existing?.status === "pending" && existing.submittedAt &&
      JSON.stringify(existing.evidenceRefs) === JSON.stringify(evidenceRefs)) {
    return jsonResponse({ mobilityVerification: participantMobilityView(existing) });
  }
  const at = Date.now();
  const verification = MobilityVerificationSchema.parse({
    participantId,
    transportMode: input.data.transportMode,
    status: "pending",
    evidenceRefs,
    submittedAt: at,
    reviewedBy: null,
    reviewedAt: null,
    revalidationDueAt: null,
    updatedAt: at,
  });
  await registry.saveMobilityVerification(verification);
  await registry.appendGovernanceAudit({
    id: `governance:${crypto.randomUUID()}`,
    actorId: participantId,
    entityType: "mobility-verification",
    entityId: participantId,
    action: revalidation ? "mobility.revalidation-submitted" : "mobility.evidence-submitted",
    evidenceRefs,
    metadata: { marketId: input.data.marketId, transportMode: input.data.transportMode },
    occurredAt: at,
  });
  return jsonResponse({ mobilityVerification: participantMobilityView(verification) });
}

export function participantInternalRunnerApplicationRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.post("/", async (c) => {
    const participantId = decodeURIComponent(c.req.param("participantId") ?? "");
    const who = c.get("participant");
    if (who.source === "anonymous" || who.source === "unauthenticated") return errorResponse(401, "unauthorized", "a participant identity is required");
    if (who.id !== participantId) return errorResponse(403, "forbidden", "Internal Runner Applications are self-only");
    const denied = await requireVerifiedParticipant(c);
    if (denied) return denied;
    const input = InternalRunnerApplicationInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return errorResponse(400, "invalid-request", "Internal Runner Application failed schema validation", { issues: input.error.issues });
    if (!(await knownMarket(c, input.data.marketId))) return errorResponse(404, "unknown-market", `market ${input.data.marketId} is not registered`);
    const registry = coreRegistry(c.env);
    const profile = await registry.participant(participantId);
    if (!profile?.markets.some((market) => market.toLowerCase() === input.data.marketId.toLowerCase())) {
      return errorResponse(409, "runner-market-membership-required", "join the application Market before requesting Internal Runner review");
    }
    const association = await registry.riderAssociation(input.data.riderAssociationId);
    if (association?.status !== "contracted") return errorResponse(409, "rider-association-not-contracted", "a contracted Rider Association is required");
    const evidenceRefs = [...new Set(input.data.evidenceRefs)];
    const id = input.data.applicationId ?? `application:${crypto.randomUUID()}`;
    const existing = input.data.applicationId
      ? await registry.internalRunnerApplication(id)
      : (await registry.listInternalRunnerApplications(input.data.marketId)).find((entry) => entry.participantId === participantId && entry.status === "pending");
    if (existing) {
      if (existing.status === "pending" && existing.participantId === participantId && existing.marketId === input.data.marketId &&
          existing.riderAssociationId === input.data.riderAssociationId && JSON.stringify(existing.evidenceRefs) === JSON.stringify(evidenceRefs)) {
        return jsonResponse({ application: existing });
      }
      return errorResponse(409, "application-conflict", "Internal Runner Application ids and pending submissions are not replaceable");
    }
    const at = Date.now();
    const application = InternalRunnerApplicationSchema.parse({
      id, participantId, riderAssociationId: input.data.riderAssociationId, marketId: input.data.marketId,
      status: "pending", evidenceRefs, submittedAt: at,
    });
    await registry.saveInternalRunnerApplication(application);
    await registry.appendGovernanceAudit({
      id: `governance:${crypto.randomUUID()}`, actorId: participantId, entityType: "internal-runner-application",
      entityId: id, action: "application.submitted", evidenceRefs,
      metadata: { marketId: input.data.marketId, riderAssociationId: input.data.riderAssociationId }, occurredAt: at,
    });
    return jsonResponse({ application }, 201);
  });
  app.get("/", async (c) => {
    const participantId = decodeURIComponent(c.req.param("participantId") ?? "");
    const who = c.get("participant");
    if (who.source === "anonymous" || who.source === "unauthenticated") return errorResponse(401, "unauthorized", "a participant identity is required");
    if (who.id !== participantId) return errorResponse(403, "forbidden", "Internal Runner Applications are self-only");
    const items = (await coreRegistry(c.env).listInternalRunnerApplications()).filter((entry) => entry.participantId === participantId);
    return jsonResponse({ items });
  });
  return app;
}

export function participantCapabilityRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.post("/activate", (c) => internalErrorGuard(() => activateCapability(c)));
  app.post("/switch", (c) => internalErrorGuard(() => switchCapability(c)));
  app.route("/:participantId/internal-runner-applications", participantInternalRunnerApplicationRoutes());
  app.get("/:participantId/referral-code", (c) => internalErrorGuard(() => runnerReferralCode(c, false)));
  app.post("/:participantId/referral-code", (c) => internalErrorGuard(() => runnerReferralCode(c, true)));
  app.post("/:participantId/mobility-verification/evidence", (c) => internalErrorGuard(() => submitMobilityVerification(c, false)));
  app.post("/:participantId/mobility-verification/revalidation", (c) => internalErrorGuard(() => submitMobilityVerification(c, true)));
  app.get("/:participantId/history", async (c) => {
    const participantId = decodeURIComponent(c.req.param("participantId"));
    const who = c.get("participant");
    if (who.source === "anonymous" || who.source === "unauthenticated") return errorResponse(401, "unauthorized", "a participant identity is required");
    if (who.id !== participantId) return errorResponse(403, "forbidden", "capability history is self-only");
    const registry = coreRegistry(c.env);
    const [capabilities, history, mobility] = await Promise.all([
      registry.participantCapabilities(participantId), registry.participantCapabilityHistory(participantId), registry.mobilityVerification(participantId),
    ]);
    return jsonResponse({
      capabilities, history,
      ...(mobility ? { mobility: {
        transportMode: mobility.transportMode, status: mobility.status,
        revalidationDueAt: mobility.revalidationDueAt ?? null, updatedAt: mobility.updatedAt,
      } } : {}),
    });
  });
  return app;
}

export function opsParticipantCapabilityRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.get("/:participantId", async (c) => {
    const participantId = decodeURIComponent(c.req.param("participantId"));
    const registry = coreRegistry(c.env);
    const [capabilities, history, mobility, referral] = await Promise.all([
      registry.participantCapabilities(participantId), registry.participantCapabilityHistory(participantId),
      registry.mobilityVerification(participantId), registry.sellerReferral(participantId),
    ]);
    return jsonResponse({ capabilities, history, mobility, referral });
  });
  app.post("/:participantId/capabilities/:capability/admission", requireOpsRole(), async (c) => {
    const participantId = decodeURIComponent(c.req.param("participantId"));
    const kind = ParticipantCapabilityKindSchema.safeParse(c.req.param("capability"));
    const input = CapabilityAdmissionReviewSchema.safeParse(await c.req.json().catch(() => null));
    if (!kind.success || !input.success) return errorResponse(400, "invalid-request", "capability admission decision failed schema validation");
    const registry = coreRegistry(c.env);
    const profile = await registry.participant(participantId);
    const capability = profile?.capabilities?.find((entry) => entry.capability === kind.data);
    if (!profile || !capability) return errorResponse(404, "not-found", "participant capability is unknown");
    if (capability.admission === input.data.admission) return jsonResponse({ capability });
    if (capability.admission === "admitted" && input.data.admission === "rejected") {
      return errorResponse(409, "capability-suspension-required", "suspend an admitted capability instead of rewriting its admission");
    }
    if (kind.data === "runner" && input.data.admission === "admitted" && capability.runnerKind === "internal") {
      if (!input.data.marketId) return errorResponse(400, "invalid-request", "Internal Runner admission requires marketId");
      if (!(await approvedInternalPool(registry, participantId, input.data.marketId))) {
        return errorResponse(409, "internal-runner-admission-required", "approved application, contracted association, and approved active pool membership are required");
      }
    }
    const at = Date.now(); const actor = c.get("opsIdentity").id;
    const updated: ParticipantCapability = { ...capability, admission: input.data.admission, updatedAt: at };
    const capabilities = profile.capabilities!.map((entry) => entry.capability === kind.data ? updated : entry);
    const participant = await saveCapabilityProjection(c, profile, profile.role, capabilities, capability.suspendedAt != null);
    if (participant instanceof Response) return participant;
    await appendCapabilityHistory(registry, participantId, kind.data, input.data.admission, actor, at, input.data.reason);
    await registry.appendGovernanceAudit({
      id: `governance:${crypto.randomUUID()}`, actorId: actor, entityType: "participant-capability",
      entityId: `${participantId}:${kind.data}`, action: `capability.${input.data.admission}`, evidenceRefs: [],
      metadata: { reason: input.data.reason ?? null }, occurredAt: at,
    });
    return jsonResponse({ capability: updated });
  });
  app.post("/:participant/capabilities/:capability/suspension", requireCapabilityChangeRole, async (c) => {
    const participantId = decodeURIComponent(c.req.param("participant") ?? "");
    const kind = ParticipantCapabilityKindSchema.safeParse(c.req.param("capability"));
    const input = SuspensionRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!kind.success || !input.success) return errorResponse(400, "invalid-request", "capability suspension failed schema validation");
    if (kind.data === "seller") return changeSellerSuspension(c, participantId, true, input.data.reason);
    const registry = coreRegistry(c.env);
    const profile = await registry.participant(participantId);
    const capability = profile?.capabilities?.find((entry) => entry.capability === kind.data);
    if (!profile || !capability) return errorResponse(404, "not-found", "participant capability is unknown");
    if (capability.suspendedAt != null) return jsonResponse({ capability });
    const at = Date.now(); const actor = c.get("opsIdentity").id;
    const updated: ParticipantCapability = {
      ...capability, suspendedAt: at, suspendedBy: actor, suspensionReason: input.data.reason, updatedAt: at,
    };
    const capabilities = profile.capabilities!.map((entry) => entry.capability === kind.data ? updated : entry);
    const participant = await saveCapabilityProjection(c, profile, profile.role, capabilities, true);
    if (participant instanceof Response) return participant;
    await appendCapabilityHistory(registry, participantId, kind.data, "suspended", actor, at, input.data.reason);
    await registry.appendGovernanceAudit({
      id: `governance:${participantId}:${kind.data}:suspended:${at}`, actorId: actor, entityType: "participant-capability",
      entityId: `${participantId}:${kind.data}`, action: "capability.suspended", evidenceRefs: [], metadata: { reason: input.data.reason }, occurredAt: at,
    });
    return jsonResponse({ capability: updated });
  });
  app.post("/:participant/capabilities/:capability/restoration", requireCapabilityChangeRole, async (c) => {
    const participantId = decodeURIComponent(c.req.param("participant") ?? "");
    const kind = ParticipantCapabilityKindSchema.safeParse(c.req.param("capability"));
    if (!kind.success) return errorResponse(400, "invalid-request", "unknown participant capability");
    if (kind.data === "seller") return changeSellerSuspension(c, participantId, false);
    const registry = coreRegistry(c.env);
    const profile = await registry.participant(participantId);
    const capability = profile?.capabilities?.find((entry) => entry.capability === kind.data);
    if (!profile || !capability) return errorResponse(404, "not-found", "participant capability is unknown");
    if (capability.suspendedAt == null) return jsonResponse({ capability });
    const at = Date.now(); const actor = c.get("opsIdentity").id;
    const updated: ParticipantCapability = {
      ...capability, suspendedAt: null, suspendedBy: null, suspensionReason: null, updatedAt: at,
    };
    const capabilities = profile.capabilities!.map((entry) => entry.capability === kind.data ? updated : entry);
    const participant = await saveCapabilityProjection(c, profile, profile.role, capabilities);
    if (participant instanceof Response) return participant;
    await appendCapabilityHistory(registry, participantId, kind.data, "restored", actor, at);
    await registry.appendGovernanceAudit({
      id: `governance:${participantId}:${kind.data}:restored:${at}`, actorId: actor, entityType: "participant-capability",
      entityId: `${participantId}:${kind.data}`, action: "capability.restored", evidenceRefs: [], metadata: {}, occurredAt: at,
    });
    return jsonResponse({ capability: updated });
  });
  app.post("/:participantId/mobility-verification", requireOpsRole(), async (c) => {
    const participantId = decodeURIComponent(c.req.param("participantId"));
    const input = MobilityReviewSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return errorResponse(400, "invalid-request", "Mobility Verification review failed schema validation");
    if (input.data.status === "approved" && (input.data.evidenceRefs.length === 0 || !input.data.revalidationDueAt || input.data.revalidationDueAt <= Date.now())) {
      return errorResponse(400, "invalid-request", "approval requires evidence and a future revalidation deadline");
    }
    const registry = coreRegistry(c.env);
    if (!(await registry.participant(participantId))) return errorResponse(404, "not-found", "participant is unknown");
    const existing = await registry.mobilityVerification(participantId);
    const at = Date.now(); const actor = c.get("opsIdentity").id;
    const verification = MobilityVerificationSchema.parse({
      participantId, transportMode: input.data.transportMode, status: input.data.status,
      evidenceRefs: input.data.evidenceRefs, submittedAt: existing?.submittedAt ?? at,
      reviewedBy: actor, reviewedAt: at,
      revalidationDueAt: input.data.status === "approved" ? input.data.revalidationDueAt : null,
      updatedAt: at,
    });
    await registry.saveMobilityVerification(verification);
    await registry.appendGovernanceAudit({
      id: `governance:${participantId}:mobility:${at}`, actorId: actor, entityType: "mobility-verification", entityId: participantId,
      action: `mobility.${input.data.status}`, evidenceRefs: verification.evidenceRefs,
      metadata: { transportMode: verification.transportMode, revalidationDueAt: verification.revalidationDueAt ?? null }, occurredAt: at,
    });
    return jsonResponse({ mobilityVerification: verification });
  });
  return app;
}

/** POST /command: client wire validation, resolved-identity attribution, then DO routing. */
export function commandRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.route("/capabilities", participantCapabilityRoute());

  const onboard = async (c: Context<{ Bindings: Env }>, command: ParticipantOnboarded): Promise<Response> => {
    const who = c.get("participant");
    if ((who.source === "session" || who.source === "header") && (command.participantId !== who.id || command.role !== who.role)) {
      return errorResponse(403, "forbidden", "onboarding identity and role must match the resolved caller");
    }
    if (!(await knownMarket(c, command.market))) return errorResponse(404, "unknown-market", `market ${command.market} is not registered`);
    const registry = await c.env.PARTICIPANT_DO.get(
      c.env.PARTICIPANT_DO.idFromName(participantObjectName(command.participantId)),
    ).fetch(internalPost("/onboard", command, correlationHeaders(c)));
    if (!registry.ok) return registry;
    const recorded = ParticipantRecordedSchema.parse(await registry.json()) as ParticipantRecorded;
    await coreRegistry(c.env).saveParticipant(recorded.participant);
    await recordCapabilityAdmissions(coreRegistry(c.env), recorded.participant);
    const acceptance = await coreRegistry(c.env).acceptConsumerPolicy(command.participantId, command.consumerPolicyVersion);
    if (!acceptance) return errorResponse(500, "policy-acceptance-failed", "consumer policy acceptance could not be recorded");
    recorded.participant.consumerPolicyVersion = acceptance.policyVersion;
    recorded.participant.consumerPolicyAcceptedAt = acceptance.acceptedAt;
    if (canTransact(recorded.participant.kycStatus, preverifiedTransactionsAllowed(c.env))) {
      const joined = await joinMarket(c, {
        type: "market.joined",
        market: command.market,
        participantId: command.participantId,
        role: recorded.participant.role,
      });
      if (!joined.ok) return joined;
    }
    const proof = await enrollmentProof(c.env, recorded);
    if (proof instanceof Response) return proof;
    return jsonResponse({ ...recorded, ...(proof ? { enrollmentProof: proof } : {}) });
  };

  const joinMarket = async (c: Context<{ Bindings: Env }>, command: MarketJoined): Promise<Response> => {
    if (!(await knownMarket(c, command.market))) return errorResponse(404, "unknown-market", `market ${command.market} is not registered`);
    const profile = await coreRegistry(c.env).participant(command.participantId);
    if (!profile) return errorResponse(404, "not-found", "participant is unknown");
    const participant = await c.env.PARTICIPANT_DO.get(
      c.env.PARTICIPANT_DO.idFromName(participantObjectName(command.participantId)),
    ).fetch(internalPost("/join", command, correlationHeaders(c)));
    if (!participant.ok && participant.status !== 404) return participant;
    const market = await c.env.MARKET_DO.get(c.env.MARKET_DO.idFromName(command.market)).fetch(
      internalPost("/join", command, correlationHeaders(c)),
    );
    if (!market.ok) return market;
    profile.markets = [...new Set([...profile.markets, command.market])];
    await coreRegistry(c.env).saveParticipant(profile);
    return market;
  };

  app.post("/", async (c) => {
    const parsed = await parseClientCommand(c.req.raw);
    if (!parsed.ok) return parsed.response;
    const command = parsed.command;
    const who = c.get("participant");

    if (command.type !== "participant.onboarded") {
      const requiredRole =
        command.type === "store.registered" ? "seller" :
        command.type === "run.location-updated" || command.type === "handoff.challenge-scanned" ? "runner" :
        command.type === "market.joined" ? who.role :
        command.type === "negotiation.price-adjusted" ? command.by : "buyer";
      if (requiredRole !== "buyer" && requiredRole !== "seller" && requiredRole !== "runner") {
        return errorResponse(403, "forbidden", "participant role cannot transact");
      }
      const denied = await requireTransactionRole(c, requiredRole);
      if (denied) return denied;
    }

    if ((command.type === "intent.posted" || command.type === "checkout.requested") && who.source !== "anonymous" && who.source !== "unauthenticated") {
      if (command.buyerId !== undefined && command.buyerId !== who.id) {
        return errorResponse(403, "forbidden", "buyerId must match the resolved caller");
      }
      command.buyerId = who.id;
    }
    if (command.type === "market.joined" && who.source !== "anonymous" && who.source !== "unauthenticated") {
      if (command.participantId !== who.id || command.role !== who.role) {
        return errorResponse(403, "forbidden", "market membership must match the resolved caller");
      }
    }
    if (command.type === "store.registered" && who.source !== "anonymous" && who.source !== "unauthenticated") {
      if (command.sellerParticipantId !== undefined && command.sellerParticipantId !== who.id) {
        return errorResponse(403, "forbidden", "store owner must match the resolved seller");
      }
      command.sellerParticipantId = who.id;
    }
    if ((command.type === "intent.posted" || command.type === "store.registered") && !(await knownMarket(c, command.market))) {
      return errorResponse(404, "unknown-market", `market ${command.market} is not registered`);
    }

    switch (command.type) {
      case "intent.posted":
        return c.env.MARKET_DO.get(c.env.MARKET_DO.idFromName(command.market)).fetch(
          internalPost("/intent", command, correlationHeaders(c, identityHeaders(c))),
        );
      case "store.registered":
        return recordStoreRegistration(c, command);
      case "participant.onboarded":
        return internalErrorGuard(() => onboard(c, command));
      case "market.joined":
        return internalErrorGuard(() => joinMarket(c, command));
      case "negotiation.price-adjusted":
        return c.env.PRODUCT_DO.get(c.env.PRODUCT_DO.idFromName(command.productId)).fetch(
          internalPost("/price", command, correlationHeaders(c, identityHeaders(c))),
        );
      case "product.accepted":
        return c.env.PRODUCT_DO.get(c.env.PRODUCT_DO.idFromName(command.productId)).fetch(
          internalPost("/accept", command, correlationHeaders(c, { ...(who.source === "anonymous" ? {} : { "x-participant-id": who.id }), ...identityHeaders(c) })),
        );
      case "checkout.requested":
        return c.env.CART_DO.get(c.env.CART_DO.idFromName(command.cartId)).fetch(
          internalPost("/checkout", command, correlationHeaders(c, identityHeaders(c))),
        );
      case "handoff.challenge-scanned":
        return c.env.RUN_DO.get(c.env.RUN_DO.idFromName(command.runId)).fetch(
          internalPost("/handoff/scan", command, correlationHeaders(c, identityHeaders(c))),
        );
      case "run.location-updated":
        return c.env.RUN_DO.get(c.env.RUN_DO.idFromName(command.runId)).fetch(
          internalPost("/location", command, correlationHeaders(c, identityHeaders(c))),
        );
      case "handoff.photo-captured":
        return errorResponse(400, "unroutable-command", "handoff.photo-captured has no runId; POST it to /runs/:runId/handoffs/:handoffId/photo");
    }
  });

  return app;
}
