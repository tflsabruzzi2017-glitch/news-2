import { describe, expect, it } from "vitest";

import { mapBlsCanonicalCandidate } from "../../packages/connectors/government-official/bls/src/mapper.js";
import { parseBlsReleasePage } from "../../packages/connectors/government-official/bls/src/page-parser.js";
import { resolveBlsIdentity } from "../../packages/connectors/government-official/bls/src/identity.js";
import { resolveBlsPublication } from "../../packages/connectors/government-official/bls/src/publication.js";
import type { BlsResolvedArtifact } from "../../packages/connectors/government-official/bls/src/types.js";
import {
  SqliteBlsIngestionStore,
  migrateDatabase,
  openSqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/index.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

describe("BLS provider persistence", () => {
  it("converges stable receipts to the atomic minimum observation and rejects discovery-channel keys", () => {
    const database = openSqliteDatabase(":memory:");
    migrateDatabase(database);
    try {
      const store = new SqliteBlsIngestionStore(database);
      const base = {
        receiptId: "r1",
        sourceId: "bls",
        releaseExternalKey: "bls:usdl:26-1496",
        identityBasis: "usdl" as const,
        identityRuleVersion: "bls-identity-v1",
        firstObservedAt: "2026-09-21T12:00:02.000Z",
      };
      store.convergeDiscoveryReceipt(base);
      expect(
        store.convergeDiscoveryReceipt({
          ...base,
          receiptId: "r2",
          firstObservedAt: "2026-09-21T12:00:01.000Z",
        }).firstObservedAt,
      ).toBe("2026-09-21T12:00:01.000Z");
      expect(
        store.convergeDiscoveryReceipt({
          ...base,
          firstObservedAt: "2026-09-21T12:00:03.000Z",
        }).firstObservedAt,
      ).toBe("2026-09-21T12:00:01.000Z");
      expect(() =>
        store.convergeDiscoveryReceipt({
          ...base,
          releaseExternalKey: "https://www.bls.gov/feed/cpi.rss",
        }),
      ).toThrow(/resolved BLS release identity/u);
    } finally {
      database.close();
    }
  });

  it("converges to the earlier observation when later evidence commits first across workers", async () => {
    const root = mkdtempSync(join(tmpdir(), "bls-receipt-concurrency-"));
    const path = join(root, "db.sqlite");
    const database = openSqliteDatabase(path);
    migrateDatabase(database);
    try {
      const base = {
        sourceId: "bls",
        releaseExternalKey: "bls:usdl:26-1496",
        identityBasis: "usdl" as const,
        identityRuleVersion: "bls-identity-v1",
      };
      const later = {
        ...base,
        receiptId: "later",
        firstObservedAt: "2026-09-21T12:00:05.000Z",
      };
      const earlier = {
        ...base,
        receiptId: "earlier",
        firstObservedAt: "2026-09-21T12:00:00.000Z",
      };
      const workerPath = fileURLToPath(
        new URL("../helpers/sqlite-bls-discovery-worker.mjs", import.meta.url),
      );
      const laterWorker = new Worker(workerPath, {
        workerData: { databasePath: path, candidate: later },
      });
      const earlierWorker = new Worker(workerPath, {
        workerData: { databasePath: path, candidate: earlier },
      });
      await Promise.all([
        wait(laterWorker, "ready"),
        wait(earlierWorker, "ready"),
      ]);
      laterWorker.postMessage("commit");
      await wait(laterWorker, "committed");
      earlierWorker.postMessage("commit");
      await wait(earlierWorker, "committed");
      expect(
        new SqliteBlsIngestionStore(database).findDiscoveryReceipt(
          "bls",
          base.releaseExternalKey,
        ),
      ).toMatchObject({
        receiptId: "later",
        firstObservedAt: earlier.firstObservedAt,
      });
      expect(
        database.get<{ count: number }>(
          "SELECT count(*) count FROM bls_discovery_receipts",
        )?.count,
      ).toBe(1);
    } finally {
      database.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("persists one artifact atomically, versions changes, and leaves no half artifact on injected failure", () => {
    const database = openSqliteDatabase(":memory:");
    migrateDatabase(database);
    try {
      const mapped = mappedCpi();
      const input = {
        receiptCandidate: {
          receiptId: "r1",
          sourceId: "bls",
          releaseExternalKey: "bls:usdl:26-1496",
          identityBasis: "usdl" as const,
          identityRuleVersion: "bls-identity-v1",
          firstObservedAt: "2026-09-21T12:00:00.000Z",
        },
        ...mapped,
      };
      const store = new SqliteBlsIngestionStore(database);
      expect(store.persistAcceptedRelease(input).decision).toBe("accepted");
      expect(store.persistAcceptedRelease(input).decision).toBe("unchanged");
      expect(
        database.get<{ count: number }>(
          "SELECT count(*) count FROM source_items",
        )?.count,
      ).toBe(1);
      expect(
        database.get<{ count: number }>(
          "SELECT count(*) count FROM source_item_versions",
        )?.count,
      ).toBe(1);
      expect(
        database.get<{ count: number }>(
          "SELECT count(*) count FROM bls_release_representations",
        )?.count,
      ).toBeGreaterThanOrEqual(1);

      const changed = {
        ...input,
        sourceItem: {
          ...input.sourceItem,
          headline: "changed",
          contentFingerprint: "sha256:changed",
        },
        sourceItemVersion: {
          ...input.sourceItemVersion,
          sourceItemVersionId: `${input.sourceItemVersion.sourceItemVersionId}-2`,
          headline: "changed",
          contentFingerprint: "sha256:changed",
        },
        observation: {
          ...input.observation,
          observationId: `${input.observation.observationId}-2`,
          sourceItemVersionId: `${input.sourceItemVersion.sourceItemVersionId}-2`,
          contentFingerprint: "sha256:changed",
        },
      };
      expect(store.persistAcceptedRelease(changed).decision).toBe("versioned");
      expect(
        database.get<{ count: number }>(
          "SELECT count(*) count FROM source_item_versions",
        )?.count,
      ).toBe(2);

      const failing = new SqliteBlsIngestionStore(database, (step) => {
        if (step === "metadata") throw new Error("injected");
      });
      const other = mappedCpi(
        "https://www.bls.gov/news.release/archives/cpi_10152026.htm",
        "bls:archive:cpi:10152026",
      );
      expect(() =>
        failing.persistAcceptedRelease({
          receiptCandidate: {
            receiptId: "r-other",
            sourceId: "bls",
            releaseExternalKey: "bls:archive:cpi:10152026",
            identityBasis: "archive_url",
            identityRuleVersion: "bls-identity-v1",
            firstObservedAt: "2026-10-15T12:30:00.000Z",
          },
          ...other,
        }),
      ).toThrow("injected");
      expect(
        database.get(
          "SELECT 1 FROM bls_discovery_receipts WHERE receipt_id='r-other'",
        ),
      ).toBeUndefined();
      expect(
        database.get(
          "SELECT 1 FROM source_items WHERE canonical_external_id='bls:archive:cpi:10152026'",
        ),
      ).toBeUndefined();
    } finally {
      database.close();
    }
  });
});

function mappedCpi(
  sourceUrl = "https://www.bls.gov/news.release/archives/cpi_09112026.htm",
  forcedKey?: string,
) {
  const html = readFileSync(
    new URL("../fixtures/bls/derived/cpi-09112026.html", import.meta.url),
    "utf8",
  );
  const parsed = parseBlsReleasePage(html, {
    sourceUrl,
    retrievedAt: "2026-09-21T12:00:00.000Z",
  });
  if (
    parsed.kind !== "parsed" ||
    parsed.release.program === "excluded" ||
    parsed.release.edition === null
  )
    throw new Error("fixture");
  const resolved = resolveBlsIdentity(parsed.release);
  if (resolved.kind !== "resolved") throw new Error("identity");
  const identity =
    forcedKey === undefined
      ? resolved.identity
      : {
          ...resolved.identity,
          artifactExternalKey: forcedKey,
          normalizedUsdl: null,
          basis: "archive_url" as const,
        };
  const publication = resolveBlsPublication({
    artifactExternalKey: identity.artifactExternalKey,
    firstSeenAt: "2026-09-21T12:00:00.000Z",
    evidence: parsed.release.publicationEvidence,
  });
  if (publication.kind !== "resolved") throw new Error("publication");
  const artifact: BlsResolvedArtifact = {
    ...parsed.release,
    program: parsed.release.program,
    edition: parsed.release.edition,
    resolvedIdentity: identity,
    publication,
  };
  const result = mapBlsCanonicalCandidate({
    artifact,
    firstSeenAt: publication.firstSeenAt,
    rightsPolicySnapshotId: "bls-public-domain-v1",
    connectorVersion: "bls-stage-b-v1",
  });
  if (result.kind !== "mapped") throw new Error("mapping");
  return {
    sourceItem: result.sourceItem,
    sourceItemVersion: result.sourceItemVersion,
    observation: result.observation,
    entityEvidence: result.entityEvidence,
    blsMetadata: result.blsMetadata,
    representations: result.representations,
  };
}

function wait(worker: Worker, expected: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onMessage = (message: { kind: string }): void => {
      if (message.kind !== expected) return;
      worker.off("message", onMessage);
      worker.off("error", reject);
      resolve();
    };
    worker.on("message", onMessage);
    worker.once("error", reject);
  });
}
