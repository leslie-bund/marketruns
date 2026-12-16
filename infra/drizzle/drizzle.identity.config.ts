import { defineConfig } from "drizzle-kit";

const connectionString = process.env.DATABASE_URL ?? process.env.HYPERDRIVE;
if (!connectionString) throw new Error("set DATABASE_URL or HYPERDRIVE for identity/auth migrations");

export default defineConfig({
  dialect: "postgresql",
  schema: "./participant-auth.ts",
  out: "./migrations/identity",
  dbCredentials: { url: connectionString },
  strict: true,
  verbose: true,
});
