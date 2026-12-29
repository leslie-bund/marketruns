import { defineConfig } from "drizzle-kit";

const connectionString = process.env.DATABASE_URL ?? process.env.HYPERDRIVE;
if (!connectionString) throw new Error("set DATABASE_URL or HYPERDRIVE for fulfillment migrations");

export default defineConfig({
  dialect: "postgresql",
  schema: ["./fulfillment.ts", "./logistics-route-cache.ts", "./logistics-market-points.ts", "./route-revisions.ts", "./logistics-governance.ts", "./logistics-retention.ts", "./logistics-execution.ts"],
  out: "./migrations/fulfillment",
  dbCredentials: { url: connectionString },
  strict: true,
  verbose: true,
});
