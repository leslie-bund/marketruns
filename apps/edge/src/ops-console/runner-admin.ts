import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import {
  InternalRunnerApplicationSchema,
  PoolSettlementAccountSchema,
  RiderAssociationSchema,
  TransportVerificationPolicySchema,
  type InternalRunnerApplication,
  type PoolSettlementAccount,
  type RiderAssociation,
} from "@market-runs/proto";
import type { Env } from "../config/env.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { coreRegistry } from "../registry/index.js";
import { correlationHeaders } from "../app/middleware/request-id.js";
import { paymentsAuthConfigured, paymentsServiceHeaders } from "../config/payments-auth.js";
import { auditOps } from "./audit.js";
import { requireOpsRole } from "./auth.js";

const AssociationFields = {
  legalName: z.string().trim().min(1).max(200),
  contractRef: z.string().trim().min(1).max(2048),
  contactName: z.string().trim().min(1).max(120),
  contactPhone: z.string().trim().min(1).max(40),
  contactEmail: z.string().trim().email().optional(),
};
const AssociationCreateInput = z.object({
  id: z.string().trim().min(1).max(200).optional(),
  ...AssociationFields,
  status: z.enum(["contracted", "suspended", "ended"]).default("contracted"),
}).strict();
const AssociationUpdateInput = z.object(AssociationFields).partial().extend({
  status: z.enum(["contracted", "suspended", "ended"]).optional(),
}).strict().refine((value) => Object.keys(value).length > 0);
const ApplicationReviewInput = z.object({
  status: z.enum(["approved", "rejected"]),
  reviewNote: z.string().trim().min(1).max(2000).optional(),
}).strict();
const TransportPolicyInput = z.object({ requiresMobilityVerification: z.boolean() }).strict();
const BankAccountInput = z.object({
  bankCode: z.string().trim().min(1).max(20),
  accountNumber: z.string().trim().regex(/^\d{4,20}$/),
}).strict();

const ResolvedAccountSchema = BankAccountInput.extend({ accountName: z.string().trim().min(1).max(200) });
const DEMO_POOL_ACCOUNT = { bankCode: "044", accountNumber: "0690000033", accountName: "TEST — platform" } as const;

type EdgeContext = Context<{ Bindings: Env }>;

async function input<S extends z.ZodTypeAny>(c: EdgeContext, schema: S): Promise<z.output<S> | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success ? parsed.data : errorResponse(400, "invalid-body", "Ops governance request failed validation", { issues: parsed.error.issues });
}

async function governanceAudit(
  c: EdgeContext,
  entityType: "rider-association" | "internal-runner-application" | "internal-runner-pool" | "pool-settlement-account",
  entityId: string,
  action: string,
  occurredAt: number,
  evidenceRefs: string[] = [],
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await coreRegistry(c.env).appendGovernanceAudit({
    id: `governance:${crypto.randomUUID()}`,
    actorId: c.get("opsIdentity").id,
    entityType,
    entityId,
    action,
    evidenceRefs,
    metadata,
    occurredAt,
  });
}

function maskedAccountNumber(accountNumber: string): string {
  return accountNumber.length <= 4 ? "*".repeat(accountNumber.length) : `${"*".repeat(accountNumber.length - 4)}${accountNumber.slice(-4)}`;
}

function maskedAccount(account: PoolSettlementAccount): PoolSettlementAccount {
  return { ...account, accountNumber: maskedAccountNumber(account.accountNumber) };
}

export function developmentDemoPoolAccount(
  env: Env,
  input: z.output<typeof BankAccountInput>,
): typeof DEMO_POOL_ACCOUNT | null {
  const explicitLocal = env.EDGE_ENV === undefined || env.EDGE_ENV === "development" || env.EDGE_ENV === "test";
  return env.ALLOW_HEADER_AUTH === "true" && explicitLocal &&
    input.bankCode === DEMO_POOL_ACCOUNT.bankCode && input.accountNumber === DEMO_POOL_ACCOUNT.accountNumber
    ? DEMO_POOL_ACCOUNT
    : null;
}

