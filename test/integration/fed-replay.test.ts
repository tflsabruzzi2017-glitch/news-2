import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  DeadLetterJob,
  QuarantineRecord,
} from "../../packages/contracts/src/index.js";
import { FedReplayService } from "../../packages/connectors/government-official/federal-reserve/src/replay.js";
import type { FedArtifactMappingResult } from "../../packages/connectors/government-official/federal-reserve/src/mapper.js";
import {
  SqliteFedIngestionStore,
  type AcceptedFedArtifact,
  type FilteredFedOtherArtifact,
} from "../../packages/infrastructure/src/sqlite/fed-ingestion-store.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { SqliteFedSchedulerStore } from "../../packages/infrastructure/src/sqlite/fed-scheduler-store.js";
import { evaluateFedOtherAnnouncement } from "../../packages/connectors/government-official/federal-reserve/src/governance.js";
import { mappedFedOtherAnnouncement } from "../helpers/fed-artifact-fixtures.js";

const databases: SqliteDatabase[] = [];

class FixedClock {
  public now(): string {
    return "2026-08-25T00:00:00.000Z";
  }
}

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "fed-replay-"));
  const database = openSqliteDatabase(join(directory, "replay.sqlite"));
  databases.push(database);
  migrateDatabase(database);
  return { database, store: new SqliteFedIngestionStore(database) };
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("Federal Reserve failure persistence and replay", () => {
  it("distinguishes resolved item quarantine from snapshot quarantine", async () => {
    const { database, store } = await setup();
    const mapped = mappedFedOtherAnnouncement();
    const item = quarantine(
      "fed-q-item",
      mapped.sourceItem.canonicalExternalId,
    );
    store.persistArtifactQuarantine({
      receiptCandidate: receipt(mapped),
      record: item,
      contentFingerprint: mapped.sourceItem.contentFingerprint,
      observedAt: mapped.sourceItem.firstSeenAt,
    });
    store.persistSnapshotQuarantine(quarantine("fed-q-snapshot", null));

    expect(count(database, "quarantine_records")).toBe(2);
    expect(count(database, "fed_discovery_receipts")).toBe(1);
    expect(count(database, "fed_artifact_ledger")).toBe(1);
    expect(store.findArtifactLedger(receipt(mapped))).toMatchObject({
      latestOutcome: "quarantined",
      sourceItemId: null,
    });
    expect(store.findQuarantineRecord("fed-q-snapshot")).toMatchObject({
      attemptedIdentity: null,
      safeDiagnosticReference: "raw:fed:snapshot:fixture",
    });
  });

  it("persists dead letters idempotently without disabling future scope polling", async () => {
    const { database, store } = await setup();
    const scheduler = new SqliteFedSchedulerStore(database, new FixedClock());
    scheduler.configureScope({
      sourceId: "federal_reserve_board",
      scopeKey: "press_other",
      targetIntervalSeconds: 60,
      nextDueAt: "2026-08-25T00:00:00.000Z",
    });
    store.persistDeadLetter(deadLetter(4));
    store.persistDeadLetter(deadLetter(5));
    expect(count(database, "dead_letter_jobs")).toBe(1);
    expect(store.findDeadLetterJob("fed-job-1")).toMatchObject({
      attemptCount: 5,
      replayState: "available",
    });
    expect(
      scheduler.findScopeHealth({
        sourceId: "federal_reserve_board",
        scopeKey: "press_other",
      }),
    ).toMatchObject({ healthStatus: "healthy" });
    expect(
      scheduler.listDue("federal_reserve_board", "2026-08-25T00:00:00.000Z"),
    ).toHaveLength(1);
  });

  it("replays a changed-rules filtered item through normal mapped persistence once", async () => {
    const { database, store } = await setup();
    const mapped = mappedFedOtherAnnouncement();
    const filtered = filteredInput(mapped);
    const decision = store.persistFilteredOtherAnnouncement(filtered);
    const service = new FedReplayService(store, {
      replayQuarantine: () => Promise.resolve("blocked"),
      replayDeadLetter: () => Promise.resolve("blocked"),
      replayFiltered: (retained) => {
        expect(retained.publicationEvidence).not.toEqual([]);
        store.persistAcceptedArtifact(accepted(mapped));
        return Promise.resolve("resolved");
      },
    });

    await expect(
      service.replayFiltered(decision.filterDecisionId),
    ).resolves.toBe("resolved");
    await expect(
      service.replayFiltered(decision.filterDecisionId),
    ).resolves.toBe("already_resolved");
    expect(count(database, "source_items")).toBe(1);
    expect(count(database, "source_item_versions")).toBe(1);
    expect(store.findArtifactLedger(receipt(mapped))?.latestOutcome).toBe(
      "accepted",
    );
    expect(
      store.findFilterDecision(decision.filterDecisionId)?.replayState,
    ).toBe("resolved");
  });
});

