import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { afterEach, describe, expect, it } from "vitest";

import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { SqliteSecIngestionStore } from "../../packages/infrastructure/src/sqlite/sec-ingestion-store.js";

const databases: SqliteDatabase[] = [];

function track(database: SqliteDatabase): SqliteDatabase {
  databases.push(database);
  return database;
}

function candidate(
  receiptId: string,
  firstObservedAt: string,
  accessionNumber = "0000320193-26-000001",
) {
  return {
    receiptId,
    sourceId: "sec_edgar",
    cik: "0000320193",
    accessionNumber,
    firstObservedAt,
  } as const;
}

async function newMigratedFileDatabase(): Promise<{
  readonly database: SqliteDatabase;
  readonly path: string;
}> {
  const directory = await mkdtemp(join(tmpdir(), "sec-discovery-receipt-"));
  const path = join(directory, "receipts.sqlite");
  const database = track(openSqliteDatabase(path));
  migrateDatabase(database);
  return { database, path };
}

afterEach(() => {
  for (const database of databases.splice(0)) {
    if (database.isOpen()) {
      database.close();
    }
  }
});

describe("SQLite SEC discovery receipt convergence", () => {
  it("inserts a new receipt and returns its authoritative stored row", async () => {
    const { database } = await newMigratedFileDatabase();
    const store = new SqliteSecIngestionStore(database);
    const receipt = candidate("receipt-original", "2026-08-12T12:00:01.000Z");

    expect(store.convergeDiscoveryReceipt(receipt)).toEqual(receipt);
    expect(store.findDiscoveryReceipt(receipt)).toEqual(receipt);
  });

  it("moves first_observed_at earlier without replacing receipt identity", async () => {
    const { database } = await newMigratedFileDatabase();
    const store = new SqliteSecIngestionStore(database);
    const original = candidate("receipt-original", "2026-08-12T12:00:02.000Z");
    const earlier = candidate(
      "receipt-earlier-worker",
      "2026-08-12T12:00:00.000Z",
    );

    store.convergeDiscoveryReceipt(original);

    expect(store.convergeDiscoveryReceipt(earlier)).toEqual({
      ...original,
      firstObservedAt: earlier.firstObservedAt,
    });
  });

  it("never allows a later contender to move first_observed_at forward", async () => {
    const { database } = await newMigratedFileDatabase();
    const store = new SqliteSecIngestionStore(database);
    const earliest = candidate("receipt-earliest", "2026-08-12T12:00:00.000Z");
    const later = candidate("receipt-later", "2026-08-12T12:00:03.000Z");

    store.convergeDiscoveryReceipt(earliest);

    expect(store.convergeDiscoveryReceipt(later)).toEqual(earliest);
    expect(store.convergeDiscoveryReceipt(later)).toEqual(earliest);
    expect(store.findDiscoveryReceipt(earliest)).toEqual(earliest);
  });

  it("converges independent workers when later observation commits first", async () => {
    const firstConnection = await newMigratedFileDatabase();
    const earlierObservation = candidate(
      "receipt-earlier-worker",
      "2026-08-12T12:00:00.000Z",
    );
    const laterObservation = candidate(
      "receipt-later-worker",
      "2026-08-12T12:00:05.000Z",
    );
    const workerPath = fileURLToPath(
      new URL("../helpers/sqlite-discovery-worker.mjs", import.meta.url),
    );
    const laterWorker = new Worker(workerPath, {
      execArgv: ["--import", "tsx"],
      workerData: {
        databasePath: firstConnection.path,
        candidate: laterObservation,
      },
    });
    const earlierWorker = new Worker(workerPath, {
      execArgv: ["--import", "tsx"],
      workerData: {
        databasePath: firstConnection.path,
        candidate: earlierObservation,
      },
    });

    await Promise.all([
      waitForWorkerMessage(laterWorker, "ready"),
      waitForWorkerMessage(earlierWorker, "ready"),
    ]);

    // Deliberately invert observation-time order and commit order: both workers
    // are live, but the worker carrying the later observation commits first.
    laterWorker.postMessage("commit");
    expect(await waitForWorkerMessage(laterWorker, "committed")).toEqual({
      kind: "committed",
      receipt: laterObservation,
    });
    earlierWorker.postMessage("commit");
    expect(await waitForWorkerMessage(earlierWorker, "committed")).toEqual({
      kind: "committed",
      receipt: {
        ...laterObservation,
        firstObservedAt: earlierObservation.firstObservedAt,
      },
    });

    const authoritativeStore = new SqliteSecIngestionStore(
      firstConnection.database,
    );
    expect(authoritativeStore.findDiscoveryReceipt(laterObservation)).toEqual({
      ...laterObservation,
      firstObservedAt: earlierObservation.firstObservedAt,
    });
    expect(
      firstConnection.database.get<{ readonly count: number }>(
        "SELECT count(*) AS count FROM sec_discovery_receipts",
      ),
    ).toEqual({ count: 1 });
  });

  it("keeps distinct accession identities as distinct receipts", async () => {
    const { database } = await newMigratedFileDatabase();
    const store = new SqliteSecIngestionStore(database);
    const first = candidate("receipt-1", "2026-08-12T12:00:00.000Z");
    const second = candidate(
      "receipt-2",
      "2026-08-12T12:00:01.000Z",
      "0000320193-26-000002",
    );

    store.convergeDiscoveryReceipt(first);
    store.convergeDiscoveryReceipt(second);

    expect(
      database.get<{ readonly count: number }>(
        "SELECT count(*) AS count FROM sec_discovery_receipts",
      ),
    ).toEqual({ count: 2 });
  });
});

interface WorkerResult {
  readonly kind: string;
  readonly receipt?: unknown;
}

function waitForWorkerMessage(
  worker: Worker,
  expectedKind: string,
): Promise<WorkerResult> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      worker.off("message", onMessage);
      reject(error);
    };
    const onMessage = (message: WorkerResult): void => {
      if (message.kind !== expectedKind) {
        return;
      }
      worker.off("error", onError);
      worker.off("message", onMessage);
      resolve(message);
    };

    worker.once("error", onError);
    worker.on("message", onMessage);
  });
}
