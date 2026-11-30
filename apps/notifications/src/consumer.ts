import { NotificationQueueMessageSchema, type Notification, type NotificationQueueMessage } from "@market-runs/proto";
import type { NotificationDraft } from "./drafts.js";
import { mapServerEvent } from "./mapper.js";
import type { NotificationProviders } from "./provider.js";
import type { NotificationStore } from "./store.js";

export interface QueueMessageLike {
  id: string;
  body: unknown;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export function retryDelaySeconds(attempts: number): number {
  return Math.min(15 * 2 ** Math.max(0, attempts - 1), 300);
}

export function parseNotificationMessage(body: unknown): NotificationQueueMessage {
  const raw = typeof body === "string" ? JSON.parse(body) : body;
  return NotificationQueueMessageSchema.parse(raw);
}

export function draftsForMessage(message: NotificationQueueMessage): NotificationDraft[] {
  return "recipientId" in message ? [message] : mapServerEvent(message.sourceEventId, message.occurredAt, message.event);
}

async function resolveNotificationDrafts(store: NotificationStore, message: NotificationQueueMessage): Promise<NotificationDraft[]> {
  if ("recipientId" in message) return [message];
  const event = message.event;
  if (typeof event === "object" && event !== null && "type" in event && event.type === "runner.risk-alerted") {
    const explicitRecipients = "opsRecipientIds" in event ? event.opsRecipientIds : undefined;
    if (explicitRecipients === undefined || Array.isArray(explicitRecipients) && explicitRecipients.length === 0) {
      const opsRecipientIds = await store.activeOpsRecipientIds();
      return mapServerEvent(message.sourceEventId, message.occurredAt, { ...event, opsRecipientIds });
    }
  }
  return draftsForMessage(message);
}

export async function deliverNotifications(
  store: NotificationStore,
  providers: NotificationProviders,
  notifications: Notification[],
  now = Date.now(),
  maxAttempts = 5,
  respectAvailableAt = false,
): Promise<{ retry: boolean; delaySeconds?: number }> {
  let deferredDelaySeconds: number | undefined;
  for (const notification of notifications) {
    const rows = await store.pendingOutbox(notification.id);
    for (const row of rows) {
      if (respectAvailableAt && row.availableAt.getTime() > now) {
        const remaining = Math.max(1, Math.ceil((row.availableAt.getTime() - now) / 1000));
        deferredDelaySeconds = deferredDelaySeconds === undefined ? remaining : Math.min(deferredDelaySeconds, remaining);
        continue;
      }
      const result = row.channel === "email" ? await providers.email(notification) : await providers.websocket(notification);
      if (result.kind === "retry") {
        if (row.attempts + 1 >= maxAttempts) {
          await store.recordOutbox(row.id, { status: "failed", error: result.error });
          continue;
        }
        const delaySeconds = retryDelaySeconds(row.attempts + 1);
        await store.recordOutbox(row.id, {
          status: "pending",
          error: result.error,
          availableAt: new Date(now + delaySeconds * 1000),
        });
        return { retry: true, delaySeconds };
      }
      await store.recordOutbox(row.id, {
        status: result.kind,
        ...("error" in result ? { error: result.error } : {}),
        ...(result.kind === "delivered" && result.providerRef ? { providerRef: result.providerRef } : {}),
      });
    }
  }
  return deferredDelaySeconds === undefined ? { retry: false } : { retry: true, delaySeconds: deferredDelaySeconds };
}

/** Durable insert happens before any external send; replays drain the same pending outbox rows. */
export async function consumeNotificationMessage(
  store: NotificationStore,
  providers: NotificationProviders,
  message: QueueMessageLike,
  maxAttempts = 5,
): Promise<void> {
  let parsed: NotificationQueueMessage;
  try {
    parsed = parseNotificationMessage(message.body);
  } catch (error) {
    console.error(JSON.stringify({ event: "notification.dead_letter", messageId: message.id, error: String(error) }));
    message.ack();
    return;
  }

  try {
    const notifications = await store.ingest(await resolveNotificationDrafts(store, parsed));
    const delivery = await deliverNotifications(store, providers, notifications, Date.now(), maxAttempts);
    if (delivery.retry) {
      message.retry({ ...(delivery.delaySeconds !== undefined ? { delaySeconds: delivery.delaySeconds } : {}) });
      return;
    }
    message.ack();
  } catch (error) {
    console.error(JSON.stringify({ event: "notification.consume_error", messageId: message.id, error: String(error) }));
    message.retry({ delaySeconds: 15 });
  }
}
