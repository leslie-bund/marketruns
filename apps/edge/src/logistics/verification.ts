import { Hono, type Context, type MiddlewareHandler } from "hono";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Env } from "../config/env.js";
import { edgeRedis } from "../config/redis.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { requireOpsRole } from "../ops-console/auth.js";
import { createLogisticsDatabase, logisticsDatabaseConfigured, type LogisticsDatabase } from "./db.js";
import { operatorProxyAuth, operatorProxyIdentity } from "./operator-auth.js";
import { afterLogisticsCommit, type LogisticsInvalidationRuntime } from "./repository.js";

export const MAX_PROPERTY_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const PROPERTY_DOCUMENT_KINDS = ["deed", "lease", "land-use", "utility-bill"] as const;
export const VERIFICATION_ALERT_THRESHOLDS = ["14-day", "7-day", "1-day", "overdue"] as const;

const IdSchema = z.string().trim().min(1).max(200);
const EvidenceRefSchema = z.string().trim().min(1).max(2048).refine((value) => value.startsWith("r2://archive/"), {
  message: "Evidence must use a private R2 reference",
});
const ReasonSchema = z.string().trim().min(1).max(2000);
const DocumentKindSchema = z.enum(PROPERTY_DOCUMENT_KINDS);
const InspectionKindSchema = z.enum(["initial", "monthly"]);
const TimestampSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const VerificationDocumentCreateSchema = z.object({
  kind: DocumentKindSchema,
  evidenceRef: EvidenceRefSchema,
  validUntil: TimestampSchema.optional(),
}).strict().superRefine((input, context) => {
  if (input.kind === "lease" && input.validUntil === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Lease validity is required" });
  }
  if (input.kind !== "lease" && input.validUntil !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Only a lease has document validity" });
  }
});
export const PremisesEvidenceCreateSchema = z.object({
  kind: InspectionKindSchema,
  inspectedAt: TimestampSchema,
  evidenceRefs: z.array(EvidenceRefSchema).min(1).max(20),
  note: ReasonSchema,
}).strict();
export const VerificationDocumentReviewSchema = z.object({
  decision: z.enum(["verified", "rejected"]),
  reason: ReasonSchema,
  evidenceRef: EvidenceRefSchema,
}).strict();
export const PremisesInspectionReviewSchema = z.object({
  decision: z.enum(["confirmed", "rejected"]),
  reason: ReasonSchema,
  evidenceRef: EvidenceRefSchema,
}).strict();
export const DirectPremisesInspectionSchema = z.object({
  organizationId: IdSchema,
  kind: InspectionKindSchema,
  inspectedAt: TimestampSchema,
  evidenceRefs: z.array(EvidenceRefSchema).min(1).max(20),
  reason: ReasonSchema,
}).strict();

export class VerificationError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
    this.name = "VerificationError";
  }
}

export interface VerificationScope {
  participantId: string;
  userId: string;
  memberId: string;
  organizationId: string;
  pointId: string;
  role: "owner" | "manager" | "receiver" | "dispatcher" | "viewer";
}

export interface VerificationDocument {
  id: string;
  pointId: string;
  organizationId: string;
  kind: typeof PROPERTY_DOCUMENT_KINDS[number];
  evidenceRef: string;
  submittedByUserId: string;
  submittedByParticipantId: string;
  submittedAt: number;
  validUntil: number | null;
  status: "pending" | "verified" | "rejected" | "expired";
  reviewedBy: string | null;
  reviewedAt: number | null;
  reviewReason: string | null;
  reviewEvidenceRef: string | null;
}

export interface PremisesInspection {
  id: string;
  pointId: string;
  organizationId: string;
  kind: "initial" | "monthly";
  source: "operator" | "ops";
  evidenceRefs: string[];
  inspectorUserId: string;
  inspectorParticipantId: string | null;
  inspectedAt: number;
  submittedByUserId: string;
  submittedByParticipantId: string;
  submittedAt: number;
  nextDueAt: number;
  note: string;
  status: "pending" | "confirmed" | "rejected";
  confirmedBy: string | null;
  confirmedAt: number | null;
  reviewReason: string | null;
  reviewEvidenceRef: string | null;
}

interface DocumentCreate {
  id: string;
  kind: typeof PROPERTY_DOCUMENT_KINDS[number];
  evidenceRef: string;
  validUntil?: number;
  submittedAt: number;
}

interface InspectionCreate {
  id: string;
  kind: "initial" | "monthly";
  inspectedAt: number;
  evidenceRefs: string[];
  note: string;
  submittedAt: number;
  nextDueAt: number;
}

interface OpsActor { id: string }
interface PointOrganization { pointId: string; organizationId: string }

export interface VerificationStore {
  resolveScope(userId: string, organizationId: string, pointId: string): Promise<VerificationScope>;
  listDocuments(filter?: PointOrganization): Promise<VerificationDocument[]>;
  createDocument(scope: VerificationScope, input: DocumentCreate): Promise<VerificationDocument>;
  listInspections(filter?: PointOrganization): Promise<PremisesInspection[]>;
  createInspection(scope: VerificationScope, input: InspectionCreate): Promise<PremisesInspection>;
  reviewDocument(actor: OpsActor, documentId: string, review: z.infer<typeof VerificationDocumentReviewSchema>, now: number): Promise<VerificationDocument>;
  reviewInspection(actor: OpsActor, inspectionId: string, review: z.infer<typeof PremisesInspectionReviewSchema>, now: number): Promise<PremisesInspection>;
  confirmDirectInspection(actor: OpsActor, pointId: string, input: z.infer<typeof DirectPremisesInspectionSchema>, now: number): Promise<PremisesInspection>;
  verificationQueue(now: number): Promise<Record<string, unknown>>;
}

