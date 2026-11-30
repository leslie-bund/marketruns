import type { PgTransaction } from "drizzle-orm/pg-core";

/** The archive consumer always runs inside db.transaction(...). */
export type ArchiveTx = PgTransaction<any, any, any>;
import type { SettlementOutcome } from "@market-runs/domain";
import type {
  CartRetired,
  IntentExpired,
  PlatformDeliveryPayable,
  PlatformDeliveryPayableRecorded,
  ProductRetired,
  RunExpired,
  RunRetired,
  RunStarted,
  SettlementReleased,
} from "@market-runs/proto";
import { PlatformDeliveryPayableSchema, RunRecipientSnapshotSchema } from "@market-runs/proto";
import { and, eq, isNull } from "drizzle-orm";
import {
  archivedProducts,
  cartsArchive,
  disputes,
  ledgerEntries,
  liveRuns,
  platformDeliveryPayables,
  runsArchive,
  settlementRecords,
  type SettlementInputSnapshot,
} from "../../../infra/drizzle/schema.js";
import { settlementLegs } from "./settlement-legs.js";
import { markRunRetainedMediaClosed, recordRetiredMedia } from "./media-retention.js";

/**
 * Archive persistence: retirement events → durable rows (ADR-0010/0011).
 * Every id is deterministic and every insert is onConflictDoNothing, so
 * queue redelivery is a no-op replay, never a duplicate row.
 */

export const CART_SNAPSHOT_PREFIX = "snapshots/carts/";

type SettlementReleasedArchive = SettlementReleased & {
  excessHoldRefundKobo?: number | undefined;
  platformDeliveryPayableKobo?: number | undefined;
  platformDeliveryRetainedKobo?: number | undefined;
  inputs: SettlementReleased["inputs"] & { buyerHoldKobo?: number | undefined };
  platformDeliveryPayable?: PlatformDeliveryPayable | undefined;
};

export interface ArchivePersistenceContext {
  platformDeliveryPayables: Map<string, PlatformDeliveryPayable>;
}

export function runStartedRow(message: RunStarted) {
  return {
    runId: message.runId,
    market: message.market,
    status: message.status,
    runnerId: message.runnerId,
    runKind: message.runKind ?? null,
    runnerKind: message.runnerKind ?? null,
    runnerPoolId: message.runnerPoolId ?? null,
    recipientSnapshot: null,
    deliveryPricing: message.deliveryPricing ?? null,
    musterPointSnapshot: message.musterPoint ?? null,
    auctionExpiresAt: message.auctionExpiresAt === undefined ? null : new Date(message.auctionExpiresAt),
    buyerId: message.buyerId,
    startedAt: new Date(message.startedAt),
    retiredAt: null as Date | null,
    stopCount: message.stopCount,
    storeIds: message.storeIds,
  };
}

export function runRetiredRow(message: RunRetired) {
  return {
    id: message.runId,
    cartId: message.cartId,
    marketId: message.market,
    buyerId: message.buyerId,
    runnerId: message.runnerId,
    runKind: message.runKind ?? null,
    runnerKind: message.runnerKind ?? null,
    runnerPoolId: message.runnerPoolId ?? null,
    recipientSnapshot: message.recipient ?? null,
    deliveryPricing: message.deliveryPricing ?? null,
    musterPointSnapshot: message.musterPoint ?? null,
    status: message.status,
    delivery: message.delivery.kind === "muster-point"
      ? {
          kind: message.delivery.kind,
          name: message.delivery.name,
          ...(message.delivery.musterPointId !== undefined ? { musterPointId: message.delivery.musterPointId } : {}),
        }
      : message.delivery,
    floorRateKobo: message.floorRateKobo,
    startedAt: message.startedAt === undefined ? null : new Date(message.startedAt),
    finalDeliveryAt: null as Date | null,
    closedAt: new Date(message.closedAt),
  };
}

