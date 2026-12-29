import { sql } from "drizzle-orm";
import type { Env } from "../config/env.js";
import { edgeRedis } from "../config/redis.js";
import { createLogisticsDatabase } from "./db.js";
import { runPostgresScheduledLogisticsAutomation } from "./automation.js";
import { DrizzleFulfillmentPayoutStore, publishFulfillmentPayoutOutbox, runSameDaySecondMilePayoutScheduler, runWeeklyPayoutScheduler, settleCompletedRunnerAssignment } from "./payouts.js";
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
  sameDayPayouts(): Promise<unknown>;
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
      result.sameDayPayouts = await jobs.sameDayPayouts();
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

interface CompletedRunnerTrip {
  assignment_id: string;
  trip_id: string;
}

export async function settleCompletedRunnerTripBatch(
  trips: CompletedRunnerTrip[],
  settle: (assignmentId: string) => Promise<unknown>,
  triage: (trip: CompletedRunnerTrip, reason: string) => Promise<void>,
): Promise<{ settled: number; triaged: number }> {
  let settled = 0;
  let triaged = 0;
  for (const trip of trips) {
    try {
      await settle(trip.assignment_id);
      settled += 1;
    } catch (error) {
      await triage(trip, error instanceof Error ? error.message : String(error));
      triaged += 1;
    }
  }
  return { settled, triaged };
}

async function settleCompletedRunnerTrips(db: ReturnType<typeof createLogisticsDatabase>["db"]): Promise<void> {
  const result = await db.execute(sql`
    SELECT assignment.id AS assignment_id, trip.id AS trip_id
    FROM dispatch_assignments assignment
    JOIN fulfillment_trips trip ON trip.id = assignment.trip_id AND trip.status = 'completed'
    WHERE NOT EXISTS (SELECT 1 FROM fulfillment_leg_settlements settlement WHERE settlement.assignment_id = assignment.id)
    ORDER BY trip.completed_at, assignment.id LIMIT 100
  `);
  const rows = Array.isArray(result) ? result as unknown as CompletedRunnerTrip[] : Array.from(result as unknown as Iterable<CompletedRunnerTrip>);
  const store = new DrizzleFulfillmentPayoutStore(db);
  await settleCompletedRunnerTripBatch(
    rows,
    (assignmentId) => settleCompletedRunnerAssignment(store, assignmentId),
    async (trip, reason) => {
      const now = new Date().toISOString();
      await db.execute(sql`
        INSERT INTO fulfillment_outbox (id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at, created_at)
        VALUES (
          ${`outbox:payment-triage:${trip.assignment_id}`}, 'fulfillment-trip', ${trip.trip_id},
          'fulfillment.payment.triage', ${`fulfillment.payment.triage:${trip.assignment_id}`},
          ${JSON.stringify({ assignmentId: trip.assignment_id, reason })}::jsonb,
          'pending', ${now}, ${now}
        ) ON CONFLICT (dedupe_key) DO NOTHING
      `);
    },
  );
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
      sameDayPayouts: async () => {
        await settleCompletedRunnerTrips(resources.db);
        return runSameDaySecondMilePayoutScheduler(new DrizzleFulfillmentPayoutStore(resources.db), env.PAYMENT_QUEUE);
      },
      weeklyPayouts: async () => {
        await settleCompletedRunnerTrips(resources.db);
        return runWeeklyPayoutScheduler(new DrizzleFulfillmentPayoutStore(resources.db), env.PAYMENT_QUEUE);
      },
      finalOrders: () => runFinalOrderSettlementScheduler(new DrizzleFinalOrderStore(resources.db, redis), env.PAYMENT_QUEUE),
      demurrage: () => runDemurrageScheduler(new PostgresGovernanceStore(resources.db, redis)),
      retention: () => runLogisticsRetentionScheduler(resources.db, env.ARCHIVE_BUCKET),
    });
  } finally {
    await resources.client.end();
  }
}
