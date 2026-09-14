import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  Clock,
  UtcTimestamp,
} from "../../packages/contracts/src/index.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import {
  FED_POLL_RUN_EVIDENCE_SCHEMA_VERSION,
  SqliteFedSchedulerStore,
} from "../../packages/infrastructure/src/sqlite/fed-scheduler-store.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import {
  SqliteSourceRateLimiter,
  type RateLimiterTime,
} from "../../packages/infrastructure/src/sqlite/rate-limiter.js";

const databases: SqliteDatabase[] = [];
const sourceId = "federal_reserve_board";

class FakeClock implements Clock {
  public constructor(public timestamp: UtcTimestamp) {}
  public now(): UtcTimestamp {
    return this.timestamp;
  }
}

class FakeLimiterTime implements RateLimiterTime {
  public readonly waits: UtcTimestamp[] = [];

  public constructor(public timestamp: UtcTimestamp) {}

  public now(): UtcTimestamp {
    return this.timestamp;
  }

  public waitUntil(timestamp: UtcTimestamp): Promise<void> {
    this.waits.push(timestamp);
    this.timestamp = timestamp;
    return Promise.resolve();
  }
}

async function setup(
  clock = new FakeClock("2026-08-25T01:00:00.000Z"),
  databasePath?: string,
) {
  const directory = await mkdtemp(join(tmpdir(), "fed-scheduler-"));
  const path = databasePath ?? join(directory, "scheduler.sqlite");
  const database = openSqliteDatabase(path);
  databases.push(database);
  migrateDatabase(database);
  return {
    database,
    path,
    clock,
    store: new SqliteFedSchedulerStore(database, clock),
  };
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("Federal Reserve scope scheduling and access state", () => {
  it("keeps health, cadence, validators, and failure state independent per scope", async () => {
    const { store } = await setup();
    configure(store, "press_monetary", "2026-08-25T00:59:00.000Z", 60);
    configure(store, "fomc_calendar", "2026-08-25T00:58:00.000Z", 120);
    const monetary = claim(store, "press_monetary", "worker-m");
    store.recordSuccess({
      claim: monetary,
      pollRunId: "fed-run-m",
      deliveryEndpointId: "fed_press_monetary",
      discoveryStrategy: "fed_rss_v1",
      startedAt: "2026-08-25T01:00:00.000Z",
      completedAt: "2026-08-25T01:00:01.000Z",
      nextDueAt: "2026-08-25T01:01:01.000Z",
      httpStatus: 200,
      etag: '"money"',
      lastModified: "Tue, 25 Aug 2026 01:00:00 GMT",
      cursorVersion: 1,
      cursorPayload: { response: "money" },
      pollRunEvidence: emptyPollRunEvidence(),
      connectorVersion: "0.1.0",
    });
    const calendar = claim(store, "fomc_calendar", "worker-c");
    store.recordDeadLetter({
      claim: calendar,
      at: "2026-08-25T01:00:02.000Z",
      nextDueAt: "2026-08-25T01:02:02.000Z",
    });

    expect(
      store.findScopeHealth({ sourceId, scopeKey: "press_monetary" }),
    ).toMatchObject({
      healthStatus: "healthy",
      targetIntervalSeconds: 60,
      etag: '"money"',
      consecutiveFailureCount: 0,
    });
    expect(
      store.findScopeHealth({ sourceId, scopeKey: "fomc_calendar" }),
    ).toMatchObject({
      healthStatus: "degraded",
      targetIntervalSeconds: 120,
      etag: null,
      consecutiveFailureCount: 1,
    });
    expect(
      store.readCheckpoint({ sourceId, scopeKey: "press_monetary" }),
    ).toMatchObject({ lastCompleteRunId: "fed-run-m" });
    expect(
      store.readCheckpoint({ sourceId, scopeKey: "fomc_calendar" }),
    ).toBeNull();
  });

  it("prevents overlapping leases and recovers stale/crashed ownership", async () => {
    const { store, path, clock } = await setup();
    configure(store, "press_monetary", "2026-08-25T00:59:00.000Z");
    const secondDatabase = openSqliteDatabase(path);
    databases.push(secondDatabase);
    const other = new SqliteFedSchedulerStore(secondDatabase, clock);

    expect(
      store.acquireLease({
        sourceId,
        scopeKey: "press_monetary",
        workerId: "worker-one",
        now: "2026-08-25T01:00:00.000Z",
        expiresAt: "2026-08-25T01:00:30.000Z",
      }),
    ).toBe(true);
    expect(
      other.acquireLease({
        sourceId,
        scopeKey: "press_monetary",
        workerId: "worker-two",
        now: "2026-08-25T01:00:00.000Z",
        expiresAt: "2026-08-25T01:00:30.000Z",
      }),
    ).toBe(false);
    expect(
      other.acquireLease({
        sourceId,
        scopeKey: "press_monetary",
        workerId: "worker-two",
        now: "2026-08-25T01:00:31.000Z",
        expiresAt: "2026-08-25T01:01:01.000Z",
      }),
    ).toBe(true);
  });

  it("shares one 1 rps burst-1 budget across unrelated Fed scopes", async () => {
    const { database } = await setup();
    const time = new FakeLimiterTime("2026-08-25T01:00:00.000Z");
    const limiter = new SqliteSourceRateLimiter(database, {
      sourceId,
      requestsPerSecond: 1,
      burstCapacity: 1,
      safetyCeilingPerSecond: 2,
      time,
    });

    await limiter.acquire({ sourceId, requestedAt: time.now() });
    await limiter.acquire({ sourceId, requestedAt: time.now() });
    expect(time.waits).toEqual([
      "2026-08-25T01:00:00.000Z",
      "2026-08-25T01:00:01.000Z",
    ]);
    expect(
      database.get<{ readonly version: number }>(
        "SELECT version FROM connector_rate_state WHERE source_id = ?",
        [sourceId],
      ),
    ).toEqual({ version: 2 });
  });

  it("opens one connector-wide circuit without changing independent scope health", async () => {
    const { store, path, clock } = await setup();
    configure(store, "press_monetary", "2026-08-25T00:59:00.000Z");
    configure(store, "press_other", "2026-08-25T00:59:00.000Z");
    store.openCircuit(
      sourceId,
      "fed_http_403_access_policy",
      "2026-08-25T01:00:00.000Z",
    );
    expect(store.isRequestAllowed(sourceId)).toBe(false);

    const restartedDatabase = openSqliteDatabase(path);
    databases.push(restartedDatabase);
    const restarted = new SqliteFedSchedulerStore(restartedDatabase, clock);
    expect(restarted.isRequestAllowed(sourceId)).toBe(false);
    expect(
      restarted.findScopeHealth({ sourceId, scopeKey: "press_monetary" }),
    ).toMatchObject({ healthStatus: "healthy" });
    expect(
      restarted.findScopeHealth({ sourceId, scopeKey: "press_other" }),
    ).toMatchObject({ healthStatus: "healthy" });
  });

  it("isolates optional Other failure and endpoint 404 from unrelated scopes", async () => {
    const { store } = await setup();
    configure(store, "press_other", "2026-08-25T00:59:00.000Z");
    configure(store, "speeches", "2026-08-25T00:59:00.000Z");
    const other = claim(store, "press_other", "worker-other");
    store.recordEndpointIncident({
      claim: other,
      at: "2026-08-25T01:00:01.000Z",
      status: 404,
    });

    expect(
      store.findScopeHealth({ sourceId, scopeKey: "press_other" }),
    ).toMatchObject({
      healthStatus: "paused",
      consecutiveFailureCount: 1,
    });
    expect(
      store.findScopeHealth({ sourceId, scopeKey: "speeches" }),
    ).toMatchObject({
      healthStatus: "healthy",
      consecutiveFailureCount: 0,
    });
    expect(
      store
        .listDue(sourceId, "2026-08-25T01:00:01.000Z")
        .map(({ scopeKey }) => scopeKey),
    ).toEqual(["speeches"]);
    expect(store.isRequestAllowed(sourceId)).toBe(true);
  });

  it("completes 304 checkpoint and validators without artifact writes", async () => {
    const { database, store } = await setup();
    configure(store, "testimony", "2026-08-25T00:59:00.000Z");
    const testimony = claim(store, "testimony", "worker-t");
    const before = artifactWriteCounts(database);
    store.recordSuccess({
      claim: testimony,
      pollRunId: "fed-run-304",
      deliveryEndpointId: "fed_testimony",
      discoveryStrategy: "fed_rss_v1",
      startedAt: "2026-08-25T01:00:00.000Z",
      completedAt: "2026-08-25T01:00:01.000Z",
      nextDueAt: "2026-08-25T01:01:01.000Z",
      httpStatus: 304,
      etag: '"same"',
      lastModified: "Tue, 25 Aug 2026 00:59:00 GMT",
      cursorVersion: 1,
      cursorPayload: { notModified: true },
      pollRunEvidence: emptyPollRunEvidence(),
      connectorVersion: "0.1.0",
    });

    expect(artifactWriteCounts(database)).toEqual(before);
    expect(
      store.findScopeHealth({ sourceId, scopeKey: "testimony" }),
    ).toMatchObject({
      lastCompleteRunId: "fed-run-304",
      etag: '"same"',
      leaseOwner: null,
    });
    expect(
      store.readCheckpoint({ sourceId, scopeKey: "testimony" }),
    ).toMatchObject({
      discoveryStrategy: "fed_rss_v1",
      cursorPayload: { notModified: true },
      lastCompleteRunId: "fed-run-304",
    });
    expect(
      database.get<{ readonly status: string; readonly http_status: number }>(
        "SELECT status, http_status FROM connector_poll_runs WHERE poll_run_id = 'fed-run-304'",
      ),
    ).toEqual({ status: "completed", http_status: 304 });
  });

  it("keeps a dead-lettered scope eligible for a later poll", async () => {
    const { store } = await setup();
    configure(store, "press_bcreg", "2026-08-25T00:59:00.000Z");
    const regulatory = claim(store, "press_bcreg", "worker-r");
    store.recordDeadLetter({
      claim: regulatory,
      at: "2026-08-25T01:00:01.000Z",
      nextDueAt: "2026-08-25T01:05:00.000Z",
    });
    expect(
      store.findScopeHealth({ sourceId, scopeKey: "press_bcreg" }),
    ).toMatchObject({
      healthStatus: "degraded",
      nextDueAt: "2026-08-25T01:05:00.000Z",
    });
    expect(store.listDue(sourceId, "2026-08-25T01:04:59.000Z")).toHaveLength(0);
    expect(store.listDue(sourceId, "2026-08-25T01:05:00.000Z")).toEqual([
      expect.objectContaining({ scopeKey: "press_bcreg" }),
    ]);
  });

  it("defers due scopes under capacity pressure without changing fairness or checkpoints", async () => {
    const { store } = await setup();
    configure(store, "press_monetary", "2026-08-25T00:58:00.000Z");
    configure(store, "speeches", "2026-08-25T00:59:00.000Z");
    configure(store, "testimony", "2026-08-25T00:59:30.000Z");
    const due = store.listDue(sourceId, "2026-08-25T01:00:00.000Z");
    expect(due.map(({ scopeKey }) => scopeKey)).toEqual([
      "press_monetary",
      "speeches",
      "testimony",
    ]);

    expect(
      store.acquireLease({
        sourceId,
        scopeKey: due[0]?.scopeKey ?? "press_monetary",
        workerId: "capacity-one",
        now: "2026-08-25T01:00:00.000Z",
        expiresAt: "2026-08-25T01:00:30.000Z",
      }),
    ).toBe(true);
    expect(
      store
        .listDue(sourceId, "2026-08-25T01:00:00.000Z")
        .map(({ scopeKey }) => scopeKey),
    ).toEqual(["speeches", "testimony"]);
    expect(store.readCheckpoint({ sourceId, scopeKey: "speeches" })).toBeNull();
    expect(
      store.readCheckpoint({ sourceId, scopeKey: "testimony" }),
    ).toBeNull();
  });
});

function configure(
  store: SqliteFedSchedulerStore,
  scopeKey:
    | "press_monetary"
    | "press_bcreg"
    | "press_other"
    | "speeches"
    | "testimony"
    | "fomc_calendar",
  nextDueAt: UtcTimestamp,
  targetIntervalSeconds = 60,
): void {
  store.configureScope({
    sourceId,
    scopeKey,
    targetIntervalSeconds,
    nextDueAt,
  });
}

function claim(
  store: SqliteFedSchedulerStore,
  scopeKey:
    | "press_monetary"
    | "press_bcreg"
    | "press_other"
    | "speeches"
    | "testimony"
    | "fomc_calendar",
  workerId: string,
) {
  const acquired = store.acquireLease({
    sourceId,
    scopeKey,
    workerId,
    now: "2026-08-25T01:00:00.000Z",
    expiresAt: "2026-08-25T01:00:30.000Z",
  });
  if (!acquired) throw new Error(`Failed to acquire ${scopeKey}`);
  return { sourceId, scopeKey, leaseOwner: workerId };
}

function artifactWriteCounts(
  database: SqliteDatabase,
): Readonly<Record<string, number>> {
  return Object.fromEntries(
    [
      "source_items",
      "source_item_versions",
      "source_item_observations",
      "fed_discovery_receipts",
      "fed_artifact_ledger",
      "fed_artifact_metadata",
      "fed_artifact_representations",
    ].map((table) => [
      table,
      database.get<{ readonly count: number }>(
        `SELECT count(*) AS count FROM ${table}`,
      )?.count ?? -1,
    ]),
  );
}

function emptyPollRunEvidence() {
  return {
    schemaVersion: FED_POLL_RUN_EVIDENCE_SCHEMA_VERSION,
    outcomeCounts: {
      accepted: 0,
      unchanged: 0,
      versioned: 0,
      filtered: 0,
      quarantined: 0,
    },
    auditDecisions: [],
  } as const;
}
