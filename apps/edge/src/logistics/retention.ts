import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { retainedLogisticsObjects } from "../../../../infra/drizzle/logistics-retention.js";
import type { LogisticsDatabase } from "./db.js";
import {
  parseSqlJson as parsed,
  readSqlRows as rows,
  sqlMillis as numericTime,
  sqlText as text,
  type SqlExecutor as Executor,
  type SqlRow as Row,
} from "./sql-readers.js";

const DAY_MS = 24 * 60 * 60 * 1000;
export const CUSTODY_EVIDENCE_RETENTION_MS = 90 * DAY_MS;
export const CLOSED_POINT_DOCUMENT_RETENTION_MS = 90 * DAY_MS;

type RetentionKind = "seller-listing" | "custody" | "property";

export interface RetainedLogisticsObject {
  id: string;
  objectKey: string;
  kind: RetentionKind;
  subjectId: string;
  deleteAfter: number | null;
  status: "retained" | "held" | "deleting" | "deleted";
  holdReason: string | null;
  heldBy: string | null;
  heldAt: number | null;
  deletedAt: number | null;
  lastError: string | null;
}

function column(row: Row, snake: string, camel: string): unknown {
  return row[snake] ?? row[camel] ?? null;
}

function nullableText(value: unknown): string | null { return value === null ? null : text(value); }
function nullableTime(value: unknown): number | null { return value === null ? null : numericTime(value); }

function objectView(row: Row): RetainedLogisticsObject {
  const deleteAfter = column(row, "delete_after", "deleteAfter");
  const heldAt = column(row, "held_at", "heldAt");
  const deletedAt = column(row, "deleted_at", "deletedAt");
  const holdReason = column(row, "hold_reason", "holdReason");
  const heldBy = column(row, "held_by", "heldBy");
  const lastError = column(row, "last_error", "lastError");
  return {
    id: text(row.id), objectKey: text(column(row, "object_key", "objectKey")), kind: text(row.kind) as RetentionKind,
    subjectId: text(column(row, "subject_id", "subjectId")),
    deleteAfter: nullableTime(deleteAfter), status: text(row.status) as RetainedLogisticsObject["status"],
    holdReason: nullableText(holdReason), heldBy: nullableText(heldBy),
    heldAt: nullableTime(heldAt), deletedAt: nullableTime(deletedAt), lastError: nullableText(lastError),
  };
}

function archiveObjectKeys(value: unknown): string[] {
  const keys = new Set<string>();
  const visit = (entry: unknown) => {
    if (typeof entry === "string") {
      if (entry.startsWith("r2://archive/") && entry.length > "r2://archive/".length) keys.add(entry.slice("r2://archive/".length));
      return;
    }
    if (Array.isArray(entry)) {
      entry.forEach(visit);
      return;
    }
    if (typeof entry === "object" && entry !== null) Object.values(entry).forEach(visit);
  };
  visit(value);
  return [...keys];
}