async function resolvePoolBankAccount(
  c: EdgeContext,
  poolId: string,
  input: z.output<typeof BankAccountInput>,
): Promise<z.output<typeof ResolvedAccountSchema> | Response> {
  if (!paymentsAuthConfigured(c.env)) return errorResponse(503, "payments-auth-unconfigured", "PAYMENTS_INTERNAL_TOKEN is required");
  const base = c.env.PAYMENTS_URL ?? "http://localhost:8790";
  const headers = paymentsServiceHeaders(c.env, correlationHeaders(c, {
    "content-type": "application/json",
    "x-ops-role": "admin",
    "x-ops-operator-id": c.get("opsIdentity").id,
    // Account-name enquiry is read-only; the pool is not persisted as a participant payout recipient.
    "x-participant-id": poolId,
    "x-participant-role": "runner",
  }));
  const target = new URL("/payments/payout-accounts/resolve", base);
  const init = { method: "POST", headers, body: JSON.stringify(input) };
  const response = await (c.env.PAYMENTS_SERVICE
    ? c.env.PAYMENTS_SERVICE.fetch(target, init)
    : fetch(target, init)
  ).catch(() => null);
  if (!response) return errorResponse(503, "payments-unavailable", "payments service did not respond");
  if (!response.ok) {
    const failure = await response.json().catch(() => null) as { error?: unknown } | null;
    const demo = developmentDemoPoolAccount(c.env, input);
    if (response.status === 503 && failure?.error === "collection-unavailable" && demo) return demo;
    return errorResponse(response.status, "pool-account-resolution-failed", "the provider could not resolve this Pool Settlement Account");
  }
  const parsed = ResolvedAccountSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success || parsed.data.bankCode !== input.bankCode || parsed.data.accountNumber !== input.accountNumber) {
    return errorResponse(502, "bad-payments-response", "the resolved Pool Settlement Account failed validation");
  }
  return parsed.data;
}

