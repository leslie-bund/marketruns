import { Hono } from "hono";
import { NotificationMarkReadRequestSchema } from "@market-runs/proto";
import type { NotificationStore } from "../store.js";

export type NotificationsHttpEnvironment = {
  Variables: { recipientId: string };
};

function invalidQuery(): Response {
  return Response.json(
    { error: "invalid-query", message: "limit must be 1–100 and offset must be non-negative" },
    { status: 400 },
  );
}

export function notificationRoutes(store: NotificationStore): Hono<NotificationsHttpEnvironment> {
  const app = new Hono<NotificationsHttpEnvironment>();

  app.get("/healthz", () => Response.json({ ok: true, service: "market-runs-notifications" }));

  app.get("/notifications", async (c) => {
    const url = new URL(c.req.url);
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
      return invalidQuery();
    }
    const recipientId = c.get("recipientId");
    return Response.json(await store.list(recipientId, {
      limit,
      offset,
      unreadOnly: url.searchParams.get("unread") === "true",
    }));
  });

  app.post("/notifications/read", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return Response.json({ error: "invalid-body", message: "request body is not valid JSON" }, { status: 400 });
    }
    const parsed = NotificationMarkReadRequestSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "invalid-body", message: "ids must contain 1–100 notification ids" }, { status: 400 });
    }
    const recipientId = c.get("recipientId");
    return Response.json({ updated: await store.markRead(recipientId, parsed.data.ids, new Date()) });
  });

  return app;
}
