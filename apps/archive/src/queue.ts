import { notificationSourceEnvelope } from "@market-runs/proto";
import { createDatabase } from "./db.js";
import type { Env } from "./env.js";
import { parseArchiveMessage, type ArchiveMessage } from "./messages.js";
import { persistMessage } from "./persist.js";
import { recordArchiveQueueReceipt } from "./queue-receipts.js";

export async function handleArchiveQueue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  const { db, client } = createDatabase(env);
  try {
    const parsed: Array<{ message: Message; value: ArchiveMessage }> = [];
    for (const message of batch.messages) {
      const result = parseArchiveMessage(message.body);
      if (!result.success) {
        const error = "Archive message failed schema validation";
        await db.transaction(async (tx) => recordArchiveQueueReceipt(tx, { id: message.id, eventType: "invalid", status: "rejected", error }));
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

    try {
      await db.transaction(async (tx) => {
        for (const { value } of parsed) await persistMessage(tx, value, env.ARCHIVE_BUCKET);
      });
    } catch (error) {
      await db.transaction(async (tx) => {
        for (const { message, value } of parsed) {
          await recordArchiveQueueReceipt(tx, {
            id: message.id, eventType: value.type, status: "retrying", error: String(error),
            ...(value.requestId !== undefined ? { requestId: value.requestId } : {}),
          });
        }
      });
      throw error;
    }

    for (const { message, value } of parsed) {
      try {
        if (env.NOTIFICATION_QUEUE) await env.NOTIFICATION_QUEUE.send(notificationSourceEnvelope("edge", value));
        await db.transaction(async (tx) => recordArchiveQueueReceipt(tx, {
          id: message.id, eventType: value.type, status: "persisted",
          ...(value.requestId !== undefined ? { requestId: value.requestId } : {}),
        }));
        message.ack();
      } catch (error) {
        await db.transaction(async (tx) => recordArchiveQueueReceipt(tx, {
          id: message.id, eventType: value.type, status: "retrying", error: String(error),
          ...(value.requestId !== undefined ? { requestId: value.requestId } : {}),
        }));
        message.retry({ delaySeconds: 30 });
      }
    }
  } finally {
    await client.end();
  }
}
