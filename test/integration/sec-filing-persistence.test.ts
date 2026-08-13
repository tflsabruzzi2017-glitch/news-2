import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { mapSecFiling } from "../../packages/connectors/government-official/sec-edgar/src/mapper.js";
import type { SecFilingRow } from "../../packages/connectors/government-official/sec-edgar/src/types.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { SqliteSecIngestionStore } from "../../packages/infrastructure/src/sqlite/sec-ingestion-store.js";

const databases: SqliteDatabase[] = [];

const baseRow: SecFilingRow = {
  cik: "0000320193",
  subjectCik: "0000320193",
  submittingCik: "0000320193",
  issuerName: "Apple Inc.",
  accessionNumber: "0000320193-26-000001",
  filingDate: "2026-08-11",
  reportDate: "2026-06-30",
  acceptanceDateTime: "2026-08-11T17:45:00.000Z",
  act: "34",
  form: "8-K",
  fileNumber: "001-36743",
  filmNumber: "261000001",
  items: "2.02,9.01",
  size: 12345,
  isXbrl: true,
  isInlineXbrl: true,
  primaryDocument: "aapl-20260811.htm",
  primaryDocumentDescription: "FORM 8-K",
  rawRowFingerprint: `sha256:${"a".repeat(64)}`,
  rawMetadata: {},
};

async function setup(stepObserver?: (step: string) => void) {
  const directory = await mkdtemp(join(tmpdir(), "sec-filing-store-"));
  const database = openSqliteDatabase(join(directory, "store.sqlite"));
  databases.push(database);
  migrateDatabase(database);
  return {
    database,
    store: new SqliteSecIngestionStore(database, stepObserver),
  };
}

function mapped(
  row: SecFilingRow = baseRow,
  firstObservedAt = "2026-08-11T17:45:05.000Z",
  retrievedAt = "2026-08-11T17:45:07.000Z",
) {
  const result = mapSecFiling({
    row,
    issuer: {
      cik: row.cik,
      name: row.issuerName,
      entityType: "operating",
      sic: "3571",
      sicDescription: "Electronic Computers",
      tickers: ["AAPL"],
      exchanges: ["Nasdaq"],
    },
    discoveryReceipt: {
      receiptId: "receipt-1",
      sourceId: "sec_edgar",
      cik: row.cik,
      accessionNumber: row.accessionNumber,
      firstObservedAt,
    },
    retrievedAt,
    deliveryEndpointId: "sec_submissions",
    discoveryStrategy: "per_cik_submissions",
    rightsPolicySnapshotId: "rights:sec:v1",
    connectorVersion: "0.1.0",
  });
  if (result.kind !== "mapped") throw new Error("Expected mapped filing");
  return result;
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("atomic SEC filing persistence", () => {
  it("persists the canonical bundle, SEC metadata, ledger, and evidence atomically", async () => {
    const { database, store } = await setup();
    const filing = mapped();

    expect(store.persistAcceptedFiling(filing)).toEqual({
      decision: "accepted",
      versionNumber: 1,
    });

    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_items",
      ),
    ).toEqual({ count: 1 });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_item_versions",
      ),
    ).toEqual({ count: 1 });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_item_observations",
      ),
    ).toEqual({ count: 1 });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM sec_filing_metadata",
      ),
    ).toEqual({ count: 1 });
    expect(
      database.get<{ issuer_metadata: string }>(
        "SELECT issuer_metadata FROM sec_filing_metadata",
      ),
    ).toEqual({
      issuer_metadata: JSON.stringify({
        cik: "0000320193",
        name: "Apple Inc.",
        entityType: "operating",
        sic: "3571",
        sicDescription: "Electronic Computers",
        tickers: ["AAPL"],
        exchanges: ["Nasdaq"],
        subjectCik: "0000320193",
        submittingCik: "0000320193",
      }),
    });
    expect(
      database.get<{ decision: string }>(
        "SELECT decision FROM sec_accession_ledger",
      ),
    ).toEqual({ decision: "accepted" });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM entity_evidence",
      ),
    ).toEqual({ count: 3 });
  });

  it("rolls back every accepted transaction step after injected failure", async () => {
    const steps = [
      "source_item",
      "version",
      "observation",
      "metadata",
      "evidence",
      "ledger",
    ];
    for (const failingStep of steps) {
      const { database, store } = await setup((step) => {
        if (step === failingStep) throw new Error(`injected:${step}`);
      });
      expect(() => store.persistAcceptedFiling(mapped())).toThrow(
        `injected:${failingStep}`,
      );
      for (const table of [
        "source_items",
        "source_item_versions",
        "source_item_observations",
        "sec_filing_metadata",
        "entity_evidence",
        "sec_accession_ledger",
      ]) {
        expect(
          database.get<{ count: number }>(
            `SELECT count(*) AS count FROM ${table}`,
          ),
        ).toEqual({ count: 0 });
      }
    }
  });

  it("is idempotent for unchanged content and versions changed content", async () => {
    const { database, store } = await setup();
    expect(store.persistAcceptedFiling(mapped()).decision).toBe("accepted");
    expect(store.persistAcceptedFiling(mapped()).decision).toBe("unchanged");

    const changed = mapped(
      {
        ...baseRow,
        items: "1.01,9.01",
        rawRowFingerprint: `sha256:${"b".repeat(64)}`,
      },
      undefined,
      "2026-08-11T18:00:00.000Z",
    );
    expect(store.persistAcceptedFiling(changed)).toEqual({
      decision: "versioned",
      versionNumber: 2,
    });
    expect(store.persistAcceptedFiling(changed).decision).toBe("unchanged");

    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_items",
      ),
    ).toEqual({ count: 1 });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_item_versions",
      ),
    ).toEqual({ count: 2 });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_item_observations",
      ),
    ).toEqual({ count: 2 });
    expect(
      database.get<{ updated_at: string | null }>(
        "SELECT updated_at FROM source_items",
      ),
    ).toEqual({ updated_at: null });
  });

  it("moves canonical first_seen_at earlier but never later", async () => {
    const { database, store } = await setup();
    store.persistAcceptedFiling(mapped());
    store.persistAcceptedFiling(mapped(baseRow, "2026-08-11T17:40:00.000Z"));
    store.persistAcceptedFiling(mapped(baseRow, "2026-08-11T19:00:00.000Z"));
    expect(
      database.get<{ first_seen_at: string }>(
        "SELECT first_seen_at FROM source_items",
      ),
    ).toEqual({ first_seen_at: "2026-08-11T17:40:00.000Z" });
  });
});
