import { Hono } from "hono";
import { ArchiveQueueStatusSchema } from "@market-runs/proto";
import {
  listAdminDisputes,
  listAdminLedger,
  listAdminRuns,
  listAdminSettlements,
  loadOpsHealth,
  optionalFilter,
  parseListParams,
  parseOpsHealthQuery,
  parseRunKindFilter,
} from "../admin.js";
import { listPlatformDeliveryPayables, parsePlatformDeliveryPayableStatus } from "../delivery-payables.js";
import { withArchiveDatabase, type ArchiveHttpEnvironment } from "../http/database.js";
import { listArchiveQueue } from "../queue-receipts.js";

export function adminRoutes(): Hono<ArchiveHttpEnvironment> {
  const app = new Hono<ArchiveHttpEnvironment>();

  app.get("/admin/runs", async (c) => {
    const url = new URL(c.req.url);
    const params = parseListParams(url);
    if (params instanceof Response) return params;
    const kind = parseRunKindFilter(url);
    if (kind instanceof Response) return kind;
    const list = await withArchiveDatabase(c, async (db) => db.transaction(async (tx) => listAdminRuns(
      tx,
      {
        market: optionalFilter(url, "market"),
        status: optionalFilter(url, "status"),
        runnerId: optionalFilter(url, "runnerId"),
        storeId: optionalFilter(url, "storeId"),
        kind,
      },
      params,
    )));
    return Response.json(list);
  });

  app.get("/admin/disputes", async (c) => {
    const url = new URL(c.req.url);
    const params = parseListParams(url);
    if (params instanceof Response) return params;
    const list = await withArchiveDatabase(c, async (db) => db.transaction(async (tx) =>
      listAdminDisputes(tx, { status: optionalFilter(url, "status") }, params),
    ));
    return Response.json(list);
  });

  app.get("/admin/settlements", async (c) => {
    const url = new URL(c.req.url);
    const params = parseListParams(url);
    if (params instanceof Response) return params;
    const list = await withArchiveDatabase(c, async (db) => db.transaction(async (tx) =>
      listAdminSettlements(tx, { market: optionalFilter(url, "market") }, params),
    ));
    return Response.json(list);
  });

  app.get("/admin/ledger", async (c) => {
    const url = new URL(c.req.url);
    const params = parseListParams(url);
    if (params instanceof Response) return params;
    const list = await withArchiveDatabase(c, async (db) => db.transaction(async (tx) =>
      listAdminLedger(tx, { market: optionalFilter(url, "market") }, params),
    ));
    return Response.json(list);
  });

  app.get("/admin/ops-health", async (c) => {
    const parsed = parseOpsHealthQuery(new URL(c.req.url));
    if (parsed instanceof Response) return parsed;
    const health = await withArchiveDatabase(c, async (db) => db.transaction(async (tx) =>
      loadOpsHealth(tx, parsed.market),
    ));
    return Response.json(health);
  });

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

  app.get("/admin/platform-delivery-payables", async (c) => {
    const url = new URL(c.req.url);
    const params = parseListParams(url);
    if (params instanceof Response) return params;
    const status = parsePlatformDeliveryPayableStatus(optionalFilter(url, "status"));
    if (status instanceof Response) return status;
    const list = await withArchiveDatabase(c, async (db) => db.transaction(async (tx) =>
      listPlatformDeliveryPayables(tx, {
        status,
        runId: optionalFilter(url, "runId"),
        runnerId: optionalFilter(url, "runnerId"),
        poolId: optionalFilter(url, "poolId"),
        settlementRecordId: optionalFilter(url, "settlementRecordId"),
      }, params),
    ));
    return Response.json(list);
  });

  return app;
}
