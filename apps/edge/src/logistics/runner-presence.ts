import { z } from "zod";
import { sql } from "drizzle-orm";
import {
  batteryAllowsNewWork,
  heartbeatIsFresh,
  PRESENCE_HEARTBEAT_TTL_MS,
  validateLocationWithinFence,
  type GeoFence,
} from "@market-runs/domain";
import type { LogisticsDatabase } from "./db.js";

const PresenceSchema = z.object({
  heartbeatAt: z.number().int().nonnegative(),
  location: z.object({
    latitude: z.number().finite(), longitude: z.number().finite(),
    accuracyMeters: z.number().finite().nonnegative(), observedAt: z.number().int().nonnegative(),
  }).strict(),
  batteryLevel: z.number().int().min(0).max(100),
  batteryObservedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
}).strict();
export type RunnerPresence = z.infer<typeof PresenceSchema>;
export type RunnerPresenceInput = Omit<RunnerPresence, "expiresAt">;
type Executor = Pick<LogisticsDatabase, "execute">;
type Row = Record<string, unknown>;

const date = (value: number): string => new Date(value).toISOString();
const millis = (value: unknown): number => value instanceof Date ? value.getTime() : new Date(String(value)).getTime();

export interface RunnerPresenceReader {
  read(marketId: string, runnerId: string): Promise<RunnerPresence | null>;
}

export function postgresRunnerPresenceReader(executor: Executor): RunnerPresenceReader {
  return {
    read: async (marketId, runnerId) => {
      const result = await executor.execute(sql`
        SELECT * FROM runner_presence WHERE market_id = ${marketId} AND runner_id = ${runnerId}
      `);
      const rows = Array.isArray(result) ? result as Row[] : Array.from(result as unknown as Iterable<Row>);
      const row = rows[0];
      if (!row) return null;
      const parsed = PresenceSchema.safeParse({
        heartbeatAt: millis(row.heartbeat_at),
        location: typeof row.location === "string" ? JSON.parse(row.location) : row.location,
        batteryLevel: Number(row.battery_level),
        batteryObservedAt: millis(row.battery_observed_at),
        expiresAt: millis(row.expires_at),
      });
      return parsed.success ? parsed.data : null;
    },
  };
}

export async function recordRunnerPresence(
  db: Executor,
  marketId: string,
  runnerId: string,
  presence: RunnerPresenceInput,
  now = Date.now(),
): Promise<void> {
  await db.execute(sql`
    INSERT INTO runner_presence (
      market_id, runner_id, heartbeat_at, location, battery_level, battery_observed_at, recorded_at, expires_at
    ) VALUES (
      ${marketId}, ${runnerId}, ${date(presence.heartbeatAt)}, ${JSON.stringify(presence.location)}::jsonb,
      ${presence.batteryLevel}, ${date(presence.batteryObservedAt)}, ${date(now)}, ${date(now + PRESENCE_HEARTBEAT_TTL_MS)}
    )
    ON CONFLICT (market_id, runner_id) DO UPDATE SET
      heartbeat_at = EXCLUDED.heartbeat_at, location = EXCLUDED.location, battery_level = EXCLUDED.battery_level,
      battery_observed_at = EXCLUDED.battery_observed_at, recorded_at = EXCLUDED.recorded_at, expires_at = EXCLUDED.expires_at
  `);
}

export async function runnerPresenceAvailable(
  reader: RunnerPresenceReader | null | undefined,
  marketId: string,
  runnerId: string,
  now: number,
  fence: GeoFence | null | undefined,
): Promise<boolean> {
  if (!reader) return false;
  const presence = await reader.read(marketId, runnerId);
  if (!presence || presence.expiresAt <= now || !heartbeatIsFresh(presence.heartbeatAt, now) || !batteryAllowsNewWork(presence.batteryLevel)) return false;
  if (presence.batteryObservedAt > now + 5000 || now - presence.batteryObservedAt > PRESENCE_HEARTBEAT_TTL_MS) return false;
  return validateLocationWithinFence(presence.location, fence, now).ok;
}
