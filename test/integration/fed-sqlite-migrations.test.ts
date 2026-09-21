import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  migrateDatabase,
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/index.js";

const databases: SqliteDatabase[] = [];

async function createFromZero(): Promise<SqliteDatabase> {
  const directory = await mkdtemp(join(tmpdir(), "fed-migration-zero-"));
  const path = join(directory, "ingestion.sqlite");
  expect(existsSync(path)).toBe(false);
  const database = openSqliteDatabase(path);
  databases.push(database);
  migrateDatabase(database);
  expect(existsSync(path)).toBe(true);
  return database;
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("Federal Reserve ingestion migration", () => {
  it("applies SEC 0001 then Fed 0002 from a nonexistent database and is repeatable", async () => {
    const database = await createFromZero();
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
    expect(database.pragmaRows("foreign_key_check")).toEqual([]);
    expect(database.pragmaValue<string>("integrity_check")).toBe("ok");
  });

  it("adds only the approved Fed-specific tables", async () => {
    const database = await createFromZero();
    const fedTables = database
      .all<{
        readonly name: string;
      }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'fed_%' ORDER BY name",
      )
      .map(({ name }) => name);

    expect(fedTables).toEqual([
      "fed_artifact_ledger",
      "fed_artifact_metadata",
      "fed_artifact_representations",
      "fed_discovery_receipts",
      "fed_endpoint_health",
      "fed_filter_decisions",
    ]);
    const allTables = database
      .all<{
        readonly name: string;
      }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .map(({ name }) => name);
    expect(allTables).not.toEqual(
      expect.arrayContaining([
        "fed_meetings",
        "tickers",
        "event_clusters",
        "provider_metadata",
      ]),
    );

    const indexes = database
      .all<{
        readonly name: string;
      }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'fed_%' ORDER BY name",
      )
      .map(({ name }) => name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "fed_artifact_ledger_source_item",
        "fed_artifact_metadata_artifact",
        "fed_endpoint_health_due",
        "fed_filter_decisions_replay",
      ]),
    );
  });

  it("enforces one resolved stable-key receipt per source and artifact", async () => {
    const database = await createFromZero();
    const insert = (receiptId: string, key: string, basis: string) =>
      database.run(
        `INSERT INTO fed_discovery_receipts
          (receipt_id, source_id, artifact_external_key, identity_basis,
           identity_resolution_version, identity_resolution_fingerprint,
           first_observed_at)
         VALUES (?, 'federal_reserve_board', ?, ?, 'fed-identity:v1',
                 'sha256:resolved', '2026-08-25T00:00:00.000Z')`,
        [receiptId, key, basis],
      );

    insert(
      "receipt-1",
      "fed:fomc:2026-07-28_2026-07-29:statement",
      "fomc_meeting_artifact",
    );
    expect(() =>
      insert(
        "receipt-2",
        "fed:fomc:2026-07-28_2026-07-29:statement",
        "fomc_meeting_artifact",
      ),
    ).toThrow(/UNIQUE/u);
    expect(() =>
      insert(
        "raw-rss",
        "https://www.federalreserve.gov/raw-rss-guid",
        "official_identifier",
      ),
    ).toThrow(/CHECK/u);
    expect(() => insert("raw-basis", "fed:raw:rss-guid", "rss_guid")).toThrow(
      /CHECK/u,
    );

    const columns = database
      .all<{
        readonly name: string;
      }>("PRAGMA table_info(fed_discovery_receipts)")
      .map(({ name }) => name);
    expect(columns).not.toEqual(
      expect.arrayContaining([
        "rss_guid",
        "calendar_url",
        "delivery_channel_id",
      ]),
    );

    database.run(
      `UPDATE fed_discovery_receipts
       SET first_observed_at = '2026-08-24T23:59:59.000Z'
       WHERE receipt_id = 'receipt-1'`,
    );
    expect(() =>
      database.run(
        `UPDATE fed_discovery_receipts
         SET first_observed_at = '2026-08-25T00:00:01.000Z'
         WHERE receipt_id = 'receipt-1'`,
      ),
    ).toThrow(/cannot move later/u);
    expect(() =>
      database.run(
        `UPDATE fed_discovery_receipts
         SET artifact_external_key = 'fed:changed'
         WHERE receipt_id = 'receipt-1'`,
      ),
    ).toThrow(/identity is immutable/u);
  });

  it("enforces strict outcomes, filter evidence, and representation uniqueness", async () => {
    const database = await createFromZero();
    insertReceipt(database);

    expect(() =>
      database.run(
        `INSERT INTO fed_artifact_ledger
          (source_id, artifact_external_key, latest_outcome, source_item_id,
           content_fingerprint, first_observed_at, last_observed_at)
         VALUES ('federal_reserve_board', ?, 'important', NULL, 'sha256:x', ?, ?)`,
        [key, observedAt, observedAt],
      ),
    ).toThrow(/CHECK/u);

    expect(() =>
      database.run(
        `INSERT INTO fed_filter_decisions
          (filter_decision_id, source_id, artifact_external_key, scope_key,
           official_url, filter_reason, ruleset_version, ruleset_fingerprint,
           configuration_fingerprint, raw_metadata_reference,
           first_observed_at, last_observed_at, replay_state)
         VALUES ('filter-1', 'federal_reserve_board', ?, 'press_other',
                 '', '', '', '', '', '', ?, ?, 'available')`,
        [key, observedAt, observedAt],
      ),
    ).toThrow(/CHECK/u);

    insertSourceItemAndVersion(database);
    const representationSql = `INSERT INTO fed_artifact_representations
      (representation_id, source_item_version_id, official_url, format,
       media_type, representation_role, relationship_origin, discovered_via,
       retrieval_policy)
      VALUES (?, 'fed-version-1', ?, 'html', 'text/html', 'primary',
              'fed_rss_link', 'rss', 'metadata_html_only')`;
    database.run(representationSql, ["representation-1", officialUrl]);
    expect(() =>
      database.run(representationSql, ["representation-2", officialUrl]),
    ).toThrow(/UNIQUE/u);
  });

  it("retains checkpoint linkage and leaves the existing SEC schema operational", async () => {
    const database = await createFromZero();
    const healthForeignKeys = database.all<{ readonly table: string }>(
      "PRAGMA foreign_key_list(fed_endpoint_health)",
    );
    expect(healthForeignKeys).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: "connector_poll_runs" }),
      ]),
    );

    database.run(
      `INSERT INTO sec_discovery_receipts
        (receipt_id, source_id, cik, accession_number, first_observed_at)
       VALUES ('sec-receipt', 'sec_edgar', '0000320193',
               '0000320193-26-000001', ?)`,
      [observedAt],
    );
    expect(
      database.get<{ readonly count: number }>(
        "SELECT count(*) AS count FROM sec_discovery_receipts",
      ),
    ).toEqual({ count: 1 });
  });
});

