import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";
import {
  AdminListSchema,
  MusterEvidenceKindSchema,
  MusterEvidenceRecordSchema,
  RetainedMediaStatusSchema,
  type MusterEvidenceKind,
  type MusterEvidenceRecord,
  type RetainedMediaStatus,
} from "@market-runs/proto";
import { musterEvidence } from "../../../infra/drizzle/schema.js";
import type { ArchiveTx } from "./persist.js";
import type { ListParams } from "./admin.js";

interface MusterEvidenceDatabase {
  transaction<T>(callback: (tx: ArchiveTx) => Promise<T>): Promise<T>;
}

function evidenceObjectKey(captureRef: string): string {
  const prefix = "r2://archive/";
  if (!captureRef.startsWith(prefix) || captureRef.length === prefix.length) {
    throw new Error("Muster evidence captureRef is not in the private archive bucket");
  }
  return captureRef.slice(prefix.length);
}

export function musterEvidenceView(row: typeof musterEvidence.$inferSelect): MusterEvidenceRecord {
  return MusterEvidenceRecordSchema.parse({
    ...row,
    capturedAt: row.capturedAt.getTime(),
    receiptAt: row.receiptAt.getTime(),
    deleteAfter: row.deleteAfter.getTime(),
    heldAt: row.heldAt?.getTime() ?? null,
    deletedAt: row.deletedAt?.getTime() ?? null,
  });
}

export async function listMusterEvidence(
  tx: ArchiveTx,
  filters: { status: RetainedMediaStatus | null; kind: MusterEvidenceKind | null; runId: string | null },
  params: ListParams,
) {
  const conditions = [];
  if (filters.status) conditions.push(eq(musterEvidence.status, filters.status));
  if (filters.kind) conditions.push(eq(musterEvidence.kind, filters.kind));
  if (filters.runId) conditions.push(eq(musterEvidence.runId, filters.runId));
  const where = conditions.length ? and(...conditions) : undefined;
  const rows = await tx.select().from(musterEvidence).where(where)
    .orderBy(desc(musterEvidence.capturedAt)).limit(params.limit).offset(params.offset);
  const countRows = await tx.select({ count: sql<number>`count(*)::int` }).from(musterEvidence).where(where);
  return AdminListSchema(MusterEvidenceRecordSchema).parse({
    items: rows.map(musterEvidenceView),
    total: countRows[0]?.count ?? 0,
    ...params,
  });
}

export type MusterEvidenceHoldResult = MusterEvidenceRecord | "not-found" | "not-held" | "deleted" | "cleanup-in-progress";

export async function setMusterEvidenceHold(
  tx: ArchiveTx,
  id: string,
  action: "hold" | "release",
  input?: { reason: string; heldBy: string },
  now = new Date(),
): Promise<MusterEvidenceHoldResult> {
  const [existing] = await tx.select().from(musterEvidence).where(eq(musterEvidence.id, id)).limit(1);
  if (!existing) return "not-found";
  if (existing.status === "deleted") return "deleted";
  if (existing.status === "deleting") return "cleanup-in-progress";
  if (action === "hold") {
    if (!input) throw new Error("hold reason and actor are required");
    if (existing.status === "held") return musterEvidenceView(existing);
    const [updated] = await tx.update(musterEvidence).set({
      status: "held",
      holdReason: input.reason,
      heldBy: input.heldBy,
      heldAt: now,
    }).where(and(eq(musterEvidence.id, id), eq(musterEvidence.status, "retained"))).returning();
    return updated ? musterEvidenceView(updated) : "cleanup-in-progress";
  }
  if (existing.status !== "held") return "not-held";
  const [updated] = await tx.update(musterEvidence).set({ status: "retained" })
    .where(and(eq(musterEvidence.id, id), eq(musterEvidence.status, "held"))).returning();
  return updated ? musterEvidenceView(updated) : "cleanup-in-progress";
}

export async function cleanupExpiredMusterEvidence(
  db: MusterEvidenceDatabase,
  bucket: R2Bucket,
  now = new Date(),
  limit = 100,
): Promise<{ claimed: number; deleted: number; failed: number }> {
  const claimed = await db.transaction(async (tx) => {
    const due = await tx.select({ id: musterEvidence.id }).from(musterEvidence)
      .where(and(eq(musterEvidence.status, "retained"), lte(musterEvidence.deleteAfter, now)))
      .orderBy(musterEvidence.deleteAfter).limit(limit);
    if (!due.length) return [];
    return tx.update(musterEvidence).set({ status: "deleting" })
      .where(and(
        inArray(musterEvidence.id, due.map((row) => row.id)),
        eq(musterEvidence.status, "retained"),
        lte(musterEvidence.deleteAfter, now),
      ))
      .returning({ id: musterEvidence.id, captureRef: musterEvidence.captureRef });
  });
  let deleted = 0;
  let failed = 0;
  for (const row of claimed) {
    try {
      await bucket.delete(evidenceObjectKey(row.captureRef));
      await db.transaction(async (tx) => {
        await tx.update(musterEvidence).set({ status: "deleted", deletedAt: now })
          .where(and(eq(musterEvidence.id, row.id), eq(musterEvidence.status, "deleting")));
      });
      deleted += 1;
    } catch (error) {
      failed += 1;
      await db.transaction(async (tx) => {
        await tx.update(musterEvidence).set({ status: "retained" })
          .where(and(eq(musterEvidence.id, row.id), eq(musterEvidence.status, "deleting")));
      });
      console.error(JSON.stringify({ event: "archive.muster_evidence_delete_failed", evidenceId: row.id, error: String(error) }));
    }
  }
  return { claimed: claimed.length, deleted, failed };
}

export function parseMusterEvidenceKind(value: string | null): MusterEvidenceKind | null | Response {
  if (value === null) return null;
  const parsed = MusterEvidenceKindSchema.safeParse(value);
  return parsed.success ? parsed.data : Response.json({ error: "invalid-query", message: "unknown Muster evidence kind" }, { status: 400 });
}

export function parseMusterEvidenceStatus(value: string | null): RetainedMediaStatus | null | Response {
  if (value === null) return null;
  const parsed = RetainedMediaStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : Response.json({ error: "invalid-query", message: "unknown Muster evidence status" }, { status: 400 });
}