export function settlementRecordRow(message: SettlementReleasedArchive) {
  const outcome: SettlementOutcome = {
    sellers: message.sellers,
    runnerKobo: message.runnerKobo,
    platformKobo: message.platformKobo,
    buyerRefundKobo: message.buyerRefundKobo,
    platformLossKobo: message.platformLossKobo,
    ...(message.excessHoldRefundKobo !== undefined ? { excessHoldRefundKobo: message.excessHoldRefundKobo } : {}),
    ...(message.platformDeliveryPayableKobo !== undefined ? { platformDeliveryPayableKobo: message.platformDeliveryPayableKobo } : {}),
    ...(message.platformDeliveryRetainedKobo !== undefined ? { platformDeliveryRetainedKobo: message.platformDeliveryRetainedKobo } : {}),
  };
  const goodsTotalKobo = message.inputs.sellers.reduce((sum, seller) => sum + seller.amountKobo, 0);
  return {
    id: settlementRecordId(message.runId),
    runId: message.runId,
    mode: message.mode,
    goodsTotalKobo,
    runnerKobo: message.runnerKobo,
    platformKobo: message.platformKobo,
    buyerRefundKobo: message.buyerRefundKobo,
    platformLossKobo: message.platformLossKobo,
    inputs: message.inputs as SettlementInputSnapshot,
    outcome,
    releasedAt: new Date(message.releasedAt),
  };
}

export function settlementRecordId(runId: string): string {
  return `${runId}:settlement`;
}

/** Deterministic dispute id — one open dispute per run (redelivery replays, never duplicates). */
export function disputeId(runId: string): string {
  return `${runId}:dispute`;
}

/**
 * Map a run.retired dispute block (ADR-0019) onto a disputes row, or null when
 * the run closed undisputed. Status starts "open" (the table's unresolved
 * status; ops resolves later via settle). `ambiguous` stays at its column
 * default (false) until the evidence layer rules; a NULL raiser (timer close)
 * is recorded as "unknown" because the column is NOT NULL.
 */
export function disputeRow(message: RunRetired) {
  if (!message.dispute) return null;
  return {
    id: disputeId(message.runId),
    runId: message.runId,
    raisedByParticipantId: message.dispute.raisedByParticipantId ?? "unknown",
    reason: message.dispute.reason,
    evidenceRefs: message.dispute.evidenceRefs,
    status: "open",
    createdAt: new Date(message.closedAt),
  };
}

export interface LedgerRow {
  id: string;
  settlementRecordId: string;
  account: string;
  partyId: string | null;
  debitKobo: number;
  creditKobo: number;
  memo: string;
}

export function ledgerRows(message: SettlementReleasedArchive): LedgerRow[] {
  const recordId = settlementRecordId(message.runId);
  const buyerDeliveryChargeKobo = message.inputs.buyerDeliveryChargeKobo ?? message.inputs.deliveryPriceKobo ?? 0;
  const requiredCaptureKobo = message.inputs.sellers.reduce((sum, seller) => sum + seller.amountKobo, 0) + buyerDeliveryChargeKobo;
  const buyerCaptureKobo = message.inputs.buyerHoldKobo ?? requiredCaptureKobo;
  if (!Number.isSafeInteger(buyerCaptureKobo) || buyerCaptureKobo < requiredCaptureKobo || message.buyerRefundKobo > buyerCaptureKobo) {
    throw new Error("settlement buyer capture or refund exceeds the actual hold");
  }
  const outcome: SettlementOutcome = {
    sellers: message.sellers,
    runnerKobo: message.runnerKobo,
    platformKobo: message.platformKobo,
    buyerRefundKobo: message.buyerRefundKobo,
    platformLossKobo: message.platformLossKobo,
    ...(message.excessHoldRefundKobo !== undefined ? { excessHoldRefundKobo: message.excessHoldRefundKobo } : {}),
    ...(message.platformDeliveryPayableKobo !== undefined ? { platformDeliveryPayableKobo: message.platformDeliveryPayableKobo } : {}),
    ...(message.platformDeliveryRetainedKobo !== undefined ? { platformDeliveryRetainedKobo: message.platformDeliveryRetainedKobo } : {}),
  };
  return settlementLegs(
    outcome,
    { buyerId: message.buyerId, runnerId: message.runnerId },
    {
      buyerCaptureKobo,
      platformDeliveryFundingKobo: message.inputs.platformDeliveryFundingKobo ?? 0,
    },
  ).map((leg, index) => ({
    id: `${recordId}:leg:${index}`,
    settlementRecordId: recordId,
    account: leg.account,
    partyId: leg.partyId ?? null,
    debitKobo: leg.debitKobo,
    creditKobo: leg.creditKobo,
    memo: leg.memo,
  }));
}