const key = "fed:fomc:2026-07-28_2026-07-29:statement";
const observedAt = "2026-08-25T00:00:00.000Z";
const officialUrl =
  "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260729a.htm";

function insertReceipt(database: SqliteDatabase): void {
  database.run(
    `INSERT INTO fed_discovery_receipts
      (receipt_id, source_id, artifact_external_key, identity_basis,
       identity_resolution_version, identity_resolution_fingerprint,
       first_observed_at)
     VALUES ('fed-receipt-1', 'federal_reserve_board', ?,
             'fomc_meeting_artifact', 'fed-identity:v1', 'sha256:resolved', ?)`,
    [key, observedAt],
  );
}

function insertSourceItemAndVersion(database: SqliteDatabase): void {
  database.run(
    `INSERT INTO source_items
      (source_item_id, source_id, source_url, first_seen_at, retrieved_at,
       rights_policy_snapshot_id, content_fingerprint,
       canonical_url_fingerprint, processing_state)
     VALUES ('fed-item-1', 'federal_reserve_board', ?, ?, ?, 'rights:fed:v1',
             'sha256:content', 'sha256:url', 'accepted')`,
    [officialUrl, observedAt, observedAt],
  );
  database.run(
    `INSERT INTO source_item_versions
      (source_item_version_id, source_item_id, version_number, created_at,
       content_fingerprint)
     VALUES ('fed-version-1', 'fed-item-1', 1, ?, 'sha256:content')`,
    [observedAt],
  );
}
