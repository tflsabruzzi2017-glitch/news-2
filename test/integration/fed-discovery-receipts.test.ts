import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { afterEach, describe, expect, it } from "vitest";

import type {
  FedDiscoveryReceiptCandidate,
  FedDiscoveryReceiptKey,
} from "../../packages/infrastructure/src/sqlite/fed-ingestion-store.js";
import { SqliteFedIngestionStore } from "../../packages/infrastructure/src/sqlite/fed-ingestion-store.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import type { ResolvedFedArtifactExternalKey } from "../../packages/connectors/government-official/federal-reserve/src/types.js";
import { resolvedFedStatement } from "../helpers/fed-artifact-fixtures.js";

const databases: SqliteDatabase[] = [];

function track(database: SqliteDatabase): SqliteDatabase {
  databases.push(database);
  return database;
}

async function setup(): Promise<{
  readonly database: SqliteDatabase;
  readonly path: string;
}> {
  const directory = await mkdtemp(join(tmpdir(), "fed-discovery-receipt-"));
  const path = join(directory, "receipts.sqlite");
  const database = track(openSqliteDatabase(path));
  migrateDatabase(database);
  return { database, path };
}

afterEach(() => {
  for (const database of databases.splice(0)) {
    if (database.isOpen()) database.close();
  }
});

describe("SQLite Federal Reserve stable discovery receipts", () => {
  it("persists one authoritative receipt only after stable identity resolution", async () => {
    const { database } = await setup();
    const store = new SqliteFedIngestionStore(database);
    const resolved = candidate("receipt-resolved", "2026-08-25T00:00:00.000Z");

    expect(store.convergeDiscoveryReceipt(resolved)).toEqual(resolved);
    expect(store.findDiscoveryReceipt(resolved)).toEqual(resolved);
    expect(
      database.get<{ readonly count: number }>(
        "SELECT count(*) AS count FROM fed_discovery_receipts",
      ),
    ).toEqual({ count: 1 });
  });

  it.each([
    ["temporary-rss-guid", "official_identifier"],
    ["fed:raw:rss-guid", "official_identifier"],
    [
      "https://www.federalreserve.gov/calendar-delivery-row",
      "canonical_url_fallback",
    ],
  ] as const)(
    "rejects unresolved delivery key %s",
    async (rawKey, identityBasis) => {
      const { database } = await setup();
      const store = new SqliteFedIngestionStore(database);
      const unresolved: FedDiscoveryReceiptCandidate = {
        ...candidate("receipt-raw", "2026-08-25T00:00:00.000Z"),
        artifactExternalKey: rawKey as ResolvedFedArtifactExternalKey,
        identityBasis,
      };
      expect(() => store.convergeDiscoveryReceipt(unresolved)).toThrow(
        /resolved stable Federal Reserve artifact key/u,
      );
    },
  );

  it("converges RSS, calendar, and page observations to one resolved receipt", async () => {
    const { database } = await setup();
    const store = new SqliteFedIngestionStore(database);
    const artifact = resolvedFedStatement();
    expect(artifact.discoveryEvidence.map(({ kind }) => kind)).toEqual([
      "rss",
      "fomc_calendar",
      "artifact_page",
    ]);
    for (const [index, timestamp] of [
      "2026-08-25T00:00:02.000Z",
      "2026-08-25T00:00:01.000Z",
      "2026-08-25T00:00:00.000Z",
    ].entries()) {
      store.convergeDiscoveryReceipt({
        ...candidate(`receipt-channel-${String(index)}`, timestamp),
        artifactExternalKey: artifact.resolvedIdentity.artifactExternalKey,
      });
    }
    expect(store.findDiscoveryReceipt(key())).toMatchObject({
      receiptId: "receipt-channel-0",
      firstObservedAt: "2026-08-25T00:00:00.000Z",
    });
    expect(
      database.get<{ readonly count: number }>(
        "SELECT count(*) AS count FROM fed_discovery_receipts",
      ),
    ).toEqual({ count: 1 });
  });

  it("keeps explicit HTML/PDF representations under the same receipt", async () => {
    const { database } = await setup();
    const store = new SqliteFedIngestionStore(database);
    const artifact = resolvedFedStatement();
    expect(artifact.representations.map(({ format }) => format)).toEqual([
      "html",
      "pdf",
    ]);
    store.convergeDiscoveryReceipt(
      candidate("receipt-html", "2026-08-25T00:00:01.000Z"),
    );
    store.convergeDiscoveryReceipt(
      candidate("receipt-pdf", "2026-08-25T00:00:00.000Z"),
    );
    expect(store.findDiscoveryReceipt(key())).toMatchObject({
      receiptId: "receipt-html",
      firstObservedAt: "2026-08-25T00:00:00.000Z",
    });
  });

  it("moves first observation earlier and never moves it later", async () => {
    const { database } = await setup();
    const store = new SqliteFedIngestionStore(database);
    const later = candidate("receipt-later", "2026-08-25T00:00:05.000Z");
    const earlier = candidate("receipt-earlier", "2026-08-25T00:00:00.000Z");
    store.convergeDiscoveryReceipt(later);
    expect(store.convergeDiscoveryReceipt(earlier)).toEqual({
      ...later,
      firstObservedAt: earlier.firstObservedAt,
    });
    expect(
      store.convergeDiscoveryReceipt(
        candidate("receipt-latest", "2026-08-25T00:00:10.000Z"),
      ),
    ).toEqual({ ...later, firstObservedAt: earlier.firstObservedAt });
  });

  it("converges concurrent workers when the later observation commits first", async () => {
    const { database, path } = await setup();
    const later = candidate("receipt-later-worker", "2026-08-25T00:00:05.000Z");
    const earlier = candidate(
      "receipt-earlier-worker",
      "2026-08-25T00:00:00.000Z",
    );
    const workerPath = fileURLToPath(
      new URL("../helpers/sqlite-fed-discovery-worker.mjs", import.meta.url),
    );
    const laterWorker = new Worker(workerPath, {
      workerData: { databasePath: path, candidate: later },
    });
    const earlierWorker = new Worker(workerPath, {
      workerData: { databasePath: path, candidate: earlier },
    });
    await Promise.all([
      waitForWorkerMessage(laterWorker, "ready"),
      waitForWorkerMessage(earlierWorker, "ready"),
    ]);

    laterWorker.postMessage("commit");
    expect(await waitForWorkerMessage(laterWorker, "committed")).toMatchObject({
      receipt: later,
    });
    earlierWorker.postMessage("commit");
    expect(
      await waitForWorkerMessage(earlierWorker, "committed"),
    ).toMatchObject({
      receipt: { ...later, firstObservedAt: earlier.firstObservedAt },
    });

    const store = new SqliteFedIngestionStore(database);
    expect(store.findDiscoveryReceipt(key())).toEqual({
      ...later,
      firstObservedAt: earlier.firstObservedAt,
    });
    expect(
      database.get<{ readonly count: number }>(
        "SELECT count(*) AS count FROM fed_discovery_receipts",
      ),
    ).toEqual({ count: 1 });
  });
});

