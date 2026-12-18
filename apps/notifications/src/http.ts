import { Hono } from "hono";
import type { NotificationScheduleSource } from "./scheduler.js";
import type { NotificationStore } from "./store.js";
import { notificationRoutes, type NotificationsHttpEnvironment } from "./routes/notifications.js";
import { sendParticipantAuthEmail } from "./auth-email.js";

export interface NotificationsHttpOptions {
  internalToken?: string | undefined;
  allowHeaderAuth?: boolean;
  scheduleSource?: NotificationScheduleSource;
  resendApiKey?: string | undefined;
  resendFromEmail?: string | undefined;
  fetchImpl?: typeof fetch;
}

async function tokenMatches(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index]! ^ b[index]!;
  return difference === 0;
}

export function createNotificationsHttpApp(store: NotificationStore, options?: NotificationsHttpOptions) {
  const app = new Hono<NotificationsHttpEnvironment>();

  app.use("*", async (c, next) => {
    if (c.req.method === "GET" && c.req.path === "/healthz") return next();
    if (c.req.method === "POST" && c.req.path === "/internal/participant-auth/email") return next();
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

  app.post("/internal/participant-auth/email", async (c) => {
    const expected = options?.internalToken;
    if (!expected) {
      return Response.json(
        { error: "notification-auth-unconfigured", message: "NOTIFICATION_INTERNAL_TOKEN is required" },
        { status: 503 },
      );
    }
    const authorization = c.req.header("authorization");
    if (!authorization?.startsWith("Bearer ") || !(await tokenMatches(authorization.slice(7), expected))) {
      return Response.json({ error: "unauthorized", message: "valid internal authentication is required" }, { status: 401 });
    }
    const body = await c.req.json().catch(() => null);
    const result = await sendParticipantAuthEmail(body, {
      resendApiKey: options?.resendApiKey,
      resendFromEmail: options?.resendFromEmail,
      fetchImpl: options?.fetchImpl,
    });
    return Response.json(result.body, { status: result.status });
  });

  app.route("/", notificationRoutes(store));
  app.notFound((c) => Response.json(
    { error: "not-found", message: `no route: ${c.req.method} ${c.req.path}` },
    { status: 404 },
  ));
  return app;
}
