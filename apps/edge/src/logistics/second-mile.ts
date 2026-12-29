import { sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../config/env.js";
import { edgeRedis } from "../config/redis.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { createLogisticsDatabase, type LogisticsDatabase } from "./db.js";
import { operatorProxyAuth, operatorProxyIdentity } from "./operator-auth.js";
import { planSecondMileLoadsAtPoint } from "./second-mile-planner.js";
import { linkedCaptureEvidenceMatches } from "./linked-capture-evidence.js";
import type { RunnerPresenceReader } from "./runner-presence.js";
import {
  afterLogisticsCommit,
  LogisticsError,
  PostgresLogisticsRepository,
  type LogisticsInvalidationRuntime,
  type OperatorScope,
} from "./repository.js";

const SEAL_EVIDENCE_FRESHNESS_MS = 15 * 60 * 1000;
const IdSchema = z.string().trim().min(1).max(200);
const EvidenceSchema = z.object({
  ref: z.string().trim().min(1).max(2048),
  capturedAt: z.number().int().nonnegative(),
}).strict();
const ObservedPackagingSchema = z.object({
  bagCount: z.number().int().positive(),
  verifiedWeightKg: z.number().finite().positive().optional(),
  lengthCm: z.number().finite().positive().optional(),
  widthCm: z.number().finite().positive().optional(),
  heightCm: z.number().finite().positive().optional(),
}).strict();

export const SecondMileSealMutationSchema = z.object({
  evidence: z.array(EvidenceSchema).min(1).max(20),
  discrepancies: z.array(z.object({
    id: IdSchema,
    productId: IdSchema,
    cartId: IdSchema,
    observed: ObservedPackagingSchema,
    evidenceRefs: z.array(z.string().trim().min(1).max(2048)).min(1).max(20),
  }).strict()).max(100).default([]),
}).strict().superRefine((input, context) => {
  const refs = input.evidence.map((item) => item.ref);
  if (new Set(refs).size !== refs.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Seal evidence references must be unique" });
  }
  const discrepancyIds = input.discrepancies.map((item) => item.id);
  if (new Set(discrepancyIds).size !== discrepancyIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Packaging discrepancy ids must be unique" });
  }
  const freshRefs = new Set(refs);
  for (const discrepancy of input.discrepancies) {
    if (new Set(discrepancy.evidenceRefs).size !== discrepancy.evidenceRefs.length || discrepancy.evidenceRefs.some((ref) => !freshRefs.has(ref))) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Every discrepancy must use unique evidence from this seal command" });
    }
  }
});

export type SecondMileSealInput = z.infer<typeof SecondMileSealMutationSchema>;

export const SortationCartMeasurementMutationSchema = z.object({
  actualWeightKg: z.number().finite().positive(),
  actualVolumeCm3: z.number().finite().positive(),
  evidence: z.array(EvidenceSchema).min(1).max(20),
}).strict().superRefine((input, context) => {
  if (new Set(input.evidence.map((item) => item.ref)).size !== input.evidence.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Measurement evidence references must be unique" });
  }
});
export type SortationCartMeasurementInput = z.infer<typeof SortationCartMeasurementMutationSchema>;
type Row = Record<string, unknown>;
type Transaction = Parameters<Parameters<LogisticsDatabase["transaction"]>[0]>[0];
type Executor = LogisticsDatabase | Transaction;

