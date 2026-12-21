import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../../../../infra/drizzle/schema.js";
import type { Env } from "../config/env.js";

export type LogisticsDatabase = ReturnType<typeof createLogisticsDatabase>["db"];

export function logisticsDatabaseConfigured(env: Pick<Env, "DATABASE_URL" | "HYPERDRIVE">): boolean {
  return Boolean(env.DATABASE_URL ?? env.HYPERDRIVE?.connectionString);
}

export function createLogisticsDatabase(env: Pick<Env, "DATABASE_URL" | "HYPERDRIVE">) {
  const connectionString = env.DATABASE_URL ?? env.HYPERDRIVE?.connectionString;
  if (!connectionString) throw new Error("Logistics database unavailable: configure HYPERDRIVE or local DATABASE_URL");
  const client = postgres(connectionString, { max: 1, prepare: false });
  return { db: drizzle(client, { schema }), client };
}

export function createCachedLogisticsDatabase(env: Pick<Env, "DATABASE_URL" | "HYPERDRIVE_CACHED">) {
  const connectionString = env.DATABASE_URL ?? env.HYPERDRIVE_CACHED?.connectionString;
  if (!connectionString) throw new Error("Cached logistics database unavailable: configure HYPERDRIVE_CACHED or local DATABASE_URL");
  const client = postgres(connectionString, { max: 1, prepare: false });
  return { db: drizzle(client, { schema }), client };
}
