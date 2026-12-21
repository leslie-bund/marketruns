import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  loadExpectedMigrations,
  migrationFailures,
  REQUIRED_COLUMNS,
  REQUIRED_CONSTRAINTS,
  REQUIRED_TABLES,
  REQUIRED_UNIQUE_INDEXES,
  schemaFailures,
} from "./staging-db-check.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const expected = loadExpectedMigrations(root);
const currentRows = () => expected.map((migration) => ({
  created_at: String(migration.when),
  hash: migration.hash,
}));
const currentSchema = () => ({
  tables: REQUIRED_TABLES.map(({ name }) => ({ table_name: name })),
  columns: REQUIRED_COLUMNS.map(({ table, name }) => ({ table_name: table, column_name: name })),
  constraints: REQUIRED_CONSTRAINTS.map(({ table, name, definitionIncludes }) => ({
    table_name: table,
    constraint_name: name,
    ...(definitionIncludes ? { definition: `CHECK (mode IN ('completed', 'aborted', 'disputed', ${definitionIncludes}))` } : {}),
  })),
  indexes: REQUIRED_UNIQUE_INDEXES.map(({ table, name, columns, predicateIncludes }) => ({
    table_name: table,
    index_name: name,
    is_unique: true,
    columns,
    ...(predicateIncludes ? { predicate: `(${predicateIncludes})` } : {}),
  })),
});

test("staging schema requires the exact complete journal through the global Shop Item dictionary", () => {
  assert.equal(expected.length, 35);
  assert.deepEqual(expected.slice(24).map((entry) => entry.tag), [
    "0024_loose_gauntlet",
    "0025_adr_foundation",
    "0026_foundation_invariants",
    "0027_muster_policy_audit",
    "0028_assignment_integrity",
    "0029_expired_settlement_mode",
    "0030_runner_referral_codes",
    "0031_identity_submission_integrity",
    "0032_biometric_diagnostic_sessions",
    "0033_premium_reavers",
    "0034_shop_item_dictionary",
  ]);
  assert.deepEqual(migrationFailures(expected, currentRows()), []);
});

test("databases before the complete 0025-latest foundation are NO-GO", () => {
  const failures = migrationFailures(expected, currentRows().slice(0, 25));
  assert.equal(failures.some((failure) => failure.includes("0024_loose_gauntlet")), false);
  for (const migration of expected.slice(25)) {
    assert.equal(failures.some((failure) => failure.includes(migration.tag)), true, `missing failure for ${migration.tag}`);
  }
});

test("migration verification rejects hash drift, duplicates, and unexpected rows", () => {
  const drifted = currentRows();
  drifted[24].hash = "0".repeat(64);
  assert.deepEqual(migrationFailures(expected, drifted), [
    "migration 0024_loose_gauntlet has a different SQL SHA-256 hash",
  ]);

  const referralDrift = currentRows();
  referralDrift[30].hash = "0".repeat(64);
  assert.deepEqual(migrationFailures(expected, referralDrift), [
    "migration 0030_runner_referral_codes has a different SQL SHA-256 hash",
  ]);

  const duplicated = [...currentRows(), currentRows()[24]];
  assert.equal(migrationFailures(expected, duplicated).some((failure) => failure.includes("found 2")), true);
  const unexpected = [...currentRows(), { created_at: "1", hash: "0".repeat(64) }];
  assert.deepEqual(migrationFailures(expected, unexpected), ["database has unexpected migration row at timestamp 1"]);
});

test("schema verification covers every ADR foundation table, altered column, and check", () => {
  const { tables, columns, constraints, indexes } = currentSchema();
  assert.deepEqual(schemaFailures(tables, columns, constraints, indexes), []);

  const failures = schemaFailures(
    tables.filter(({ table_name }) => table_name !== "muster_point_receipts"),
    columns.filter(({ table_name, column_name }) => !(table_name === "muster_assignments" && column_name === "market_id")),
    constraints.filter(({ constraint_name }) => constraint_name !== "muster_evidence_retention_valid"),
    indexes,
  );
  assert.deepEqual(failures, [
    "0025 table public.muster_point_receipts is missing",
    "0027 column public.muster_assignments.market_id is missing",
    "0025 constraint public.muster_evidence.muster_evidence_retention_valid is missing",
  ]);
});