export type VerificationAlertThreshold = typeof VERIFICATION_ALERT_THRESHOLDS[number] | null;

export function verificationAlertThreshold(dueAt: number, now: number): VerificationAlertThreshold {
  const remaining = dueAt - now;
  if (remaining <= 0) return "overdue";
  if (remaining <= 24 * 60 * 60 * 1000) return "1-day";
  if (remaining <= 7 * 24 * 60 * 60 * 1000) return "7-day";
  if (remaining <= 14 * 24 * 60 * 60 * 1000) return "14-day";
  return null;
}

export function verificationAlertDedupeKey(
  pointId: string,
  dueAt: number,
  threshold: Exclude<VerificationAlertThreshold, null>,
  recipient: "operator-organization" | "ops",
): string {
  return `logistics.verification.alert:${pointId}:${dueAt}:${threshold}:${recipient}`;
}

export function nextMonthlyVerificationDue(inspectedAt: number): number {
  const date = new Date(inspectedAt);
  let year = date.getUTCFullYear();
  let month = date.getUTCMonth() + 1;
  if (month === 12) { year += 1; month = 0; }
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(
    year,
    month,
    Math.min(date.getUTCDate(), lastDay),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    date.getUTCMilliseconds(),
  );
}

export function lawfulControlMissing(
  documents: Array<Pick<VerificationDocument, "kind" | "status" | "validUntil">>,
  now: number,
): string[] {
  const verified = documents.filter((document) => document.status === "verified");
  const missing: string[] = [];
  const lawfulTitle = verified.some((document) => document.kind === "deed") ||
    verified.some((document) => document.kind === "lease" && document.validUntil !== null && document.validUntil > now);
  if (!lawfulTitle) missing.push("deed-or-valid-lease");
  if (!verified.some((document) => document.kind === "land-use")) missing.push("land-use");
  if (!verified.some((document) => document.kind === "utility-bill")) missing.push("utility-bill");
  return missing;
}

export function pointEligibleForNewRoutes(point: {
  operationalState: string;
  verification: string;
  verificationDueAt: number | null;
}, now: number): boolean {
  return point.operationalState === "active" && point.verification === "verified" &&
    point.verificationDueAt !== null && point.verificationDueAt > now;
}

type Row = Record<string, unknown>;
type Transaction = Parameters<Parameters<LogisticsDatabase["transaction"]>[0]>[0];
type Executor = LogisticsDatabase | Transaction;
const text = (value: unknown): string => String(value);
const millis = (value: unknown): number => value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
const date = (value: number | null | undefined): string | null => value === null || value === undefined ? null : new Date(value).toISOString();
const optional = (value: unknown): string | null => value === null || value === undefined ? null : text(value);

async function rows(executor: Executor, query: SQL): Promise<Row[]> {
  const result = await executor.execute(query);
  return Array.isArray(result) ? result as Row[] : Array.from(result as unknown as Iterable<Row>);
}
async function one(executor: Executor, query: SQL): Promise<Row | null> { return (await rows(executor, query))[0] ?? null; }
function required(row: Row | null, message: string): Row {
  if (!row) throw new VerificationError(404, "not-found", message);
  return row;
}
async function outbox(tx: Transaction, input: {
  id: string;
  aggregateId: string;
  eventType: string;
  dedupeKey: string;
  payload: unknown;
  now: number;
}): Promise<boolean> {
  const inserted = await rows(tx, sql`
    INSERT INTO fulfillment_outbox (
      id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at, created_at
    ) VALUES (
      ${input.id}, 'logistics-point', ${input.aggregateId}, ${input.eventType}, ${input.dedupeKey},
      ${JSON.stringify(input.payload)}::jsonb, 'pending', ${date(input.now)}, ${date(input.now)}
    ) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id
  `);
  return inserted.length > 0;
}

function documentProjection(row: Row): VerificationDocument {
  return {
    id: text(row.id), pointId: text(row.point_id), organizationId: text(row.organization_id),
    kind: text(row.kind) as VerificationDocument["kind"], evidenceRef: text(row.evidence_ref),
    submittedByUserId: text(row.submitted_by_user_id), submittedByParticipantId: text(row.submitted_by_participant_id),
    submittedAt: millis(row.submitted_at), validUntil: row.valid_until === null ? null : millis(row.valid_until),
    status: text(row.status) as VerificationDocument["status"], reviewedBy: optional(row.reviewed_by),
    reviewedAt: row.reviewed_at === null ? null : millis(row.reviewed_at), reviewReason: optional(row.review_reason),
    reviewEvidenceRef: optional(row.review_evidence_ref),
  };
}

function inspectionProjection(row: Row): PremisesInspection {
  return {
    id: text(row.id), pointId: text(row.point_id), organizationId: text(row.organization_id),
    kind: text(row.kind) as PremisesInspection["kind"], source: text(row.source) as PremisesInspection["source"],
    evidenceRefs: row.evidence_refs as string[], inspectorUserId: text(row.inspector_user_id),
    inspectorParticipantId: optional(row.inspector_participant_id), inspectedAt: millis(row.inspected_at),
    submittedByUserId: text(row.submitted_by_user_id), submittedByParticipantId: text(row.submitted_by_participant_id),
    submittedAt: millis(row.submitted_at), nextDueAt: millis(row.next_due_at), note: text(row.note),
    status: text(row.status) as PremisesInspection["status"], confirmedBy: optional(row.confirmed_by),
    confirmedAt: row.confirmed_at === null ? null : millis(row.confirmed_at), reviewReason: optional(row.review_reason),
    reviewEvidenceRef: optional(row.review_evidence_ref),
  };
}

