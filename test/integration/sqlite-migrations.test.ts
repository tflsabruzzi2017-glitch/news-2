import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";

const databases: SqliteDatabase[] = [];

async function newDatabasePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "sec-edgar-migration-"));
  return join(directory, "ingestion.sqlite");
}

async function createMigratedDatabase(): Promise<SqliteDatabase> {
  const databasePath = await newDatabasePath();
  expect(existsSync(databasePath)).toBe(false);

  const database = openSqliteDatabase(databasePath);
  databases.push(database);
  migrateDatabase(database);

  expect(existsSync(databasePath)).toBe(true);
  return database;
}

afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close();
  }
});

describe("initial SEC EDGAR ingestion migration", () => {
  it("runs the committed migration CLI against a database at version zero", async () => {
    const databasePath = await newDatabasePath();
    const migrationCliPath = fileURLToPath(
      new URL(
        "../../packages/infrastructure/src/sqlite/migrate.ts",
        import.meta.url,
      ),
    );

    expect(existsSync(databasePath)).toBe(false);
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", migrationCliPath, "--database", databasePath],
      { encoding: "utf8" },
    );

    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(databasePath)).toBe(true);

    const database = openSqliteDatabase(databasePath);
    databases.push(database);
    expect(
      database.all<{ readonly version: string }>(
        "SELECT version FROM schema_migrations ORDER BY version",
      ),
    ).toEqual([
      { version: "0001_sec_edgar_ingestion" },
      { version: "0002_federal_reserve_ingestion" },
      { version: "0003_bls_ingestion" },
    ]);
  });

  it("creates an empty database from committed migrations and configures SQLite", async () => {
    const database = await createMigratedDatabase();

    expect(database.pragmaValue<string>("journal_mode")).toBe("wal");
    expect(database.pragmaValue<number>("foreign_keys")).toBe(1);
    expect(database.pragmaValue<number>("busy_timeout")).toBe(5_000);
    expect(database.pragmaValue<string>("integrity_check")).toBe("ok");
    expect(database.pragmaRows("foreign_key_check")).toEqual([]);
  });

  it("creates every approved connector-facing table", async () => {
    const database = await createMigratedDatabase();
    const names = database
      .all<{
        readonly name: string;
      }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .map(({ name }) => name);

    expect(names).toEqual([
      "bls_discovery_receipts",
      "bls_release_ledger",
      "bls_release_metadata",
      "bls_release_representations",
      "bls_scope_health",
      "connector_checkpoints",
      "connector_circuit_breakers",
      "connector_poll_runs",
      "connector_rate_state",
      "dead_letter_jobs",
      "entity_evidence",
      "fed_artifact_ledger",
      "fed_artifact_metadata",
      "fed_artifact_representations",
      "fed_discovery_receipts",
      "fed_endpoint_health",
      "fed_filter_decisions",
      "quarantine_records",
      "schema_migrations",
      "sec_accession_ledger",
      "sec_cik_health",
      "sec_discovery_receipts",
      "sec_filing_metadata",
      "source_item_observations",
      "source_item_versions",
      "source_items",
    ]);
  });

  it("is idempotent and records the committed migration once", async () => {
    const database = await createMigratedDatabase();

    migrateDatabase(database);

    expect(
      database.all<{ readonly version: string }>(
        "SELECT version FROM schema_migrations ORDER BY version",
      ),
    ).toEqual([
      { version: "0001_sec_edgar_ingestion" },
      { version: "0002_federal_reserve_ingestion" },
      { version: "0003_bls_ingestion" },
    ]);
  });

  it("enforces unique discovery and accession-ledger identities", async () => {
    const database = await createMigratedDatabase();
    const identity = {
      sourceId: "sec_edgar",
      cik: "0000320193",
      accessionNumber: "0000320193-26-000001",
    };

    database.run(
      `INSERT INTO sec_discovery_receipts
       (receipt_id, source_id, cik, accession_number, first_observed_at)
       VALUES (?, ?, ?, ?, ?)`,
      [
        "receipt-1",
        identity.sourceId,
        identity.cik,
        identity.accessionNumber,
        "2026-08-12T12:00:00.000Z",
      ],
    );
    expect(() =>
      database.run(
        `INSERT INTO sec_discovery_receipts
         (receipt_id, source_id, cik, accession_number, first_observed_at)
         VALUES (?, ?, ?, ?, ?)`,
        [
          "receipt-2",
          identity.sourceId,
          identity.cik,
          identity.accessionNumber,
          "2026-08-12T12:00:01.000Z",
        ],
      ),
    ).toThrow();

    database.run(
      `INSERT INTO sec_accession_ledger
       (source_id, cik, accession_number, decision, source_item_id,
        content_fingerprint, first_observed_at, last_observed_at)
       VALUES (?, ?, ?, 'filtered_form', NULL, ?, ?, ?)`,
      [
        identity.sourceId,
        identity.cik,
        identity.accessionNumber,
        "fingerprint-1",
        "2026-08-12T12:00:00.000Z",
        "2026-08-12T12:00:00.000Z",
      ],
    );
    expect(() =>
      database.run(
        `INSERT INTO sec_accession_ledger
         (source_id, cik, accession_number, decision, source_item_id,
          content_fingerprint, first_observed_at, last_observed_at)
         VALUES (?, ?, ?, 'filtered_form', NULL, ?, ?, ?)`,
        [
          identity.sourceId,
          identity.cik,
          identity.accessionNumber,
          "fingerprint-2",
          "2026-08-12T12:00:01.000Z",
          "2026-08-12T12:00:01.000Z",
        ],
      ),
    ).toThrow();
  });

  it("allows discovery time to move earlier but rejects moving it later", async () => {
    const database = await createMigratedDatabase();
    database.run(
      `INSERT INTO sec_discovery_receipts
       (receipt_id, source_id, cik, accession_number, first_observed_at)
       VALUES ('receipt-1', 'sec_edgar', '0000320193',
               '0000320193-26-000001', '2026-08-12T12:00:01.000Z')`,
    );

    database.run(
      `UPDATE sec_discovery_receipts
       SET first_observed_at = '2026-08-12T12:00:00.000Z'
       WHERE receipt_id = 'receipt-1'`,
    );

    expect(() =>
      database.run(
        `UPDATE sec_discovery_receipts
         SET first_observed_at = '2026-08-12T12:00:02.000Z'
         WHERE receipt_id = 'receipt-1'`,
      ),
    ).toThrow(/first_observed_at cannot move later/);
    expect(
      database.get<{ readonly first_observed_at: string }>(
        "SELECT first_observed_at FROM sec_discovery_receipts WHERE receipt_id = ?",
        ["receipt-1"],
      ),
    ).toEqual({ first_observed_at: "2026-08-12T12:00:00.000Z" });
  });

  it("prevents accepted ledger state without a canonical source item", async () => {
    const database = await createMigratedDatabase();

    expect(() =>
      database.run(
        `INSERT INTO sec_accession_ledger
         (source_id, cik, accession_number, decision, source_item_id,
          content_fingerprint, first_observed_at, last_observed_at)
         VALUES ('sec_edgar', '0000320193', '0000320193-26-000001',
                 'accepted', NULL, 'fingerprint', ?, ?)`,
        ["2026-08-12T12:00:00.000Z", "2026-08-12T12:00:00.000Z"],
      ),
    ).toThrow();

    expect(() =>
      database.run(
        `INSERT INTO sec_accession_ledger
         (source_id, cik, accession_number, decision, source_item_id,
          content_fingerprint, first_observed_at, last_observed_at)
         VALUES ('sec_edgar', '0000320193', '0000320193-26-000001',
                 'accepted', 'missing-item', 'fingerprint', ?, ?)`,
        ["2026-08-12T12:00:00.000Z", "2026-08-12T12:00:00.000Z"],
      ),
    ).toThrow();
  });

  it("allows only one SEC metadata record per source-item version", async () => {
    const database = await createMigratedDatabase();
    insertMinimalSourceItemAndVersion(database);

    database.run(
      `INSERT INTO sec_filing_metadata
       (sec_filing_metadata_id, source_item_version_id, cik, accession_number,
        filing_form, raw_row_fingerprint)
       VALUES ('metadata-1', 'version-1', '0000320193',
               '0000320193-26-000001', '8-K', 'raw-1')`,
    );

    expect(() =>
      database.run(
        `INSERT INTO sec_filing_metadata
         (sec_filing_metadata_id, source_item_version_id, cik, accession_number,
          filing_form, raw_row_fingerprint)
         VALUES ('metadata-2', 'version-1', '0000320193',
                 '0000320193-26-000001', '8-K', 'raw-2')`,
      ),
    ).toThrow();
  });

  it("allows checkpoints to reference only completed poll runs", async () => {
    const database = await createMigratedDatabase();
    database.run(
      `INSERT INTO connector_poll_runs
       (poll_run_id, source_id, discovery_strategy, scope_key, status, started_at)
       VALUES ('run-active', 'sec_edgar', 'per_cik_submissions',
               '0000320193', 'processing', ?)`,
      ["2026-08-12T12:00:00.000Z"],
    );

    expect(() => insertCheckpoint(database, "run-active")).toThrow();

    database.run(
      `INSERT INTO connector_poll_runs
       (poll_run_id, source_id, discovery_strategy, scope_key, status,
        started_at, completed_at)
       VALUES ('run-complete', 'sec_edgar', 'per_cik_submissions',
               '0000320193', 'completed', ?, ?)`,
      ["2026-08-12T12:00:00.000Z", "2026-08-12T12:00:01.000Z"],
    );
    insertCheckpoint(database, "run-complete");

    expect(
      database.get<{ readonly last_complete_run_id: string }>(
        "SELECT last_complete_run_id FROM connector_checkpoints",
      ),
    ).toEqual({ last_complete_run_id: "run-complete" });
  });
});

