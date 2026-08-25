import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { evaluateFedOtherAnnouncement } from "../../packages/connectors/government-official/federal-reserve/src/governance.js";
import type { FedArtifactMappingResult } from "../../packages/connectors/government-official/federal-reserve/src/mapper.js";
import {
  SqliteFedIngestionStore,
  type FilteredFedOtherArtifact,
} from "../../packages/infrastructure/src/sqlite/fed-ingestion-store.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { mappedFedOtherAnnouncement } from "../helpers/fed-artifact-fixtures.js";

const databases: SqliteDatabase[] = [];

async function setup(stepObserver: (step: string) => void = () => undefined) {
  const directory = await mkdtemp(join(tmpdir(), "fed-filter-"));
  const database = openSqliteDatabase(join(directory, "filter.sqlite"));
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

describe("Federal Reserve filtered Other decision persistence", () => {
  it("atomically persists receipt, ledger, and decision without a canonical item", async () => {
    const { database, store } = await setup();
    const input = filtered(mappedFedOtherAnnouncement());
    const stored = store.persistFilteredOtherAnnouncement(input);

    expect(stored).toMatchObject({
      filterReason: "no_approved_other_announcement_rule_match",
      rulesetFingerprint: "sha256:rules-v1",
      configurationFingerprint: "sha256:config-v1",
      replayState: "available",
    });
    expect(count(database, "fed_discovery_receipts")).toBe(1);
    expect(count(database, "fed_artifact_ledger")).toBe(1);
    expect(count(database, "fed_filter_decisions")).toBe(1);
    expect(count(database, "source_items")).toBe(0);
    expect(store.findArtifactLedger(input.receiptCandidate)).toMatchObject({
      latestOutcome: "filtered_other_announcement",
      sourceItemId: null,
    });
  });

  it("is idempotent and preserves the earliest and latest observations", async () => {
    const { database, store } = await setup();
    const initial = filtered(
      mappedFedOtherAnnouncement(),
      "2026-08-17T15:00:05.000Z",
    );
    const earlier = filtered(
      mappedFedOtherAnnouncement(),
      "2026-08-17T15:00:00.000Z",
    );
    const later = filtered(
      mappedFedOtherAnnouncement(),
      "2026-08-17T15:00:10.000Z",
    );
    store.persistFilteredOtherAnnouncement(initial);
    store.persistFilteredOtherAnnouncement(earlier);
    const stored = store.persistFilteredOtherAnnouncement(later);
    expect(count(database, "fed_filter_decisions")).toBe(1);
    expect(stored).toMatchObject({
      firstObservedAt: "2026-08-17T15:00:00.000Z",
      lastObservedAt: "2026-08-17T15:00:10.000Z",
    });
  });

  it("marks retained items for reconsideration when governance fingerprints change", async () => {
    const { store } = await setup();
    const input = filtered(mappedFedOtherAnnouncement());
    store.persistFilteredOtherAnnouncement(input);
    expect(
      store.shouldReconsiderFilteredOther(input.receiptCandidate, {
        rulesetFingerprint: "sha256:rules-v1",
        configurationFingerprint: "sha256:config-v1",
      }),
    ).toBe(false);
    expect(
      store.shouldReconsiderFilteredOther(input.receiptCandidate, {
        rulesetFingerprint: "sha256:rules-v2",
        configurationFingerprint: "sha256:config-v2",
      }),
    ).toBe(true);
  });

  it.each(["filter_receipt", "filter_decision", "filter_ledger"])(
    "rolls back filtered state after injected %s failure",
    async (step) => {
      const { database, store } = await setup((current) => {
        if (current === step) throw new Error(`injected:${step}`);
      });
      expect(() =>
        store.persistFilteredOtherAnnouncement(
          filtered(mappedFedOtherAnnouncement()),
        ),
      ).toThrow(`injected:${step}`);
      expect(count(database, "fed_discovery_receipts")).toBe(0);
      expect(count(database, "fed_filter_decisions")).toBe(0);
      expect(count(database, "fed_artifact_ledger")).toBe(0);
    },
  );
});

function filtered(
  mapped: Extract<FedArtifactMappingResult, { readonly kind: "mapped" }>,
  observedAt = mapped.sourceItem.firstSeenAt,
): FilteredFedOtherArtifact {
  const decision = evaluateFedOtherAnnouncement({
    artifact: mapped.artifact,
    evidence: {
      releaseSeries: null,
      officialCategory: mapped.artifact.rssCategory,
      officialTitle:
        mapped.artifact.headlineEvidence.kind === "present"
          ? mapped.artifact.headlineEvidence.value
          : null,
      officialSourcePath: new URL(mapped.sourceItem.sourceUrl).pathname,
    },
    ruleset: {
      version: "fed-other:v1",
      governanceReference: "source-registry:fed-other:v1",
      defaultDecision: "filter",
      rules: [
        {
          ruleId: "liquidity-only",
          evidenceType: "official_category",
          value: "Credit and Liquidity Programs and the Balance Sheet",
        },
      ],
      rulesetFingerprint: "sha256:rules-v1",
    },
    configurationFingerprint: "sha256:config-v1",
  });
  if (decision.kind !== "filtered_other_announcement") {
    throw new Error("Expected routine Other item to be filtered");
  }
  return {
    receiptCandidate: {
      receiptId: `receipt-${mapped.sourceItem.sourceItemId}`,
      sourceId: mapped.sourceItem.sourceId,
      artifactExternalKey: mapped.fedMetadata.artifactExternalKey,
      identityBasis: mapped.fedMetadata.identityBasis,
      identityResolutionVersion: mapped.fedMetadata.identityResolutionVersion,
      identityResolutionFingerprint: "sha256:filter-identity",
      firstObservedAt: observedAt,
    },
    decision,
    contentFingerprint: mapped.sourceItem.contentFingerprint,
    observedAt,
  };
}

function count(database: SqliteDatabase, table: string): number {
  return (
    database.get<{ readonly count: number }>(
      `SELECT count(*) AS count FROM ${table}`,
    )?.count ?? -1
  );
}