const RETIREMENT_REASON_MAP: Record<ProductRetired["reason"], string> = {
  sold: "accepted",
  expired: "expired",
  withdrawn: "withdrawn",
  "cart-retired": "cart_expired",
};

export function productArchiveSnapshot(product: ProductRetired["snapshot"]): ProductRetired["snapshot"] {
  const { photoCaptureRef: _photo, videoCaptureRef: _video, ...snapshot } = product;
  return snapshot;
}

export function productRetiredRow(message: ProductRetired) {
  return {
    id: message.productId,
    intentId: message.intentId,
    cartId: message.cartId ?? null,
    storeId: message.snapshot.storeId ?? message.snapshot.sellerName,
    marketId: message.market ?? "unknown",
    buyerId: message.buyerId ?? null,
    sellerParticipantId: message.snapshot.sellerParticipantId ?? null,
    finalPriceKobo: message.snapshot.priceKobo,
    quantity: message.snapshot.quantity,
    retirementReason: RETIREMENT_REASON_MAP[message.reason],
    finalState: productArchiveSnapshot(message.snapshot),
    retiredAt: new Date(message.retiredAt),
  };
}

export function cartSnapshotKey(message: CartRetired): string {
  return `${CART_SNAPSHOT_PREFIX}${message.cartId}/${message.retiredAt}.json`;
}

export function cartArchiveSnapshot(message: CartRetired): CartRetired["snapshot"] {
  return { ...message.snapshot, products: message.snapshot.products.map(productArchiveSnapshot) };
}

export function cartRetiredRow(message: CartRetired) {
  return {
    id: `${message.cartId}:${message.retiredAt}`,
    cartId: message.cartId,
    marketId: message.market,
    buyerId: message.snapshot.buyerId ?? "buyer:anonymous",
    reason: message.reason,
    snapshot: cartArchiveSnapshot(message),
    retiredAt: new Date(message.retiredAt),
  };
}

export function platformDeliveryPayableRow(payable: PlatformDeliveryPayable) {
  const value = PlatformDeliveryPayableSchema.parse(payable);
  if (value.status !== "unpaid") throw new Error("new Platform Delivery Payables must be unpaid");
  if (value.recipient.runnerId !== value.runnerId || value.recipient.runnerKind !== value.runnerKind) {
    throw new Error("Platform Delivery Payable recipient does not match its Runner");
  }
  if (value.recipient.kind === "pool" && value.recipient.poolId !== value.poolId) {
    throw new Error("Platform Delivery Payable pool does not match its recipient");
  }
  return {
    id: value.id,
    settlementRecordId: value.settlementRecordId,
    runId: value.runId,
    runnerId: value.runnerId,
    runnerKind: value.runnerKind,
    poolId: value.poolId ?? null,
    recipientSnapshot: value.recipient,
    amountKobo: value.amountKobo,
    status: "unpaid" as const,
    createdAt: new Date(value.createdAt),
    updatedAt: new Date(value.updatedAt),
  };
}

async function persistPlatformDeliveryPayable(tx: ArchiveTx, payable: PlatformDeliveryPayable): Promise<void> {
  const row = platformDeliveryPayableRow(payable);
  const inserted = await tx.insert(platformDeliveryPayables).values(row)
    .onConflictDoNothing({ target: platformDeliveryPayables.settlementRecordId })
    .returning({ id: platformDeliveryPayables.id });
  if (inserted.length > 0) return;
  const existing = (await tx.select().from(platformDeliveryPayables)
    .where(eq(platformDeliveryPayables.settlementRecordId, row.settlementRecordId)).limit(1))[0];
  if (!existing) throw new Error("Platform Delivery Payable conflicted but is unreadable");
  const matches = existing.id === row.id
    && existing.runId === row.runId
    && existing.runnerId === row.runnerId
    && existing.runnerKind === row.runnerKind
    && existing.poolId === row.poolId
    && JSON.stringify(RunRecipientSnapshotSchema.parse(existing.recipientSnapshot))
      === JSON.stringify(RunRecipientSnapshotSchema.parse(row.recipientSnapshot))
    && existing.amountKobo === row.amountKobo
    && existing.createdAt.getTime() === row.createdAt.getTime();
  if (!matches) throw new Error("Platform Delivery Payable is write-once and conflicts with its durable record");
}