const date = (value: number): string => new Date(value).toISOString();
const millis = (value: unknown): number => value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
const numeric = (value: unknown): number => Number(value);
const text = (value: unknown): string => String(value);
const textArray = (values: readonly string[]): string => `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;

async function rows(executor: Executor, query: SQL): Promise<Row[]> {
  const result = await executor.execute(query);
  return Array.isArray(result) ? result as Row[] : Array.from(result as unknown as Iterable<Row>);
}

async function one(executor: Executor, query: SQL): Promise<Row | null> {
  return (await rows(executor, query))[0] ?? null;
}

function required(row: Row | null, message: string): Row {
  if (!row) throw new LogisticsError(404, "not-found", message);
  return row;
}

function parseJson<T>(value: T): T {
  if (typeof value !== "string") return value;
  return JSON.parse(value) as T;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function outbox(
  tx: Transaction,
  input: { id: string; aggregateType: string; aggregateId: string; eventType: string; dedupeKey: string; payload: unknown; now: number },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO fulfillment_outbox (
      id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at, created_at
    ) VALUES (
      ${input.id}, ${input.aggregateType}, ${input.aggregateId}, ${input.eventType}, ${input.dedupeKey},
      ${JSON.stringify(input.payload)}::jsonb, 'pending', ${date(input.now)}, ${date(input.now)}
    )
    ON CONFLICT (dedupe_key) DO NOTHING
  `);
}

function sealProjection(load: Row, discrepancyIds: string[], idempotent: boolean) {
  const snapshot = parseJson(load.sortation_evidence_snapshot as Record<string, unknown>);
  const evidence = (snapshot.evidence ?? []) as Array<{ ref: string; capturedAt: number }>;
  return {
    loadId: text(load.id),
    palletId: text(load.pallet_id),
    pointId: text(load.sortation_point_id),
    status: text(load.status),
    declaredBagCount: numeric(load.declared_bag_count),
    actualWeightKg: numeric(load.actual_weight_kg),
    actualVolumeCm3: numeric(load.actual_volume_cm3),
    measuredBy: text(load.sortation_verified_by),
    sealedAt: millis(load.sealed_at),
    evidenceRefs: evidence.map((item) => item.ref),
    discrepancyIds,
    idempotent,
  };
}

async function assertMeasurementScope(executor: Executor, scope: OperatorScope, pointId: string): Promise<void> {
  if (scope.pointId !== pointId || !["owner", "manager", "receiver"].includes(scope.role)) {
    throw new LogisticsError(403, "forbidden", "Owner, manager, or receiver scope at the Sortation Point is required");
  }
  const membership = await one(executor, sql`
    SELECT member.role
    FROM participant_auth_participant_link link
    JOIN operator_member member ON member.user_id = link.user_id AND member.id = ${scope.memberId}
    JOIN logistics_network_points point ON point.organization_id = member.organization_id
    WHERE link.participant_id = ${scope.participantId} AND link.user_id = ${scope.userId}
      AND member.organization_id = ${scope.organizationId} AND point.id = ${pointId}
  `);
  if (!membership || !["owner", "manager", "receiver"].includes(text(membership.role))) {
    throw new LogisticsError(403, "forbidden", "A current owner, manager, or receiver Point Role is required");
  }
}

function measurementProjection(measurement: Row, idempotent: boolean, plannedLoadIds: string[] = []) {
  const snapshot = parseJson(measurement.evidence_snapshot as { evidence?: Array<{ ref: string }> });
  return {
    cartId: text(measurement.cart_id),
    pointId: text(measurement.point_id),
    actualWeightKg: numeric(measurement.actual_weight_kg),
    actualVolumeCm3: numeric(measurement.actual_volume_cm3),
    measuredBy: text(measurement.measured_by),
    measuredAt: millis(measurement.measured_at),
    evidenceRefs: (snapshot.evidence ?? []).map((item) => item.ref),
    plannedLoadIds,
    idempotent,
  };
}

