import { and, desc, eq, sql } from "drizzle-orm";
import {
  AdminListSchema,
  PlatformDeliveryPayableStatusSchema,
  PlatformDeliveryPayableViewSchema,
  type PlatformDeliveryPayableStatus,
  type PlatformDeliveryPayableView,
} from "@market-runs/proto";
import {
  platformDeliveryPayableResolutions,
  platformDeliveryPayables,
} from "../../../infra/drizzle/schema.js";
import type { ArchiveTx } from "./persist.js";
import type { ListParams } from "./admin.js";

type PayableSelection = {
  payable: typeof platformDeliveryPayables.$inferSelect;
  resolution: typeof platformDeliveryPayableResolutions.$inferSelect | null;
};

export function platformDeliveryPayableView(row: PayableSelection): PlatformDeliveryPayableView {
  return PlatformDeliveryPayableViewSchema.parse({
    ...row.payable,
    recipient: row.payable.recipientSnapshot,
    createdAt: row.payable.createdAt.getTime(),
    updatedAt: row.payable.updatedAt.getTime(),
    resolution: row.resolution ? {
      ...row.resolution,
      resolvedAt: row.resolution.resolvedAt.getTime(),
    } : null,
  });
}

export async function listPlatformDeliveryPayables(
  tx: ArchiveTx,
  filters: {
    status: PlatformDeliveryPayableStatus | null;
    runId: string | null;
    runnerId: string | null;
    poolId: string | null;
    settlementRecordId: string | null;
  },
  params: ListParams,
) {
  const conditions = [];
  if (filters.status) conditions.push(eq(platformDeliveryPayables.status, filters.status));
  if (filters.runId) conditions.push(eq(platformDeliveryPayables.runId, filters.runId));
  if (filters.runnerId) conditions.push(eq(platformDeliveryPayables.runnerId, filters.runnerId));
  if (filters.poolId) conditions.push(eq(platformDeliveryPayables.poolId, filters.poolId));
  if (filters.settlementRecordId) conditions.push(eq(platformDeliveryPayables.settlementRecordId, filters.settlementRecordId));
  const where = conditions.length ? and(...conditions) : undefined;
  const rows = await tx.select({ payable: platformDeliveryPayables, resolution: platformDeliveryPayableResolutions })
    .from(platformDeliveryPayables)
    .leftJoin(platformDeliveryPayableResolutions, eq(platformDeliveryPayables.id, platformDeliveryPayableResolutions.payableId))
    .where(where).orderBy(desc(platformDeliveryPayables.createdAt)).limit(params.limit).offset(params.offset);
  const countRows = await tx.select({ count: sql<number>`count(*)::int` }).from(platformDeliveryPayables).where(where);
  return AdminListSchema(PlatformDeliveryPayableViewSchema).parse({
    items: rows.map((row) => platformDeliveryPayableView(row as PayableSelection)),
    total: countRows[0]?.count ?? 0,
    ...params,
  });
}

export function parsePlatformDeliveryPayableStatus(value: string | null): PlatformDeliveryPayableStatus | null | Response {
  if (value === null) return null;
  const parsed = PlatformDeliveryPayableStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : Response.json({ error: "invalid-query", message: "unknown Platform Delivery Payable status" }, { status: 400 });
}