function validateSettlementPayable(message: SettlementReleasedArchive, payable: PlatformDeliveryPayable): void {
  if (payable.settlementRecordId !== settlementRecordId(message.runId) || payable.runId !== message.runId) {
    throw new Error("Platform Delivery Payable does not belong to this Settlement");
  }
  if (payable.runnerId !== message.runnerId || payable.amountKobo !== message.runnerKobo) {
    throw new Error("Platform Delivery Payable does not match the Settlement Runner outcome");
  }
  if (message.platformDeliveryPayableKobo !== undefined && message.platformDeliveryPayableKobo !== payable.amountKobo) {
    throw new Error("Platform Delivery Payable does not match the additive Settlement outcome");
  }
}

/** Persist one archive message inside the queue batch's transaction. */
export async function persistMessage(
  tx: ArchiveTx,
  message: RunStarted | RunRetired | RunExpired | SettlementReleasedArchive | PlatformDeliveryPayableRecorded | ProductRetired | CartRetired | IntentExpired,
  bucket?: R2Bucket,
  context?: ArchivePersistenceContext,
): Promise<void> {
  switch (message.type) {
    case "run.started": {
      // Live-run index upsert: queue redelivery replays the same row, and a
      // replayed start never clears retired_at (the update set omits it).
      const row = runStartedRow(message);
      await tx
        .insert(liveRuns)
        .values(row)
        .onConflictDoUpdate({
          target: liveRuns.runId,
          set: {
            market: row.market,
            status: row.status,
            runnerId: row.runnerId,
            runKind: row.runKind,
            runnerKind: row.runnerKind,
            runnerPoolId: row.runnerPoolId,
            deliveryPricing: row.deliveryPricing,
            musterPointSnapshot: row.musterPointSnapshot,
            auctionExpiresAt: row.auctionExpiresAt,
            buyerId: row.buyerId,
            startedAt: row.startedAt,
            stopCount: row.stopCount,
            storeIds: row.storeIds,
            updatedAt: new Date(),
          },
        });
      return;
    }
    case "run.retired": {
      // Inserted before settlement.released in the same batch (queue order),
      // satisfying the settlement_records → runs_archive FK.
      await tx.insert(runsArchive).values(runRetiredRow(message)).onConflictDoNothing();
      if (message.platformDeliveryPayable) {
        context?.platformDeliveryPayables.set(message.runId, message.platformDeliveryPayable);
      }
      await markRunRetainedMediaClosed(tx, message);
      // Dispute context rides run.retired (ADR-0019): write the disputes row
      // AFTER the runs_archive insert — disputes.run_id FKs to it, so this
      // ordering is part of the same rank rule (run.retired before
      // settlement.released). Deterministic id + onConflictDoNothing: queue
      // redelivery is a no-op replay.
      const dispute = disputeRow(message);
      if (dispute) {
        await tx.insert(disputes).values(dispute).onConflictDoNothing();
      }
      // Retire the live-run index entry with the final status.
      await tx
        .update(liveRuns)
        .set({ status: message.status, retiredAt: new Date(message.closedAt), updatedAt: new Date() })
        .where(eq(liveRuns.runId, message.runId));
      return;
    }
    case "run.expired": {
      await tx.update(liveRuns).set({
        status: "expired",
        retiredAt: new Date(message.expiredAt),
        updatedAt: new Date(message.expiredAt),
      }).where(eq(liveRuns.runId, message.runId));
      return;
    }
    case "settlement.released": {
      await tx.insert(settlementRecords).values(settlementRecordRow(message)).onConflictDoNothing();
      const payable = message.platformDeliveryPayable ?? context?.platformDeliveryPayables.get(message.runId);
      if (message.platformDeliveryPayableKobo !== undefined && message.platformDeliveryPayableKobo > 0 && !payable) {
        throw new Error("additive Settlement payable requires its explicit recipient snapshot");
      }
      if (payable) {
        validateSettlementPayable(message, payable);
        await persistPlatformDeliveryPayable(tx, payable);
      }
      const recordId = settlementRecordId(message.runId);
      const resolvedAt = new Date(message.releasedAt);
      const ambiguous = message.mode === "disputed" ? (message.inputs.dispute?.ambiguous ?? true) : false;
      const resolution = {
        settlementRecordId: recordId,
        ambiguous,
        absorbedLossKobo: message.platformLossKobo,
        status: "resolved",
        resolvedAt,
      };
      const resolvedDisputes = await tx
        .update(disputes)
        .set(resolution)
        .where(eq(disputes.runId, message.runId))
        .returning({ id: disputes.id });
      if (message.mode === "disputed" && resolvedDisputes.length === 0) {
        await tx.insert(disputes).values({
          id: disputeId(message.runId),
          runId: message.runId,
          ...resolution,
          raisedByParticipantId: "unknown",
          reason: "",
          evidenceRefs: [],
          createdAt: resolvedAt,
        }).onConflictDoNothing();
      }
      const rows = ledgerRows(message);
      if (rows.length > 0) {
        await tx.insert(ledgerEntries).values(rows).onConflictDoNothing();
      }
      // Belt-and-braces retirement: if run.retired was never seen, payment
      // release still closes out the live-run index entry.
      await tx
        .update(liveRuns)
        .set({ retiredAt: new Date(message.releasedAt), updatedAt: new Date() })
        .where(and(eq(liveRuns.runId, message.runId), isNull(liveRuns.retiredAt)));
      return;
    }
    case "platform-delivery-payable.recorded": {
      const payable = message.payable;
      const [settlement] = await tx.select().from(settlementRecords)
        .where(eq(settlementRecords.id, payable.settlementRecordId)).limit(1);
      if (!settlement) throw new Error("Platform Delivery Payable requires its committed Settlement");
      const outcome = settlement.outcome as SettlementOutcome;
      if (settlement.runId !== payable.runId || outcome.runnerKobo !== payable.amountKobo
        || (outcome.platformDeliveryPayableKobo !== undefined && outcome.platformDeliveryPayableKobo !== payable.amountKobo)) {
        throw new Error("Platform Delivery Payable does not match its committed Settlement");
      }
      await persistPlatformDeliveryPayable(tx, payable);
      return;
    }
    case "product.retired":
      await tx.insert(archivedProducts).values(productRetiredRow(message)).onConflictDoNothing();
      await recordRetiredMedia(tx, message);
      return;
    case "intent.expired":
      await recordRetiredMedia(tx, message);
      return;
    case "cart.retired":
      await tx.insert(cartsArchive).values(cartRetiredRow(message)).onConflictDoNothing();
      // The enumerable Postgres row powers participant history; R2 retains a
      // media-free retirement snapshot for analytics. A failed R2 put remains
      // best-effort because Postgres is the system of record.
      if (!bucket) {
        console.error(
          JSON.stringify({
            event: "archive.snapshot_skipped",
            reason: "no R2 bucket bound",
            cartId: message.cartId,
            ...(message.requestId !== undefined ? { requestId: message.requestId } : {}),
          }),
        );
        return;
      }
      try {
        await bucket.put(cartSnapshotKey(message), JSON.stringify({ ...message, snapshot: cartArchiveSnapshot(message) }));
      } catch (error) {
        console.error(
          JSON.stringify({
            event: "archive.snapshot_failed",
            cartId: message.cartId,
            ...(message.requestId !== undefined ? { requestId: message.requestId } : {}),
            error: String(error),
          }),
        );
      }
      return;
  }
}
