import { Hono } from "hono";
import { ArchiveQueueStatusSchema } from "@market-runs/proto";
import { optionalFilter, parseListParams } from "../admin.js";
import { withArchiveDatabase, type ArchiveHttpEnvironment } from "../http/database.js";
import { listArchiveQueue } from "../queue-receipts.js";

export function adminRoutes(): Hono<ArchiveHttpEnvironment> {
  const app = new Hono<ArchiveHttpEnvironment>();
  app.get("/admin/archive-queue", async (c) => {
    const url = new URL(c.req.url);
    const params = parseListParams(url);
    if (params instanceof Response) return params;
    const status = ArchiveQueueStatusSchema.nullable().safeParse(optionalFilter(url, "status"));
    if (!status.success) return Response.json({ error: "invalid-query", message: "unknown archive queue status" }, { status: 400 });
    const list = await withArchiveDatabase(c, async (db) => db.transaction(async (tx) => listArchiveQueue(tx, {
      status: status.data,
      eventType: optionalFilter(url, "eventType"),
    }, params)));
    return Response.json(list);
  });
  return app;
}
