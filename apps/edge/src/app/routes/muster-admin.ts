import { Hono } from "hono";
import type { Context } from "hono";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  BuyerCollectionSchema,
  CalibratedScaleSchema,
  MarketMusterPolicySchema,
  MusterDeliveryChargePolicySchema,
  MusterPointMeasurementSchema,
  MusterPointSchema,
  PackageMeasurementSchema,
  MusterPointStaffScopeSchema,
  RunSchema,
  ScaleCalibrationRecordSchema,
  musterEvidenceDeleteAfter,
  type GovernanceAuditRecord,
} from "@market-runs/proto";
import { calibratedScales } from "../../../../../infra/drizzle/schema.js";
import type { Env } from "../../config/env.js";
import { errorResponse, jsonResponse } from "../../do/runtime/index.js";
import { internalPost } from "../../do/transport.js";
import { DELIVERY_CODE_TTL_MS, issueMusterChallenge, secretsEqual } from "../../do/run/delivery-security.js";
import { MUSTER_EVIDENCE_FRESHNESS_MS, ensureMusterEvidence, musterCollectionChallengeIssuance, musterCustodyContext } from "../../do/run/muster-custody.js";
import { correlationHeaders } from "../middleware/request-id.js";
import { coreRegistry } from "../../registry/index.js";
import type { CoreRegistry } from "../../registry/index.js";
import { auditOps } from "../../ops-console/audit.js";
import { requireOpsRole } from "../../ops-console/auth.js";
import { validateMusterEvidenceReference } from "./captures.js";
import { appendStoreGovernanceAudit } from "./store-governance.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const PointInput = z.object({
  marketId: z.string().trim().min(1),
  name: z.string().trim().min(1).max(200),
  location: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }),
  partnerName: z.string().trim().min(1).max(200),
  partnerContactName: z.string().trim().min(1).max(120),
  partnerContactPhone: z.string().trim().min(1).max(40),
  partnerContactEmail: z.string().trim().email().optional(),
  collectionInstructions: z.string().trim().min(1).max(2000),
  chargePolicyOverride: MusterDeliveryChargePolicySchema.nullable().optional(),
}).strict();
const PointPatch = PointInput.partial().omit({ marketId: true }).extend({ active: z.boolean().optional() }).strict()
  .refine((value) => Object.keys(value).length > 0);
const EvidenceRefs = z.array(z.string().trim().min(1).max(2048)).max(100);

async function body<S extends z.ZodTypeAny>(c: Context<{ Bindings: Env }>, schema: S): Promise<z.output<S> | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success ? parsed.data : errorResponse(400, "invalid-body", "request failed validation", { issues: parsed.error.issues });
}

async function audit(
  c: Context<{ Bindings: Env }>,
  entityType: GovernanceAuditRecord["entityType"],
  entityId: string,
  action: string,
  evidenceRefs: string[] = [],
  metadata: Record<string, unknown> = {},
): Promise<void> {
  const actor = c.get("opsIdentity").id;
  await appendStoreGovernanceAudit(coreRegistry(c.env), actor, entityType, entityId, action, Date.now(), evidenceRefs, metadata);
  await auditOps(c, { action: `${entityType}.${action}`, entityType, entityId, summary: `${action} ${entityType} ${entityId}`, metadata });
}

async function saveScaleAlerts(registry: CoreRegistry, scaleId: string, dueAt: number, now: number): Promise<void> {
  const remaining = dueAt - now;
  const thresholds = [
    ...(remaining <= 30 * DAY_MS ? ["30-days" as const] : []),
    ...(remaining <= 7 * DAY_MS ? ["7-days" as const] : []),
    ...(remaining <= DAY_MS ? ["1-day" as const] : []),
    ...(remaining <= 0 ? ["overdue" as const] : []),
  ];
  for (const threshold of thresholds) {
    await registry.saveRevalidationAlert({
      id: `revalidation:${scaleId}:${threshold}:ops`,
      subjectType: "scale-calibration",
      subjectId: scaleId,
      threshold,
      recipientId: "ops",
      occurredAt: now,
    });
  }
}

async function persistPoint(c: Context<{ Bindings: Env }>, point: z.infer<typeof MusterPointSchema>): Promise<Response | null> {
  try {
    await coreRegistry(c.env).saveMusterPoint(point);
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("geofence") || message.includes("inside") || message.includes("Market")) {
      return errorResponse(400, "invalid-muster-point", message);
    }
    throw error;
  }
}