export function runnerAdminRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.get("/rider-associations", async (c) => {
    const status = z.enum(["contracted", "suspended", "ended"]).optional().safeParse(c.req.query("status"));
    if (!status.success) return errorResponse(400, "invalid-query", "unknown Rider Association status");
    const items = (await coreRegistry(c.env).listRiderAssociations()).filter((entry) => !status.data || entry.status === status.data);
    return jsonResponse({ items });
  });
  app.get("/rider-associations/:associationId", async (c) => {
    const association = await coreRegistry(c.env).riderAssociation(decodeURIComponent(c.req.param("associationId") ?? ""));
    return association ? jsonResponse({ association }) : errorResponse(404, "not-found", "Rider Association is unknown");
  });
  app.post("/rider-associations", requireOpsRole(), async (c) => {
    const parsed = await input(c, AssociationCreateInput); if (parsed instanceof Response) return parsed;
    const { id: requestedId, ...fields } = parsed;
    const registry = coreRegistry(c.env);
    if (requestedId) {
      const existing = await registry.riderAssociation(requestedId);
      if (existing) {
        if (Object.entries(fields).every(([key, value]) => existing[key as keyof RiderAssociation] === value)) {
          return jsonResponse({ association: existing });
        }
        return errorResponse(409, "rider-association-exists", "Rider Association id is already registered with different details");
      }
    }
    const at = Date.now();
    const association: RiderAssociation = {
      id: requestedId ?? `rider-association:${crypto.randomUUID()}`,
      ...fields,
      createdAt: at,
      updatedAt: at,
    };
    await registry.saveRiderAssociation(association);
    await governanceAudit(c, "rider-association", association.id, "association.created", at);
    await auditOps(c, { action: "rider-association.create", entityType: "rider-association", entityId: association.id, summary: `Created ${association.legalName}` });
    return jsonResponse({ association }, 201);
  });
  app.patch("/rider-associations/:associationId", requireOpsRole(), async (c) => {
    const id = decodeURIComponent(c.req.param("associationId"));
    const parsed = await input(c, AssociationUpdateInput); if (parsed instanceof Response) return parsed;
    const registry = coreRegistry(c.env);
    const existing = await registry.riderAssociation(id);
    if (!existing) return errorResponse(404, "not-found", "Rider Association is unknown");
    if (Object.entries(parsed).every(([key, value]) => existing[key as keyof RiderAssociation] === value)) return jsonResponse({ association: existing });
    const at = Date.now();
    const association = RiderAssociationSchema.parse({ ...existing, ...parsed, updatedAt: at });
    await registry.saveRiderAssociation(association);
    await governanceAudit(c, "rider-association", id, "association.updated", at, [], { changes: parsed });
    await auditOps(c, { action: "rider-association.update", entityType: "rider-association", entityId: id, summary: `Updated ${association.legalName}`, metadata: parsed });
    return jsonResponse({ association });
  });
  app.delete("/rider-associations/:associationId", requireOpsRole(), async (c) => {
    const id = decodeURIComponent(c.req.param("associationId"));
    const registry = coreRegistry(c.env);
    const existing = await registry.riderAssociation(id);
    if (!existing) return errorResponse(404, "not-found", "Rider Association is unknown");
    if (existing.status === "ended") return jsonResponse({ association: existing, deactivated: true });
    const at = Date.now();
    const association = { ...existing, status: "ended" as const, updatedAt: at };
    await registry.saveRiderAssociation(association);
    await governanceAudit(c, "rider-association", id, "association.ended", at);
    await auditOps(c, { action: "rider-association.end", entityType: "rider-association", entityId: id, summary: `Ended ${association.legalName}; history retained` });
    return jsonResponse({ association, deactivated: true });
  });

  app.get("/internal-runner-applications", async (c) => {
    const status = z.enum(["pending", "approved", "rejected"]).optional().safeParse(c.req.query("status"));
    if (!status.success) return errorResponse(400, "invalid-query", "unknown Internal Runner Application status");
    const items = (await coreRegistry(c.env).listInternalRunnerApplications(c.req.query("marketId")))
      .filter((entry) => !status.data || entry.status === status.data);
    return jsonResponse({ items });
  });
  app.get("/internal-runner-applications/:applicationId", async (c) => {
    const application = await coreRegistry(c.env).internalRunnerApplication(decodeURIComponent(c.req.param("applicationId")));
    return application ? jsonResponse({ application }) : errorResponse(404, "not-found", "Internal Runner Application is unknown");
  });
  app.post("/internal-runner-applications/:applicationId/review", requireOpsRole(), async (c) => {
    const id = decodeURIComponent(c.req.param("applicationId"));
    const parsed = await input(c, ApplicationReviewInput); if (parsed instanceof Response) return parsed;
    const registry = coreRegistry(c.env);
    const existing = await registry.internalRunnerApplication(id);
    if (!existing) return errorResponse(404, "not-found", "Internal Runner Application is unknown");
    if (existing.status === parsed.status && (existing.reviewNote ?? null) === (parsed.reviewNote ?? null)) return jsonResponse({ application: existing });
    if (existing.status !== "pending") return errorResponse(409, "application-already-reviewed", "Internal Runner Application review is write-once");
    if (parsed.status === "approved") {
      const [participant, association] = await Promise.all([
        registry.participant(existing.participantId), registry.riderAssociation(existing.riderAssociationId),
      ]);
      if (!participant || participant.kycStatus !== "verified" ||
          !participant.markets.some((market) => market.toLowerCase() === existing.marketId.toLowerCase())) {
        return errorResponse(409, "runner-admission-prerequisites", "approval requires a verified Participant who joined the application Market");
      }
      if (association?.status !== "contracted") return errorResponse(409, "rider-association-not-contracted", "approval requires a contracted Rider Association");
      if (existing.evidenceRefs.length === 0) return errorResponse(409, "application-evidence-required", "approval requires application evidence");
    }
    const at = Date.now(); const actor = c.get("opsIdentity").id;
    const application: InternalRunnerApplication = InternalRunnerApplicationSchema.parse({
      ...existing,
      status: parsed.status,
      reviewedBy: actor,
      reviewedAt: at,
      reviewNote: parsed.reviewNote ?? null,
    });
    await registry.saveInternalRunnerApplication(application);
    await governanceAudit(c, "internal-runner-application", id, `application.${parsed.status}`, at, application.evidenceRefs, { reviewNote: parsed.reviewNote ?? null });
    await auditOps(c, { action: `internal-runner-application.${parsed.status}`, entityType: "internal-runner-application", entityId: id, summary: `${parsed.status} Internal Runner Application ${id}` });
    return jsonResponse({ application });
  });

  app.get("/transport-verification-policies", async (c) => {
    const marketId = c.req.query("marketId");
    if (!marketId) return errorResponse(400, "invalid-query", "marketId is required");
    return jsonResponse({ items: await coreRegistry(c.env).transportVerificationPolicies(marketId) });
  });
  app.put("/transport-verification-policies/:marketId/:transportMode", requireOpsRole(), async (c) => {
    const marketId = decodeURIComponent(c.req.param("marketId"));
    const transportMode = z.enum(["walking", "bicycle", "motorcycle", "car"]).safeParse(c.req.param("transportMode"));
    const parsed = await input(c, TransportPolicyInput);
    if (!transportMode.success || parsed instanceof Response) return errorResponse(400, "invalid-request", "transport verification policy failed validation");
    const registry = coreRegistry(c.env);
    if (!(await registry.listMarkets()).some((market) => market.id.toLowerCase() === marketId.toLowerCase())) {
      return errorResponse(404, "unknown-market", "Market is unknown");
    }
    const existing = (await registry.transportVerificationPolicies(marketId)).find((policy) => policy.transportMode === transportMode.data);
    if (existing?.requiresMobilityVerification === parsed.requiresMobilityVerification) return jsonResponse({ policy: existing });
    const at = Date.now(); const actor = c.get("opsIdentity").id;
    const policy = TransportVerificationPolicySchema.parse({
      marketId,
      transportMode: transportMode.data,
      requiresMobilityVerification: parsed.requiresMobilityVerification,
      updatedBy: actor,
      updatedAt: at,
    });
    await registry.saveTransportVerificationPolicy(policy);
    await auditOps(c, { action: "transport-verification-policy.update", entityType: "market", entityId: marketId, summary: `Updated ${transportMode.data} Mobility Verification policy`, metadata: parsed });
    return jsonResponse({ policy });
  });

  app.get("/runner-pools/:poolId/settlement-account", async (c) => {
    const poolId = decodeURIComponent(c.req.param("poolId") ?? "");
    const account = await coreRegistry(c.env).currentPoolSettlementAccount(poolId);
    return jsonResponse({ account: account ? maskedAccount(account) : null });
  });
  app.post("/runner-pools/:poolId/settlement-account/resolve", requireOpsRole("admin"), async (c) => {
    const poolId = decodeURIComponent(c.req.param("poolId") ?? "");
    const parsed = await input(c, BankAccountInput); if (parsed instanceof Response) return parsed;
    if (!(await coreRegistry(c.env).internalRunnerPool(poolId))) return errorResponse(404, "unknown-runner-pool", "Internal Runner Pool is unknown");
    const resolved = await resolvePoolBankAccount(c, poolId, parsed); if (resolved instanceof Response) return resolved;
    return jsonResponse({ resolution: { ...resolved, accountNumber: maskedAccountNumber(resolved.accountNumber) } });
  });
  const saveAccount = async (c: EdgeContext): Promise<Response> => {
    const poolId = decodeURIComponent(c.req.param("poolId") ?? "");
    const parsed = await input(c, BankAccountInput); if (parsed instanceof Response) return parsed;
    const registry = coreRegistry(c.env);
    if (!(await registry.internalRunnerPool(poolId))) return errorResponse(404, "unknown-runner-pool", "Internal Runner Pool is unknown");
    const current = await registry.currentPoolSettlementAccount(poolId);
    if (current) {
      if (current.bankCode === parsed.bankCode && current.accountNumber === parsed.accountNumber) return jsonResponse({ account: maskedAccount(current) });
      return errorResponse(409, "pool-settlement-account-exists", "a current Pool Settlement Account already exists; preserve it for durable recipient snapshots");
    }
    const resolved = await resolvePoolBankAccount(c, poolId, parsed); if (resolved instanceof Response) return resolved;
    const at = Date.now(); const actor = c.get("opsIdentity").id;
    const account = PoolSettlementAccountSchema.parse({
      id: `pool-settlement-account:${crypto.randomUUID()}`,
      poolId,
      ...resolved,
      resolvedAt: at,
      createdBy: actor,
      createdAt: at,
    });
    await registry.savePoolSettlementAccount(account);
    await governanceAudit(c, "pool-settlement-account", account.id, "account.saved", at, [], { poolId, accountNumber: maskedAccountNumber(account.accountNumber) });
    await auditOps(c, { action: "pool-settlement-account.save", entityType: "pool-settlement-account", entityId: account.id, summary: `Saved the resolved Pool Settlement Account for ${poolId}`, metadata: { poolId } });
    return jsonResponse({ account: maskedAccount(account) }, 201);
  };
  app.put("/runner-pools/:poolId/settlement-account", requireOpsRole("admin"), saveAccount);
  app.post("/runner-pools/:poolId/settlement-account", requireOpsRole("admin"), saveAccount);

  return app;
}