function filteredInput(
  mapped: Extract<FedArtifactMappingResult, { readonly kind: "mapped" }>,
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
      rules: [],
      rulesetFingerprint: "sha256:rules-v1",
    },
    configurationFingerprint: "sha256:config-v1",
  });
  if (decision.kind !== "filtered_other_announcement")
    throw new Error("filter");
  return {
    receiptCandidate: receipt(mapped),
    decision,
    contentFingerprint: mapped.sourceItem.contentFingerprint,
    observedAt: mapped.sourceItem.firstSeenAt,
  };
}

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
) {
  return {
    receiptId: `receipt-${mapped.sourceItem.sourceItemId}`,
    sourceId: mapped.sourceItem.sourceId,
    artifactExternalKey: mapped.fedMetadata.artifactExternalKey,
    identityBasis: mapped.fedMetadata.identityBasis,
    identityResolutionVersion: mapped.fedMetadata.identityResolutionVersion,
    identityResolutionFingerprint: "sha256:replay-identity",
    firstObservedAt: mapped.sourceItem.firstSeenAt,
  } as const;
}

function quarantine(
  quarantineRecordId: string,
  canonicalExternalId: string | null,
): QuarantineRecord {
  return {
    quarantineRecordId,
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_press_other",
    attemptedIdentity:
      canonicalExternalId === null
        ? null
        : {
            sourceId: "federal_reserve_board",
            scopeKey: "press_other",
            canonicalExternalId,
          },
    reasonCodes:
      canonicalExternalId === null
        ? ["FED_SNAPSHOT_STRUCTURE_INVALID"]
        : ["FED_ITEM_PROVENANCE_INVALID"],
    classification: "schema",
    safeDiagnosticReference:
      canonicalExternalId === null
        ? "raw:fed:snapshot:fixture"
        : "raw:fed:rss:fixture:item:1",
    connectorVersion: "0.1.0",
    ruleVersion: "fed-validation:v1",
    firstObservedAt:
      canonicalExternalId === null ? null : "2026-08-17T15:00:01.000Z",
    quarantinedAt: "2026-08-25T00:00:00.000Z",
    attemptCount: 1,
    replayState: "available",
  };
}

function deadLetter(attemptCount: number): DeadLetterJob {
  return {
    deadLetterJobId: "fed-job-1",
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_press_other",
    jobType: "fed_scope_snapshot",
    idempotencyKey: "fed:scope:press_other:run-1",
    checkpointReference: null,
    attemptCount,
    lastErrorClassification: "transient",
    traceId: "trace-fed-1",
    failedAt: `2026-08-25T00:00:0${String(Math.min(attemptCount, 9))}.000Z`,
    replayState: "available",
  };
}

function count(database: SqliteDatabase, table: string): number {
  return (
    database.get<{ readonly count: number }>(
      `SELECT count(*) AS count FROM ${table}`,
    )?.count ?? -1
  );
}
