#!/usr/bin/env node
/** Verify the exact current journal, ADR/referral schema, launch-market seed, and first ops admin without printing credentials. */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const REQUIRED_MIGRATIONS = ["0024_loose_gauntlet", "0025_adr_foundation", "0029_expired_settlement_mode", "0030_runner_referral_codes", "0031_identity_submission_integrity", "0032_biometric_diagnostic_sessions", "0034_shop_item_dictionary"];
export const REQUIRED_TABLES = [
  { migration: "0018", name: "payment_refund_resolutions" },
  { migration: "0019", name: "archive_queue_messages" },
  { migration: "0020", name: "carts_archive" },
  { migration: "0022", name: "retained_media" },
  { migration: "0023", name: "consumer_policy_acceptances" },
  ...[
    "buyer_collections", "calibrated_scales", "governance_audit", "internal_runner_applications",
    "mobility_verifications", "muster_assignments", "muster_evidence", "muster_point_measurements",
    "muster_point_receipts", "muster_point_staff_scopes", "muster_points", "participant_capabilities",
    "participant_capability_history", "platform_delivery_payable_resolutions", "platform_delivery_payables",
    "pool_settlement_accounts", "reserved_goods", "reserved_goods_clearances", "reserved_goods_mappings",
    "revalidation_alerts", "rider_associations", "scale_calibration_records", "seller_referral_attributions",
    "store_revisions", "transport_verification_policies", "trip_auction_offers", "trip_auction_selections",
  ].map((name) => ({ migration: "0025", name })),
  { migration: "0030", name: "runner_referral_codes" },
  { migration: "0031", name: "face_auth_jobs" },
  { migration: "0032", name: "biometric_diagnostic_sessions" },
  { migration: "0034", name: "shop_item_dictionary" },
];
export const REQUIRED_COLUMNS = [
  { migration: "0020", table: "archived_products", name: "seller_participant_id" },
  { migration: "0021", table: "session", name: "impersonated_by" },
  { migration: "0021", table: "user", name: "banned" },
  { migration: "0021", table: "user", name: "ban_reason" },
  { migration: "0021", table: "user", name: "ban_expires" },
  ...["run_kind", "runner_kind", "runner_pool_id", "recipient_snapshot", "delivery_pricing", "muster_point_snapshot", "auction_expires_at"]
    .map((name) => ({ migration: "0025", table: "live_runs", name })),
  ...["run_kind", "runner_kind", "runner_pool_id", "recipient_snapshot", "delivery_pricing", "muster_point_snapshot"]
    .map((name) => ({ migration: "0025", table: "runs_archive", name })),
  ...["muster_default_charge_policy", "muster_gig_runners_eligible"].map((name) => ({ migration: "0025", table: "markets", name })),
  ...["market_id", "joined_at", "ended_at"].map((name) => ({ migration: "0025", table: "runner_pool_memberships", name })),
  ...["rider_association_id", "approved_by", "approved_at"].map((name) => ({ migration: "0025", table: "runner_pools", name })),
  { migration: "0025", table: "shop_items", name: "normalized_name" },
  ...["pickup_address", "pickup_latitude", "pickup_longitude", "pickup_instructions"].map((name) => ({ migration: "0025", table: "stores", name })),
  ...["muster_policy_updated_by", "muster_policy_updated_at"].map((name) => ({ migration: "0027", table: "markets", name })),
  { migration: "0027", table: "muster_assignments", name: "market_id" },
  ...["code", "runner_id", "issued_at"].map((name) => ({ migration: "0030", table: "runner_referral_codes", name })),
  { migration: "0031", table: "face_auth_jobs", name: "provider_user_id" },
  { migration: "0034", table: "shop_item_dictionary", name: "normalized_name" },
  { migration: "0034", table: "shop_items", name: "dictionary_id" },
];
export const REQUIRED_CONSTRAINTS = [
  { migration: "0024", table: "identity_participants", name: "identity_participants_kyc_status_valid" },
  { migration: "0024", table: "participant_profiles", name: "participant_profiles_kyc_valid" },
  ...[
    ["buyer_collections", "buyer_collections_receiver_valid"],
    ["internal_runner_applications", "internal_runner_application_status_valid"],
    ["internal_runner_applications", "internal_runner_application_review_valid"],
    ["mobility_verifications", "mobility_verification_mode_valid"],
    ["mobility_verifications", "mobility_verification_status_valid"],
    ["mobility_verifications", "mobility_verification_approval_valid"],
    ["muster_assignments", "muster_assignment_floor_rate_valid"],
    ["muster_assignments", "muster_assignment_runner_kind_valid"],
    ["muster_evidence", "muster_evidence_kind_valid"],
    ["muster_evidence", "muster_evidence_retention_valid"],
    ["muster_evidence", "muster_evidence_status_valid"],
    ["muster_evidence", "muster_evidence_hold_valid"],
    ["muster_point_measurements", "muster_measurement_total_positive"],
    ["muster_point_measurements", "muster_measurement_evidence_present"],
    ["muster_points", "muster_points_charge_policy_valid"],
    ["participant_capabilities", "participant_capability_kind_valid"],
    ["participant_capabilities", "participant_capability_admission_valid"],
    ["participant_capabilities", "participant_capability_runner_kind_valid"],
    ["participant_capabilities", "participant_capability_suspension_valid"],
    ["platform_delivery_payable_resolutions", "platform_delivery_resolution_evidence_valid"],
    ["platform_delivery_payable_resolutions", "platform_delivery_resolution_reference_valid"],
    ["platform_delivery_payables", "platform_delivery_payable_amount_positive"],
    ["platform_delivery_payables", "platform_delivery_payable_status_valid"],
    ["platform_delivery_payables", "platform_delivery_payable_runner_kind_valid"],
    ["reserved_goods_clearances", "reserved_goods_clearance_status_valid"],
    ["reserved_goods_clearances", "reserved_goods_clearance_approval_valid"],
    ["revalidation_alerts", "revalidation_alert_subject_valid"],
    ["revalidation_alerts", "revalidation_alert_threshold_valid"],
    ["rider_associations", "rider_associations_status_valid"],
    ["scale_calibration_records", "scale_calibration_validity_valid"],
    ["store_revisions", "store_revisions_status_valid"],
    ["store_revisions", "store_revisions_cooling_off_valid"],
    ["store_revisions", "store_revisions_approval_valid"],
    ["transport_verification_policies", "transport_verification_mode_valid"],
    ["trip_auction_offers", "trip_auction_offer_runner_kind_valid"],
    ["trip_auction_offers", "trip_auction_offer_status_valid"],
    ["trip_auction_offers", "trip_auction_offer_expiry_valid"],
    ["trip_auction_offers", "trip_auction_offer_price_nonnegative"],
    ["trip_auction_offers", "trip_auction_offer_selection_valid"],
    ["trip_auction_selections", "trip_auction_selection_amounts_valid"],
    ["live_runs", "live_runs_kind_valid"],
    ["live_runs", "live_runs_runner_kind_valid"],
    ["live_runs", "live_runs_status_valid"],
    ["markets", "markets_muster_charge_policy_valid"],
    ["runs_archive", "runs_archive_kind_valid"],
    ["runs_archive", "runs_archive_runner_kind_valid"],
    ["runs_archive", "runs_archive_status_valid"],
  ].map(([table, name]) => ({ migration: "0025", table, name })),
  { migration: "0029", table: "settlement_records", name: "settlement_records_mode_valid", definitionIncludes: "'expired'" },
  { migration: "0030", table: "runner_referral_codes", name: "runner_referral_codes_pkey" },
  { migration: "0030", table: "runner_referral_codes", name: "runner_referral_code_valid" },
];
export const REQUIRED_UNIQUE_INDEXES = [
  { migration: "0030", table: "runner_referral_codes", name: "runner_referral_codes_pkey", columns: ["code"] },
  { migration: "0030", table: "runner_referral_codes", name: "runner_referral_code_runner_unique", columns: ["runner_id"] },
  { migration: "0031", table: "face_auth_jobs", name: "face_auth_jobs_one_pending_participant", columns: ["participant_id"], predicateIncludes: "status = 'pending'" },
  { migration: "0034", table: "shop_item_dictionary", name: "shop_item_dictionary_normalized_name_unique", columns: ["normalized_name"] },
];