export async function listSecondMileCarts(
  db: LogisticsDatabase,
  scope: OperatorScope,
  pointId: string,
): Promise<Record<string, unknown>> {
  return db.transaction(async (tx) => {
    await assertMeasurementScope(tx, scope, pointId);
    const carts = await rows(tx, sql`
      SELECT c.cart_id, c.delivery_group_id, c.market_id, c.bag_count,
        measurement.actual_weight_kg, measurement.actual_volume_cm3, measurement.evidence_snapshot,
        measurement.measured_by, measurement.measured_at, receipt.sortation_received_at
      FROM fulfillment_carts c
      JOIN LATERAL (
        SELECT MAX(event.occurred_at) AS sortation_received_at
        FROM custody_event_subjects subject
        JOIN custody_events event ON event.id = subject.event_id
        JOIN custody_challenges challenge ON challenge.id = event.challenge_id
        WHERE subject.subject_type = 'cart' AND subject.subject_id = c.cart_id
          AND event.action = 'sortation-receipt' AND event.confirmation_state = 'confirmed'
          AND challenge.subjects->>'pointId' = ${pointId}
      ) receipt ON true
      LEFT JOIN sortation_cart_measurements measurement ON measurement.cart_id = c.cart_id AND measurement.point_id = ${pointId}
      WHERE c.payment_status = 'paid' AND receipt.sortation_received_at IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM second_mile_load_carts membership
          JOIN second_mile_loads load ON load.id = membership.load_id
          WHERE membership.cart_id = c.cart_id AND load.status IN ('building', 'sealed', 'in-transit')
        )
      ORDER BY receipt.sortation_received_at, c.cart_id
    `);
    return {
      carts: carts.map((cart) => ({
        cartId: text(cart.cart_id),
        deliveryGroupId: text(cart.delivery_group_id),
        marketId: text(cart.market_id),
        declaredBagCount: numeric(cart.bag_count),
        sortationReceivedAt: millis(cart.sortation_received_at),
        actualWeightKg: cart.actual_weight_kg === null ? null : numeric(cart.actual_weight_kg),
        actualVolumeCm3: cart.actual_volume_cm3 === null ? null : numeric(cart.actual_volume_cm3),
        measuredBy: cart.measured_by === null ? null : text(cart.measured_by),
        measuredAt: cart.measured_at === null ? null : millis(cart.measured_at),
        evidenceRefs: cart.evidence_snapshot === null ? [] : (parseJson(cart.evidence_snapshot as { evidence?: Array<{ ref: string }> }).evidence ?? []).map((item) => item.ref),
      })),
    };
  });
}