export class PostgresVerificationStore implements VerificationStore {
  constructor(
    private readonly db: LogisticsDatabase,
    private readonly redis?: LogisticsInvalidationRuntime | null,
  ) {}

  async resolveScope(userId: string, organizationId: string, pointId: string): Promise<VerificationScope> {
    const row = await one(this.db, sql`
      SELECT member.id AS member_id, member.role, link.participant_id, link.user_id
      FROM participant_auth_participant_link link
      JOIN operator_member member ON member.user_id = link.user_id
      JOIN logistics_network_points point ON point.organization_id = member.organization_id
      WHERE link.user_id = ${userId} AND member.organization_id = ${organizationId} AND point.id = ${pointId}
      LIMIT 1
    `);
    if (!row) throw new VerificationError(403, "point-scope-required", "Authenticated Participant has no mapped Organization Point Role");
    const role = text(row.role) as VerificationScope["role"];
    if (!["owner", "manager", "receiver", "dispatcher", "viewer"].includes(role)) {
      throw new VerificationError(403, "forbidden", "Organization Point Role is not recognized");
    }
    return { participantId: text(row.participant_id), userId: text(row.user_id), memberId: text(row.member_id), organizationId, pointId, role };
  }

  private async assertScope(tx: Transaction, scope: VerificationScope, submit = false): Promise<void> {
    const current = await one(tx, sql`
      SELECT member.role FROM participant_auth_participant_link link
      JOIN operator_member member ON member.user_id = link.user_id AND member.id = ${scope.memberId}
      JOIN logistics_network_points point ON point.organization_id = member.organization_id
      WHERE link.user_id = ${scope.userId} AND link.participant_id = ${scope.participantId}
        AND member.organization_id = ${scope.organizationId} AND point.id = ${scope.pointId}
    `);
    if (!current) throw new VerificationError(403, "point-scope-required", "A current mapped Organization Point Role is required");
    if (submit && !["owner", "manager"].includes(text(current.role))) {
      throw new VerificationError(403, "verification-submit-forbidden", "Only Organization owners and managers may submit verification evidence");
    }
  }

  private async assertPointOrganization(tx: Transaction, pointId: string, organizationId: string): Promise<Row> {
    return required(await one(tx, sql`
      SELECT * FROM logistics_network_points WHERE id = ${pointId} AND organization_id = ${organizationId}
    `), "Logistics Point and Organization mapping not found");
  }

  async listDocuments(filter?: PointOrganization) {
    const result = await rows(this.db, sql`
      SELECT * FROM verification_documents
      ${filter ? sql`WHERE point_id = ${filter.pointId} AND organization_id = ${filter.organizationId}` : sql``}
      ORDER BY submitted_at DESC, id
    `);
    return result.map(documentProjection);
  }

  async createDocument(scope: VerificationScope, input: DocumentCreate) {
    return this.db.transaction(async (tx) => {
      await this.assertScope(tx, scope, true);
      await this.assertPointOrganization(tx, scope.pointId, scope.organizationId);
      if (input.kind === "lease" && (!input.validUntil || input.validUntil <= input.submittedAt)) {
        throw new VerificationError(409, "lease-expired", "A lease must have a future validity timestamp at submission");
      }
      if (input.kind !== "lease" && input.validUntil !== undefined) {
        throw new VerificationError(400, "invalid-document-validity", "Only lease documents have a validity timestamp");
      }
      await tx.execute(sql`
        INSERT INTO verification_documents (
          id, point_id, organization_id, kind, evidence_ref, submitted_by_user_id, submitted_by_participant_id,
          submitted_at, valid_until, status
        ) VALUES (
          ${input.id}, ${scope.pointId}, ${scope.organizationId}, ${input.kind}, ${input.evidenceRef},
          ${scope.userId}, ${scope.participantId}, ${date(input.submittedAt)}, ${date(input.validUntil)}, 'pending'
        )
      `);
      const stored = required(await one(tx, sql`SELECT * FROM verification_documents WHERE id = ${input.id}`), "Verification Document was not stored");
      await outbox(tx, {
        id: `outbox:verification-document:${input.id}`, aggregateId: scope.pointId,
        eventType: "logistics.verification-document.submitted", dedupeKey: `logistics.verification-document.submitted:${input.id}`,
        payload: { documentId: input.id, pointId: scope.pointId, organizationId: scope.organizationId, kind: input.kind }, now: input.submittedAt,
      });
      return documentProjection(stored);
    });
  }

  async listInspections(filter?: PointOrganization) {
    const result = await rows(this.db, sql`
      SELECT * FROM premises_verification_inspections
      ${filter ? sql`WHERE point_id = ${filter.pointId} AND organization_id = ${filter.organizationId}` : sql``}
      ORDER BY inspected_at DESC, id
    `);
    return result.map(inspectionProjection);
  }