export function loadExpectedMigrations(root) {
  const journal = JSON.parse(fs.readFileSync(path.join(root, "infra/drizzle/migrations/meta/_journal.json"), "utf8"));
  if (!Array.isArray(journal.entries) || journal.entries.length === 0) throw new Error("migration journal is empty");
  for (const required of REQUIRED_MIGRATIONS) {
    if (!journal.entries.some((entry) => entry.tag === required)) throw new Error(`migration journal must include ${required}`);
  }

  return journal.entries.map((entry, index) => {
    const expectedPrefix = String(index).padStart(4, "0");
    if (entry.idx !== index || !entry.tag.startsWith(`${expectedPrefix}_`)) {
      throw new Error(`migration journal entry ${index} is not consecutive ${expectedPrefix}`);
    }
    if (!Number.isSafeInteger(entry.when)) throw new Error(`migration ${entry.tag} has an invalid journal timestamp`);
    const sql = fs.readFileSync(path.join(root, `infra/drizzle/migrations/${entry.tag}.sql`), "utf8");
    return {
      tag: entry.tag,
      when: entry.when,
      hash: crypto.createHash("sha256").update(sql).digest("hex"),
    };
  });
}

export function migrationFailures(expected, rows) {
  const failures = [];
  const expectedTimestamps = new Set(expected.map((migration) => migration.when));
  for (const migration of expected) {
    const matches = rows.filter((row) => Number(row.created_at) === migration.when);
    if (matches.length !== 1) {
      failures.push(`migration ${migration.tag} must have exactly one row at journal timestamp ${migration.when}; found ${matches.length}`);
    } else if (matches[0].hash !== migration.hash) {
      failures.push(`migration ${migration.tag} has a different SQL SHA-256 hash`);
    }
  }
  for (const row of rows) {
    if (!expectedTimestamps.has(Number(row.created_at))) {
      failures.push(`database has unexpected migration row at timestamp ${row.created_at}`);
    }
  }
  return failures;
}

