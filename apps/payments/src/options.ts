import type { TransferWebhookHooks } from "./dispatcher.js";
import type { ChargeGateway } from "./gateway.js";
import type { HoldStore } from "./holds.js";
import type { FulfillmentSettlementStore } from "./logistics-settlements.js";
import type { PaymentNotificationSink } from "./notifications.js";
import type { PayoutAccountStore } from "./payout-accounts.js";
import type { PlatformPayableStore } from "./platform-payables.js";
import type { RefundStore } from "./refunds.js";
import type { SettlementStore } from "./settlement.js";

export interface PaymentsAppOptions {
  dispatcherKind?: string;
  webhook?: { secret: string | null; hooks: TransferWebhookHooks };
  collections?: { holds: HoldStore; refunds: RefundStore; gateway: ChargeGateway | null };
  payouts?: { accounts: PayoutAccountStore; gateway: ChargeGateway | null };
  participantAuth?: { internalToken?: string; allowHeaderAuth?: boolean };
  settlements?: SettlementStore;
  fulfillmentSettlements?: FulfillmentSettlementStore;
  payables?: PlatformPayableStore;
  paymentQueue?: Pick<Queue, "send">;
  notify?: PaymentNotificationSink;
  now?: () => Date;
}

export interface PaymentsWorker {
  fetch(request: Request): Promise<Response>;
  queue(batch: MessageBatch<unknown>): Promise<void>;
}