function candidate(
  receiptId: string,
  firstObservedAt: string,
): FedDiscoveryReceiptCandidate {
  const artifact = resolvedFedStatement();
  return {
    receiptId,
    sourceId: "federal_reserve_board",
    artifactExternalKey: artifact.resolvedIdentity.artifactExternalKey,
    identityBasis: artifact.resolvedIdentity.identityBasis,
    identityResolutionVersion: artifact.resolvedIdentity.resolutionRuleVersion,
    identityResolutionFingerprint: "sha256:resolved-statement-v1",
    firstObservedAt,
  };
}

function key(): FedDiscoveryReceiptKey {
  const value = candidate("unused", "2026-08-25T00:00:00.000Z");
  return {
    sourceId: value.sourceId,
    artifactExternalKey: value.artifactExternalKey,
  };
}

interface WorkerMessage {
  readonly kind: string;
  readonly receipt?: unknown;
}

function waitForWorkerMessage(
  worker: Worker,
  expectedKind: string,
): Promise<WorkerMessage> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      worker.off("message", onMessage);
      reject(error);
    };
    const onMessage = (message: WorkerMessage): void => {
      if (message.kind !== expectedKind) return;
      worker.off("error", onError);
      worker.off("message", onMessage);
      resolve(message);
    };
    worker.once("error", onError);
    worker.on("message", onMessage);
  });
}
