import { Hono, type Context } from "hono";
import { sql } from "drizzle-orm";
import type { Env } from "../config/env.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { createLogisticsDatabase, logisticsDatabaseConfigured } from "../logistics/db.js";

async function runnerContributions(c: Context<{ Bindings: Env }>): Promise<Response> {
  const runnerId = c.req.query("runnerId");
  if (!runnerId) return errorResponse(400, "invalid-query", "runnerId is required");
  if (!logisticsDatabaseConfigured(c.env)) return errorResponse(503, "logistics-database-unconfigured", "Configure Postgres for Runner Contribution reads");
  const poolId = c.req.query("poolId") ?? null;
  const resources = createLogisticsDatabase(c.env);
  try {
    const result = await resources.db.execute(sql`
      SELECT settlement.id AS settlement_record_id, settlement.trip_id, settlement.runner_id,
        settlement.recipient_id AS pool_id, settlement.accepted_runner_payable_kobo AS amount_kobo,
        settlement.completed_at, cycle.status AS dispatch_status
      FROM fulfillment_leg_settlements settlement
      LEFT JOIN LATERAL (
        SELECT cycle.id, cycle.status FROM fulfillment_payout_cycle_legs leg
        JOIN fulfillment_payout_cycles cycle ON cycle.id = leg.cycle_id
        WHERE leg.settlement_id = settlement.id
        ORDER BY leg.created_at DESC, leg.cycle_id DESC LIMIT 1
      ) cycle ON true
      WHERE settlement.runner_id = ${runnerId} AND settlement.runner_channel = 'internal'
        AND settlement.recipient_kind = 'pool' AND (${poolId}::text IS NULL OR settlement.recipient_id = ${poolId})
      ORDER BY settlement.completed_at DESC, settlement.id LIMIT 200
    `);
    const rows = Array.isArray(result) ? result as unknown as Array<Record<string, unknown>> : Array.from(result as unknown as Iterable<Record<string, unknown>>);
    const items = rows.map((row) => ({
      tripId: String(row.trip_id),
      poolId: String(row.pool_id),
      runnerId: String(row.runner_id),
      amountKobo: Number(row.amount_kobo),
      settlementRecordId: String(row.settlement_record_id),
      dispatchStatus: row.dispatch_status === null ? null : String(row.dispatch_status),
      completedAt: new Date(String(row.completed_at)).getTime(),
    }));
    return jsonResponse({ items, total: items.length });
  } finally {
    await resources.client.end().catch(() => undefined);
  }
}

export function runnerOversightRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.get("/runner-contributions", runnerContributions);
  return app;
}