export async function measureSortationCart(
  db: LogisticsDatabase,
  scope: OperatorScope,
  pointId: string,
  cartId: string,
  input: SortationCartMeasurementInput,
  now: number,
  redis?: LogisticsInvalidationRuntime | null,
  presence?: RunnerPresenceReader,
): Promise<Record<string, unknown>> {
  let groupIds: string[] = [];
  return afterLogisticsCommit(redis, () => db.transaction(async (tx) => {
    await assertMeasurementScope(tx, scope, pointId);
    const cart = required(await one(tx, sql`
      SELECT * FROM fulfillment_carts WHERE cart_id = ${cartId} FOR UPDATE
    `), "Cart not found");
    groupIds = [text(cart.delivery_group_id)];
    if (cart.payment_status !== "paid") throw new LogisticsError(409, "cart-not-paid", "Only a paid Cart can enter Second-Mile planning");
    const receipt = required(await one(tx, sql`
      SELECT MAX(event.occurred_at) AS sortation_received_at
      FROM custody_event_subjects subject
      JOIN custody_events event ON event.id = subject.event_id
      JOIN custody_challenges challenge ON challenge.id = event.challenge_id
      WHERE subject.subject_type = 'cart' AND subject.subject_id = ${cartId}
        AND event.action = 'sortation-receipt' AND event.confirmation_state = 'confirmed'
        AND challenge.subjects->>'pointId' = ${pointId}
    `), "Confirmed Sortation receipt at this Point is required before measurement");
    if (receipt.sortation_received_at === null) {
      throw new LogisticsError(409, "sortation-custody-required", "Confirmed Sortation receipt at this Point is required before measurement");
    }
    const existing = await one(tx, sql`
      SELECT * FROM sortation_cart_measurements WHERE cart_id = ${cartId} AND point_id = ${pointId}
    `);
    if (existing) {
      const snapshot = parseJson(existing.evidence_snapshot as { command?: unknown });
      if (numeric(existing.actual_weight_kg) !== input.actualWeightKg || numeric(existing.actual_volume_cm3) !== input.actualVolumeCm3 ||
          text(existing.measured_by) !== scope.participantId || canonicalJson(snapshot.command) !== canonicalJson(input)) {
        throw new LogisticsError(409, "idempotency-conflict", "A Cart measurement cannot be replayed with different actuals, evidence, or operator");
      }
      return measurementProjection(existing, true);
    }
    const activeLoad = await one(tx, sql`
      SELECT load.id FROM second_mile_load_carts membership
      JOIN second_mile_loads load ON load.id = membership.load_id
      WHERE membership.cart_id = ${cartId} AND load.status IN ('building', 'sealed', 'in-transit')
      LIMIT 1
    `);
    if (activeLoad) throw new LogisticsError(409, "cart-already-planned", "A Cart in an active Second-Mile load cannot be measured again");
    const receivedAt = millis(receipt.sortation_received_at);
    if (input.evidence.some((item) => item.capturedAt < receivedAt || item.capturedAt > now || now - item.capturedAt > SEAL_EVIDENCE_FRESHNESS_MS)) {
      throw new LogisticsError(409, "stale-evidence", "Measurement evidence must be captured after Sortation receipt and within 15 minutes of the command");
    }
    if (!(await linkedCaptureEvidenceMatches(tx, input.evidence, { subjectKind: "cart", subjectId: cartId, pointId, participantId: scope.participantId }))) {
      throw new LogisticsError(409, "linked-camera-required", "Measurement evidence must come from this Cart's linked mobile capture session");
    }
    const refs = input.evidence.map((item) => item.ref);
    const reused = await one(tx, sql`
      SELECT measurement.cart_id FROM sortation_cart_measurements measurement
      WHERE EXISTS (
        SELECT 1 FROM jsonb_array_elements(measurement.evidence_snapshot->'evidence') AS prior
        WHERE prior->>'ref' = ANY(${textArray(refs)}::text[])
      ) LIMIT 1
    `);
    if (reused) throw new LogisticsError(409, "evidence-reused", "Measurement evidence cannot be reused across Carts or Points");
    const evidenceSnapshot = { command: input, evidence: input.evidence };
    await tx.execute(sql`
      INSERT INTO sortation_cart_measurements (
        cart_id, point_id, actual_weight_kg, actual_volume_cm3, evidence_snapshot, measured_by, measured_at, created_at
      ) VALUES (
        ${cartId}, ${pointId}, ${input.actualWeightKg}, ${input.actualVolumeCm3}, ${JSON.stringify(evidenceSnapshot)}::jsonb,
        ${scope.participantId}, ${date(now)}, ${date(now)}
      )
    `);
    const measurement = required(await one(tx, sql`
      SELECT * FROM sortation_cart_measurements WHERE cart_id = ${cartId} AND point_id = ${pointId}
    `), "Cart measurement was not stored");
    await outbox(tx, {
      id: `outbox:sortation-cart-measured:${cartId}:${pointId}`,
      aggregateType: "fulfillment-cart",
      aggregateId: cartId,
      eventType: "logistics.sortation-cart.measured",
      dedupeKey: `logistics.sortation-cart.measured:${cartId}:${pointId}`,
      payload: {
        cartId, pointId, deliveryGroupId: text(cart.delivery_group_id), actualWeightKg: input.actualWeightKg,
        actualVolumeCm3: input.actualVolumeCm3, measuredBy: scope.participantId, measuredAt: now, evidence: input.evidence,
      },
      now,
    });
    const plannedLoadIds = await planSecondMileLoadsAtPoint(tx, pointId, now, presence);
    return measurementProjection(measurement, false, plannedLoadIds);
  }), () => ({ groupIds }));
}

