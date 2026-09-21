import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  migrateDatabase,
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/index.js";

const migrationRoot = new URL(
  "../../packages/infrastructure/src/sqlite/migrations/",
  import.meta.url,
);
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("BLS-C-15 migration and schema audit", () => {
  it("migrates a nonexistent database through 0001, 0002, and 0003 repeatably", () => {
    const { database, path } = freshDatabase("zero");
    expect(path.endsWith("database.sqlite")).toBe(true);
    try {
      migrateDatabase(database);
      migrateDatabase(database);
      expectMigrationState(database);
    } finally {
      database.close();
    }
  });

  it("upgrades an existing SEC-only database through Fed and BLS", () => {
    const { database } = freshDatabase("sec-upgrade");
    try {
      establishMigrationBaseline(database, ["0001_sec_edgar_ingestion"]);
      expect(versions(database)).toEqual(["0001_sec_edgar_ingestion"]);
      migrateDatabase(database);
      expectMigrationState(database);
      expect(
        database.get(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='sec_filing_metadata'",
        ),
      ).toBeDefined();
    } finally {
      database.close();
    }
  });

  it("upgrades an existing Fed database through BLS without rewriting prior migrations", () => {
    const { database } = freshDatabase("fed-upgrade");
    try {
      establishMigrationBaseline(database, [
        "0001_sec_edgar_ingestion",
        "0002_federal_reserve_ingestion",
      ]);
      expect(versions(database)).toEqual([
        "0001_sec_edgar_ingestion",
        "0002_federal_reserve_ingestion",
      ]);
      migrateDatabase(database);
      expectMigrationState(database);
      expect(
        database.get(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='fed_artifact_metadata'",
        ),
      ).toBeDefined();
    } finally {
      database.close();
    }
  });

  it("matches the reviewed BLS-only columns, keys, triggers, indexes, and foreign keys", () => {
    const database = openSqliteDatabase(":memory:");
    try {
      migrateDatabase(database);
      expect(tableColumns(database, "bls_discovery_receipts")).toEqual([
        "receipt_id",
        "source_id",
        "release_external_key",
        "identity_basis",
        "identity_rule_version",
        "first_observed_at",
      ]);
      expect(tableColumns(database, "bls_release_ledger")).toEqual([
        "source_id",
        "release_external_key",
        "latest_outcome",
        "source_item_id",
        "content_fingerprint",
        "first_observed_at",
        "last_observed_at",
      ]);
      expect(tableColumns(database, "bls_release_metadata")).toEqual([
        "bls_release_metadata_id",
        "source_item_version_id",
        "source_id",
        "release_external_key",
        "program",
        "reference_period",
        "release_edition",
        "raw_usdl_values",
        "normalized_usdl",
        "identity_basis",
        "identity_rule_version",
        "identity_evidence_origins",
        "publication_evidence",
        "publication_evidence_url",
        "raw_metadata_references",
        "connector_version",
        "rights_policy_snapshot_id",
        "diagnostic_metadata_reference",
      ]);
      expect(tableColumns(database, "bls_release_representations")).toEqual([
        "representation_id",
        "source_item_version_id",
        "official_url",
        "format",
        "representation_role",
        "relationship_origin",
        "identity_authority",
        "retrieval_policy",
      ]);
      expect(
        database
          .all<{
            name: string;
          }>(
            "SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'bls_%' ORDER BY name",
          )
          .map(({ name }) => name),
      ).toEqual([
        "bls_discovery_receipts_first_observed_never_later",
        "bls_discovery_receipts_identity_immutable",
      ]);
      expect(
        database
          .all<{
            name: string;
          }>(
            "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'bls_%' ORDER BY name",
          )
          .map(({ name }) => name),
      ).toEqual([
        "bls_release_ledger_source_item",
        "bls_release_metadata_release",
        "bls_scope_health_due",
      ]);
      expect(
        database.pragmaRows("foreign_key_list(bls_release_metadata)"),
      ).toHaveLength(3);
      expect(database.pragmaRows("foreign_key_check")).toEqual([]);
      expect(database.pragmaValue("integrity_check")).toBe("ok");
    } finally {
      database.close();
    }
  });

  it("pins frozen SEC/Fed migrations and the reviewed BLS migration by hash", () => {
    expect(
      Object.fromEntries(
        [
          "0001_sec_edgar_ingestion.sql",
          "0002_federal_reserve_ingestion.sql",
          "0003_bls_ingestion.sql",
        ].map((name) => [name, migrationHash(name)]),
      ),
    ).toEqual({
      "0001_sec_edgar_ingestion.sql":
        "d0fab0dd490e54d7c87dabb6f0296bc237e9bffeec9cefdba218930b4cb8c80f",
      "0002_federal_reserve_ingestion.sql":
        "d4aea3e5e515b86ae007182292b06dc68aa0fb23b75c237c193efb1265998612",
      "0003_bls_ingestion.sql":
        "6ff8c651564addb262817c7cf3a45cb16ea4dcdac7cb63e0c88b6ff97da89915",
    });
  });
});

function freshDatabase(label: string): {
  readonly database: SqliteDatabase;
  readonly path: string;
} {
  const root = mkdtempSync(join(tmpdir(), `bls-stage-c-${label}-`));
  roots.push(root);
  const path = join(root, "database.sqlite");
  return { database: openSqliteDatabase(path), path };
}

function establishMigrationBaseline(
  database: SqliteDatabase,
  selected: readonly string[],
): void {
  database.exec(`
    CREATE TABLE schema_migrations (
      version TEXT PRIMARY KEY NOT NULL,
      applied_at TEXT NOT NULL
        CHECK (applied_at = strftime('%Y-%m-%dT%H:%M:%fZ', applied_at))
    ) STRICT;
  `);
  for (const version of selected) {
    database.exec(
      readFileSync(new URL(`${version}.sql`, migrationRoot), "utf8"),
    );
    database.run(
      "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
      [version, "2026-09-21T00:00:00.000Z"],
    );
  }
}

function expectMigrationState(database: SqliteDatabase): void {
  expect(versions(database)).toEqual([
    "0001_sec_edgar_ingestion",
    "0002_federal_reserve_ingestion",
    "0003_bls_ingestion",
  ]);
  expect(database.pragmaRows("foreign_key_check")).toEqual([]);
  expect(database.pragmaValue("integrity_check")).toBe("ok");
}

function versions(database: SqliteDatabase): readonly string[] {
  return database
    .all<{
      version: string;
    }>("SELECT version FROM schema_migrations ORDER BY version")
    .map(({ version }) => version);
}

function tableColumns(
  database: SqliteDatabase,
  table: string,
): readonly string[] {
  return database
    .pragmaRows(`table_info(${table})`)
    .map((row) => String(row.name));
}

function migrationHash(name: string): string {
  return createHash("sha256")
    .update(readFileSync(new URL(name, migrationRoot)))
    .digest("hex");
}