  async createInspection(scope: VerificationScope, input: InspectionCreate) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL TIME ZONE 'UTC'`);
      await this.assertScope(tx, scope, true);
      await this.assertPointOrganization(tx, scope.pointId, scope.organizationId);
      if (input.inspectedAt > input.submittedAt) throw new VerificationError(400, "inspection-in-future", "In-person inspection time cannot be in the future");
      await tx.execute(sql`
        INSERT INTO premises_verification_inspections (
          id, point_id, organization_id, kind, source, evidence_refs, inspector_user_id, inspector_participant_id,
          inspected_at, submitted_by_user_id, submitted_by_participant_id, submitted_at, next_due_at, note, status
        ) VALUES (
          ${input.id}, ${scope.pointId}, ${scope.organizationId}, ${input.kind}, 'operator', ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(input.evidenceRefs)}::jsonb)),
          ${scope.userId}, ${scope.participantId}, ${date(input.inspectedAt)}, ${scope.userId}, ${scope.participantId},
          ${date(input.submittedAt)}, ${date(input.nextDueAt)}, ${input.note}, 'pending'
        )
      `);
      const stored = required(await one(tx, sql`SELECT * FROM premises_verification_inspections WHERE id = ${input.id}`), "Premises inspection was not stored");
      await outbox(tx, {
        id: `outbox:premises-inspection:${input.id}`, aggregateId: scope.pointId,
        eventType: "logistics.premises-inspection.submitted", dedupeKey: `logistics.premises-inspection.submitted:${input.id}`,
        payload: { inspectionId: input.id, pointId: scope.pointId, organizationId: scope.organizationId, kind: input.kind, nextDueAt: input.nextDueAt }, now: input.submittedAt,
      });
      return inspectionProjection(stored);
    });
  }

  async reviewDocument(actor: OpsActor, documentId: string, review: z.infer<typeof VerificationDocumentReviewSchema>, now: number) {
    return this.db.transaction(async (tx) => {
      const current = required(await one(tx, sql`SELECT * FROM verification_documents WHERE id = ${documentId} FOR UPDATE`), "Verification Document not found");
      if (current.status !== "pending") throw new VerificationError(409, "review-write-once", "Only a pending Verification Document can be reviewed");
      if (actor.id === text(current.submitted_by_user_id) || actor.id === text(current.submitted_by_participant_id)) {
        throw new VerificationError(403, "self-verification-forbidden", "An operator cannot verify their own document");
      }
      if (review.decision === "verified" && current.kind === "lease" && millis(current.valid_until) <= now) {
        throw new VerificationError(409, "lease-expired", "An expired lease cannot establish lawful control");
      }
      const changed = await rows(tx, sql`
        UPDATE verification_documents SET status = ${review.decision}, reviewed_by = ${actor.id}, reviewed_at = ${date(now)},
          review_reason = ${review.reason}, review_evidence_ref = ${review.evidenceRef}
        WHERE id = ${documentId} AND status = 'pending' RETURNING *
      `);
      if (changed.length === 0) throw new VerificationError(409, "review-write-once", "Verification Document was reviewed concurrently");
      await outbox(tx, {
        id: `outbox:verification-document-review:${documentId}`, aggregateId: text(current.point_id),
        eventType: "logistics.verification-document.reviewed", dedupeKey: `logistics.verification-document.reviewed:${documentId}`,
        payload: { documentId, decision: review.decision, reviewedBy: actor.id, reason: review.reason, evidenceRef: review.evidenceRef }, now,
      });
      return documentProjection(changed[0]!);
    });
  }

  private async assertInspectionPrerequisites(tx: Transaction, inspection: Row, now: number): Promise<void> {
    const documents = (await rows(tx, sql`
      SELECT kind, status, valid_until FROM verification_documents
      WHERE point_id = ${text(inspection.point_id)} AND organization_id = ${text(inspection.organization_id)}
    `)).map((row) => ({ kind: text(row.kind) as VerificationDocument["kind"], status: text(row.status) as VerificationDocument["status"], validUntil: row.valid_until === null ? null : millis(row.valid_until) }));
    const missing = lawfulControlMissing(documents, now);
    if (missing.length > 0) {
      throw new VerificationError(409, "lawful-control-evidence-required", `Verified deed or valid lease, land-use, and utility-bill evidence are required: ${missing.join(", ")}`);
    }
    if (inspection.kind === "monthly") {
      const initial = await one(tx, sql`
        SELECT id FROM premises_verification_inspections
        WHERE point_id = ${text(inspection.point_id)} AND kind = 'initial' AND status = 'confirmed'
      `);
      if (!initial) throw new VerificationError(409, "initial-inspection-required", "Monthly verification requires a confirmed initial in-person inspection");
    } else {
      const initial = await one(tx, sql`
        SELECT id FROM premises_verification_inspections
        WHERE point_id = ${text(inspection.point_id)} AND kind = 'initial' AND status = 'confirmed' AND id <> ${text(inspection.id)}
      `);
      if (initial) throw new VerificationError(409, "initial-inspection-exists", "Initial in-person verification is already confirmed");
    }
  }

  private async applyPointVerification(tx: Transaction, inspection: Row, actor: OpsActor, now: number): Promise<void> {
    if (millis(inspection.next_due_at) <= now) {
      throw new VerificationError(409, "inspection-stale", "A fresh in-person inspection is required because its monthly due date has already elapsed");
    }
    const changed = await rows(tx, sql`
      UPDATE logistics_network_points SET verification = 'verified', verified_by = ${actor.id}, verified_at = ${date(now)},
        verification_due_at = ${inspection.next_due_at}, updated_at = ${date(now)}
      WHERE id = ${text(inspection.point_id)} AND organization_id = ${text(inspection.organization_id)}
      RETURNING id
    `);
    if (changed.length === 0) throw new VerificationError(409, "point-organization-mismatch", "Inspection Point and Organization mapping is no longer valid");
  }

  async reviewInspection(actor: OpsActor, inspectionId: string, review: z.infer<typeof PremisesInspectionReviewSchema>, now: number) {
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const current = required(await one(tx, sql`SELECT * FROM premises_verification_inspections WHERE id = ${inspectionId} FOR UPDATE`), "Premises inspection not found");
      if (current.status !== "pending") throw new VerificationError(409, "review-write-once", "Only a pending premises inspection can be reviewed");
      if (actor.id === text(current.submitted_by_user_id) || actor.id === text(current.submitted_by_participant_id) ||
          actor.id === text(current.inspector_user_id) || actor.id === optional(current.inspector_participant_id)) {
        throw new VerificationError(403, "self-verification-forbidden", "Operator premises evidence requires independent Ops confirmation");
      }
      if (review.decision === "confirmed") await this.assertInspectionPrerequisites(tx, current, now);
      const changed = await rows(tx, sql`
        UPDATE premises_verification_inspections SET status = ${review.decision}, confirmed_by = ${actor.id}, confirmed_at = ${date(now)},
          review_reason = ${review.reason}, review_evidence_ref = ${review.evidenceRef}
        WHERE id = ${inspectionId} AND status = 'pending' RETURNING *
      `);
      if (changed.length === 0) throw new VerificationError(409, "review-write-once", "Premises inspection was reviewed concurrently");
      if (review.decision === "confirmed") await this.applyPointVerification(tx, current, actor, now);
      await outbox(tx, {
        id: `outbox:premises-inspection-review:${inspectionId}`, aggregateId: text(current.point_id),
        eventType: "logistics.premises-inspection.reviewed", dedupeKey: `logistics.premises-inspection.reviewed:${inspectionId}`,
        payload: { inspectionId, decision: review.decision, reviewedBy: actor.id, nextDueAt: millis(current.next_due_at), reason: review.reason, evidenceRef: review.evidenceRef }, now,
      });
      return inspectionProjection(changed[0]!);
    }), { config: review.decision === "confirmed" });
  }

  async confirmDirectInspection(actor: OpsActor, pointId: string, input: z.infer<typeof DirectPremisesInspectionSchema>, now: number) {
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL TIME ZONE 'UTC'`);
      await this.assertPointOrganization(tx, pointId, input.organizationId);
      if (input.inspectedAt > now) throw new VerificationError(400, "inspection-in-future", "In-person inspection time cannot be in the future");
      const id = `premises-inspection:${crypto.randomUUID()}`;
      const nextDueAt = nextMonthlyVerificationDue(input.inspectedAt);
      const inspection: Row = {
        id, point_id: pointId, organization_id: input.organizationId, kind: input.kind,
      };
      await this.assertInspectionPrerequisites(tx, inspection, now);
      await tx.execute(sql`
        INSERT INTO premises_verification_inspections (
          id, point_id, organization_id, kind, source, evidence_refs, inspector_user_id, inspector_participant_id,
          inspected_at, submitted_by_user_id, submitted_by_participant_id, submitted_at, next_due_at, note, status,
          confirmed_by, confirmed_at, review_reason, review_evidence_ref
        ) VALUES (
          ${id}, ${pointId}, ${input.organizationId}, ${input.kind}, 'ops', ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(input.evidenceRefs)}::jsonb)),
          ${actor.id}, ${actor.id}, ${date(input.inspectedAt)}, ${actor.id}, ${actor.id}, ${date(now)}, ${date(nextDueAt)},
          ${input.reason}, 'confirmed', ${actor.id}, ${date(now)}, ${input.reason}, ${input.evidenceRefs[0]!}
        )
      `);
      const stored = required(await one(tx, sql`SELECT * FROM premises_verification_inspections WHERE id = ${id}`), "Premises inspection was not stored");
      await this.applyPointVerification(tx, stored, actor, now);
      await outbox(tx, {
        id: `outbox:premises-inspection-direct:${id}`, aggregateId: pointId,
        eventType: "logistics.premises-inspection.confirmed", dedupeKey: `logistics.premises-inspection.confirmed:${id}`,
        payload: { inspectionId: id, pointId, organizationId: input.organizationId, kind: input.kind, inspectorId: actor.id, inspectedAt: input.inspectedAt, nextDueAt }, now,
      });
      return inspectionProjection(stored);
    }), { config: true });
  }

  async verificationQueue(now: number) {
    const [documents, inspections, points] = await Promise.all([
      rows(this.db, sql`SELECT * FROM verification_documents WHERE status = 'pending' ORDER BY submitted_at, id`),
      rows(this.db, sql`SELECT * FROM premises_verification_inspections WHERE status = 'pending' ORDER BY submitted_at, id`),
      rows(this.db, sql`
        SELECT id, organization_id, name, operational_state, verification, verified_at, verification_due_at
        FROM logistics_network_points
        WHERE verification_due_at IS NOT NULL AND verification_due_at <= ${date(now + 14 * 24 * 60 * 60 * 1000)}
        ORDER BY verification_due_at, id
      `),
    ]);
    return {
      documents: documents.map(documentProjection),
      inspections: inspections.map(inspectionProjection),
      points: points.map((point) => ({
        pointId: text(point.id), organizationId: optional(point.organization_id), name: text(point.name),
        operationalState: text(point.operational_state), verification: text(point.verification),
        verifiedAt: point.verified_at === null ? null : millis(point.verified_at),
        verificationDueAt: millis(point.verification_due_at),
        overdue: millis(point.verification_due_at) <= now,
        eligibleForNewRoutes: pointEligibleForNewRoutes({
          operationalState: text(point.operational_state), verification: text(point.verification), verificationDueAt: millis(point.verification_due_at),
        }, now),
        alertThreshold: verificationAlertThreshold(millis(point.verification_due_at), now),
      })),
    };
  }
}