async function scheduleObject(
  db: Executor,
  input: { objectKey: string; kind: RetentionKind; subjectId: string; deleteAfter: Date | null; replaceDeadline?: boolean },
  now: Date,
): Promise<void> {
  const values = {
    id: `retention:${input.kind}:${input.objectKey}`,
    objectKey: input.objectKey,
    kind: input.kind,
    subjectId: input.subjectId,
    deleteAfter: input.deleteAfter,
    status: "retained" as const,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(retainedLogisticsObjects).values(values).onConflictDoUpdate({
    target: retainedLogisticsObjects.objectKey,
    set: {
      subjectId: input.subjectId,
      deleteAfter: input.replaceDeadline
        ? input.deleteAfter
        : sql`CASE WHEN ${input.deleteAfter?.toISOString() ?? null}::timestamptz IS NULL THEN ${retainedLogisticsObjects.deleteAfter} WHEN ${retainedLogisticsObjects.deleteAfter} IS NULL THEN ${input.deleteAfter?.toISOString() ?? null}::timestamptz ELSE GREATEST(${retainedLogisticsObjects.deleteAfter}, ${input.deleteAfter?.toISOString() ?? null}::timestamptz) END`,
      updatedAt: now,
    },
    where: eq(retainedLogisticsObjects.status, "retained"),
  });
}

async function syncListings(db: Executor, now: Date): Promise<number> {
  const listings = await rows(db, sql`SELECT id, state, media, updated_at FROM seller_listings`);
  let synchronized = 0;
  for (const listing of listings) {
    for (const objectKey of archiveObjectKeys(parsed(listing.media))) {
      await scheduleObject(db, {
        objectKey, kind: "seller-listing", subjectId: text(listing.id),
        deleteAfter: text(listing.state) === "inactive" ? new Date(numericTime(listing.updated_at)) : null,
        replaceDeadline: true,
      }, now);
      synchronized += 1;
    }
  }
  return synchronized;
}

async function syncPropertyDocuments(db: Executor, now: Date): Promise<number> {
  const documents = await rows(db, sql`
    SELECT document.id, document.evidence_ref, point.operational_state, point.updated_at AS point_updated_at
    FROM verification_documents document
    JOIN logistics_network_points point ON point.id = document.point_id
  `);
  for (const document of documents) {
    await scheduleObject(db, {
      objectKey: text(document.evidence_ref).slice("r2://archive/".length), kind: "property", subjectId: text(document.id),
      deleteAfter: text(document.operational_state) === "closed"
        ? new Date(numericTime(document.point_updated_at) + CLOSED_POINT_DOCUMENT_RETENTION_MS)
        : null,
      replaceDeadline: true,
    }, now);
  }
  return documents.length;
}

async function syncCustodyEvidence(db: Executor, now: Date): Promise<number> {
  const events = await rows(db, sql`
    SELECT id, photo_refs FROM custody_events WHERE COALESCE(array_length(photo_refs, 1), 0) > 0 ORDER BY recorded_at, id
  `);
  let synchronized = 0;
  for (const event of events) {
    const handoff = (await rows(db, sql`
      SELECT MAX(final.occurred_at) AS final_handoff_at
      FROM custody_event_subjects subject
      LEFT JOIN fulfillment_product_packaging packaging
        ON subject.subject_type = 'product' AND packaging.product_id = subject.subject_id
      LEFT JOIN second_mile_loads load
        ON subject.subject_type = 'pallet' AND load.pallet_id = subject.subject_id
      LEFT JOIN second_mile_load_carts load_cart ON load_cart.load_id = load.id
      LEFT JOIN fulfillment_final_handoffs final ON final.cart_id = CASE subject.subject_type
        WHEN 'cart' THEN subject.subject_id
        WHEN 'product' THEN packaging.cart_id
        WHEN 'pallet' THEN load_cart.cart_id
      END
      WHERE subject.event_id = ${text(event.id)}
    `))[0];
    const finalHandoffAt = handoff?.final_handoff_at === null || handoff?.final_handoff_at === undefined
      ? null
      : numericTime(handoff.final_handoff_at);
    for (const reference of parsed(event.photo_refs as string[])) {
      const objectKey = text(reference).startsWith("r2://archive/") ? text(reference).slice("r2://archive/".length) : "";
      if (!objectKey) continue;
      await scheduleObject(db, {
        objectKey, kind: "custody", subjectId: text(event.id),
        deleteAfter: finalHandoffAt === null ? null : new Date(finalHandoffAt + CUSTODY_EVIDENCE_RETENTION_MS),
      }, now);
      synchronized += 1;
    }
  }
  return synchronized;
}

export async function syncLogisticsRetention(db: LogisticsDatabase, now = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const listings = await syncListings(tx, now);
    const properties = await syncPropertyDocuments(tx, now);
    const custody = await syncCustodyEvidence(tx, now);
    return listings + properties + custody;
  });
}

export type RetentionHoldResult = RetainedLogisticsObject | "not-found" | "deleted" | "cleanup-in-progress";

