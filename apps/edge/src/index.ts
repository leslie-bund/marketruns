/**
 * Worker entry. The Hono app is the fetch handler; the five Durable Objects
 * are exported for the runtime (infra/wrangler.edge.toml).
 */
import { createApp } from "./app/app.js";
import type { Env } from "./config/env.js";
import { drainAllMarketRematches } from "./recommerce-scheduler.js";
import { runVerificationSchedulerFromEnv } from "./logistics/verification.js";
import { EDGE_SCHEDULER_CRONS, runLogisticsSchedulersFromEnv } from "./logistics/scheduled.js";

export { MarketDO, ProductDO, CartDO, RunDO, ParticipantDO } from "./do/index.js";
export type { Env } from "./config/env.js";

const app = createApp();

export interface EdgeSchedulerJobs {
  rematches(): Promise<unknown>;
  verification(): Promise<unknown>;
  logistics(cron: string): Promise<unknown>;
}

export async function runEdgeSchedulerJobs(cron: string, jobs: EdgeSchedulerJobs): Promise<void> {
  switch (cron) {
    case EDGE_SCHEDULER_CRONS.frequent:
      await Promise.all([jobs.rematches(), jobs.verification(), jobs.logistics(cron)]);
      return;
    case EDGE_SCHEDULER_CRONS.finance:
    case EDGE_SCHEDULER_CRONS.retention:
      await jobs.logistics(cron);
      return;
    default:
      throw new Error(`Unsupported edge scheduler cron: ${cron}`);
  }
}

export default {
  fetch: app.fetch,
  scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runEdgeSchedulerJobs(event.cron, {
      rematches: () => drainAllMarketRematches(env),
      verification: () => runVerificationSchedulerFromEnv(env),
      logistics: (cron) => runLogisticsSchedulersFromEnv(env, cron),
    }).catch((error) => {
      console.error("logistics scheduled work failed", error);
    }));
  },
};
