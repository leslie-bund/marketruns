import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import {
  PlatformDeliveryPayableResolutionSchema,
  PlatformDeliveryPayableStatusSchema,
  PlatformDeliveryPayableViewSchema,
  type PlatformDeliveryPayableResolution,
  type PlatformDeliveryPayableStatus,
  type PlatformDeliveryPayableView,
} from "@market-runs/proto";
import {
  platformDeliveryPayableResolutions,
  platformDeliveryPayables,
} from "../../../infra/drizzle/schema.js";
import type { createDatabase } from "./db.js";

export interface PlatformPayableRow {
  id: string;
  settlementRecordId: string;
  runId: string;
  runnerId: string;
  runnerKind: "internal" | "gig";
  poolId: string | null;
  recipientSnapshot: unknown;
  amountKobo: number;
  status: PlatformDeliveryPayableStatus;
  createdAt: Date;
  updatedAt: Date;
  resolution: PlatformDeliveryPayableResolutionRow | null;
}

export interface PlatformDeliveryPayableResolutionRow {
  payableId: string;
  externalReference: string;
  evidenceRef: string;
  note: string;
  resolvedBy: string;
  resolvedAt: Date;
}

export interface PlatformPayableResolutionCommand {
  externalReference: string;
  evidenceRef: string;
  note: string;
  resolvedBy: string;
  resolvedAt: Date;
}

export type PlatformPayableResolutionResult =
  | { outcome: "applied" | "replayed"; payable: PlatformPayableRow }
  | { outcome: "conflict" | "invalid-state"; payable: PlatformPayableRow }
  | { outcome: "not-found"; payable: null };

export interface PlatformPayableListFilter {
  status?: PlatformDeliveryPayableStatus | null;
  runId?: string | null;
  runnerId?: string | null;
  poolId?: string | null;
  settlementRecordId?: string | null;
}

export interface PlatformPayableStore {
  byId(id: string): Promise<PlatformPayableRow | null>;
  list(
    filter: PlatformPayableListFilter,
    params: { limit: number; offset: number },
  ): Promise<{ items: PlatformPayableRow[]; total: number }>;
  resolve(id: string, command: PlatformPayableResolutionCommand): Promise<PlatformPayableResolutionResult>;
}

export function platformPayableView(row: PlatformPayableRow): PlatformDeliveryPayableView {
  return PlatformDeliveryPayableViewSchema.parse({
    ...row,
    recipient: row.recipientSnapshot,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    resolution: row.resolution ? {
      ...row.resolution,
      resolvedAt: row.resolution.resolvedAt.getTime(),
    } : null,
  });
}

export function samePlatformPayableResolution(
  existing: PlatformDeliveryPayableResolutionRow,
  expected: PlatformDeliveryPayableResolution,
): boolean {
  return existing.payableId === expected.payableId
    && existing.externalReference === expected.externalReference
    && existing.evidenceRef === expected.evidenceRef
    && existing.note === expected.note
    && existing.resolvedBy === expected.resolvedBy;
}

type Database = ReturnType<typeof createDatabase>["db"];
type PersistedPayableRow = Omit<PlatformPayableRow, "resolution">;
type PayableSelection = { payable: PersistedPayableRow; resolution: PlatformDeliveryPayableResolutionRow | null };

function joinedPayable(row: PayableSelection): PlatformPayableRow {
  return { ...row.payable, resolution: row.resolution };
}

export class DrizzlePlatformPayableStore implements PlatformPayableStore {
  constructor(private readonly db: Database) {}

  private selection() {
    return this.db.select({ payable: platformDeliveryPayables, resolution: platformDeliveryPayableResolutions })
      .from(platformDeliveryPayables)
      .leftJoin(platformDeliveryPayableResolutions, eq(platformDeliveryPayables.id, platformDeliveryPayableResolutions.payableId));
  }

  async byId(id: string): Promise<PlatformPayableRow | null> {
    const rows = await this.selection().where(eq(platformDeliveryPayables.id, id)).limit(1);
    return rows[0] ? joinedPayable(rows[0] as PayableSelection) : null;
  }

