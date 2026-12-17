import { Hono } from "hono";
import { PaymentRefundResolutionRequestSchema } from "@market-runs/proto";
import { readOptionalJson } from "../http/query.js";
import { collectionsUnavailable } from "../http/responses.js";
import type { PaymentsRouteDeps } from "../http/types.js";
import { refundView } from "../refunds.js";
import { expectedPaymentRequests } from "../settlement.js";

export function refundResolutionRoutes({ options }: PaymentsRouteDeps): Hono {
  const app = new Hono();

  app.post("/payments/refunds/:id/resolution", async (c) => {
    const collections = options.collections;
    if (!collections) return collectionsUnavailable();
    const parsed = PaymentRefundResolutionRequestSchema.safeParse(await readOptionalJson(c.req.raw));
    if (!parsed.success) {
      return Response.json(
        { error: "invalid-request", message: "refund resolution failed validation", issues: parsed.error.issues },
        { status: 400 },
      );
    }
    const refundId = c.req.param("id") ?? "";
    const action = parsed.data.resolution.action;
    let canonicalRefund: ReturnType<typeof expectedPaymentRequests>["refund"] = null;

    if (action === "allow-retry") {
      const existing = await collections.refunds.byId(refundId);
      if (!existing) return Response.json({ error: "not-found", message: `refund ${refundId} is unknown` }, { status: 404 });
      if (!existing.resolution) {
        if (!options.settlements) {
          return Response.json(
            { error: "settlement-store-unconfigured", message: "durable settlement authorization is required" },
            { status: 503 },
          );
        }
        if (!options.paymentQueue) {
          return Response.json(
            { error: "payment-queue-unconfigured", message: "PAYMENT_QUEUE is required for refund retry" },
            { status: 503 },
          );
        }
        const authorization = await options.settlements.byId(existing.settlementRecordId);
        if (!authorization) {
          return Response.json(
            { error: "settlement-authorization-missing", message: "the refund settlement is not archived" },
            { status: 409 },
          );
        }
        canonicalRefund = expectedPaymentRequests(authorization).refund;
        if (!canonicalRefund) {
          return Response.json(
            { error: "canonical-refund-missing", message: "the durable settlement does not authorize a refund" },
            { status: 409 },
          );
        }
      }
    }

    const result = await collections.refunds.resolve(refundId, {
      ...parsed.data,
      resolvedAt: new Date(),
    });
    if (result.outcome === "not-found") {
      return Response.json({ error: "not-found", message: `refund ${refundId} is unknown` }, { status: 404 });
    }
    if (result.outcome === "conflict") {
      return Response.json(
        { error: "resolution-conflict", message: "a different resolution is already recorded for this refund" },
        { status: 409 },
      );
    }
    if (result.outcome === "invalid-state") {
      return Response.json(
        { error: "invalid-state", message: `${action} is not valid for refund status ${result.refund.status}` },
        { status: 409 },
      );
    }

    const successStatus = action === "allow-retry" ? 202 : 200;
    if (result.outcome === "replayed") {
      return Response.json(
        { outcome: result.outcome, refund: refundView(result.refund), retryEnqueued: false },
        { status: successStatus },
      );
    }

    if (action !== "allow-retry") {
      const committed = await collections.refunds.committedForHold(result.refund.holdId);
      const hold = await collections.holds.byId(result.refund.holdId);
      if (!hold) {
        return Response.json(
          { error: "hold-not-found", message: `hold ${result.refund.holdId} is unknown`, resolutionCommitted: true },
          { status: 409 },
        );
      }
      await collections.holds.setStatus(hold.id, committed >= hold.amountKobo ? "refunded" : "partially-refunded");
      return Response.json({ outcome: result.outcome, refund: refundView(result.refund), retryEnqueued: false });
    }

    if (!canonicalRefund) throw new Error("canonical refund missing after resolution commitment");
    try {
      await options.paymentQueue!.send(JSON.stringify(canonicalRefund));
    } catch (error) {
      console.error(JSON.stringify({
        event: "payment.refund_retry_enqueue_failed",
        refundId,
        error: String(error),
      }));
      return Response.json(
        {
          error: "refund-retry-enqueue-failed",
          message: "resolution committed, but the canonical refund could not be enqueued",
          outcome: result.outcome,
          resolutionCommitted: true,
          refund: refundView(result.refund),
          retryEnqueued: false,
        },
        { status: 502 },
      );
    }
    return Response.json(
      { outcome: result.outcome, refund: refundView(result.refund), retryEnqueued: true },
      { status: 202 },
    );
  });

  return app;
}