export async function sealSecondMileLoad(
  db: LogisticsDatabase,
  scope: OperatorScope,
  pointId: string,
  loadId: string,
  input: SecondMileSealInput,
  now: number,
  redis?: LogisticsInvalidationRuntime | null,
): Promise<Record<string, unknown>> {
  let groupIds: string[] = [];
  let runnerIds: string[] = [];
  return afterLogisticsCommit(redis, () => db.transaction(async (tx) => {
    await assertMeasurementScope(tx, scope, pointId);

    const load = required(await one(tx, sql`SELECT * FROM second_mile_loads WHERE id = ${loadId} FOR UPDATE`), "Second-Mile load not found");
    if (text(load.sortation_point_id) !== pointId) {
      throw new LogisticsError(403, "point-scope-required", "The load belongs to a different Sortation Point");
    }
    const snapshot = parseJson(load.sortation_evidence_snapshot as Record<string, unknown> | null);
    if (load.status !== "building") {
      const original = snapshot?.command;
      const sameCommand = original !== undefined && canonicalJson(original) === canonicalJson(input);
      if (!sameCommand || text(load.sortation_verified_by) !== scope.participantId) {
        throw new LogisticsError(409, "idempotency-conflict", "A sealed load cannot be replayed with different evidence, discrepancies, or operator");
      }
      const discrepancyIds = ((snapshot?.discrepancyIds ?? []) as string[]).map(String);
      return sealProjection(load, discrepancyIds, true);
    }

    const declaredBagCount = numeric(load.declared_bag_count);
    if (!Number.isSafeInteger(declaredBagCount) || declaredBagCount <= 0) {
      throw new LogisticsError(409, "invalid-load-manifest", "Declared bags must be positive");
    }
    const carts = await rows(tx, sql`
      SELECT c.*, lc.sequence, measurement.actual_weight_kg, measurement.actual_volume_cm3,
        (
          SELECT MAX(event.occurred_at)
          FROM custody_event_subjects subject
          JOIN custody_events event ON event.id = subject.event_id
          JOIN custody_challenges challenge ON challenge.id = event.challenge_id
          WHERE subject.subject_type = 'cart' AND subject.subject_id = c.cart_id
            AND event.action = 'sortation-receipt' AND event.confirmation_state = 'confirmed'
            AND challenge.subjects->>'pointId' = ${pointId}
        ) AS sortation_received_at
      FROM second_mile_load_carts lc
      JOIN fulfillment_carts c ON c.cart_id = lc.cart_id
      LEFT JOIN sortation_cart_measurements measurement ON measurement.cart_id = lc.cart_id AND measurement.point_id = ${pointId}
      WHERE lc.load_id = ${loadId}
      ORDER BY lc.sequence, c.cart_id
      FOR UPDATE OF c
    `);
    if (carts.length === 0) throw new LogisticsError(409, "load-empty", "A Second-Mile load requires whole-Cart membership");
    groupIds = [...new Set(carts.map((cart) => text(cart.delivery_group_id)))];
    const attachedRunners = await rows(tx, sql`
      SELECT o.runner_id FROM dispatch_offers o
      JOIN fulfillment_trips t ON t.id = o.trip_id WHERE t.second_mile_load_id = ${loadId}
    `);
    runnerIds = attachedRunners.map((runner) => text(runner.runner_id));
    if (carts.some((cart) => cart.payment_status !== "paid")) {
      throw new LogisticsError(409, "cart-not-paid", "Every load member Cart must be paid before sealing");
    }
    if (carts.some((cart) => cart.sortation_received_at === null)) {
      throw new LogisticsError(409, "sortation-custody-required", "Every load member Cart requires confirmed sortation-receipt custody at this Point");
    }
    if (carts.some((cart) => cart.actual_weight_kg === null || cart.actual_volume_cm3 === null)) {
      throw new LogisticsError(409, "cart-measurement-required", "Every load member Cart requires an evidence-backed actual measurement at this Point");
    }
    const actualWeightKg = carts.reduce((sum, cart) => sum + numeric(cart.actual_weight_kg), 0);
    const actualVolumeCm3 = carts.reduce((sum, cart) => sum + numeric(cart.actual_volume_cm3), 0);
    const weightCapacityKg = numeric(load.weight_capacity_kg);
    const volumeCapacityCm3 = numeric(load.volume_capacity_cm3);
    if (!Number.isFinite(weightCapacityKg) || weightCapacityKg <= 0 || actualWeightKg > weightCapacityKg) {
      throw new LogisticsError(409, "weight-capacity-exceeded", "Measured load weight must fit the planned Second-Mile Runner weight capacity");
    }
    if (!Number.isFinite(volumeCapacityCm3) || volumeCapacityCm3 <= 0 || actualVolumeCm3 > volumeCapacityCm3) {
      throw new LogisticsError(409, "volume-capacity-exceeded", "Measured load volume must fit the planned Second-Mile Runner volume capacity");
    }
    const latestReceiptAt = Math.max(...carts.map((cart) => millis(cart.sortation_received_at)));
    const createdAt = millis(load.created_at);
    if (input.evidence.some((item) => item.capturedAt < createdAt || item.capturedAt < latestReceiptAt ||
        item.capturedAt > now || now - item.capturedAt > SEAL_EVIDENCE_FRESHNESS_MS)) {
      throw new LogisticsError(409, "stale-evidence", "Seal evidence must be captured after sortation receipt and within 15 minutes of the command");
    }
    if (!(await linkedCaptureEvidenceMatches(tx, input.evidence, { subjectKind: "load", subjectId: loadId, pointId, participantId: scope.participantId }))) {
      throw new LogisticsError(409, "linked-camera-required", "Seal evidence must come from this load's linked mobile capture session");
    }
    const refs = input.evidence.map((item) => item.ref);
    const reused = await one(tx, sql`
      SELECT load.id
      FROM second_mile_loads load
      WHERE load.id <> ${loadId} AND load.sortation_evidence_snapshot IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(load.sortation_evidence_snapshot->'evidence') AS prior
          WHERE prior->>'ref' = ANY(${textArray(refs)}::text[])
        )
      LIMIT 1
    `);
    if (reused) throw new LogisticsError(409, "evidence-reused", "Seal evidence cannot be reused across loads");

    const memberCartIds = new Set(carts.map((cart) => text(cart.cart_id)));
    for (const discrepancy of input.discrepancies) {
      if (!memberCartIds.has(discrepancy.cartId)) {
        throw new LogisticsError(409, "discrepancy-subject-mismatch", "A discrepancy Cart must belong to this load");
      }
      const packaging = required(await one(tx, sql`
        SELECT packaging.* FROM fulfillment_product_packaging packaging
        WHERE packaging.product_id = ${discrepancy.productId} AND packaging.cart_id = ${discrepancy.cartId}
      `), "Discrepancy Product packaging not found in this load");
      const expected = {
        bagCategoryId: text(packaging.bag_category_id),
        bagCategoryVersion: numeric(packaging.bag_category_version),
        bagCount: numeric(packaging.bag_count),
        lengthCm: numeric(packaging.length_cm),
        widthCm: numeric(packaging.width_cm),
        heightCm: numeric(packaging.height_cm),
        maxWeightKg: numeric(packaging.max_weight_kg),
        referenceWeightKg: numeric(packaging.reference_weight_kg),
        svgRef: text(packaging.svg_ref),
      };
      await tx.execute(sql`
        INSERT INTO packaging_discrepancies (
          id, product_id, cart_id, expected_snapshot, observed_snapshot, evidence_refs,
          status, recorded_by, recorded_at
        ) VALUES (
          ${discrepancy.id}, ${discrepancy.productId}, ${discrepancy.cartId}, ${JSON.stringify(expected)}::jsonb,
          ${JSON.stringify(discrepancy.observed)}::jsonb, ${textArray(discrepancy.evidenceRefs)}::text[],
          'open', ${scope.participantId}, ${date(now)}
        )
        ON CONFLICT (id) DO NOTHING
      `);
      const stored = required(await one(tx, sql`SELECT * FROM packaging_discrepancies WHERE id = ${discrepancy.id}`), "Packaging discrepancy was not stored");
      if (text(stored.product_id) !== discrepancy.productId || text(stored.cart_id) !== discrepancy.cartId ||
          text(stored.recorded_by) !== scope.participantId || text(stored.status) !== "open" ||
          canonicalJson(parseJson(stored.observed_snapshot)) !== canonicalJson(discrepancy.observed) ||
          JSON.stringify(stored.evidence_refs) !== JSON.stringify(discrepancy.evidenceRefs)) {
        throw new LogisticsError(409, "idempotency-conflict", "Packaging discrepancy id names a different observation");
      }
      await outbox(tx, {
        id: `outbox:packaging-discrepancy:${discrepancy.id}`,
        aggregateType: "fulfillment-cart",
        aggregateId: discrepancy.cartId,
        eventType: "logistics.packaging-discrepancy.recorded",
        dedupeKey: `logistics.packaging-discrepancy.recorded:${discrepancy.id}`,
        payload: { ...discrepancy, pointId, actorParticipantId: scope.participantId, expected, recordedAt: now },
        now,
      });
    }

    const discrepancyIds = input.discrepancies.map((item) => item.id);
    const evidenceSnapshot = {
      command: input,
      evidence: input.evidence,
      discrepancyIds,
      cartIds: [...memberCartIds],
      declaredBagCount,
    };
    const sealed = await rows(tx, sql`
      UPDATE second_mile_loads SET
        status = 'sealed', actual_weight_kg = ${actualWeightKg}, actual_volume_cm3 = ${actualVolumeCm3},
        sortation_evidence_snapshot = ${JSON.stringify(evidenceSnapshot)}::jsonb,
        sortation_verified_by = ${scope.participantId}, sortation_verified_at = ${date(now)}, sealed_at = ${date(now)}
      WHERE id = ${loadId} AND status = 'building'
      RETURNING *
    `);
    if (sealed.length !== 1) throw new LogisticsError(409, "load-not-building", "Only a building load can be sealed");
    await outbox(tx, {
      id: `outbox:second-mile-load-sealed:${loadId}`,
      aggregateType: "second-mile-load",
      aggregateId: loadId,
      eventType: "logistics.second-mile-load.sealed",
      dedupeKey: `logistics.second-mile-load.sealed:${loadId}`,
      payload: {
        loadId,
        palletId: text(load.pallet_id),
        pointId,
        cartIds: [...memberCartIds],
        declaredBagCount,
        actualWeightKg,
        actualVolumeCm3,
        measuredBy: scope.participantId,
        evidence: input.evidence,
        discrepancyIds,
        sealedAt: now,
      },
      now,
    });
    return sealProjection(sealed[0]!, discrepancyIds, false);
  }), () => ({ groupIds, runnerIds }));
}

