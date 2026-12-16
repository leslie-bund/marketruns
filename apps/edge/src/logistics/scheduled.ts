import type { Env } from "../config/env.js";
import { createLogisticsDatabase } from "./db.js";
import { runPostgresScheduledLogisticsAutomation } from "./automation.js";
import { DrizzleFulfillmentPayoutStore, runWeeklyPayoutScheduler } from "./payouts.js";
import { DrizzleFinalOrderStore, runFinalOrderSettlementScheduler } from "./order-settlement.js";
import { PostgresGovernanceStore, runDemurrageScheduler } from "./governance.js";
import { runLogisticsRetentionScheduler } from "./retention.js";

export async function runLogisticsSchedulersFromEnv(env: Env) {
  const resources = createLogisticsDatabase(env);
  try {
    const automation = await runPostgresScheduledLogisticsAutomation({
      db: resources.db,
      osrmBaseUrl: env.OSRM_BASE_URL ?? "",
    });
    const payouts = await runWeeklyPayoutScheduler(new DrizzleFulfillmentPayoutStore(resources.db), env.PAYMENT_QUEUE);
    const finalOrders = await runFinalOrderSettlementScheduler(new DrizzleFinalOrderStore(resources.db), env.PAYMENT_QUEUE);
    const demurrage = await runDemurrageScheduler(new PostgresGovernanceStore(resources.db));
    const retention = await runLogisticsRetentionScheduler(resources.db, env.ARCHIVE_BUCKET);
    return { automation, payouts, finalOrders, demurrage, retention };
  } finally {
    await resources.client.end();
  }
}
