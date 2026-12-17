import { Hono } from "hono";
import { releaseHoldsWhenRunDispatched } from "../consume.js";
import { redriveFulfillmentSettlement } from "../logistics-settlements.js";
import { expectedPaymentRequests } from "../settlement.js";
import type { PaymentsRouteDeps } from "../http/types.js";

export function settlementRoutes({ store, options }: PaymentsRouteDeps): Hono {
  const app = new Hono();

  app.post("/settlements/:settlementRecordId/redrive", async (c) => {
    const settlementRecordId = c.req.param("settlementRecordId") ?? "";
    if (options.fulfillmentSettlements && await options.fulfillmentSettlements.byId(settlementRecordId)) {
      return redriveFulfillmentSettlement(options.fulfillmentSettlements, options.paymentQueue, settlementRecordId);
    }
    if (!options.settlements) {
      return Response.json(
        { error: "settlement-store-unconfigured", message: "durable settlement authorization is required" },
        { status: 503 },
      );
    }
    const authorization = await options.settlements.byId(settlementRecordId);
    if (!authorization) {
      return Response.json(
        { error: "settlement-not-found", message: `settlement ${settlementRecordId} is unknown` },
        { status: 404 },
      );
    }
    const expected = expectedPaymentRequests(authorization);
    const dispatchDue = expected.dispatch.legs.length > 0;
    const refundDue = expected.refund !== null;
    const baseResult = {
      settlementRecordId,
      runId: authorization.runId,
      dispatchLegs: expected.dispatch.legs.length,
      refundDue,
    };
    if (!dispatchDue && !refundDue) {
      await releaseHoldsWhenRunDispatched(
        store,
        authorization.runId,
        options.collections?.holds,
        options.notify,
        expected.dispatch,
      );
      return Response.json({
        ...baseResult,
        status: "noop",
        dispatchEnqueued: false,
        refundEnqueued: false,
        enqueuedCount: 0,
        failedCount: 0,
      });
    }
    if (!options.paymentQueue) {
      return Response.json(
        { error: "payment-queue-unconfigured", message: "PAYMENT_QUEUE is required for settlement redrive" },
        { status: 503 },
      );
    }
    let dispatchEnqueued = false;
    let refundEnqueued = false;
    let failedCount = 0;
    if (dispatchDue) {
      try {
        await options.paymentQueue.send(JSON.stringify(expected.dispatch));
        dispatchEnqueued = true;
      } catch (error) {
        failedCount += 1;
        console.error(JSON.stringify({
          event: "payment.redrive_enqueue_failed",
          settlementRecordId,
          requestType: expected.dispatch.type,
          error: String(error),
        }));
      }
    }
    if (expected.refund) {
      try {
        await options.paymentQueue.send(JSON.stringify(expected.refund));
        refundEnqueued = true;
      } catch (error) {
        failedCount += 1;
        console.error(JSON.stringify({
          event: "payment.redrive_enqueue_failed",
          settlementRecordId,
          requestType: expected.refund.type,
          error: String(error),
        }));
      }
    }
    const enqueuedCount = Number(dispatchEnqueued) + Number(refundEnqueued);
    const status = failedCount === 0 ? "enqueued" : enqueuedCount > 0 ? "partial" : "failed";
    return Response.json(
      { ...baseResult, status, dispatchEnqueued, refundEnqueued, enqueuedCount, failedCount },
      { status: failedCount === 0 ? 202 : 502 },
    );
  });

  return app;
}
