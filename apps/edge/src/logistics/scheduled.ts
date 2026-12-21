import type { Env } from "../config/env.js";
import { edgeRedis } from "../config/redis.js";
import { createLogisticsDatabase } from "./db.js";
import { runPostgresScheduledLogisticsAutomation } from "./automation.js";
import { DrizzleFulfillmentPayoutStore, publishFulfillmentPayoutOutbox, runWeeklyPayoutScheduler } from "./payouts.js";
import { DrizzleFinalOrderStore, runFinalOrderSettlementScheduler } from "./order-settlement.js";
import { PostgresGovernanceStore, runDemurrageScheduler } from "./governance.js";
import { runLogisticsRetentionScheduler } from "./retention.js";

export const EDGE_SCHEDULER_CRONS = Object.freeze({
  frequent: "* * * * *",
  finance: "*/15 * * * *",
  retention: "0 * * * *",
});

export interface LogisticsSchedulerJobs {
  automation(): Promise<unknown>;
  payoutOutbox(): Promise<unknown>;
  weeklyPayouts(): Promise<unknown>;
  finalOrders(): Promise<unknown>;
  demurrage(): Promise<unknown>;
  retention(): Promise<unknown>;
}

export async function runLogisticsSchedulerJobs(cron: string, jobs: LogisticsSchedulerJobs) {
  switch (cron) {
    case EDGE_SCHEDULER_CRONS.frequent: {
      const result: Record<string, unknown> = {
        automation: await jobs.automation(),
        payouts: await jobs.payoutOutbox(),
        finalOrders: await jobs.finalOrders(),
      };
      if (new Date().getUTCMinutes() % 15 === 0) {
        result.weeklyPayouts = await jobs.weeklyPayouts();
        result.demurrage = await jobs.demurrage();
      }
      return result;
    }
    case EDGE_SCHEDULER_CRONS.finance:
      return {
        payouts: await jobs.weeklyPayouts(),
        demurrage: await jobs.demurrage(),
      };
    case EDGE_SCHEDULER_CRONS.retention:
      return { retention: await jobs.retention() };
    default:
      throw new Error(`Unsupported logistics scheduler cron: ${cron}`);
  }
}

export async function runLogisticsSchedulersFromEnv(env: Env, cron: string = EDGE_SCHEDULER_CRONS.frequent) {
  const resources = createLogisticsDatabase(env);
  const redis = edgeRedis(env);
  try {
    return await runLogisticsSchedulerJobs(cron, {
      automation: () => runPostgresScheduledLogisticsAutomation({
        db: resources.db,
        osrmBaseUrl: env.OSRM_BASE_URL ?? "",
        redis,
      }),
      payoutOutbox: () => publishFulfillmentPayoutOutbox(
        new DrizzleFulfillmentPayoutStore(resources.db),
        env.PAYMENT_QUEUE,
        new Date(),
      ),
      weeklyPayouts: () => runWeeklyPayoutScheduler(new DrizzleFulfillmentPayoutStore(resources.db), env.PAYMENT_QUEUE),
      finalOrders: () => runFinalOrderSettlementScheduler(new DrizzleFinalOrderStore(resources.db, redis), env.PAYMENT_QUEUE),
      demurrage: () => runDemurrageScheduler(new PostgresGovernanceStore(resources.db, redis)),
      retention: () => runLogisticsRetentionScheduler(resources.db, env.ARCHIVE_BUCKET),
    });
  } finally {
    await resources.client.end();
  }
}
