import { bigint, index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const logisticsRouteCache = pgTable("logistics_route_cache", {
  cacheKey: text("cache_key").primaryKey(),
  distanceMeters: bigint("distance_meters", { mode: "number" }).notNull(),
  durationMs: bigint("duration_ms", { mode: "number" }).notNull(),
  geometry: jsonb("geometry").$type<Array<{ latitude: number; longitude: number }>>().notNull(),
  orderedStopIds: text("ordered_stop_ids").array().notNull(),
  calculatedAt: timestamp("calculated_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (table) => [
  index("logistics_route_cache_expiry_idx").on(table.expiresAt),
]);
