import { Hono, type Context } from "hono";
import { recordVerifiedHold } from "../holds.js";
import { recordFulfillmentProviderOutcome } from "../http/fulfillment.js";
import type { PaymentsRouteDeps } from "../http/types.js";
import { paymentNotification } from "../notifications.js";
import type { PaymentsAppOptions } from "../options.js";
import { dispatchView } from "../store.js";

async function handleChargeWebhook(
  options: PaymentsAppOptions,
  charge: { txRef: string | null; transactionId: string | null; cartId: string | null; buyerId: string | null },
): Promise<Response> {
  const collections = options.collections;
  if (!collections || !collections.gateway) {
    console.error(JSON.stringify({ event: "payment.charge_webhook_unconfigured", txRef: charge.txRef }));
    return Response.json({ status: "ignored" });
  }
  const verification = await collections.gateway.verifyCharge({
    ...(charge.txRef !== null ? { txRef: charge.txRef } : {}),
    ...(charge.transactionId !== null ? { transactionId: charge.transactionId } : {}),
  });
  if (!verification) {
    console.error(JSON.stringify({ event: "payment.charge_webhook_unmatched", txRef: charge.txRef }));
    return Response.json({ status: "unmatched" });
  }
  if (verification.status !== "successful") {
    console.error(
      JSON.stringify({ event: "payment.charge_webhook_unsuccessful", txRef: charge.txRef, status: verification.status }),
    );
    return Response.json({ status: "ignored" });
  }
  if (!charge.cartId || !charge.buyerId) {
    console.error(JSON.stringify({ event: "payment.charge_webhook_no_meta", txRef: charge.txRef }));
    return Response.json({ status: "ignored" });
  }
  const result = await recordVerifiedHold(collections.holds, verification, {
    buyerId: charge.buyerId,
    cartId: charge.cartId,
  });
  if (result.kind === "error") {
    console.error(
      JSON.stringify({ event: "payment.charge_webhook_rejected", txRef: charge.txRef, error: result.error }),
    );
    return Response.json({ status: "ignored" });
  }
  if (!result.replayed && options.notify) {
    await options.notify(paymentNotification({
      sourceEventId: `payment.hold-placed:${result.hold.id}:${result.hold.status}`,
      sourceEventType: "payment.hold-placed",
      recipientId: result.hold.buyerId,
      title: "Payment hold confirmed",
      body: "Your payment was verified and held for checkout.",
      cartId: result.hold.cartId,
      status: result.hold.status,
    }));
  }
  console.error(
    JSON.stringify({ event: "payment.hold_placed", holdId: result.hold.id, source: "webhook", replayed: result.replayed }),
  );
  return Response.json({ status: "applied", holdId: result.hold.id });
}

export function webhookRoutes({ store, options }: PaymentsRouteDeps): Hono {
  const app = new Hono();

  const receive = async (c: Context): Promise<Response> => {
    const webhook = options.webhook;
    if (!webhook || !webhook.secret) {
      return Response.json(
        { error: "webhook-not-configured", message: "no webhook secret is configured on this worker" },
        { status: 503 },
      );
    }
    if (!(await webhook.hooks.verify(webhook.secret, c.req.header(webhook.hooks.hashHeader) ?? null))) {
      return Response.json({ error: "invalid-webhook-hash", message: "webhook hash mismatch" }, { status: 401 });
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return Response.json({ error: "invalid-webhook-payload", message: "body is not JSON" }, { status: 400 });
    }
    const parsed = webhook.hooks.parse(body);
    if (parsed.kind === "invalid") {
      return Response.json({ error: "invalid-webhook-payload", message: "transfer payload is malformed" }, { status: 400 });
    }
    if (parsed.kind === "ignored") {
      const chargeParsed = webhook.hooks.parseCharge?.(body);
      if (!chargeParsed || chargeParsed.kind === "ignored") return Response.json({ status: "ignored" });
      if (chargeParsed.kind === "invalid") {
        return Response.json({ error: "invalid-webhook-payload", message: "charge payload is malformed" }, { status: 400 });
      }
      return handleChargeWebhook(options, chargeParsed.charge);
    }
    const { outcome } = parsed;
    let row = outcome.reference !== null ? await store.byProviderReference(outcome.reference) : null;
    if (!row && outcome.reference !== null) row = await store.byIdempotencyKey(outcome.reference);
    if (!row && outcome.providerRef !== null) row = await store.byProviderRef(outcome.providerRef);
    if (!row) {
      console.error(JSON.stringify({ event: "payment.webhook_unmatched", reference: outcome.reference }));
      return Response.json({ status: "unmatched" });
    }
    await store.recordStatus(row.id, {
      status: outcome.status,
      failureReason: outcome.status === "failed" ? outcome.completeMessage ?? "provider reported failure" : null,
    });
    await recordFulfillmentProviderOutcome(options, row.settlementRecordId, {
      status: outcome.status,
      providerRef: outcome.providerRef ?? row.providerRef,
      failureReason: outcome.status === "failed" ? outcome.completeMessage ?? "provider reported failure" : null,
    });
    if (options.notify && row.account !== "platform") {
      await options.notify(paymentNotification({
        sourceEventId: `payment.dispatch-status:${row.id}:${outcome.status}`,
        sourceEventType: "payment.dispatch-updated",
        recipientId: row.partyId,
        title: outcome.status === "failed" ? "Dispatch failed" : "Dispatch completed",
        body: `Your ${row.account} dispatch is ${outcome.status}.`,
        runId: row.runId,
        deepLink: "/notifications",
        status: outcome.status,
      }));
    }
    console.error(JSON.stringify({
      event: "payment.webhook_applied",
      dispatchId: row.id,
      status: outcome.status,
    }));
    const updated = await store.byId(row.id);
    return Response.json({ status: "applied", dispatch: updated ? dispatchView(updated) : null });
  };

  app.post("/webhooks/transfers", receive);
  app.post("/webhooks/charges", receive);
  return app;
}