export interface VerificationSchedulerResult {
  expiredDocuments: number;
  alertsCreated: number;
  pointsEvaluated: number;
}

export async function runVerificationScheduler(input: {
  db: LogisticsDatabase;
  now?: number;
  redis?: LogisticsInvalidationRuntime | null;
}): Promise<VerificationSchedulerResult> {
  const now = input.now ?? Date.now();
  return afterLogisticsCommit(input.redis, () => input.db.transaction(async (tx) => {
    const expired = await rows(tx, sql`
      UPDATE verification_documents SET status = 'expired'
      WHERE kind = 'lease' AND status IN ('pending', 'verified') AND valid_until <= ${date(now)}
      RETURNING id, point_id, organization_id
    `);
    if (expired.length > 0) {
      await tx.execute(sql`
        UPDATE logistics_network_points point SET verification_due_at = CASE
          WHEN point.verification_due_at IS NULL OR point.verification_due_at > ${date(now)} THEN ${date(now)}
          ELSE point.verification_due_at END,
          updated_at = ${date(now)}
        WHERE point.verification = 'verified' AND EXISTS (
          SELECT 1 FROM verification_documents lease
          WHERE lease.point_id = point.id AND lease.organization_id = point.organization_id
            AND lease.kind = 'lease' AND lease.status = 'expired'
        ) AND NOT EXISTS (
          SELECT 1 FROM verification_documents control
          WHERE control.point_id = point.id AND control.organization_id = point.organization_id AND control.status = 'verified'
            AND (control.kind = 'deed' OR (control.kind = 'lease' AND control.valid_until > ${date(now)}))
        )
      `);
    }
    const points = await rows(tx, sql`
      SELECT id, organization_id, verification_due_at FROM logistics_network_points
      WHERE organization_id IS NOT NULL AND verification_due_at IS NOT NULL
        AND verification_due_at <= ${date(now + 14 * 24 * 60 * 60 * 1000)}
      ORDER BY verification_due_at, id
    `);
    let alertsCreated = 0;
    for (const point of points) {
      const dueAt = millis(point.verification_due_at);
      const threshold = verificationAlertThreshold(dueAt, now);
      if (!threshold) continue;
      for (const recipient of ["operator-organization", "ops"] as const) {
        const dedupeKey = verificationAlertDedupeKey(text(point.id), dueAt, threshold, recipient);
        const created = await outbox(tx, {
          id: `verification-alert:${text(point.id)}:${dueAt}:${threshold}:${recipient}`,
          aggregateId: text(point.id), eventType: "logistics.verification.alert", dedupeKey,
          payload: {
            pointId: text(point.id), threshold, dueAt,
            recipient: recipient === "ops" ? { kind: "ops" } : { kind: "operator-organization", organizationId: text(point.organization_id) },
            channels: ["in-app", "push", "email"],
          },
          now,
        });
        if (created) alertsCreated += 1;
      }
    }
    return { expiredDocuments: expired.length, alertsCreated, pointsEvaluated: points.length };
  }), (result) => ({ config: result.expiredDocuments > 0 }));
}