test("0030 referral codes require the table, primary key, and exact runner uniqueness", () => {
  const { tables, columns, constraints, indexes } = currentSchema();
  assert.deepEqual(schemaFailures(
    tables.filter(({ table_name }) => table_name !== "runner_referral_codes"),
    columns,
    constraints,
    indexes,
  ), ["0030 table public.runner_referral_codes is missing"]);

  assert.deepEqual(schemaFailures(
    tables,
    columns,
    constraints.filter(({ constraint_name }) => constraint_name !== "runner_referral_codes_pkey"),
    indexes,
  ), ["0030 constraint public.runner_referral_codes.runner_referral_codes_pkey is missing"]);

  assert.deepEqual(schemaFailures(tables, columns, constraints, []), [
    "0030 unique index public.runner_referral_codes.runner_referral_codes_pkey is missing",
    "0030 unique index public.runner_referral_codes.runner_referral_code_runner_unique is missing",
    "0031 unique index public.face_auth_jobs.face_auth_jobs_one_pending_participant is missing",
    "0034 unique index public.shop_item_dictionary.shop_item_dictionary_normalized_name_unique is missing",
  ]);

  const nonUnique = indexes.map((row) => row.index_name === "runner_referral_code_runner_unique" ? { ...row, is_unique: false } : row);
  assert.deepEqual(schemaFailures(tables, columns, constraints, nonUnique), [
    "0030 index public.runner_referral_codes.runner_referral_code_runner_unique is not unique",
  ]);

  const wrongColumns = indexes.map((row) => row.index_name === "runner_referral_code_runner_unique" ? { ...row, columns: ["code"] } : row);
  assert.deepEqual(schemaFailures(tables, columns, constraints, wrongColumns), [
    "0030 unique index public.runner_referral_codes.runner_referral_code_runner_unique must cover exactly (runner_id)",
  ]);
});

test("0031 requires provider user ids and the partial pending-job unique index", () => {
  const { tables, columns, constraints, indexes } = currentSchema();
  assert.deepEqual(schemaFailures(tables, columns, constraints, indexes), []);
  assert.deepEqual(schemaFailures(
    tables,
    columns.filter(({ table_name, column_name }) => !(table_name === "face_auth_jobs" && column_name === "provider_user_id")),
    constraints,
    indexes,
  ), ["0031 column public.face_auth_jobs.provider_user_id is missing"]);
  assert.deepEqual(schemaFailures(tables, columns, constraints,
    indexes.map((row) => row.index_name === "face_auth_jobs_one_pending_participant" ? { ...row, is_unique: false } : row),
  ), ["0031 index public.face_auth_jobs.face_auth_jobs_one_pending_participant is not unique"]);
  assert.deepEqual(schemaFailures(tables, columns, constraints,
    indexes.map((row) => row.index_name === "face_auth_jobs_one_pending_participant" ? { ...row, predicate: null } : row),
  ), ["0031 unique index public.face_auth_jobs.face_auth_jobs_one_pending_participant must be partial to pending jobs"]);
});

test("legacy Settlement mode checks without expired are NO-GO", () => {
  const { tables, columns, constraints, indexes } = currentSchema();
  const legacy = constraints.map((row) => row.constraint_name === "settlement_records_mode_valid"
    ? { ...row, definition: "CHECK (mode IN ('completed', 'aborted', 'disputed'))" }
    : row);
  assert.deepEqual(schemaFailures(tables, columns, legacy, indexes), [
    "0029 constraint public.settlement_records.settlement_records_mode_valid does not allow expired Settlement mode",
  ]);

  const missing = constraints.filter(({ constraint_name }) => constraint_name !== "settlement_records_mode_valid");
  assert.deepEqual(schemaFailures(tables, columns, missing, indexes), [
    "0029 constraint public.settlement_records.settlement_records_mode_valid is missing",
  ]);
});
