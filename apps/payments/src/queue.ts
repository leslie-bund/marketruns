import { handleDispatchRequested } from "./consume.js";
import type { PaymentDispatcher } from "./dispatcher.js";
import {
  handleFulfillmentDispatchRequested,
  validateFulfillmentPaymentRequest,
} from "./logistics-settlements.js";
import { parsePaymentMessage } from "./messages.js";
import type { PaymentsAppOptions } from "./options.js";
import { handleRefundRequested } from "./refunds.js";
import { validatePaymentRequest } from "./settlement.js";
import type { DispatchStore } from "./store.js";

export async function handlePaymentQueue(
  store: DispatchStore,
  dispatcher: PaymentDispatcher,
  batch: MessageBatch<unknown>,
  options: PaymentsAppOptions = {},
): Promise<void> {
  for (const message of batch.messages) {
    const result = parsePaymentMessage(message.body);
    if (!result.success) {
      console.error(JSON.stringify({ event: "payment.dead_letter", messageId: message.id, issues: result.error.issues }));
      message.ack();
      continue;
    }
    try {
      let fulfillmentHandled = false;
      if (result.data.type === "payment.dispatch-requested" && options.fulfillmentSettlements) {
        const authorization = await options.fulfillmentSettlements.byId(result.data.settlementRecordId);
        if (authorization) {
          const validation = await validateFulfillmentPaymentRequest(options.fulfillmentSettlements, result.data);
          if (validation.status === "mismatch") {
            console.error(JSON.stringify({
              event: "payment.fulfillment_settlement_mismatch",
              messageId: message.id,
              settlementRecordId: result.data.settlementRecordId,
            }));
            message.ack();
            continue;
          }
          if (validation.status !== "valid") throw new Error("fulfillment Settlement authorization changed during validation");
          await handleFulfillmentDispatchRequested(
            options.fulfillmentSettlements,
            store,
            dispatcher,
            message,
            result.data,
            validation.authorization,
            options.notify,
          );
          fulfillmentHandled = true;
        }
      }
      if (!fulfillmentHandled) {
        if (!options.settlements) throw new Error("durable settlement authorization is not configured");
        const validation = await validatePaymentRequest(options.settlements, result.data);
        if (validation.status === "missing") {
          console.error(JSON.stringify({
            event: "payment.settlement_pending",
            messageId: message.id,
            settlementRecordId: result.data.settlementRecordId,
          }));
          message.retry({ delaySeconds: 30 });
          continue;
        }
        if (validation.status === "mismatch") {
          console.error(JSON.stringify({
            event: "payment.settlement_mismatch",
            messageId: message.id,
            settlementRecordId: result.data.settlementRecordId,
          }));
          message.ack();
          continue;
        }
        const authorization = await options.settlements.byId(result.data.settlementRecordId);
        if (!authorization) throw new Error("durable settlement disappeared after authorization");
        if (result.data.type === "payment.dispatch-requested") {
          await handleDispatchRequested(
            store,
            dispatcher,
            message,
            result.data,
            options.collections?.holds,
            options.notify,
            authorization,
          );
        } else {
          if (!options.collections) {
            throw new Error("payment.refund-requested received but collection stores are not configured");
          }
          await handleRefundRequested(
            options.collections.holds,
            options.collections.refunds,
            options.collections.gateway,
            message,
            result.data,
            options.notify,
          );
        }
      }
    } catch (error) {
      console.error(JSON.stringify({
        event: "payment.dispatch_error",
        messageId: message.id,
        ...(result.data.requestId !== undefined ? { requestId: result.data.requestId } : {}),
        error: String(error),
      }));
      message.retry({ delaySeconds: 30 });
      continue;
    }
    console.log(JSON.stringify({
      event: "payment.message_applied",
      type: result.data.type,
      messageId: message.id,
      ...(result.data.requestId !== undefined ? { requestId: result.data.requestId } : {}),
    }));
  }
}
