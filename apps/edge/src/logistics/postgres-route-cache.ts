import { eq } from "drizzle-orm";
import { logisticsRouteCache } from "../../../../infra/drizzle/logistics-route-cache.js";
import type { LogisticsDatabase } from "./db.js";
import type { LogisticsRouteCache, ProposedLogisticsRoute } from "./route-planner.js";

export class PostgresLogisticsRouteCache implements LogisticsRouteCache {
  constructor(private readonly db: LogisticsDatabase) {}

  async read(cacheKey: string): Promise<ProposedLogisticsRoute | null> {
    const [row] = await this.db.select().from(logisticsRouteCache).where(eq(logisticsRouteCache.cacheKey, cacheKey)).limit(1);
    if (!row) return null;
    return {
      cacheKey: row.cacheKey,
      distanceMeters: row.distanceMeters,
      durationMs: row.durationMs,
      geometry: row.geometry,
      orderedStopIds: row.orderedStopIds,
      calculatedAt: row.calculatedAt.getTime(),
      expiresAt: row.expiresAt.getTime(),
    };
  }

  async write(route: ProposedLogisticsRoute): Promise<void> {
    const values = {
      ...route,
      calculatedAt: new Date(route.calculatedAt),
      expiresAt: new Date(route.expiresAt),
    };
    await this.db.insert(logisticsRouteCache).values(values).onConflictDoUpdate({
      target: logisticsRouteCache.cacheKey,
      set: values,
    });
  }
}
