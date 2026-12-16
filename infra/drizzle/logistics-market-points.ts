import { index, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { logisticsNetworkPoints } from "./fulfillment.js";
import { markets } from "./schema.js";

export const logisticsMarketPoints = pgTable("logistics_market_points", {
  pointId: text("point_id").notNull().references(() => logisticsNetworkPoints.id, { onDelete: "cascade" }),
  marketId: text("market_id").notNull().references(() => markets.id),
}, (table) => [
  primaryKey({ columns: [table.pointId, table.marketId] }),
  index("logistics_market_points_market_point_idx").on(table.marketId, table.pointId),
]);
