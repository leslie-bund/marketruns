import type { FulfillmentExecutionUpdate } from "../logistics-settlements.js";
import type { PaymentsAppOptions } from "../options.js";

export async function recordFulfillmentProviderOutcome(
  options: PaymentsAppOptions,
  settlementRecordId: string,
  update: FulfillmentExecutionUpdate,
): Promise<void> {
  const store = options.fulfillmentSettlements;
  if (!store || !(await store.byId(settlementRecordId))) return;
  await store.recordExecution(settlementRecordId, update);
}
