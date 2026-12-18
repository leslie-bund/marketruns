import { consumeNotificationMessage } from "./consumer.js";
import { createDatabase } from "./db.js";
import { DrizzleNotificationStore } from "./drizzle-store.js";
import type { Env } from "./env.js";
import { createNotificationsHttpApp, type NotificationsHttpOptions } from "./http.js";
import { createProviders, type NotificationProviders } from "./provider.js";
import { PostgresNotificationScheduleSource } from "./postgres-schedule.js";
import { processScheduledNotifications } from "./scheduler.js";
import type { NotificationStore } from "./store.js";
import { validateNotificationsTopology } from "./topology.js";

export type NotificationsAppOptions = NotificationsHttpOptions;

export function createNotificationsApp(store: NotificationStore, providers: NotificationProviders, options?: NotificationsAppOptions) {
  const http = createNotificationsHttpApp(store, options);
  return {
    fetch: (request: Request) => http.fetch(request),
    async queue(batch: MessageBatch<unknown>): Promise<void> {
      for (const message of batch.messages) await consumeNotificationMessage(store, providers, message);
    },
    async scheduled(): Promise<{ drafts: number; revalidationAlerts: number; retry: boolean }> {
      if (!options?.scheduleSource) throw new Error("notification schedule source is not configured");
      return processScheduledNotifications(options.scheduleSource, store, providers);
    },
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      validateNotificationsTopology(env);
    } catch (error) {
      return Response.json(
        { error: "notification-topology-unconfigured", message: error instanceof Error ? error.message : String(error) },
        { status: 503 },
      );
    }
    const { db, client } = createDatabase(env);
    try {
      return await createNotificationsHttpApp(new DrizzleNotificationStore(db), {
        internalToken: env.NOTIFICATION_INTERNAL_TOKEN,
        allowHeaderAuth: env.ALLOW_HEADER_AUTH === "true",
        resendApiKey: env.RESEND_API_KEY,
        resendFromEmail: env.RESEND_FROM_EMAIL,
      }).fetch(request, env);
    } finally {
      await client.end();
    }
  },
  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    validateNotificationsTopology(env);
    const { db, client } = createDatabase(env);
    try {
      const app = createNotificationsApp(new DrizzleNotificationStore(db), createProviders({
        resendApiKey: env.RESEND_API_KEY,
        resendFromEmail: env.RESEND_FROM_EMAIL,
        edgeUrl: env.EDGE_URL,
        edgeInternalToken: env.NOTIFICATION_INTERNAL_TOKEN,
      }), { internalToken: env.NOTIFICATION_INTERNAL_TOKEN, allowHeaderAuth: env.ALLOW_HEADER_AUTH === "true" });
      await app.queue(batch);
    } finally {
      await client.end();
    }
  },
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    validateNotificationsTopology(env);
    const { db, client } = createDatabase(env);
    try {
      const result = await processScheduledNotifications(
        new PostgresNotificationScheduleSource(db),
        new DrizzleNotificationStore(db),
        createProviders({
          resendApiKey: env.RESEND_API_KEY,
          resendFromEmail: env.RESEND_FROM_EMAIL,
          edgeUrl: env.EDGE_URL,
          edgeInternalToken: env.NOTIFICATION_INTERNAL_TOKEN,
        }),
      );
      console.log(JSON.stringify({ event: "notification.schedule_processed", ...result }));
    } finally {
      await client.end();
    }
  },
};
