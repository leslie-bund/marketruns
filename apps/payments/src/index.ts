import { createDatabase } from "./db.js";
import { resolveDispatchIntegration } from "./dispatcher.js";
import type { Env } from "./env.js";
import { DrizzleHoldStore } from "./holds.js";
import {
  CompositeSettlementStore,
  DrizzleFinalOrderSettlementStore,
  DrizzleFulfillmentSettlementStore,
} from "./logistics-settlements.js";
import { DrizzleSettlementStore } from "./settlement.js";
import { queuePaymentNotifications } from "./notifications.js";
import { DrizzlePayoutAccountStore } from "./payout-accounts.js";
import { DrizzlePlatformPayableStore } from "./platform-payables.js";
import { DrizzleRefundStore } from "./refunds.js";
import { handlePaymentQueue } from "./queue.js";
import { createPaymentsApp } from "./app.js";
import { DrizzleDispatchStore } from "./store.js";

export { createPaymentsApp } from "./app.js";
export type { PaymentsAppOptions, PaymentsWorker } from "./options.js";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { db, client } = createDatabase(env);
    try {
      const holds = new DrizzleHoldStore(db);
      const refunds = new DrizzleRefundStore(db);
      const payoutAccounts = new DrizzlePayoutAccountStore(db);
      const integration = resolveDispatchIntegration(env, { payoutAccounts });
      return await createPaymentsApp(new DrizzleDispatchStore(db), integration.dispatcher, {
        dispatcherKind: env.PAYMENT_DISPATCHER ?? "stub",
        ...(integration.webhook !== undefined ? { webhook: integration.webhook } : {}),
        collections: { holds, refunds, gateway: integration.gateway ?? null },
        payouts: { accounts: payoutAccounts, gateway: integration.gateway ?? null },
        settlements: new CompositeSettlementStore([
          new DrizzleSettlementStore(db),
          new DrizzleFinalOrderSettlementStore(db),
        ]),
        fulfillmentSettlements: new DrizzleFulfillmentSettlementStore(db),
        payables: new DrizzlePlatformPayableStore(db),
        ...(env.PAYMENT_QUEUE !== undefined ? { paymentQueue: env.PAYMENT_QUEUE } : {}),
        participantAuth: {
          ...(env.PAYMENTS_INTERNAL_TOKEN !== undefined ? { internalToken: env.PAYMENTS_INTERNAL_TOKEN } : {}),
          allowHeaderAuth: env.ALLOW_HEADER_AUTH === "true",
        },
        notify: queuePaymentNotifications(env.NOTIFICATION_QUEUE),
      }).fetch(request);
    } finally {
      await client.end();
    }
  },

  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    const { db, client } = createDatabase(env);
    try {
      const integration = resolveDispatchIntegration(env, { payoutAccounts: new DrizzlePayoutAccountStore(db) });
      await handlePaymentQueue(new DrizzleDispatchStore(db), integration.dispatcher, batch, {
        collections: {
          holds: new DrizzleHoldStore(db),
          refunds: new DrizzleRefundStore(db),
          gateway: integration.gateway ?? null,
        },
        settlements: new CompositeSettlementStore([
          new DrizzleSettlementStore(db),
          new DrizzleFinalOrderSettlementStore(db),
        ]),
        fulfillmentSettlements: new DrizzleFulfillmentSettlementStore(db),
        notify: queuePaymentNotifications(env.NOTIFICATION_QUEUE),
      });
    } finally {
      await client.end();
    }
  },
};
