import { Hono } from "hono";
import { assertDispatchRowMatches, releaseHoldsWhenRunDispatched } from "../consume.js";
import { isTransferStatusLookup } from "../dispatcher.js";
import { syncDispatchStatus } from "../dispatch-sync.js";
import { recordFulfillmentProviderOutcome } from "../http/fulfillment.js";
import {
  DEFAULT_LIMIT,
  DEFAULT_SYNC_STALE_MINUTES,
  MAX_SYNC_BATCH,
  optionalFilter,
  parseListParams,
  parseStatusFilter,
  readOptionalJson,
} from "../http/query.js";
import type { PaymentsRouteDeps } from "../http/types.js";
import { replayFulfillmentDispatch } from "../logistics-settlements.js";
import { expectedPaymentRequests } from "../settlement.js";
import { dispatchRow, dispatchView, type DispatchRow } from "../store.js";

export function dispatchRoutes({ store, dispatcher, options }: PaymentsRouteDeps): Hono {
  const app = new Hono();

  app.get("/dispatches", async (c) => {
    const url = new URL(c.req.url);
    const params = parseListParams(url);
    if (params instanceof Response) return params;
    const status = parseStatusFilter(url);
    if (status instanceof Response) return status;
    const runId = optionalFilter(url, "runId");
    const { items, total } = await store.list({ runId, status }, params);
    return Response.json({ items: items.map(dispatchView), total, ...params });
  });

  app.post("/dispatches/:id/replay", async (c) => {
    const id = c.req.param("id") ?? "";
    const row = await store.byId(id);
    if (!row) return Response.json({ error: "not-found", message: `dispatch ${id} is unknown` }, { status: 404 });
    if (row.status === "sent" || row.status === "queued" || row.status === "completed") {
      return Response.json(
        { error: "already-dispatched", message: `dispatch ${id} is ${row.status}; replays target failed/pending rows` },
        { status: 409 },
      );
    }
    const fulfillmentAuthorization = await options.fulfillmentSettlements?.byId(row.settlementRecordId);
    if (options.fulfillmentSettlements && fulfillmentAuthorization) {
      return replayFulfillmentDispatch(options.fulfillmentSettlements, store, dispatcher, row, fulfillmentAuthorization);
    }
    if (!options.settlements) {
      return Response.json(
        { error: "settlement-authorization-unconfigured", message: "durable settlement authorization is required" },
        { status: 503 },
      );
    }
    const authorization = await options.settlements.byId(row.settlementRecordId);
    if (!authorization) {
      return Response.json(
        { error: "settlement-authorization-missing", message: `settlement ${row.settlementRecordId} is not archived` },
        { status: 409 },
      );
    }
    const expected = expectedPaymentRequests(authorization).dispatch;
    let expectedRow: DispatchRow | null = null;
    for (let index = 0; index < expected.legs.length; index += 1) {
      const candidate = dispatchRow(expected, index);
      if (candidate.id === row.id) expectedRow = candidate;
    }
    try {
      if (!expectedRow) throw new Error("dispatch is not a canonical settlement leg");
      assertDispatchRowMatches(row, expectedRow);
    } catch {
      return Response.json(
        { error: "settlement-mismatch", message: `dispatch ${id} does not match its durable settlement` },
        { status: 409 },
      );
    }
    const result = await dispatcher.dispatchTransfer({
      idempotencyKey: row.idempotencyKey,
      ...(row.providerReference !== null ? { providerReference: row.providerReference } : {}),
      ...(row.providerRef !== null ? { existingProviderRef: row.providerRef } : {}),
      recipient: { partyId: row.partyId, account: row.account },
      ...(row.account === "runner" && authorization.recipient
        ? { recipientSnapshot: authorization.recipient }
        : {}),
      amountKobo: row.amountKobo,
      memo: row.memo,
    });
    await store.recordResult(row.id, result);
    const updated = await store.byId(row.id);
    if (result.status === "failed") {
      return Response.json(
        {
          error: "dispatch-failed",
          message: result.failureReason ?? "dispatcher reported failure",
          dispatch: updated ? dispatchView(updated) : null,
        },
        { status: 502 },
      );
    }
    await releaseHoldsWhenRunDispatched(store, row.runId, options.collections?.holds, options.notify, expected);
    return Response.json(updated ? dispatchView(updated) : null);
  });

  app.post("/dispatches/:id/sync", async (c) => {
    const id = c.req.param("id") ?? "";
    const row = await store.byId(id);
    if (!row) return Response.json({ error: "not-found", message: `dispatch ${id} is unknown` }, { status: 404 });
    if (!isTransferStatusLookup(dispatcher)) {
      return Response.json(
        { error: "sync-unsupported", message: "the configured dispatcher cannot poll transfer status" },
        { status: 501 },
      );
    }
    if (row.status !== "sent" && row.status !== "queued") {
      return Response.json(
        { error: "not-stale", message: `dispatch ${id} is ${row.status}; sync targets sent/queued rows` },
        { status: 409 },
      );
    }
    if (!row.providerRef) {
      return Response.json(
        { error: "unmatched", message: `dispatch ${id} has no provider reference to sync` },
        { status: 409 },
      );
    }
    const result = await syncDispatchStatus(store, dispatcher, row, options.notify);
    const current = result === "updated" ? await store.byId(row.id) : row;
    if (result === "updated" && current) {
      await recordFulfillmentProviderOutcome(options, current.settlementRecordId, {
        status: current.status,
        providerRef: current.providerRef,
        failureReason: current.failureReason,
      });
    }
    console.error(JSON.stringify({ event: "payment.sync_single", dispatchId: row.id, result }));
    return Response.json({ status: result === "updated" ? "applied" : result, dispatch: current ? dispatchView(current) : null });
  });

  app.post("/dispatches/sync", async (c) => {
    if (!isTransferStatusLookup(dispatcher)) {
      return Response.json(
        { error: "sync-unsupported", message: "the configured dispatcher cannot poll transfer status" },
        { status: 501 },
      );
    }
    let staleMinutes = DEFAULT_SYNC_STALE_MINUTES;
    let limit = DEFAULT_LIMIT;
    const body = await readOptionalJson(c.req.raw);
    if (body && typeof body === "object") {
      const raw = body as Record<string, unknown>;
      if (typeof raw.staleMinutes === "number" && Number.isInteger(raw.staleMinutes) && raw.staleMinutes >= 1) {
        staleMinutes = raw.staleMinutes;
      }
      if (typeof raw.limit === "number" && Number.isInteger(raw.limit) && raw.limit >= 1) {
        limit = Math.min(raw.limit, MAX_SYNC_BATCH);
      }
    }
    const cutoff = new Date(Date.now() - staleMinutes * 60_000);
    const rows = await store.listStale(["sent", "queued"], cutoff, limit);
    let updated = 0;
    let unchanged = 0;
    let unmatched = 0;
    for (const row of rows) {
      const result = await syncDispatchStatus(store, dispatcher, row, options.notify);
      if (result === "updated") {
        updated += 1;
        const current = await store.byId(row.id);
        if (current) {
          await recordFulfillmentProviderOutcome(options, current.settlementRecordId, {
            status: current.status,
            providerRef: current.providerRef,
            failureReason: current.failureReason,
          });
        }
      } else if (result === "unchanged") unchanged += 1;
      else unmatched += 1;
    }
    console.error(
      JSON.stringify({ event: "payment.sync", scanned: rows.length, updated, unchanged, unmatched, staleMinutes }),
    );
    return Response.json({ scanned: rows.length, updated, unchanged, unmatched, staleMinutes });
  });

  return app;
}