function insertMinimalSourceItemAndVersion(database: SqliteDatabase): void {
  database.run(
    `INSERT INTO source_items
     (source_item_id, source_id, source_url, first_seen_at, retrieved_at,
      rights_policy_snapshot_id, content_fingerprint, canonical_url_fingerprint,
      processing_state)
     VALUES ('item-1', 'sec_edgar', 'https://www.sec.gov/example', ?, ?,
             'rights-1', 'content-1', 'url-1', 'accepted')`,
    ["2026-08-12T12:00:00.000Z", "2026-08-12T12:00:01.000Z"],
  );
  database.run(
    `INSERT INTO source_item_versions
     (source_item_version_id, source_item_id, version_number, created_at,
      content_fingerprint)
     VALUES ('version-1', 'item-1', 1, ?, 'content-1')`,
    ["2026-08-12T12:00:01.000Z"],
  );
}

function insertCheckpoint(database: SqliteDatabase, runId: string): void {
  database.run(
    `INSERT INTO connector_checkpoints
     (source_id, discovery_strategy, scope_key, cursor_version, cursor_payload,
      last_complete_run_id, last_complete_run_status, updated_at)
     VALUES ('sec_edgar', 'per_cik_submissions', '0000320193', 1, '{}',
             ?, 'completed', ?)`,
    [runId, "2026-08-12T12:00:02.000Z"],
  );
}
