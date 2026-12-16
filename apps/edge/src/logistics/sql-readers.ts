import { sql } from "drizzle-orm";
import type { LogisticsDatabase } from "./db.js";

export type SqlRow = Record<string, unknown>;
export type SqlExecutor = LogisticsDatabase | Parameters<Parameters<LogisticsDatabase["transaction"]>[0]>[0];

export async function readSqlRows(db: SqlExecutor, query: ReturnType<typeof sql>): Promise<SqlRow[]> {
  const result = await db.execute(query);
  return Array.isArray(result) ? result as SqlRow[] : Array.from(result as unknown as Iterable<SqlRow>);
}

export function sqlText(value: unknown): string { return String(value); }
export function sqlNumber(value: unknown): number { return Number(value); }
export function sqlMillis(value: unknown): number { return value instanceof Date ? value.getTime() : new Date(String(value)).getTime(); }
export function parseSqlJson<T>(value: T): T { return typeof value === "string" ? JSON.parse(value) as T : value; }