  async list(
    filter: PlatformPayableListFilter,
    params: { limit: number; offset: number },
  ): Promise<{ items: PlatformPayableRow[]; total: number }> {
    const conditions: SQL[] = [];
    if (filter.status) conditions.push(eq(platformDeliveryPayables.status, filter.status));
    if (filter.runId) conditions.push(eq(platformDeliveryPayables.runId, filter.runId));
    if (filter.runnerId) conditions.push(eq(platformDeliveryPayables.runnerId, filter.runnerId));
    if (filter.poolId) conditions.push(eq(platformDeliveryPayables.poolId, filter.poolId));
    if (filter.settlementRecordId) conditions.push(eq(platformDeliveryPayables.settlementRecordId, filter.settlementRecordId));
    const where = conditions.length ? and(...conditions) : undefined;
    const items = await this.selection().where(where).orderBy(desc(platformDeliveryPayables.createdAt))
      .limit(params.limit).offset(params.offset);
    const totals = await this.db.select({ count: sql<number>`count(*)::int` }).from(platformDeliveryPayables).where(where);
    return { items: items.map((row) => joinedPayable(row as PayableSelection)), total: totals[0]?.count ?? 0 };
  }

  async resolve(id: string, command: PlatformPayableResolutionCommand): Promise<PlatformPayableResolutionResult> {
    const resolution: PlatformDeliveryPayableResolution = PlatformDeliveryPayableResolutionSchema.parse({
      payableId: id,
      externalReference: command.externalReference,
      evidenceRef: command.evidenceRef,
      note: command.note,
      resolvedBy: command.resolvedBy,
      resolvedAt: command.resolvedAt.getTime(),
    });
    try {
      return await this.db.transaction(async (tx) => {
        const payables = await tx.select().from(platformDeliveryPayables).where(eq(platformDeliveryPayables.id, id)).limit(1).for("update");
        const persisted = payables[0] as PersistedPayableRow | undefined;
        if (!persisted) return { outcome: "not-found", payable: null };

        const audits = await tx.select().from(platformDeliveryPayableResolutions)
          .where(eq(platformDeliveryPayableResolutions.payableId, id)).limit(1);
        const existing = (audits[0] as PlatformDeliveryPayableResolutionRow | undefined) ?? null;
        const current = { ...persisted, resolution: existing };
        if (existing) {
          return samePlatformPayableResolution(existing, resolution)
            ? { outcome: "replayed", payable: current }
            : { outcome: "conflict", payable: current };
        }
        if (persisted.status !== "unpaid") return { outcome: "invalid-state", payable: current };

        const references = await tx.select({ payableId: platformDeliveryPayableResolutions.payableId })
          .from(platformDeliveryPayableResolutions)
          .where(eq(platformDeliveryPayableResolutions.externalReference, resolution.externalReference)).limit(1);
        if (references[0] && references[0].payableId !== id) return { outcome: "conflict", payable: current };

        const resolutionRow: PlatformDeliveryPayableResolutionRow = { ...resolution, resolvedAt: command.resolvedAt };
        await tx.insert(platformDeliveryPayableResolutions).values(resolutionRow);
        const updated = await tx.update(platformDeliveryPayables)
          .set({ status: "resolved", updatedAt: command.resolvedAt })
          .where(and(eq(platformDeliveryPayables.id, id), eq(platformDeliveryPayables.status, "unpaid")))
          .returning();
        const payable = updated[0] as PersistedPayableRow | undefined;
        if (!payable) throw new Error(`Platform Delivery Payable ${id} disappeared during resolution`);
        return { outcome: "applied", payable: { ...payable, resolution: resolutionRow } };
      });
    } catch (error) {
      if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505") {
        const payable = await this.byId(id);
        if (payable) return { outcome: "conflict", payable };
      }
      throw error;
    }
  }
}

export function parsePlatformPayableStatus(value: string | null): PlatformDeliveryPayableStatus | null | Response {
  if (value === null) return null;
  const parsed = PlatformDeliveryPayableStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : Response.json({ error: "invalid-query", message: "invalid payable status" }, { status: 400 });
}
