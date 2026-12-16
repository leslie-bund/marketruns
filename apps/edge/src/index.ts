/**
 * Worker entry. The Hono app is the fetch handler; the five Durable Objects
 * are exported for the runtime (infra/wrangler.edge.toml).
 */
import { createApp } from "./app/app.js";
import type { Env } from "./config/env.js";
import { drainAllMarketRematches } from "./recommerce-scheduler.js";
import { runVerificationSchedulerFromEnv } from "./logistics/verification.js";
import { runLogisticsSchedulersFromEnv } from "./logistics/scheduled.js";

export { MarketDO, ProductDO, CartDO, RunDO, ParticipantDO } from "./do/index.js";
export type { Env } from "./config/env.js";

const app = createApp();

export default {
  fetch: app.fetch,
  scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(Promise.all([
      drainAllMarketRematches(env),
      runVerificationSchedulerFromEnv(env),
      runLogisticsSchedulersFromEnv(env),
    ]).catch((error) => {
      console.error("logistics scheduled work failed", error);
    }));
  },
};
