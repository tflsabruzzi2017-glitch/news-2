import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { FedArtifactMappingResult } from "../../packages/connectors/government-official/federal-reserve/src/mapper.js";
import {
  SqliteFedIngestionStore,
  type AcceptedFedArtifact,
  type FedDiscoveryReceiptCandidate,
} from "../../packages/infrastructure/src/sqlite/fed-ingestion-store.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import {
  mappedFedCalendarArtifact,
  mappedFedStatement,
} from "../helpers/fed-artifact-fixtures.js";

const databases: SqliteDatabase[] = [];

async function setup(stepObserver: (step: string) => void = () => undefined) {
  const directory = await mkdtemp(join(tmpdir(), "fed-persistence-"));
  const database = openSqliteDatabase(join(directory, "persistence.sqlite"));
  databases.push(database);
  migrateDatabase(database);
  return {
    database,
    store: new SqliteFedIngestionStore(database, stepObserver),
  };
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("Federal Reserve canonical and provider persistence", () => {
  it("atomically persists one accepted artifact with every approved record", async () => {
    const { database, store } = await setup();
    const mapped = mappedFedStatement();
    const result = store.persistAcceptedArtifact(accepted(mapped));

    expect(result).toMatchObject({ decision: "accepted", versionNumber: 1 });
    expect(counts(database)).toEqual({
      receipts: 1,
      items: 1,
      versions: 1,
      observations: 1,
      evidence: 2,
      metadata: 1,
      representations: 2,
      ledger: 1,
    });
    expect(
      database.get<{
        readonly rights_policy_snapshot_id: string;
        readonly current_version_id: string;
      }>(
        "SELECT rights_policy_snapshot_id, current_version_id FROM source_items",
      ),
    ).toEqual({
      rights_policy_snapshot_id: "rights:federal-reserve:v1",
      current_version_id: mapped.sourceItemVersion.sourceItemVersionId,
    });
    expect(store.findArtifactLedger(key(mapped))).toMatchObject({
      latestOutcome: "accepted",
      sourceItemId: mapped.sourceItem.sourceItemId,
    });
  });

  it.each([
    "receipt",
    "source_item",
    "version",
    "observation",
    "metadata",
    "representations",
    "evidence",
    "ledger",
    "current_item",
  ])(
    "rolls back every artifact record when injected failure occurs after %s",
    async (step) => {
      const { database, store } = await setup((current) => {
        if (current === step) throw new Error(`injected:${step}`);
      });
      expect(() =>
        store.persistAcceptedArtifact(accepted(mappedFedStatement())),
      ).toThrow(`injected:${step}`);
      expect(counts(database)).toEqual({
        receipts: 0,
        items: 0,
        versions: 0,
        observations: 0,
        evidence: 0,
        metadata: 0,
        representations: 0,
        ledger: 0,
      });
    },
  );

  it("records unchanged observations without creating a duplicate version", async () => {
    const { database, store } = await setup();
    const first = mappedFedStatement({
      retrievedAt: "2026-08-25T02:30:00.000Z",
    });
    const repeated = mappedFedStatement({
      retrievedAt: "2026-08-26T02:30:00.000Z",
    });
    expect(store.persistAcceptedArtifact(accepted(first)).decision).toBe(
      "accepted",
    );
    expect(store.persistAcceptedArtifact(accepted(repeated)).decision).toBe(
      "unchanged",
    );
    expect(count(database, "source_item_versions")).toBe(1);
    expect(count(database, "source_item_observations")).toBe(2);
    expect(store.findArtifactLedger(key(first))).toMatchObject({
      latestOutcome: "unchanged",
      lastObservedAt: "2026-08-26T02:30:00.000Z",
    });
  });

  it("versions stronger publication evidence under one SourceItem", async () => {
    const { database, store } = await setup();
    const rssAndCalendar = mappedFedStatement({
      includePageEvidence: false,
      retrievedAt: "2026-07-29T18:00:02.000Z",
    });
    const withPage = mappedFedStatement({
      includePageEvidence: true,
      retrievedAt: "2026-08-25T02:30:00.000Z",
    });
    expect(rssAndCalendar.sourceItem.publishedAt?.origin).toBe(
      "fed_rss_pub_date",
    );
    expect(withPage.sourceItem.publishedAt?.origin).toBe(
      "fed_artifact_page_release_datetime",
    );
    store.persistAcceptedArtifact(accepted(rssAndCalendar));
    expect(store.persistAcceptedArtifact(accepted(withPage))).toMatchObject({
      decision: "versioned",
      versionNumber: 2,
    });
    expect(count(database, "source_items")).toBe(1);
    expect(count(database, "source_item_versions")).toBe(2);
    expect(
      database.all<{ readonly publication_time_origin: string }>(
        "SELECT publication_time_origin FROM source_item_versions ORDER BY version_number",
      ),
    ).toEqual([
      { publication_time_origin: "fed_rss_pub_date" },
      { publication_time_origin: "fed_artifact_page_release_datetime" },
    ]);
  });

  it("reconciles canonical first_seen_at to the earliest receipt and never later", async () => {
    const { database, store } = await setup();
    const later = mappedFedStatement({
      firstSeenAt: "2026-08-25T00:00:05.000Z",
      retrievedAt: "2026-08-25T02:30:00.000Z",
    });
    const earlier = mappedFedStatement({
      firstSeenAt: "2026-08-25T00:00:00.000Z",
      retrievedAt: "2026-08-26T02:30:00.000Z",
    });
    store.persistAcceptedArtifact(accepted(later));
    store.persistAcceptedArtifact(accepted(earlier));
    store.persistAcceptedArtifact(
      accepted(
        mappedFedStatement({
          firstSeenAt: "2026-08-25T00:00:10.000Z",
          retrievedAt: "2026-08-27T02:30:00.000Z",
        }),
      ),
    );
    expect(
      database.get<{ readonly first_seen_at: string }>(
        "SELECT first_seen_at FROM source_items",
      ),
    ).toEqual({ first_seen_at: "2026-08-25T00:00:00.000Z" });
  });

  it("keeps explicit HTML/PDF representations on one item and one receipt", async () => {
    const { database, store } = await setup();
    const mapped = mappedFedStatement();
    expect(mapped.representations.map(({ format }) => format)).toEqual([
      "html",
      "pdf",
    ]);
    store.persistAcceptedArtifact(accepted(mapped));
    expect(count(database, "source_items")).toBe(1);
    expect(count(database, "fed_discovery_receipts")).toBe(1);
    expect(count(database, "fed_artifact_representations")).toBe(2);
  });

  it("keeps same-type FOMC artifacts distinct only by official discriminator", async () => {
    const { database, store } = await setup();
    const opening = mappedFedCalendarArtifact(
      "press_conference",
      "opening-materials",
    );
    const questions = mappedFedCalendarArtifact(
      "press_conference",
      "qa-materials",
    );
    expect(opening.sourceItem.canonicalExternalId).not.toBe(
      questions.sourceItem.canonicalExternalId,
    );
    store.persistAcceptedArtifact(accepted(opening));
    store.persistAcceptedArtifact(accepted(questions));
    expect(count(database, "source_items")).toBe(2);
    expect(count(database, "fed_discovery_receipts")).toBe(2);
  });

  it("supports accepted → versioned → unchanged as processing history", async () => {
    const { database, store } = await setup();
    const first = mappedFedStatement({ includePageEvidence: false });
    const improved = mappedFedStatement({ includePageEvidence: true });
    const repeated = mappedFedStatement({
      includePageEvidence: true,
      retrievedAt: "2026-08-26T02:30:00.000Z",
    });
    expect(store.persistAcceptedArtifact(accepted(first)).decision).toBe(
      "accepted",
    );
    expect(store.persistAcceptedArtifact(accepted(improved)).decision).toBe(
      "versioned",
    );
    expect(store.persistAcceptedArtifact(accepted(repeated)).decision).toBe(
      "unchanged",
    );
    expect(store.findArtifactLedger(key(first))?.latestOutcome).toBe(
      "unchanged",
    );
    expect(count(database, "source_item_versions")).toBe(2);
    expect(count(database, "source_item_observations")).toBe(3);
  });
});

function accepted(
  mapped: Extract<FedArtifactMappingResult, { readonly kind: "mapped" }>,
): AcceptedFedArtifact {
  return {
    receiptCandidate: receipt(mapped),
    sourceItem: mapped.sourceItem,
    sourceItemVersion: mapped.sourceItemVersion,
    observation: mapped.observation,
    entityEvidence: mapped.entityEvidence,
    fedMetadata: mapped.fedMetadata,
    representations: mapped.representations,
  };
}

function receipt(
  mapped: Extract<FedArtifactMappingResult, { readonly kind: "mapped" }>,
): FedDiscoveryReceiptCandidate {
  return {
    receiptId: `receipt-${mapped.sourceItem.sourceItemId}`,
    sourceId: mapped.sourceItem.sourceId,
    artifactExternalKey: mapped.fedMetadata.artifactExternalKey,
    identityBasis: mapped.fedMetadata.identityBasis,
    identityResolutionVersion: mapped.fedMetadata.identityResolutionVersion,
    identityResolutionFingerprint: "sha256:fixture-resolution",
    firstObservedAt: mapped.sourceItem.firstSeenAt,
  };
}

function key(
  mapped: Extract<FedArtifactMappingResult, { readonly kind: "mapped" }>,
) {
  return {
    sourceId: mapped.sourceItem.sourceId,
    artifactExternalKey: mapped.fedMetadata.artifactExternalKey,
  };
}

function count(database: SqliteDatabase, table: string): number {
  return (
    database.get<{ readonly count: number }>(
      `SELECT count(*) AS count FROM ${table}`,
    )?.count ?? -1
  );
}

function counts(database: SqliteDatabase) {
  return {
    receipts: count(database, "fed_discovery_receipts"),
    items: count(database, "source_items"),
    versions: count(database, "source_item_versions"),
    observations: count(database, "source_item_observations"),
    evidence: count(database, "entity_evidence"),
    metadata: count(database, "fed_artifact_metadata"),
    representations: count(database, "fed_artifact_representations"),
    ledger: count(database, "fed_artifact_ledger"),
  };
}
