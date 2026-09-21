import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  DeadLetterJob,
  QuarantineRecord,
} from "../../packages/contracts/src/index.js";
import { resolveBlsIdentity } from "../../packages/connectors/government-official/bls/src/identity.js";
import { mapBlsCanonicalCandidate } from "../../packages/connectors/government-official/bls/src/mapper.js";
import { parseBlsReleasePage } from "../../packages/connectors/government-official/bls/src/page-parser.js";
import { resolveBlsPublication } from "../../packages/connectors/government-official/bls/src/publication.js";
import type { BlsResolvedArtifact } from "../../packages/connectors/government-official/bls/src/types.js";
import {
  SqliteBlsIngestionStore,
  SqliteBlsSchedulerStore,
  migrateDatabase,
  openSqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/index.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("BLS-C-11 ledger historical-safety audit", () => {
  it("keeps the ledger as a latest projection while all durable history survives restart", () => {
    const root = mkdtempSync(join(tmpdir(), "bls-stage-c-history-"));
    roots.push(root);
    const path = join(root, "database.sqlite");
    let database = openSqliteDatabase(path);
    migrateDatabase(database);
    const ingestion = new SqliteBlsIngestionStore(database);
    const mapped = mappedCpi();
    const candidate = {
      receiptId: "bls-history-receipt",
      sourceId: "bls",
      releaseExternalKey: "bls:usdl:26-1496",
      identityBasis: "usdl" as const,
      identityRuleVersion: "bls-identity-v1",
      firstObservedAt: "2026-09-11T12:30:30.000Z",
    };

    expect(
      ingestion.persistAcceptedRelease({
        receiptCandidate: candidate,
        ...mapped,
      }).decision,
    ).toBe("accepted");

    const changed = changedBundle(mapped);
    expect(
      ingestion.persistAcceptedRelease({
        receiptCandidate: {
          ...candidate,
          firstObservedAt: "2026-09-11T12:30:20.000Z",
        },
        ...changed,
      }).decision,
    ).toBe("versioned");

    ingestion.persistArtifactQuarantine(
      {
        ...candidate,
        firstObservedAt: "2026-09-11T12:31:00.000Z",
      },
      quarantine(),
      "sha256:quarantine",
      "2026-09-11T12:31:00.000Z",
    );
    ingestion.persistDeadLetter(deadLetter());
    persistPollEvidence(database);
    database.close();

    database = openSqliteDatabase(path);
    try {
      expect(
        database.get<{
          latest_outcome: string;
          first_observed_at: string;
        }>(
          "SELECT latest_outcome, first_observed_at FROM bls_release_ledger WHERE release_external_key='bls:usdl:26-1496'",
        ),
      ).toEqual({
        latest_outcome: "quarantined",
        first_observed_at: "2026-09-11T12:30:20.000Z",
      });
      expect(
        database.get<{ first_observed_at: string }>(
          "SELECT first_observed_at FROM bls_discovery_receipts WHERE release_external_key='bls:usdl:26-1496'",
        )?.first_observed_at,
      ).toBe("2026-09-11T12:30:20.000Z");
      expect(count(database, "source_items")).toBe(1);
      expect(count(database, "source_item_versions")).toBe(2);
      expect(count(database, "source_item_observations")).toBe(2);
      expect(count(database, "bls_release_metadata")).toBe(2);
      expect(count(database, "quarantine_records")).toBe(1);
      expect(count(database, "dead_letter_jobs")).toBe(1);
      expect(count(database, "connector_poll_runs")).toBe(1);
      expect(
        database.get<{ response_counts: string }>(
          "SELECT response_counts FROM connector_poll_runs WHERE poll_run_id='bls-history-poll'",
        )?.response_counts,
      ).toContain("NON_ALLOWLISTED_FAMILY");
      expect(database.pragmaRows("foreign_key_check")).toEqual([]);
      expect(database.pragmaValue("integrity_check")).toBe("ok");
    } finally {
      database.close();
    }
  });
});

function mappedCpi() {
  const parsed = parseBlsReleasePage(
    readFileSync(
      new URL("../fixtures/bls/derived/cpi-09112026.html", import.meta.url),
      "utf8",
    ),
    {
      sourceUrl: "https://www.bls.gov/news.release/archives/cpi_09112026.htm",
      retrievedAt: "2026-09-11T12:30:30.000Z",
    },
  );
  if (
    parsed.kind !== "parsed" ||
    parsed.release.program === "excluded" ||
    parsed.release.edition === null
  )
    throw new Error("invalid CPI fixture");
  const identity = resolveBlsIdentity(parsed.release);
  if (identity.kind !== "resolved") throw new Error("identity failed");
  const publication = resolveBlsPublication({
    artifactExternalKey: identity.identity.artifactExternalKey,
    firstSeenAt: "2026-09-11T12:30:30.000Z",
    evidence: parsed.release.publicationEvidence,
  });
  if (publication.kind !== "resolved") throw new Error("publication failed");
  const artifact: BlsResolvedArtifact = {
    ...parsed.release,
    program: parsed.release.program,
    edition: parsed.release.edition,
    resolvedIdentity: identity.identity,
    publication,
  };
  const mapped = mapBlsCanonicalCandidate({
    artifact,
    firstSeenAt: publication.firstSeenAt,
    rightsPolicySnapshotId: "bls-public-domain-v1",
    connectorVersion: "bls-stage-b-v1",
  });
  if (mapped.kind !== "mapped") throw new Error("mapping failed");
  return {
    sourceItem: mapped.sourceItem,
    sourceItemVersion: mapped.sourceItemVersion,
    observation: mapped.observation,
    entityEvidence: mapped.entityEvidence,
    blsMetadata: mapped.blsMetadata,
    representations: mapped.representations,
  };
}

function changedBundle(mapped: ReturnType<typeof mappedCpi>) {
  const sourceItemVersionId = `${mapped.sourceItemVersion.sourceItemVersionId}-corrected`;
  return {
    ...mapped,
    sourceItem: {
      ...mapped.sourceItem,
      headline: "Consumer Price Index — corrected release",
      contentFingerprint: "sha256:corrected",
    },
    sourceItemVersion: {
      ...mapped.sourceItemVersion,
      sourceItemVersionId,
      headline: "Consumer Price Index — corrected release",
      contentFingerprint: "sha256:corrected",
      correctionState: "corrected" as const,
    },
    observation: {
      ...mapped.observation,
      observationId: `${mapped.observation.observationId}-corrected`,
      sourceItemVersionId,
      contentFingerprint: "sha256:corrected",
    },
  };
}

function quarantine(): QuarantineRecord {
  return {
    quarantineRecordId: "bls-history-quarantine",
    sourceId: "bls",
    deliveryEndpointId: "bls_official:rss:cpi",
    attemptedIdentity: {
      sourceId: "bls",
      scopeKey: "rss:cpi",
      canonicalExternalId: "bls:usdl:26-1496",
    },
    reasonCodes: ["PUBLICATION_EVIDENCE_CONFLICT"],
    classification: "schema",
    safeDiagnosticReference: "sha256:quarantine",
    connectorVersion: "bls-stage-b-v1",
    ruleVersion: "bls-publication-v1",
    firstObservedAt: "2026-09-11T12:31:00.000Z",
    quarantinedAt: "2026-09-11T12:31:00.000Z",
    attemptCount: 1,
    replayState: "available",
  };
}

function deadLetter(): DeadLetterJob {
  return {
    deadLetterJobId: "bls-history-dead-letter",
    sourceId: "bls",
    deliveryEndpointId: "bls_official:rss:cpi",
    jobType: "bls_scope_poll",
    idempotencyKey: "bls-history-dead-letter-key",
    checkpointReference: null,
    attemptCount: 4,
    lastErrorClassification: "transient",
    traceId: "bls-history-trace",
    failedAt: "2026-09-11T12:32:00.000Z",
    replayState: "available",
  };
}

function persistPollEvidence(
  database: ReturnType<typeof openSqliteDatabase>,
): void {
  const scheduler = new SqliteBlsSchedulerStore(database, {
    now: () => "2026-09-11T12:33:00.000Z",
  });
  scheduler.configureScope({
    sourceId: "bls",
    scopeKey: "rss:cpi",
    targetIntervalSeconds: 300,
    nextDueAt: "2026-09-11T12:33:00.000Z",
  });
  expect(
    scheduler.acquireLease({
      sourceId: "bls",
      scopeKey: "rss:cpi",
      leaseOwner: "history-worker",
      now: "2026-09-11T12:33:00.000Z",
      expiresAt: "2026-09-11T12:35:00.000Z",
    }),
  ).toBe(true);
  scheduler.recordSuccess({
    claim: {
      sourceId: "bls",
      scopeKey: "rss:cpi",
      leaseOwner: "history-worker",
    },
    pollRunId: "bls-history-poll",
    deliveryEndpointId: "bls_official:rss:cpi",
    discoveryStrategy: "bls_program_atom_v1",
    startedAt: "2026-09-11T12:33:00.000Z",
    completedAt: "2026-09-11T12:33:01.000Z",
    nextDueAt: "2026-09-11T12:38:01.000Z",
    httpStatus: 200,
    etag: null,
    lastModified: null,
    cursorVersion: 1,
    cursorPayload: { responseFingerprint: "sha256:history" },
    pollRunEvidence: {
      schemaVersion: "bls-poll-evidence-v1",
      outcomeCounts: {
        accepted: 1,
        unchanged: 0,
        versioned: 1,
        excluded: 1,
        quarantined: 1,
      },
      auditDecisions: [
        {
          decisionId: "bls-history-exclusion",
          scopeKey: "rss:cpi",
          reason: "NON_ALLOWLISTED_FAMILY",
          rulesetVersion: "bls-v1-release-allowlist-v1",
          configurationFingerprint: "sha256:config",
          safeOfficialReference: "https://www.bls.gov/feed/cpi.rss",
          firstObservedAt: "2026-09-11T12:33:00.000Z",
          lastObservedAt: "2026-09-11T12:33:00.000Z",
        },
      ],
    },
    connectorVersion: "bls-stage-b-v1",
  });
}

function count(
  database: ReturnType<typeof openSqliteDatabase>,
  table: string,
): number {
  return (
    database.get<{ count: number }>(`SELECT count(*) count FROM ${table}`)
      ?.count ?? 0
  );
}
