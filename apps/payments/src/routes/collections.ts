import { Hono } from "hono";
import {
  PaymentChargeConfirmRequestSchema,
  PaymentHoldStatusSchema,
  PaymentRefundStatusSchema,
} from "@market-runs/proto";
import { confirmHold, holdView } from "../holds.js";
import { optionalFilter, parseEnumFilter, parseListParams, readOptionalJson } from "../http/query.js";
import { collectionsUnavailable } from "../http/responses.js";
import type { PaymentsRouteDeps } from "../http/types.js";
import { paymentNotification } from "../notifications.js";
import { refundView } from "../refunds.js";

export function collectionRoutes({ options }: PaymentsRouteDeps): Hono {
  const app = new Hono();

  app.post("/payments/charges/confirm", async (c) => {
    const collections = options.collections;
    if (!collections || !collections.gateway) return collectionsUnavailable();
    const body = await readOptionalJson(c.req.raw);
    const parsed = PaymentChargeConfirmRequestSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: "invalid-request", message: "charge confirmation failed validation", issues: parsed.error.issues },
        { status: 400 },
      );
    }
    const result = await confirmHold(collections.holds, collections.gateway, parsed.data);
    if (result.kind === "error") {
      return Response.json({ error: result.error, message: result.message }, { status: result.status });
    }
    if (!result.replayed && options.notify) {
      await options.notify(paymentNotification({
        sourceEventId: `payment.hold-placed:${result.hold.id}:${result.hold.status}`,
        sourceEventType: "payment.hold-placed",
        recipientId: result.hold.buyerId,
        title: "Payment hold confirmed",
        body: "Your payment was verified and held for checkout.",
        cartId: result.hold.cartId,
        ...(result.hold.runId ? { runId: result.hold.runId } : {}),
        status: result.hold.status,
      }));
    }
    console.error(JSON.stringify({
      event: "payment.hold_placed",
      holdId: result.hold.id,
      cartId: result.hold.cartId,
      amountKobo: result.hold.amountKobo,
      replayed: result.replayed,
    }));
    return Response.json({
      holdId: result.hold.id,
      txRef: result.hold.txRef,
      amountKobo: result.hold.amountKobo,
      status: result.hold.status,
    });
  });

  app.get("/payments/holds", async (c) => {
    if (!options.collections) return collectionsUnavailable();
    const url = new URL(c.req.url);
    const params = parseListParams(url);
    if (params instanceof Response) return params;
    const status = parseEnumFilter(url, "status", PaymentHoldStatusSchema);
    if (status instanceof Response) return status;
    const { items, total } = await options.collections.holds.list(
      { buyerId: optionalFilter(url, "buyerId"), runId: optionalFilter(url, "runId"), status },
      params,
    );
    return Response.json({ items: items.map(holdView), total, ...params });
  });

  app.get("/payments/holds/:txRef", async (c) => {
    if (!options.collections) return collectionsUnavailable();
    const txRef = c.req.param("txRef") ?? "";
    const hold = await options.collections.holds.byTxRef(txRef);
    if (!hold) return Response.json({ error: "not-found", message: `no hold for txRef ${txRef}` }, { status: 404 });
    return Response.json(holdView(hold));
  });

  app.post("/payments/holds/:txRef/bind", async (c) => {
    if (!options.collections) return collectionsUnavailable();
    const txRef = c.req.param("txRef") ?? "";
    const hold = await options.collections.holds.byTxRef(txRef);
    if (!hold) return Response.json({ error: "not-found", message: `no hold for txRef ${txRef}` }, { status: 404 });
    const body = await readOptionalJson(c.req.raw);
    const runId = typeof body === "object" && body !== null && typeof (body as Record<string, unknown>).runId === "string"
      ? (body as Record<string, unknown>).runId as string
      : null;
    if (!runId) return Response.json({ error: "invalid-request", message: "runId is required" }, { status: 400 });
    const bound = await options.collections.holds.bindRun(hold.id, runId);
    if (bound === "conflict") {
      return Response.json(
        { error: "hold-conflict", message: `hold ${hold.id} is already bound to run ${hold.runId}` },
        { status: 409 },
      );
    }
    const updated = await options.collections.holds.byId(hold.id);
    return Response.json({ status: bound, hold: updated ? holdView(updated) : null });
  });

  app.get("/payments/refunds", async (c) => {
    if (!options.collections) return collectionsUnavailable();
    const url = new URL(c.req.url);
    const params = parseListParams(url);
    if (params instanceof Response) return params;
    const status = parseEnumFilter(url, "status", PaymentRefundStatusSchema);
    if (status instanceof Response) return status;
    const { items, total } = await options.collections.refunds.list(
      {
        holdId: optionalFilter(url, "holdId"),
        settlementRecordId: optionalFilter(url, "settlementRecordId"),
        status,
      },
      params,
    );
    return Response.json({ items: items.map(refundView), total, ...params });
  });

  return app;
}
