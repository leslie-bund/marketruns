import { eq } from "drizzle-orm";
import { buildPaymentDispatchRequest, buildPaymentRefundRequest } from "@market-runs/domain";
import { notificationSourceEnvelope, type SettlementReleased } from "@market-runs/proto";
import { runsArchive, settlementRecords } from "../../../infra/drizzle/schema.js";
import { createDatabase } from "./db.js";
import type { Env } from "./env.js";
import { parseArchiveMessage, type ArchiveMessage } from "./messages.js";
import { persistMessage } from "./persist.js";
import { recordArchiveQueueReceipt } from "./queue-receipts.js";

type ArchiveDatabase = ReturnType<typeof createDatabase>["db"];

async function emitSettlementPayments(
  db: ArchiveDatabase,
  message: SettlementReleased,
  paymentQueue: Queue,
): Promise<void> {
  const [record] = await db
    .select({
      outcome: settlementRecords.outcome,
      runId: runsArchive.id,
      market: runsArchive.marketId,
      buyerId: runsArchive.buyerId,
      runnerId: runsArchive.runnerId,
    })
    .from(settlementRecords)
    .innerJoin(runsArchive, eq(settlementRecords.runId, runsArchive.id))
    .where(eq(settlementRecords.runId, message.runId))
    .limit(1);
  if (!record) throw new Error(`committed settlement not found for run ${message.runId}`);

  const requestId = message.requestId;
  const dispatch = buildPaymentDispatchRequest(record.outcome, {
    runId: record.runId,
    market: record.market,
    runnerId: record.runnerId,
    ...(requestId !== undefined ? { requestId } : {}),
  });
  const refund = buildPaymentRefundRequest(record.outcome, {
    runId: record.runId,
    buyerId: record.buyerId,
    ...(requestId !== undefined ? { requestId } : {}),
  });
  const requests = [
    ...(dispatch.legs.length > 0 ? [dispatch] : []),
    ...(refund !== null ? [refund] : []),
  ];
  if (requests.length > 0) await paymentQueue.sendBatch(requests.map((body) => ({ body })));
}

function rank(type: string): number {
  return type === "run.started" ? 0 : type === "run.retired" || type === "run.expired" ? 1 : type === "settlement.released" ? 2 : 3;
}

export async function handleArchiveQueue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  const { db, client } = createDatabase(env);
  try {
    const parsed: Array<{ message: Message; value: ArchiveMessage }> = [];
    for (const message of batch.messages) {
      const result = parseArchiveMessage(message.body);
      if (!result.success) {
        const error = "Archive message failed schema validation";
        await db.transaction(async (tx) => recordArchiveQueueReceipt(tx, {
          id: message.id, eventType: "invalid", status: "rejected", error,
        }));
        console.error(JSON.stringify({
          event: "archive.dead_letter",
          messageId: message.id,
          issues: result.error.issues,
        }));
        message.ack();
        continue;
      }
      await db.transaction(async (tx) => recordArchiveQueueReceipt(tx, {
        id: message.id,
        eventType: result.data.type,
        status: "received",
        ...(result.data.requestId !== undefined ? { requestId: result.data.requestId } : {}),
      }));
      parsed.push({ message, value: result.data });
    }
    if (parsed.length === 0) return;

    const ordered = [...parsed].sort((a, b) => rank(a.value.type) - rank(b.value.type));
    try {
      await db.transaction(async (tx) => {
        const persistence = { platformDeliveryPayables: new Map() };
        for (const { message, value } of ordered) {
          try {
            await persistMessage(tx, value, env.ARCHIVE_BUCKET, persistence);
          } catch (error) {
            console.error(JSON.stringify({
              event: "archive.dead_letter",
              messageId: message.id,
              ...(value.requestId !== undefined ? { requestId: value.requestId } : {}),
              error: String(error),
            }));
            throw error;
          }
        }
      });
    } catch (error) {
      await db.transaction(async (tx) => {
        for (const { message, value } of ordered) {
          await recordArchiveQueueReceipt(tx, {
            id: message.id,
            eventType: value.type,
            status: "retrying",
            error: String(error),
            ...(value.requestId !== undefined ? { requestId: value.requestId } : {}),
          });
        }
      });
      throw error;
    }

    for (const { message, value } of ordered) {
      try {
        if (value.type === "settlement.released") await emitSettlementPayments(db, value, env.PAYMENT_QUEUE);
        if (env.NOTIFICATION_QUEUE) await env.NOTIFICATION_QUEUE.send(notificationSourceEnvelope("edge", value));
        await db.transaction(async (tx) => recordArchiveQueueReceipt(tx, {
          id: message.id,
          eventType: value.type,
          status: "persisted",
          ...(value.requestId !== undefined ? { requestId: value.requestId } : {}),
        }));
        console.log(JSON.stringify({
          event: "archive.persisted",
          type: value.type,
          messageId: message.id,
          ...(value.requestId !== undefined ? { requestId: value.requestId } : {}),
        }));
        message.ack();
      } catch (error) {
        console.error(JSON.stringify({
          event: "archive.post_commit_failed",
          type: value.type,
          messageId: message.id,
          ...(value.requestId !== undefined ? { requestId: value.requestId } : {}),
          error: String(error),
        }));
        await db.transaction(async (tx) => recordArchiveQueueReceipt(tx, {
          id: message.id,
          eventType: value.type,
          status: "retrying",
          error: String(error),
          ...(value.requestId !== undefined ? { requestId: value.requestId } : {}),
        }));
        message.retry({ delaySeconds: 30 });
      }
    }
  } finally {
    await client.end();
  }
}
