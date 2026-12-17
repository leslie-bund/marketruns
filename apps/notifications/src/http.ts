import { Hono } from "hono";
import type { NotificationScheduleSource } from "./scheduler.js";
import type { NotificationStore } from "./store.js";
import { notificationRoutes, type NotificationsHttpEnvironment } from "./routes/notifications.js";

export interface NotificationsHttpOptions {
  internalToken?: string | undefined;
  allowHeaderAuth?: boolean;
  scheduleSource?: NotificationScheduleSource;
}

export function createNotificationsHttpApp(store: NotificationStore, options?: NotificationsHttpOptions) {
  const app = new Hono<NotificationsHttpEnvironment>();

  app.use("*", async (c, next) => {
    if (c.req.method === "GET" && c.req.path === "/healthz") return next();
    if (options?.internalToken) {
      if (c.req.header("x-notification-internal") !== options.internalToken) {
        return Response.json(
          { error: "unauthorized", message: "valid internal authentication is required" },
          { status: 401 },
        );
      }
    } else if (options && options.allowHeaderAuth !== true) {
      return Response.json(
        { error: "notification-auth-unconfigured", message: "NOTIFICATION_INTERNAL_TOKEN is required" },
        { status: 503 },
      );
    }
    return next();
  });

  app.use("/notifications*", async (c, next) => {
    const recipientId = c.req.header("x-participant-id");
    if (!recipientId) {
      return Response.json(
        { error: "recipient-required", message: "trusted participant attribution is required" },
        { status: 400 },
      );
    }
    c.set("recipientId", recipientId);
    return next();
  });

  app.route("/", notificationRoutes(store));
  app.notFound((c) => Response.json(
    { error: "not-found", message: `no route: ${c.req.method} ${c.req.path}` },
    { status: 404 },
  ));
  return app;
}
