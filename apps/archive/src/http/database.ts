import type { Context } from "hono";
import { createDatabase } from "../db.js";
import type { Env } from "../env.js";

export type ArchiveHttpEnvironment = { Bindings: Env };

export async function withArchiveDatabase<T>(
  c: Context<ArchiveHttpEnvironment>,
  operation: (db: ReturnType<typeof createDatabase>["db"]) => Promise<T>,
): Promise<T> {
  const { db, client } = createDatabase(c.env);
  try {
    return await operation(db);
  } finally {
    await client.end();
  }
}
