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

async function setup(stepObserver?: (step: string) => void) {
  const directory = await mkdtemp(join(tmpdir(), "sec-quarantine-"));
  const database = openSqliteDatabase(join(directory, "store.sqlite"));
  databases.push(database);
  migrateDatabase(database);
  return {
    database,
    store: new SqliteSecIngestionStore(database, stepObserver),
  };
}

const quarantine = {
  quarantineRecordId: "quarantine-1",
  sourceId: "sec_edgar",
  deliveryEndpointId: "sec_submissions",
  attemptedIdentity: {
    sourceId: "sec_edgar",
    scopeKey: "0000320193",
    canonicalExternalId: "0000320193-26-000001",
  },
  reasonCodes: ["MISSING_PUBLICATION_TIME"],
  classification: "schema" as const,
  safeDiagnosticReference: "sha256:safe",
  connectorVersion: "0.1.0",
  ruleVersion: "mapping-v1",
  firstObservedAt: "2026-08-11T17:45:05.000Z",
  quarantinedAt: "2026-08-11T17:45:07.000Z",
  attemptCount: 1,
  replayState: "available" as const,
};

const replayRow: SecFilingRow = {
  cik: "0000320193",
  subjectCik: "0000320193",
  submittingCik: "0000320193",
  issuerName: "Apple Inc.",
  accessionNumber: "0000320193-26-000001",
  filingDate: "2026-08-11",
  reportDate: null,
  acceptanceDateTime: "2026-08-11T17:45:00.000Z",
  act: "34",
  form: "8-K",
  fileNumber: null,
  filmNumber: null,
  items: null,
  size: 100,
  isXbrl: false,
  isInlineXbrl: false,
  primaryDocument: "aapl-8k.htm",
  primaryDocumentDescription: "FORM 8-K",
  rawRowFingerprint: `sha256:${"a".repeat(64)}`,
  rawMetadata: {},
};

function mappedReplay() {
  const result = mapSecFiling({
    row: replayRow,
    issuer: {
      cik: replayRow.cik,
      name: replayRow.issuerName,
      entityType: null,
      sic: null,
      sicDescription: null,
      tickers: ["AAPL"],
      exchanges: ["Nasdaq"],
    },
    discoveryReceipt: {
      receiptId: "receipt-replay",
      sourceId: "sec_edgar",
      cik: replayRow.cik,
      accessionNumber: replayRow.accessionNumber,
      firstObservedAt: quarantine.firstObservedAt,
    },
    retrievedAt: "2026-08-12T00:00:00.000Z",
    deliveryEndpointId: "sec_submissions",
    discoveryStrategy: "per_cik_submissions",
    rightsPolicySnapshotId: "rights:sec:v1",
    connectorVersion: "0.1.0",
  });
  if (result.kind !== "mapped") throw new Error("Expected mapped replay");
  return result;
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("SEC quarantine and reconsideration", () => {
  it("persists quarantine and stable ledger identity atomically and replay is idempotent", async () => {
    const { database, store } = await setup();
    store.persistQuarantinedFiling({
      record: quarantine,
      cik: "0000320193",
      accessionNumber: "0000320193-26-000001",
      exactForm: "8-K",
      contentFingerprint: "sha256:row",
    });
    store.persistQuarantinedFiling({
      record: quarantine,
      cik: "0000320193",
      accessionNumber: "0000320193-26-000001",
      exactForm: "8-K",
      contentFingerprint: "sha256:row",
    });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM quarantine_records",
      ),
    ).toEqual({ count: 1 });
    expect(
      database.get<{ decision: string }>(
        "SELECT decision FROM sec_accession_ledger",
      ),
    ).toEqual({ decision: "quarantined" });
  });

  it("can replay a quarantined accession into one accepted canonical item", async () => {
    const { database, store } = await setup();
    store.persistQuarantinedFiling({
      record: quarantine,
      cik: replayRow.cik,
      accessionNumber: replayRow.accessionNumber,
      exactForm: replayRow.form,
      contentFingerprint: "sha256:old-row",
    });
    expect(store.persistAcceptedFiling(mappedReplay())).toEqual({
      decision: "accepted",
      versionNumber: 1,
    });
    expect(store.persistAcceptedFiling(mappedReplay()).decision).toBe(
      "unchanged",
    );
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_items",
      ),
    ).toEqual({ count: 1 });
    expect(
      database.get<{ decision: string }>(
        "SELECT decision FROM sec_accession_ledger",
      ),
    ).toEqual({ decision: "unchanged" });
  });

  it("rolls back quarantine and ledger together", async () => {
    const { database, store } = await setup((step) => {
      if (step === "quarantine_ledger") throw new Error("injected");
    });
    expect(() =>
      store.persistQuarantinedFiling({
        record: quarantine,
        cik: "0000320193",
        accessionNumber: "0000320193-26-000001",
        exactForm: "8-K",
        contentFingerprint: "sha256:row",
      }),
    ).toThrow("injected");
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM quarantine_records",
      ),
    ).toEqual({ count: 0 });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM sec_accession_ledger",
      ),
    ).toEqual({ count: 0 });
  });

  it("reconsiders filtered forms only when the allowlist fingerprint changes", async () => {
    const { store } = await setup();
    store.persistFilteredFiling({
      sourceId: "sec_edgar",
      cik: "0000320193",
      accessionNumber: "0000320193-26-000001",
      exactForm: "8-K/A",
      contentFingerprint: "sha256:row",
      allowlistFingerprint: "sha256:old",
      observedAt: "2026-08-11T17:45:05.000Z",
    });
    expect(
      store.shouldReconsiderFilteredFiling(
        {
          sourceId: "sec_edgar",
          cik: "0000320193",
          accessionNumber: "0000320193-26-000001",
        },
        "sha256:old",
      ),
    ).toBe(false);
    expect(
      store.shouldReconsiderFilteredFiling(
        {
          sourceId: "sec_edgar",
          cik: "0000320193",
          accessionNumber: "0000320193-26-000001",
        },
        "sha256:new",
      ),
    ).toBe(true);
    expect(store.persistAcceptedFiling(mappedReplay()).decision).toBe(
      "accepted",
    );
  });
});