export function schemaFailures(tables, columns, constraints, indexes = []) {
  const tableNames = new Set(tables.map((row) => String(row.table_name)));
  const columnNames = new Set(columns.map((row) => `${row.table_name}.${row.column_name}`));
  const constraintRows = new Map(constraints.map((row) => [`${row.table_name}.${row.constraint_name}`, row]));
  const indexRows = new Map(indexes.map((row) => [`${row.table_name}.${row.index_name}`, row]));
  return [
    ...REQUIRED_TABLES.filter((required) => !tableNames.has(required.name))
      .map((required) => `${required.migration} table public.${required.name} is missing`),
    ...REQUIRED_COLUMNS.filter((required) => !columnNames.has(`${required.table}.${required.name}`))
      .map((required) => `${required.migration} column public.${required.table}.${required.name} is missing`),
    ...REQUIRED_CONSTRAINTS.flatMap((required) => {
      const key = `${required.table}.${required.name}`;
      const row = constraintRows.get(key);
      if (!row) return [`${required.migration} constraint public.${key} is missing`];
      if (required.definitionIncludes && !String(row.definition ?? "").includes(required.definitionIncludes)) {
        return [`${required.migration} constraint public.${key} does not allow expired Settlement mode`];
      }
      return [];
    }),
    ...REQUIRED_UNIQUE_INDEXES.flatMap((required) => {
      const key = `${required.table}.${required.name}`;
      const row = indexRows.get(key);
      if (!row) return [`${required.migration} unique index public.${key} is missing`];
      if (row.is_unique !== true) return [`${required.migration} index public.${key} is not unique`];
      const actualColumns = Array.isArray(row.columns) ? row.columns.map(String) : [];
      if (actualColumns.length !== required.columns.length || actualColumns.some((name, index) => name !== required.columns[index])) {
        return [`${required.migration} unique index public.${key} must cover exactly (${required.columns.join(", ")})`];
      }
      if (required.predicateIncludes && !String(row.predicate ?? "").includes(required.predicateIncludes)) {
        return [`${required.migration} unique index public.${key} must be partial to pending jobs`];
      }
      return [];
    }),
  ];
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  if (!process.env.LAUNCH_MARKET) throw new Error("LAUNCH_MARKET is required");

  const modulePath = fileURLToPath(import.meta.url);
  const root = path.resolve(path.dirname(modulePath), "..");
  const expected = loadExpectedMigrations(root);
  const require = createRequire(new URL("../apps/payments/package.json", import.meta.url));
  const postgres = require("postgres");
  const client = postgres(process.env.DATABASE_URL, {
    max: 1,
    connect_timeout: 10,
    idle_timeout: 5,
    prepare: false,
  });

  let failed = false;
  try {
    const migrations = await client`select hash, created_at from drizzle.__drizzle_migrations`;
    const migrationErrors = migrationFailures(expected, migrations);
    if (migrationErrors.length === 0) {
      console.log("PASS database: exact current migration journal, including the complete ADR foundation, matches every SQL SHA-256 hash");
    } else {
      for (const error of migrationErrors) console.error(`FAIL database: ${error}`);
      failed = true;
    }

    const tables = await client`select table_name from information_schema.tables where table_schema = 'public'`;
    const columns = await client`select table_name, column_name from information_schema.columns where table_schema = 'public'`;
    const constraints = await client`
      select tc.table_name, tc.constraint_name, pg_get_constraintdef(c.oid) as definition
      from information_schema.table_constraints tc
      join pg_namespace n on n.nspname = tc.table_schema
      join pg_class relation on relation.relnamespace = n.oid and relation.relname = tc.table_name
      join pg_constraint c on c.conrelid = relation.oid and c.conname = tc.constraint_name
      where tc.table_schema = 'public' and tc.constraint_type in ('CHECK', 'PRIMARY KEY')`;
    const indexes = await client`
      select
        relation.relname as table_name,
        index_relation.relname as index_name,
        index_metadata.indisunique as is_unique,
        pg_get_expr(index_metadata.indpred, index_metadata.indrelid) as predicate,
        (
          select array_agg(attribute.attname order by index_key.ordinality)
          from unnest(index_metadata.indkey) with ordinality as index_key(attnum, ordinality)
          join pg_attribute attribute
            on attribute.attrelid = relation.oid and attribute.attnum = index_key.attnum
        ) as columns
      from pg_index index_metadata
      join pg_class relation on relation.oid = index_metadata.indrelid
      join pg_namespace n on n.oid = relation.relnamespace
      join pg_class index_relation on index_relation.oid = index_metadata.indexrelid
      where n.nspname = 'public'`;
    const schemaErrors = schemaFailures(tables, columns, constraints, indexes);
    if (schemaErrors.length === 0) console.log("PASS database: complete ADR foundation, expired Settlement mode, and runner referral schema exist");
    else {
      for (const error of schemaErrors) console.error(`FAIL database: ${error}`);
      failed = true;
    }

    const market = await client`select id from markets where id = ${process.env.LAUNCH_MARKET}`;
    if (market.length === 1) console.log("PASS database: launch market is seeded");
    else {
      console.error("FAIL database: launch market is not seeded");
      failed = true;
    }

    const admins = await client`select count(*)::integer as count from "user" where role = 'admin'`;
    if ((admins[0]?.count ?? 0) > 0) console.log("PASS database: at least one ops admin exists");
    else {
      console.error("FAIL database: no ops admin exists");
      failed = true;
    }
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? ` (${error.code})` : "";
    console.error(`FAIL database: staging verification query failed${code}`);
    failed = true;
  } finally {
    await client.end();
  }

  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
