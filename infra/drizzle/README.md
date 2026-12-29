# Drizzle migrations — one Postgres, explicit domain bundles

Postgres on **Neon**, reached from Workers through **Hyperdrive**, is the system of record and ledger. Money never lives in D1. All bundles migrate the same unsharded database; they are ownership and deployment boundaries, not separate services with independent ledgers.

## Bundles

| Order | Config | Schema | Migration output | Owner |
|---|---|---|---|---|
| 1 | `drizzle.config.ts` | `schema.ts` | `migrations/` | Core commerce, settlement, payments and legacy records |
| 2 | `drizzle.fulfillment.config.ts` | `fulfillment.ts`, `logistics-route-cache.ts`, `logistics-market-points.ts`, `route-revisions.ts`, `logistics-governance.ts`, `logistics-retention.ts`, `logistics-execution.ts` | `migrations/fulfillment/` | Edge-owned Seller Listings, Delivery Groups, network, Execution Plans, trips, custody and logistics finance |
| 3 | `drizzle.identity.config.ts` | `participant-auth.ts` | `migrations/identity/` | Participant credentials, canonical Participant links and Muster Organizations |

`migrate-bundles.mjs` applies the bundles in that order and stops at the first failure. Application workers never create tables or perform runtime DDL. Cross-domain ids remain stable, and a transaction may span tables in the same database only through the domain service that owns the command.

All money amounts are integer kobo, timestamps are `timestamptz`, and ids are text. SQL migrations and their journals are generated with `drizzle-kit`; do not hand-edit generated snapshots.

## Generate

Run from `infra/drizzle` with a local or explicitly authorized migration connection. Generation does not require test or rehearsal traffic against staging.

```sh
DATABASE_URL="$LOCAL_DATABASE_URL" ../../node_modules/.bin/drizzle-kit generate --config drizzle.config.ts
DATABASE_URL="$LOCAL_DATABASE_URL" ../../node_modules/.bin/drizzle-kit generate --config drizzle.fulfillment.config.ts
DATABASE_URL="$LOCAL_DATABASE_URL" ../../node_modules/.bin/drizzle-kit generate --config drizzle.identity.config.ts
```

## Apply

From the repository root:

```sh
DATABASE_URL="$LOCAL_DATABASE_URL" pnpm db:migrate
```

For Neon provisioning or an explicitly authorized staging migration, supply the migration connection through the environment or CI secret. Hyperdrive is the Worker runtime path; `drizzle-kit migrate` connects directly to Postgres. Never commit the connection string, and never point automated tests or rehearsals at staging or production.