export async function runVerificationSchedulerFromEnv(
  env: Pick<Env, "DATABASE_URL" | "HYPERDRIVE" | "EDGE_ENV" | "UPSTASH_REDIS_REST_URL" | "UPSTASH_REDIS_REST_TOKEN">,
  now = Date.now(),
): Promise<VerificationSchedulerResult> {
  if (!logisticsDatabaseConfigured(env)) throw new VerificationError(503, "verification-database-unconfigured", "Configure HYPERDRIVE or local DATABASE_URL");
  const resources = createLogisticsDatabase(env);
  try {
    return await runVerificationScheduler({ db: resources.db, now, redis: edgeRedis(env) });
  } finally {
    await resources.client.end();
  }
}

const PROPERTY_MEDIA_TYPES = new Map([
  ["application/pdf", "pdf"],
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

export function propertyMediaMatches(bytes: ArrayBuffer, contentType: string): boolean {
  const value = new Uint8Array(bytes);
  const starts = (...expected: number[]) => expected.every((byte, index) => value[index] === byte);
  if (contentType === "application/pdf") return starts(0x25, 0x50, 0x44, 0x46, 0x2d);
  if (contentType === "image/jpeg") return starts(0xff, 0xd8, 0xff);
  if (contentType === "image/png") return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (contentType === "image/webp") {
    return starts(0x52, 0x49, 0x46, 0x46) && value[8] === 0x57 && value[9] === 0x45 && value[10] === 0x42 && value[11] === 0x50;
  }
  return false;
}

export interface VerificationRouteOptions {
  store?: VerificationStore;
  musterInternalToken?: string;
  now?: () => number;
  newId?: () => string;
}

type VerificationEnv = Env & { MUSTER_INTERNAL_TOKEN?: string };
type VerificationHonoEnv = { Bindings: VerificationEnv };
type VerificationContext = Context<VerificationHonoEnv>;

function verificationFailure(error: unknown): Response {
  if (error instanceof VerificationError) return errorResponse(error.status, error.code, error.message);
  if (error instanceof z.ZodError) return errorResponse(400, "invalid-request", "Verification request failed validation", { issues: error.issues });
  return errorResponse(503, "verification-unavailable", error instanceof Error ? error.message : String(error));
}

function withVerificationStore(options: VerificationRouteOptions, handler: (c: VerificationContext, store: VerificationStore) => Promise<Response>) {
  return async (c: VerificationContext): Promise<Response> => {
    let resources: ReturnType<typeof createLogisticsDatabase> | undefined;
    try {
      let store = options.store;
      if (!store) {
        if (!logisticsDatabaseConfigured(c.env)) {
          return errorResponse(503, "verification-database-unconfigured", "Configure HYPERDRIVE or local DATABASE_URL for verification");
        }
        resources = createLogisticsDatabase(c.env);
        store = new PostgresVerificationStore(resources.db, edgeRedis(c.env));
      }
      return await handler(c, store);
    } catch (error) {
      return verificationFailure(error);
    } finally {
      if (resources) await resources.client.end().catch(() => undefined);
    }
  };
}

async function body<T>(c: VerificationContext, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(await c.req.json().catch(() => null));
}
function pathId(c: VerificationContext, name: string): string { return IdSchema.parse(c.req.param(name)); }
function currentTime(options: VerificationRouteOptions): number { return (options.now ?? Date.now)(); }
function newId(options: VerificationRouteOptions, prefix: string): string { return `${prefix}:${(options.newId ?? crypto.randomUUID)()}`; }

const opsVerificationAuthenticated: MiddlewareHandler<VerificationHonoEnv> = async (c, next) => {
  const identity = c.get("opsIdentity");
  if (!identity) return errorResponse(401, "unauthenticated", "Existing Ops authentication is required");
  if (identity.mustChangePassword) return errorResponse(403, "password-change-required", "Change the bootstrap password before verification review");
  await next();
};
function opsActor(c: VerificationContext): OpsActor {
  const identity = c.get("opsIdentity");
  if (!identity) throw new VerificationError(401, "unauthenticated", "Existing Ops authentication is required");
  return { id: identity.id };
}

async function operatorScope(c: VerificationContext, store: VerificationStore, pointId: string): Promise<VerificationScope> {
  const identity = operatorProxyIdentity(c);
  if (identity.pointId !== pointId || (c.req.query("organizationId") !== undefined && c.req.query("organizationId") !== identity.organizationId)) {
    throw new VerificationError(403, "proxy-scope-mismatch", "Authenticated proxy headers must match the requested Point and Organization");
  }
  return store.resolveScope(identity.userId, identity.organizationId, pointId);
}
function requireVerificationSubmissionRole(scope: VerificationScope): void {
  if (scope.role !== "owner" && scope.role !== "manager") {
    throw new VerificationError(403, "verification-submit-forbidden", "Only Organization owners and managers may submit verification evidence");
  }
}

function bucket(c: VerificationContext): R2Bucket {
  if (!c.env.ARCHIVE_BUCKET) throw new VerificationError(503, "verification-storage-unconfigured", "ARCHIVE_BUCKET private R2 storage is required");
  return c.env.ARCHIVE_BUCKET;
}

async function rawPropertyMedia(c: VerificationContext): Promise<{ bytes: ArrayBuffer; contentType: string; extension: string }> {
  const contentType = (c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const extension = PROPERTY_MEDIA_TYPES.get(contentType);
  if (!extension) throw new VerificationError(415, "invalid-property-media", "Property evidence accepts raw PDF, JPEG, PNG, or WebP bytes");
  const declared = Number(c.req.header("content-length"));
  if (Number.isFinite(declared) && declared > MAX_PROPERTY_DOCUMENT_BYTES) {
    throw new VerificationError(413, "property-media-too-large", "Property evidence exceeds 10 MB");
  }
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength === 0) throw new VerificationError(400, "empty-property-media", "Property evidence body is empty");
  if (bytes.byteLength > MAX_PROPERTY_DOCUMENT_BYTES) throw new VerificationError(413, "property-media-too-large", "Property evidence exceeds 10 MB");
  if (!propertyMediaMatches(bytes, contentType)) throw new VerificationError(415, "property-media-signature-mismatch", "Property evidence bytes do not match their declared media type");
  return { bytes, contentType, extension };
}

async function validateStoredEvidence(
  c: VerificationContext,
  scope: VerificationScope,
  ref: string,
  expectedKind?: typeof PROPERTY_DOCUMENT_KINDS[number] | "premises",
): Promise<void> {
  if (!ref.startsWith("r2://archive/evidence/property/")) {
    throw new VerificationError(400, "invalid-property-evidence", "Verification evidence must be private property evidence");
  }
  const object = await bucket(c).head(ref.slice("r2://archive/".length));
  if (!object) throw new VerificationError(400, "invalid-property-evidence", "Verification evidence does not exist in private R2 storage");
  const metadata = object.customMetadata;
  if (metadata?.mediaPurpose !== "property-verification" || metadata.logisticsPointId !== scope.pointId ||
      metadata.organizationId !== scope.organizationId || metadata.capturedByUserId !== scope.userId ||
      (expectedKind !== undefined && metadata.propertyDocumentKind !== expectedKind)) {
    throw new VerificationError(403, "property-evidence-binding-mismatch", "Evidence Point, Organization, kind, and submitter bindings do not match");
  }
}

export function operatorVerificationRoutes(options: VerificationRouteOptions = {}): Hono<VerificationHonoEnv> {
  const app = new Hono<VerificationHonoEnv>();
  app.use("*", operatorProxyAuth(options.musterInternalToken !== undefined ? { token: options.musterInternalToken } : {}));

  app.get("/points/:pointId/verification/documents", withVerificationStore(options, async (c, store) => {
    const pointId = pathId(c, "pointId");
    const scope = await operatorScope(c, store, pointId);
    return jsonResponse({ documents: await store.listDocuments({ pointId, organizationId: scope.organizationId }) });
  }));
  app.get("/points/:pointId/verification/premises", withVerificationStore(options, async (c, store) => {
    const pointId = pathId(c, "pointId");
    const scope = await operatorScope(c, store, pointId);
    return jsonResponse({ inspections: await store.listInspections({ pointId, organizationId: scope.organizationId }) });
  }));

  app.post("/points/:pointId/verification/documents/upload", withVerificationStore(options, async (c, store) => {
    const pointId = pathId(c, "pointId");
    const scope = await operatorScope(c, store, pointId);
    requireVerificationSubmissionRole(scope);
    const kind = DocumentKindSchema.parse(c.req.header("x-verification-document-kind"));
    const media = await rawPropertyMedia(c);
    const id = newId(options, "verification-document");
    const submittedAt = currentTime(options);
    const key = `evidence/property/${encodeURIComponent(pointId)}/${encodeURIComponent(scope.organizationId)}/${id}.${media.extension}`;
    const ref = `r2://archive/${key}`;
    await bucket(c).put(key, media.bytes, {
      httpMetadata: { contentType: media.contentType },
      customMetadata: {
        mediaPurpose: "property-verification", propertyDocumentKind: kind,
        logisticsPointId: pointId, organizationId: scope.organizationId,
        capturedByUserId: scope.userId, capturedByParticipantId: scope.participantId,
        documentId: id, submittedAt: String(submittedAt),
      },
    });
    try {
      const document = await store.createDocument(scope, {
        id, kind, evidenceRef: ref, submittedAt,
        ...(kind === "lease" ? { validUntil: TimestampSchema.parse(Number(c.req.header("x-lease-valid-until"))) } : {}),
      });
      return jsonResponse({ document, ref, bytes: media.bytes.byteLength, submittedAt }, 201);
    } catch (error) {
      await bucket(c).delete(key).catch(() => undefined);
      throw error;
    }
  }));

  app.post("/points/:pointId/verification/documents", withVerificationStore(options, async (c, store) => {
    const pointId = pathId(c, "pointId");
    const scope = await operatorScope(c, store, pointId);
    requireVerificationSubmissionRole(scope);
    const input = await body(c, VerificationDocumentCreateSchema);
    await validateStoredEvidence(c, scope, input.evidenceRef, input.kind);
    const document = await store.createDocument(scope, {
      id: newId(options, "verification-document"), kind: input.kind, evidenceRef: input.evidenceRef,
      ...(input.validUntil !== undefined ? { validUntil: input.validUntil } : {}), submittedAt: currentTime(options),
    });
    return jsonResponse({ document }, 201);
  }));

  app.post("/points/:pointId/verification/premises/upload", withVerificationStore(options, async (c, store) => {
    const pointId = pathId(c, "pointId");
    const scope = await operatorScope(c, store, pointId);
    requireVerificationSubmissionRole(scope);
    const media = await rawPropertyMedia(c);
    const id = newId(options, "premises-evidence");
    const submittedAt = currentTime(options);
    const key = `evidence/property/${encodeURIComponent(pointId)}/${encodeURIComponent(scope.organizationId)}/premises/${id}.${media.extension}`;
    await bucket(c).put(key, media.bytes, {
      httpMetadata: { contentType: media.contentType },
      customMetadata: {
        mediaPurpose: "property-verification", propertyDocumentKind: "premises",
        logisticsPointId: pointId, organizationId: scope.organizationId,
        capturedByUserId: scope.userId, capturedByParticipantId: scope.participantId,
        evidenceId: id, submittedAt: String(submittedAt),
      },
    });
    return jsonResponse({ ref: `r2://archive/${key}`, bytes: media.bytes.byteLength, submittedAt }, 201);
  }));

  app.post("/points/:pointId/verification/premises", withVerificationStore(options, async (c, store) => {
    const pointId = pathId(c, "pointId");
    const scope = await operatorScope(c, store, pointId);
    requireVerificationSubmissionRole(scope);
    const input = await body(c, PremisesEvidenceCreateSchema);
    for (const ref of new Set(input.evidenceRefs)) await validateStoredEvidence(c, scope, ref, "premises");
    if (new Set(input.evidenceRefs).size !== input.evidenceRefs.length) {
      throw new VerificationError(400, "duplicate-evidence", "Premises evidence references must be distinct");
    }
    const submittedAt = currentTime(options);
    const inspection = await store.createInspection(scope, {
      id: newId(options, "premises-inspection"), kind: input.kind, inspectedAt: input.inspectedAt,
      evidenceRefs: input.evidenceRefs, note: input.note, submittedAt,
      nextDueAt: nextMonthlyVerificationDue(input.inspectedAt),
    });
    return jsonResponse({ inspection }, 201);
  }));

  return app;
}

export function opsVerificationRoutes(options: VerificationRouteOptions = {}): Hono<VerificationHonoEnv> {
  const app = new Hono<VerificationHonoEnv>();
  app.use("*", opsVerificationAuthenticated);

  app.get("/verification", withVerificationStore(options, async (_c, store) => jsonResponse(await store.verificationQueue(currentTime(options)))));
  app.get("/verification/documents", withVerificationStore(options, async (_c, store) => jsonResponse({ documents: await store.listDocuments() })));
  app.get("/verification/inspections", withVerificationStore(options, async (_c, store) => jsonResponse({ inspections: await store.listInspections() })));
  app.get("/verification/points/:pointId", withVerificationStore(options, async (c, store) => {
    const pointId = pathId(c, "pointId");
    const organizationId = IdSchema.parse(c.req.query("organizationId"));
    const [documents, inspections] = await Promise.all([
      store.listDocuments({ pointId, organizationId }), store.listInspections({ pointId, organizationId }),
    ]);
    return jsonResponse({ pointId, organizationId, documents, inspections });
  }));
  app.post("/verification/documents/:documentId/review", requireOpsRole("admin"), withVerificationStore(options, async (c, store) => {
    const review = await body(c, VerificationDocumentReviewSchema);
    return jsonResponse({ document: await store.reviewDocument(opsActor(c), pathId(c, "documentId"), review, currentTime(options)) });
  }));
  app.post("/verification/inspections/:inspectionId/review", requireOpsRole("admin"), withVerificationStore(options, async (c, store) => {
    const review = await body(c, PremisesInspectionReviewSchema);
    return jsonResponse({ inspection: await store.reviewInspection(opsActor(c), pathId(c, "inspectionId"), review, currentTime(options)) });
  }));
  app.post("/verification/points/:pointId/inspections", requireOpsRole("admin"), withVerificationStore(options, async (c, store) => {
    const input = await body(c, DirectPremisesInspectionSchema);
    return jsonResponse({ inspection: await store.confirmDirectInspection(opsActor(c), pathId(c, "pointId"), input, currentTime(options)) }, 201);
  }));

  return app;
}