export interface SecondMileOperatorRouteOptions {
  musterInternalToken?: string;
  now?: () => number;
  resolveScope?: (env: Env, userId: string, organizationId: string, pointId: string) => Promise<OperatorScope>;
  sealLoad?: (
    env: Env,
    scope: OperatorScope,
    pointId: string,
    loadId: string,
    input: SecondMileSealInput,
    now: number,
  ) => Promise<Record<string, unknown>>;
  listCarts?: (env: Env, scope: OperatorScope, pointId: string) => Promise<Record<string, unknown>>;
  measureCart?: (
    env: Env,
    scope: OperatorScope,
    pointId: string,
    cartId: string,
    input: SortationCartMeasurementInput,
    now: number,
  ) => Promise<Record<string, unknown>>;
}

export function secondMileOperatorRoutes(options: SecondMileOperatorRouteOptions = {}): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", operatorProxyAuth(options.musterInternalToken !== undefined ? { token: options.musterInternalToken } : {}));
  app.get("/points/:pointId/second-mile-carts", async (c) => {
    let resources: ReturnType<typeof createLogisticsDatabase> | undefined;
    try {
      const pointId = IdSchema.parse(c.req.param("pointId"));
      const identity = operatorProxyIdentity(c);
      if (identity.pointId !== pointId) {
        throw new LogisticsError(403, "proxy-scope-mismatch", "Authenticated proxy Point must match the requested Sortation Point");
      }
      const scope = options.resolveScope
        ? await options.resolveScope(c.env, identity.userId, identity.organizationId, pointId)
        : await (async () => {
            resources = createLogisticsDatabase(c.env);
            return new PostgresLogisticsRepository(resources.db).resolveOperatorScope(identity.userId, identity.organizationId, pointId);
          })();
      const result = options.listCarts
        ? await options.listCarts(c.env, scope, pointId)
        : await listSecondMileCarts(resources!.db, scope, pointId);
      return jsonResponse(result);
    } catch (error) {
      if (error instanceof LogisticsError) return errorResponse(error.status, error.code, error.message);
      if (error instanceof z.ZodError) return errorResponse(400, "invalid-request", "Request failed validation", { issues: error.issues });
      return errorResponse(503, "logistics-unavailable", error instanceof Error ? error.message : String(error));
    } finally {
      if (resources) await resources.client.end().catch(() => undefined);
    }
  });
  app.post("/points/:pointId/carts/:cartId/measurement", async (c) => {
    let resources: ReturnType<typeof createLogisticsDatabase> | undefined;
    try {
      const pointId = IdSchema.parse(c.req.param("pointId"));
      const cartId = IdSchema.parse(c.req.param("cartId"));
      const identity = operatorProxyIdentity(c);
      if (identity.pointId !== pointId) {
        throw new LogisticsError(403, "proxy-scope-mismatch", "Authenticated proxy Point must match the requested Sortation Point");
      }
      const input = SortationCartMeasurementMutationSchema.parse(await c.req.json().catch(() => null));
      const scope = options.resolveScope
        ? await options.resolveScope(c.env, identity.userId, identity.organizationId, pointId)
        : await (async () => {
            resources = createLogisticsDatabase(c.env);
            return new PostgresLogisticsRepository(resources.db).resolveOperatorScope(identity.userId, identity.organizationId, pointId);
          })();
      const now = (options.now ?? Date.now)();
      const result = options.measureCart
        ? await options.measureCart(c.env, scope, pointId, cartId, input, now)
        : await measureSortationCart(resources!.db, scope, pointId, cartId, input, now, edgeRedis(c.env));
      return jsonResponse(result);
    } catch (error) {
      if (error instanceof LogisticsError) return errorResponse(error.status, error.code, error.message);
      if (error instanceof z.ZodError) return errorResponse(400, "invalid-request", "Request failed validation", { issues: error.issues });
      return errorResponse(503, "logistics-unavailable", error instanceof Error ? error.message : String(error));
    } finally {
      if (resources) await resources.client.end().catch(() => undefined);
    }
  });
  app.post("/points/:pointId/loads/:loadId/seal", async (c) => {
    let resources: ReturnType<typeof createLogisticsDatabase> | undefined;
    try {
      const pointId = IdSchema.parse(c.req.param("pointId"));
      const loadId = IdSchema.parse(c.req.param("loadId"));
      const identity = operatorProxyIdentity(c);
      if (identity.pointId !== pointId) {
        throw new LogisticsError(403, "proxy-scope-mismatch", "Authenticated proxy Point must match the requested Sortation Point");
      }
      const input = SecondMileSealMutationSchema.parse(await c.req.json().catch(() => null));
      const scope = options.resolveScope
        ? await options.resolveScope(c.env, identity.userId, identity.organizationId, pointId)
        : await (async () => {
            resources = createLogisticsDatabase(c.env);
            return new PostgresLogisticsRepository(resources.db).resolveOperatorScope(identity.userId, identity.organizationId, pointId);
          })();
      const now = (options.now ?? Date.now)();
      const result = options.sealLoad
        ? await options.sealLoad(c.env, scope, pointId, loadId, input, now)
        : await sealSecondMileLoad(resources!.db, scope, pointId, loadId, input, now, edgeRedis(c.env));
      return jsonResponse(result);
    } catch (error) {
      if (error instanceof LogisticsError) return errorResponse(error.status, error.code, error.message);
      if (error instanceof z.ZodError) return errorResponse(400, "invalid-request", "Request failed validation", { issues: error.issues });
      return errorResponse(503, "logistics-unavailable", error instanceof Error ? error.message : String(error));
    } finally {
      if (resources) await resources.client.end().catch(() => undefined);
    }
  });
  return app;
}
