import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

const connectionString = process.env.DATABASE_URL ?? process.env.HYPERDRIVE;
if (!connectionString) throw new Error("set DATABASE_URL or HYPERDRIVE for migrations");

const bundles = [
  { name: "core", folder: "migrations", historyTable: "__drizzle_migrations" },
  { name: "fulfillment", folder: "migrations/fulfillment", historyTable: "__drizzle_fulfillment_migrations" },
  { name: "identity", folder: "migrations/identity", historyTable: "__drizzle_identity_migrations" },
];

for (const bundle of bundles) {
  const client = postgres(connectionString, { max: 1, prepare: false });
  try {
    await migrate(drizzle(client), {
      migrationsFolder: fileURLToPath(new URL(`./${bundle.folder}`, import.meta.url)),
      migrationsTable: bundle.historyTable,
      migrationsSchema: "drizzle",
    });
    console.log(`${bundle.name} migrations applied`);
  } finally {
    await client.end();
  }
}