async function pointOperatorAllowed(c: Context<{ Bindings: Env }>, pointId: string): Promise<boolean> {
  const identity = c.get("opsIdentity");
  if (c.req.method === "GET" || identity.role === "admin") return true;
  return (await coreRegistry(c.env).listMusterPointStaff(pointId)).some((scope) =>
    scope.operatorId === identity.id && scope.active && scope.revokedAt == null);
}

export function musterAdminRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("/admin/muster/*", async (c, next) => {
    if (c.req.method === "GET") return next();
    return requireOpsRole("operator")(c, next);
  });

  app.get("/admin/muster/points", async (c) => {
    return jsonResponse({ items: await coreRegistry(c.env).listMusterPoints(c.req.query("marketId") || undefined) });
  });

  app.post("/admin/muster/points", async (c) => {
    const input = await body(c, PointInput);
    if (input instanceof Response) return input;
    const now = Date.now();
    const point = MusterPointSchema.parse({ id: `muster-point:${crypto.randomUUID()}`, ...input, active: true, createdAt: now, updatedAt: now });
    const invalid = await persistPoint(c, point);
    if (invalid) return invalid;
    await audit(c, "muster-point", point.id, "created", [], { marketId: point.marketId });
    return jsonResponse({ point }, 201);
  });

  app.get("/admin/muster/points/:pointId", async (c) => {
    const point = await coreRegistry(c.env).musterPoint(decodeURIComponent(c.req.param("pointId")));
    if (!point) return errorResponse(404, "unknown-muster-point", "Muster Point is unknown");
    return jsonResponse({ point });
  });

  app.patch("/admin/muster/points/:pointId", async (c) => {
    const input = await body(c, PointPatch);
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const point = await registry.musterPoint(decodeURIComponent(c.req.param("pointId")));
    if (!point) return errorResponse(404, "unknown-muster-point", "Muster Point is unknown");
    const updated = MusterPointSchema.parse({ ...point, ...input, updatedAt: Date.now() });
    const invalid = await persistPoint(c, updated);
    if (invalid) return invalid;
    await audit(c, "muster-point", point.id, input.active === false ? "deactivated" : "updated", [], { marketId: point.marketId });
    return jsonResponse({ point: updated });
  });

  app.delete("/admin/muster/points/:pointId", async (c) => {
    const registry = coreRegistry(c.env);
    const point = await registry.musterPoint(decodeURIComponent(c.req.param("pointId")));
    if (!point) return errorResponse(404, "unknown-muster-point", "Muster Point is unknown");
    const updated = { ...point, active: false, updatedAt: Date.now() };
    await registry.saveMusterPoint(updated);
    await audit(c, "muster-point", point.id, "deactivated");
    return jsonResponse({ point: updated, deactivated: true });
  });

  app.get("/admin/muster/markets/:marketId/policy", async (c) => {
    return jsonResponse({ policy: await coreRegistry(c.env).marketMusterPolicy(decodeURIComponent(c.req.param("marketId"))) });
  });

  app.put("/admin/muster/markets/:marketId/policy", requireOpsRole("admin"), async (c) => {
    const input = await body(c, z.object({
      defaultChargePolicy: MusterDeliveryChargePolicySchema.default("buyer"),
      gigRunnersEligible: z.boolean().default(false),
    }).strict());
    if (input instanceof Response) return input;
    const policy = MarketMusterPolicySchema.parse({
      marketId: decodeURIComponent(c.req.param("marketId")),
      ...input,
      updatedBy: c.get("opsIdentity").id,
      updatedAt: Date.now(),
    });
    await coreRegistry(c.env).saveMarketMusterPolicy(policy);
    await audit(c, "muster-point", `market:${policy.marketId}`, "policy-updated", [], input);
    return jsonResponse({ policy });
  });

  app.get("/admin/muster/points/:pointId/staff", async (c) => {
    if (!(await coreRegistry(c.env).musterPoint(decodeURIComponent(c.req.param("pointId"))))) {
      return errorResponse(404, "unknown-muster-point", "Muster Point is unknown");
    }
    return jsonResponse({ items: await coreRegistry(c.env).listMusterPointStaff(decodeURIComponent(c.req.param("pointId"))) });
  });

  app.put("/admin/muster/points/:pointId/staff/:operatorId", requireOpsRole("admin"), async (c) => {
    const input = await body(c, z.object({}).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const pointId = decodeURIComponent(c.req.param("pointId"));
    if (!(await registry.musterPoint(pointId))) return errorResponse(404, "unknown-muster-point", "Muster Point is unknown");
    const operatorId = decodeURIComponent(c.req.param("operatorId"));
    const existing = (await registry.listMusterPointStaff(pointId)).find((scope) => scope.operatorId === operatorId);
    const scope = MusterPointStaffScopeSchema.parse({
      id: existing?.id ?? `muster-staff:${pointId}:${operatorId}`,
      pointId,
      operatorId,
      active: true,
      scopedBy: c.get("opsIdentity").id,
      createdAt: existing?.createdAt ?? Date.now(),
      revokedAt: null,
    });
    await registry.saveMusterPointStaffScope(scope);
    await audit(c, "muster-point-staff", scope.id, existing ? "restored" : "created", [], { pointId, operatorId });
    return jsonResponse({ scope });
  });

  app.delete("/admin/muster/points/:pointId/staff/:operatorId", requireOpsRole("admin"), async (c) => {
    const registry = coreRegistry(c.env);
    const pointId = decodeURIComponent(c.req.param("pointId"));
    const operatorId = decodeURIComponent(c.req.param("operatorId"));
    const existing = (await registry.listMusterPointStaff(pointId)).find((scope) => scope.operatorId === operatorId && scope.active);
    if (!existing) return errorResponse(404, "unknown-muster-staff", "active point staff scope is unknown");
    const scope = { ...existing, active: false, revokedAt: Date.now() };
    await registry.saveMusterPointStaffScope(scope);
    await audit(c, "muster-point-staff", scope.id, "revoked", [], { pointId, operatorId });
    return jsonResponse({ scope, revoked: true });
  });

  app.get("/admin/muster/points/:pointId/scales", async (c) => {
    const db = c.get("opsDb");
    if (!db) return errorResponse(503, "registry-capability-unavailable", "point scale listing requires the Postgres registry adapter");
    const rows = await db.select().from(calibratedScales).where(eq(calibratedScales.pointId, decodeURIComponent(c.req.param("pointId"))));
    const items = [];
    for (const row of rows) {
      const scale = await coreRegistry(c.env).calibratedScale(row.id);
      if (scale) items.push(scale);
    }
    return jsonResponse({ items });
  });

  app.post("/admin/muster/points/:pointId/scales", async (c) => {
    const input = await body(c, z.object({
      assetTag: z.string().trim().min(1).max(200),
      evidenceRefs: EvidenceRefs.min(1),
      validUntil: z.number().int().nonnegative(),
    }).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const pointId = decodeURIComponent(c.req.param("pointId"));
    if (!(await registry.musterPoint(pointId))) return errorResponse(404, "unknown-muster-point", "Muster Point is unknown");
    const now = Date.now();
    if (input.validUntil <= now) return errorResponse(400, "invalid-calibration", "calibration validity must be in the future");
    const scale = CalibratedScaleSchema.parse({
      id: `scale:${crypto.randomUUID()}`,
      pointId,
      assetTag: input.assetTag,
      active: true,
      calibrationDueAt: input.validUntil,
      createdAt: now,
      updatedAt: now,
    });
    const calibration = ScaleCalibrationRecordSchema.parse({
      id: `scale-calibration:${crypto.randomUUID()}`,
      scaleId: scale.id,
      evidenceRefs: input.evidenceRefs,
      calibratedBy: c.get("opsIdentity").id,
      calibratedAt: now,
      validUntil: input.validUntil,
    });
    await registry.saveCalibratedScale(scale);
    await registry.appendScaleCalibration(calibration);
    await saveScaleAlerts(registry, scale.id, scale.calibrationDueAt, now);
    await audit(c, "scale-calibration", calibration.id, "recorded", calibration.evidenceRefs, { scaleId: scale.id, pointId });
    return jsonResponse({ scale, calibration }, 201);
  });

  app.get("/admin/muster/scales/:scaleId", async (c) => {
    const scale = await coreRegistry(c.env).calibratedScale(decodeURIComponent(c.req.param("scaleId")));
    if (!scale) return errorResponse(404, "unknown-scale", "calibrated scale is unknown");
    await saveScaleAlerts(coreRegistry(c.env), scale.id, scale.calibrationDueAt, Date.now());
    return jsonResponse({ scale, calibrations: await coreRegistry(c.env).listScaleCalibrations(scale.id) });
  });

  app.patch("/admin/muster/scales/:scaleId", async (c) => {
    const input = await body(c, z.object({ active: z.boolean() }).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const scale = await registry.calibratedScale(decodeURIComponent(c.req.param("scaleId")));
    if (!scale) return errorResponse(404, "unknown-scale", "calibrated scale is unknown");
    const updated = { ...scale, active: input.active, updatedAt: Date.now() };
    await registry.saveCalibratedScale(updated);
    await audit(c, "scale-calibration", scale.id, input.active ? "activated" : "deactivated", [], { pointId: scale.pointId });
    return jsonResponse({ scale: updated });
  });

  app.post("/admin/muster/scales/:scaleId/calibrations", async (c) => {
    const input = await body(c, z.object({ evidenceRefs: EvidenceRefs.min(1), validUntil: z.number().int().nonnegative() }).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const scale = await registry.calibratedScale(decodeURIComponent(c.req.param("scaleId")));
    if (!scale) return errorResponse(404, "unknown-scale", "calibrated scale is unknown");
    const now = Date.now();
    if (input.validUntil <= now) return errorResponse(400, "invalid-calibration", "calibration validity must be in the future");
    const calibration = ScaleCalibrationRecordSchema.parse({
      id: `scale-calibration:${crypto.randomUUID()}`,
      scaleId: scale.id,
      evidenceRefs: input.evidenceRefs,
      calibratedBy: c.get("opsIdentity").id,
      calibratedAt: now,
      validUntil: input.validUntil,
    });
    await registry.appendScaleCalibration(calibration);
    const updated = { ...scale, calibrationDueAt: input.validUntil, updatedAt: now };
    await registry.saveCalibratedScale(updated);
    await saveScaleAlerts(registry, scale.id, input.validUntil, now);
    await audit(c, "scale-calibration", calibration.id, "revalidated", calibration.evidenceRefs, { scaleId: scale.id });
    return jsonResponse({ scale: updated, calibration });
  });

  app.get("/admin/muster/runs/:runId/measurements", async (c) => {
    const registry = coreRegistry(c.env);
    const receipt = await registry.musterPointReceipt(decodeURIComponent(c.req.param("runId")));
    if (!receipt) return errorResponse(404, "unknown-muster-receipt", "Muster Point Receipt is unknown");
    if (!(await pointOperatorAllowed(c, receipt.pointId))) return errorResponse(403, "forbidden", "point-scoped staff or global admin required");
    return jsonResponse({ items: await registry.listMusterPointMeasurements(receipt.runId) });
  });

  app.post("/admin/muster/runs/:runId/measurements", async (c) => {
    const input = await body(c, z.object({
      measurementId: z.string().min(1),
      packages: z.array(PackageMeasurementSchema).min(1),
      totalActualWeightKg: z.number().finite().positive(),
      scaleId: z.string().min(1),
      scaleDisplayCaptureRefs: z.array(z.string().min(1)).min(1),
      notes: z.string().trim().min(1).max(2000).optional(),
    }).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const runId = decodeURIComponent(c.req.param("runId"));
    const receipt = await registry.musterPointReceipt(runId);
    if (!receipt) return errorResponse(409, "muster-receipt-required", "measurement requires the Run's prior Muster Point Receipt");
    if (!(await pointOperatorAllowed(c, receipt.pointId))) return errorResponse(403, "forbidden", "point-scoped staff or global admin required");
    const existing = (await registry.listMusterPointMeasurements(runId)).find((entry) => entry.id === input.measurementId);
    if (existing && (existing.pointId !== receipt.pointId || existing.scaleId !== input.scaleId ||
        existing.measuredByOperatorId !== c.get("opsIdentity").id ||
        JSON.stringify(existing.packages) !== JSON.stringify(input.packages) ||
        existing.totalActualWeightKg !== input.totalActualWeightKg ||
        JSON.stringify(existing.scaleDisplayCaptureRefs) !== JSON.stringify(input.scaleDisplayCaptureRefs) ||
        existing.notes !== input.notes)) {
      return errorResponse(409, "measurement-conflict", "measurement ids are not replaceable");
    }
    const measuredAt = existing?.measuredAt ?? Date.now();
    if (!existing) {
      const scale = await registry.calibratedScale(input.scaleId);
      if (!scale?.active || scale.pointId !== receipt.pointId || measuredAt > scale.calibrationDueAt) {
        return errorResponse(409, "scale-calibration-required", "measurement requires a currently calibrated scale at the receipt point");
      }
    }
    const capturedAt: number[] = [];
    for (const ref of input.scaleDisplayCaptureRefs) {
      const valid = await validateMusterEvidenceReference(c.env, ref, {
        runId,
        pointId: receipt.pointId,
        kind: "scale-display",
        eventId: input.measurementId,
        capturerId: c.get("opsIdentity").id,
      });
      if (valid instanceof Response) return valid;
      const uploadedAt = valid.uploaded.getTime();
      if (uploadedAt < receipt.receivedAt || uploadedAt > measuredAt + 5_000 || measuredAt - uploadedAt > 5 * 60 * 1000) {
        return errorResponse(409, "fresh-photo-required", "capture a fresh scale-display image for this measurement");
      }
      capturedAt.push(uploadedAt);
    }
    const measurement = MusterPointMeasurementSchema.parse({
      id: input.measurementId,
      runId,
      pointId: receipt.pointId,
      packages: input.packages,
      totalActualWeightKg: input.totalActualWeightKg,
      scaleId: input.scaleId,
      scaleDisplayCaptureRefs: input.scaleDisplayCaptureRefs,
      measuredByOperatorId: c.get("opsIdentity").id,
      measuredAt,
      notes: input.notes,
    });
    if (!existing) await registry.saveMusterPointMeasurement(measurement);
    for (const [index, captureRef] of measurement.scaleDisplayCaptureRefs.entries()) {
      const refused = await ensureMusterEvidence(registry, {
        id: `muster-evidence:${measurement.id}:${index}`,
        runId,
        kind: "scale-display",
        captureRef,
        capturedAt: capturedAt[index]!,
        receiptAt: receipt.receivedAt,
        deleteAfter: musterEvidenceDeleteAfter(receipt.receivedAt),
        status: "retained",
      });
      if (refused) return refused;
    }
    if (!existing) await audit(c, "muster-point", receipt.pointId, "measurement-recorded", measurement.scaleDisplayCaptureRefs, { runId, measurementId: measurement.id });
    return jsonResponse({ measurement, measurementPending: false });
  });

  app.post("/admin/muster/runs/:runId/custody-exception", requireOpsRole("admin"), async (c) => {
    const input = await body(c, z.object({
      event: z.enum(["receipt", "collection"]),
      pointId: z.string().min(1),
      challengeId: z.string().min(1),
      challenge: z.string().min(6).max(1000),
      photoCaptureRef: z.string().min(1),
      reason: z.string().trim().min(1).max(2000),
      collectedByParticipantId: z.string().min(1).optional(),
      designatedReceiverName: z.string().trim().min(1).max(100).optional(),
    }).strict());
    if (input instanceof Response) return input;
    const registry = coreRegistry(c.env);
    const runId = decodeURIComponent(c.req.param("runId"));
    const adminId = c.get("opsIdentity").id;
    const valid = await validateMusterEvidenceReference(c.env, input.photoCaptureRef, {
      runId,
      pointId: input.pointId,
      kind: input.event,
      eventId: input.challengeId,
      capturerId: adminId,
    });
    if (valid instanceof Response) return valid;
    const receipt = input.event === "collection" ? await registry.musterPointReceipt(runId) : null;
    if (input.event === "collection" && (!receipt || receipt.pointId !== input.pointId)) {
      return errorResponse(409, "muster-receipt-required", "Buyer Collection exception requires prior point receipt");
    }
    const runResponse = await c.env.RUN_DO.get(c.env.RUN_DO.idFromName(runId)).fetch(new Request("http://do/"));
    if (runResponse.ok) {
      const run = RunSchema.safeParse((await runResponse.json() as { run?: unknown }).run);
      const runPointId = run.success ? run.data.musterPoint?.pointId ?? (run.data.delivery.kind === "muster-point" ? run.data.delivery.musterPointId : undefined) : undefined;
      if (!run.success || run.data.delivery.kind !== "muster-point" || runPointId !== input.pointId) {
        return errorResponse(409, "muster-run-point-mismatch", "custody exception point does not match the Run snapshot");
      }
      const response = await c.env.RUN_DO.get(c.env.RUN_DO.idFromName(runId)).fetch(internalPost("/ops/muster/custody-exception", {
        ...input,
        operatorId: adminId,
        authorizedAt: Date.now(),
      }, correlationHeaders(c)));
      if (response.ok) await audit(c, "muster-point", input.pointId, "custody-exception", [input.photoCaptureRef], { runId, event: input.event, reason: input.reason });
      return response;
    }
    if (input.event !== "collection" || runResponse.status !== 404 || !receipt) {
      return errorResponse(409, "muster-run-unavailable", input.event === "collection" ? "post-close Collection requires durable custody records" : "custody exception requires the live Run");
    }
    const context = await musterCustodyContext(registry, runId, receipt.pointId);
    if (!context) return errorResponse(409, "muster-custody-context-required", "durable custody context is unavailable; collection is refused");
    if (context.designatedReceiverName !== undefined) {
      if (input.collectedByParticipantId !== undefined || input.designatedReceiverName !== context.designatedReceiverName) {
        return errorResponse(403, "forbidden", "this Run requires its designated receiver");
      }
    } else if (input.collectedByParticipantId !== context.buyerId || input.designatedReceiverName !== undefined) {
      return errorResponse(403, "forbidden", "this Run requires its buyer");
    }
    const issuance = await musterCollectionChallengeIssuance(registry, runId, receipt.pointId);
    if (!issuance) return errorResponse(409, "challenge-required", "the custody exception requires an actual Buyer Collection challenge");
    const existing = await registry.buyerCollection(runId);
    if (existing && (existing.pointId !== input.pointId || existing.challengeId !== input.challengeId ||
        existing.photoCaptureRef !== input.photoCaptureRef || existing.confirmedByOperatorId !== adminId ||
        (existing.collectedByParticipantId ?? null) !== (input.collectedByParticipantId ?? null) ||
        (existing.designatedReceiverName ?? null) !== (input.designatedReceiverName ?? null))) {
      return errorResponse(409, "collection-conflict", "Buyer Collection is write-once");
    }
    const collectedAt = existing?.collectedAt ?? Date.now();
    if (collectedAt >= issuance.issuedAt + DELIVERY_CODE_TTL_MS) {
      return errorResponse(409, "challenge-expired", "the Buyer Collection challenge expired; issue a fresh challenge and capture a new photo");
    }
    const expected = await issueMusterChallenge(c.env, runId, "collection", issuance.issuedAt, issuance.challengeId);
    if (expected.challengeId !== input.challengeId || !secretsEqual(expected.challenge, input.challenge) ||
        !secretsEqual(expected.challengeHash, issuance.challengeHash)) {
      return errorResponse(409, "invalid-challenge", "the Buyer Collection challenge is not valid for this custody exception");
    }
    const uploadedAt = valid.uploaded.getTime();
    if (valid.customMetadata?.mediaKind !== "image" || uploadedAt + 1_000 < issuance.issuedAt ||
        uploadedAt > collectedAt + 5_000 || collectedAt - uploadedAt > MUSTER_EVIDENCE_FRESHNESS_MS) {
      return errorResponse(409, "fresh-photo-required", "Capture a fresh admin-bound image for this custody transfer");
    }
    const collection = BuyerCollectionSchema.parse({
      runId,
      pointId: input.pointId,
      challengeId: input.challengeId,
      photoCaptureRef: input.photoCaptureRef,
      collectedByParticipantId: input.collectedByParticipantId ?? null,
      designatedReceiverName: input.designatedReceiverName ?? null,
      confirmedByOperatorId: adminId,
      collectedAt,
    });
    try {
      await registry.saveMusterCustodyException({ event: "collection", collection, adminId, reason: input.reason, occurredAt: collectedAt });
    } catch (error) {
      return errorResponse(409, "collection-conflict", error instanceof Error ? error.message : "Buyer Collection is write-once");
    }
    if (!existing) {
      await auditOps(c, {
        action: "muster-point.custody-exception",
        entityType: "muster-point",
        entityId: input.pointId,
        summary: `post-close Buyer Collection exception ${runId}`,
        metadata: { runId, event: input.event, reason: input.reason },
      });
    }
    return jsonResponse({ collection: await registry.buyerCollection(runId) ?? collection, exception: { event: input.event, reason: input.reason, operatorId: adminId } });
  });

  return app;
}