export async function setLogisticsObjectHold(
  db: LogisticsDatabase,
  id: string,
  action: "hold" | "release",
  input?: { reason: string; heldBy: string },
  now = new Date(),
): Promise<RetentionHoldResult> {
  return db.transaction(async (tx) => {
    const existing = (await rows(tx, sql`SELECT * FROM retained_logistics_objects WHERE id = ${id} LIMIT 1 FOR UPDATE`))[0];
    if (!existing) return "not-found";
    if (text(existing.status) === "deleted") return "deleted";
    if (text(existing.status) === "deleting") return "cleanup-in-progress";
    if (action === "hold") {
      const reason = input?.reason.trim();
      const heldBy = input?.heldBy.trim();
      if (!reason || !heldBy) throw new Error("A hold reason and actor are required");
      if (text(existing.status) === "held") return objectView(existing);
      const updated = await tx.update(retainedLogisticsObjects).set({
        status: "held", holdReason: reason, heldBy, heldAt: now, updatedAt: now,
      }).where(and(eq(retainedLogisticsObjects.id, id), eq(retainedLogisticsObjects.status, "retained"))).returning();
      return updated[0] ? objectView(updated[0] as unknown as Row) : "cleanup-in-progress";
    }
    if (text(existing.status) !== "held") return objectView(existing);
    const updated = await tx.update(retainedLogisticsObjects).set({ status: "retained", updatedAt: now })
      .where(and(eq(retainedLogisticsObjects.id, id), eq(retainedLogisticsObjects.status, "held"))).returning();
    return updated[0] ? objectView(updated[0] as unknown as Row) : "cleanup-in-progress";
  });
}

export async function cleanupExpiredLogisticsObjects(
  db: LogisticsDatabase,
  bucket: R2Bucket,
  now = new Date(),
  limit = 100,
): Promise<{ claimed: number; deleted: number; failed: number }> {
  const claimed = await db.transaction(async (tx) => {
    const due = await rows(tx, sql`
      SELECT id FROM retained_logistics_objects
      WHERE status = 'retained' AND delete_after <= ${now.toISOString()}::timestamptz
      ORDER BY delete_after, id LIMIT ${limit}
    `);
    if (due.length === 0) return [];
    const updated = await tx.update(retainedLogisticsObjects).set({ status: "deleting", updatedAt: now })
      .where(and(
        inArray(retainedLogisticsObjects.id, due.map((row) => text(row.id))),
        eq(retainedLogisticsObjects.status, "retained"),
        lte(retainedLogisticsObjects.deleteAfter, now),
      )).returning({ id: retainedLogisticsObjects.id, objectKey: retainedLogisticsObjects.objectKey });
    return updated.map((row) => ({ id: row.id, objectKey: row.objectKey }));
  });
  let deleted = 0;
  let failed = 0;
  for (const row of claimed) {
    try {
      await bucket.delete(row.objectKey);
      await db.update(retainedLogisticsObjects).set({ status: "deleted", deletedAt: now, updatedAt: now, lastError: null })
        .where(and(eq(retainedLogisticsObjects.id, row.id), eq(retainedLogisticsObjects.status, "deleting")));
      deleted += 1;
    } catch (error) {
      failed += 1;
      await db.update(retainedLogisticsObjects).set({
        status: "retained", lastError: String(error).slice(0, 1000), updatedAt: new Date(),
      }).where(and(eq(retainedLogisticsObjects.id, row.id), eq(retainedLogisticsObjects.status, "deleting")));
    }
  }
  return { claimed: claimed.length, deleted, failed };
}

export async function runLogisticsRetentionScheduler(
  db: LogisticsDatabase,
  bucket: R2Bucket,
  now = new Date(),
): Promise<{ synchronized: number; claimed: number; deleted: number; failed: number }> {
  const synchronized = await syncLogisticsRetention(db, now);
  return { synchronized, ...await cleanupExpiredLogisticsObjects(db, bucket, now) };
}
