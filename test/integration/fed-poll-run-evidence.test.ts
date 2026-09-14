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
  FED_POLL_RUN_EVIDENCE_MAX_BYTES,
  FED_POLL_RUN_EVIDENCE_MAX_DECISIONS,
  FED_POLL_RUN_EVIDENCE_SCHEMA_VERSION,
  SqliteFedSchedulerStore,
  type FedPollRunEvidenceEnvelope,
} from "../../packages/infrastructure/src/sqlite/fed-scheduler-store.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";

const databases: SqliteDatabase[] = [];
const sourceId = "federal_reserve_board";

class FixedClock implements Clock {
  public now(): UtcTimestamp {
    return "2026-09-13T15:00:00.000Z";
  }
}

function failingDatabase(
  delegate: SqliteDatabase,
  failWhenSqlContains: string,
): SqliteDatabase {
  const run: SqliteDatabase["run"] = (sql, parameters) => {
    if (sql.includes(failWhenSqlContains)) {
      throw new Error(`injected:${failWhenSqlContains}`);
    }
    return delegate.run(sql, parameters);
  };
  return {
    close: () => delegate.close(),
    isOpen: () => delegate.isOpen(),
    exec: (sql) => delegate.exec(sql),
    get: delegate.get.bind(delegate),
    all: delegate.all.bind(delegate),
    run,
    pragmaRows: delegate.pragmaRows.bind(delegate),
    pragmaValue: delegate.pragmaValue.bind(delegate),
  };
}

afterEach(() => {
  for (const database of databases.splice(0)) {
    if (database.isOpen()) database.close();
  }
});

describe("Federal Reserve historical poll-run evidence", () => {
  it("persists a deterministic versioned envelope separately from resumable checkpoint state", async () => {
    const { database, store } = await setup();
    complete(store, "poll-1", envelope([decision(1)]), {
      resumeToken: "latest-only",
    });

    expect(store.readPollRunEvidence("poll-1")).toEqual({
      schemaVersion: FED_POLL_RUN_EVIDENCE_SCHEMA_VERSION,
      outcomeCounts: {
        accepted: 0,
        unchanged: 0,
        versioned: 0,
        filtered: 1,
        quarantined: 0,
      },
      auditDecisions: [decision(1)],
    });
    expect(
      store.readCheckpoint({ sourceId, scopeKey: "fomc_calendar" }),
    ).toMatchObject({
      cursorPayload: { resumeToken: "latest-only" },
    });

    const raw = database.get<{ readonly response_counts: string }>(
      "SELECT response_counts FROM connector_poll_runs WHERE poll_run_id = ?",
      ["poll-1"],
    );
    expect(raw?.response_counts).toBe(JSON.stringify(envelope([decision(1)])));
    expect(
      Buffer.byteLength(raw?.response_counts ?? "", "utf8"),
    ).toBeLessThanOrEqual(FED_POLL_RUN_EVIDENCE_MAX_BYTES);
  });

  it("survives restart and later checkpoint advancement without rewriting prior runs", async () => {
    const { database, path, store } = await setup();
    const first = envelope([decision(1)]);
    complete(store, "poll-1", first, { resumeToken: "first" });
    const firstRaw = responseCounts(database, "poll-1");
    database.close();

    const restartedDatabase = openSqliteDatabase(path);
    databases.push(restartedDatabase);
    const restarted = new SqliteFedSchedulerStore(
      restartedDatabase,
      new FixedClock(),
    );
    expect(restarted.readPollRunEvidence("poll-1")).toEqual(first);

    configureAndClaim(restarted, "worker-2");
    completeClaimed(restarted, "poll-2", envelope([decision(2)]), {
      resumeToken: "second",
    });

    expect(responseCounts(restartedDatabase, "poll-1")).toBe(firstRaw);
    expect(restarted.readPollRunEvidence("poll-1")).toEqual(first);
    expect(restarted.readPollRunEvidence("poll-2")).toEqual(
      envelope([decision(2)]),
    );
    expect(
      restarted.readCheckpoint({ sourceId, scopeKey: "fomc_calendar" }),
    ).toMatchObject({
      lastCompleteRunId: "poll-2",
      cursorPayload: { resumeToken: "second" },
    });
  });

  it("never overwrites evidence already committed for the same poll run", async () => {
    const { database, store } = await setup();
    const first = envelope([decision(1)]);
    complete(store, "poll-immutable", first, { resumeToken: "first" });

    configureAndClaim(store, "worker-1");
    completeClaimed(store, "poll-immutable", envelope([decision(2)]), {
      resumeToken: "second",
    });

    expect(store.readPollRunEvidence("poll-immutable")).toEqual(first);
    expect(responseCounts(database, "poll-immutable")).toBe(
      JSON.stringify(first),
    );
    expect(
      store.readCheckpoint({ sourceId, scopeKey: "fomc_calendar" }),
    ).toMatchObject({
      cursorPayload: { resumeToken: "second" },
    });
  });

  it.each([
    ["poll-run evidence", "INSERT INTO connector_poll_runs"],
    ["checkpoint", "INSERT INTO connector_checkpoints"],
    [
      "health and lease completion",
      "UPDATE fed_endpoint_health SET\n           health_status",
    ],
  ])(
    "rolls back every completion write when %s persistence fails",
    async (_label, sql) => {
      const { database } = await setup(false);
      const failing = new SqliteFedSchedulerStore(
        failingDatabase(database, sql),
        new FixedClock(),
      );
      configureAndClaim(failing, "worker-fail");

      expect(() =>
        completeClaimed(failing, "poll-fail", envelope([decision(1)]), {
          resumeToken: "must-not-commit",
        }),
      ).toThrow("injected:");
      expect(count(database, "connector_poll_runs")).toBe(0);
      expect(count(database, "connector_checkpoints")).toBe(0);
      expect(
        database.get<{ readonly lease_owner: string | null }>(
          "SELECT lease_owner FROM fed_endpoint_health WHERE source_id = ? AND scope_key = ?",
          [sourceId, "fomc_calendar"],
        ),
      ).toEqual({ lease_owner: "worker-fail" });
    },
  );

  it.each([
    [1, true],
    [13, true],
    [FED_POLL_RUN_EVIDENCE_MAX_DECISIONS - 1, true],
    [FED_POLL_RUN_EVIDENCE_MAX_DECISIONS, true],
    [FED_POLL_RUN_EVIDENCE_MAX_DECISIONS + 1, false],
  ])(
    "enforces the decision-count boundary at %i",
    async (decisionCount, succeeds) => {
      const { database, store } = await setup();
      const evidence = envelope(
        Array.from({ length: decisionCount }, (_, index) => decision(index)),
      );

      if (succeeds) {
        complete(store, "poll-bound", evidence, { resumeToken: "bounded" });
        expect(store.readPollRunEvidence("poll-bound")).toEqual(evidence);
        expect(count(database, "connector_checkpoints")).toBe(1);
        expect(
          Buffer.byteLength(responseCounts(database, "poll-bound"), "utf8"),
        ).toBeLessThanOrEqual(FED_POLL_RUN_EVIDENCE_MAX_BYTES);
      } else {
        expect(() =>
          complete(store, "poll-bound", evidence, { resumeToken: "forbidden" }),
        ).toThrow("FED_POLL_RUN_AUDIT_DECISION_LIMIT_EXCEEDED");
        expect(count(database, "connector_poll_runs")).toBe(0);
        expect(count(database, "connector_checkpoints")).toBe(0);
      }
    },
  );

  it("fails closed on unsafe evidence without persisting or truncating it", async () => {
    const unsafe = envelope([
      {
        ...decision(1),
        safeOfficialPageReference:
          "https://attacker.example/path?secret=must-not-persist#payload",
      },
    ]);
    for (const [label, evidence, expected] of [
      ["unsafe", unsafe, "FED_POLL_RUN_EVIDENCE_UNSAFE_DECISION"],
    ] as const) {
      const { database, store } = await setup();
      expect(() =>
        complete(store, `poll-${label}`, evidence, {
          resumeToken: "forbidden",
        }),
      ).toThrow(expected);
      expect(count(database, "connector_poll_runs")).toBe(0);
      expect(count(database, "connector_checkpoints")).toBe(0);
      expect(
        JSON.stringify(database.all("SELECT * FROM connector_poll_runs")),
      ).not.toContain("must-not-persist");
    }
  });

  it("reads legacy empty objects without backfill or rewriting", async () => {
    const { database, store } = await setup();
    database.run(
      `INSERT INTO connector_poll_runs
        (poll_run_id, source_id, delivery_endpoint_id, discovery_strategy,
         scope_key, status, started_at, completed_at, http_status,
         response_counts, connector_version)
       VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, 200, '{}', ?)`,
      [
        "legacy-poll",
        sourceId,
        "fed_board:fomc_calendar",
        "fomc_calendar",
        "fomc_calendar",
        "2026-09-13T14:00:00.000Z",
        "2026-09-13T14:01:00.000Z",
        "0.1.0",
      ],
    );

    expect(store.readPollRunEvidence("legacy-poll")).toEqual({});
    expect(responseCounts(database, "legacy-poll")).toBe("{}");
  });
});

async function setup(autoClaim = true) {
  const directory = await mkdtemp(join(tmpdir(), "fed-poll-evidence-"));
  const path = join(directory, "evidence.sqlite");
  const database = openSqliteDatabase(path);
  databases.push(database);
  migrateDatabase(database);
  const store = new SqliteFedSchedulerStore(database, new FixedClock());
  if (autoClaim) configureAndClaim(store, "worker-1");
  return { database, path, store };
}

function configureAndClaim(
  store: SqliteFedSchedulerStore,
  workerId: string,
): void {
  store.configureScope({
    sourceId,
    scopeKey: "fomc_calendar",
    targetIntervalSeconds: 60,
    nextDueAt: "2026-09-13T15:00:00.000Z",
  });
  expect(
    store.acquireLease({
      sourceId,
      scopeKey: "fomc_calendar",
      workerId,
      now: "2026-09-13T15:00:00.000Z",
      expiresAt: "2026-09-13T15:01:00.000Z",
    }),
  ).toBe(true);
}

function complete(
  store: SqliteFedSchedulerStore,
  pollRunId: string,
  pollRunEvidence: FedPollRunEvidenceEnvelope,
  cursorPayload: Readonly<Record<string, unknown>>,
): void {
  completeClaimed(store, pollRunId, pollRunEvidence, cursorPayload);
}

function completeClaimed(
  store: SqliteFedSchedulerStore,
  pollRunId: string,
  pollRunEvidence: FedPollRunEvidenceEnvelope,
  cursorPayload: Readonly<Record<string, unknown>>,
): void {
  store.recordSuccess({
    claim: {
      sourceId,
      scopeKey: "fomc_calendar",
      leaseOwner:
        pollRunId === "poll-2"
          ? "worker-2"
          : pollRunId === "poll-fail"
            ? "worker-fail"
            : "worker-1",
    },
    pollRunId,
    deliveryEndpointId: "fed_board:fomc_calendar",
    discoveryStrategy: "fomc_calendar",
    startedAt: "2026-09-13T15:00:00.000Z",
    completedAt: "2026-09-13T15:00:01.000Z",
    nextDueAt: "2026-09-13T15:01:01.000Z",
    httpStatus: 200,
    etag: null,
    lastModified: null,
    cursorVersion: 1,
    cursorPayload,
    pollRunEvidence,
    connectorVersion: "0.1.0",
  });
}

function envelope(
  auditDecisions: FedPollRunEvidenceEnvelope["auditDecisions"],
): FedPollRunEvidenceEnvelope {
  return {
    schemaVersion: FED_POLL_RUN_EVIDENCE_SCHEMA_VERSION,
    outcomeCounts: {
      accepted: 0,
      unchanged: 0,
      versioned: 0,
      filtered: auditDecisions.length,
      quarantined: 0,
    },
    auditDecisions,
  };
}

function decision(index: number) {
  return {
    kind: "filtered_nonpublishable_container" as const,
    ruleVersion: "fed-press-conference-container-v1" as const,
    scopeKey: "fomc_calendar" as const,
    meetingKey: `2026-0${String((index % 8) + 1)}-01_2026-0${String(
      (index % 8) + 1,
    )}-02`,
    artifactLabel: "Press Conference" as const,
    artifactType: "press_conference" as const,
    safeOfficialPageReference:
      index % 2 === 0
        ? "https://www.federalreserve.gov/monetarypolicy/fomcpressconf20260102.htm"
        : "https://www.federalreserve.gov/monetarypolicy/fomcpresconf20260102.htm",
    safeDiscoveryReference: `sha256:${String(index).padStart(64, "0")}`,
    reason: "filtered_nonpublishable_container" as const,
  };
}

function responseCounts(database: SqliteDatabase, pollRunId: string): string {
  return (
    database.get<{ readonly response_counts: string }>(
      "SELECT response_counts FROM connector_poll_runs WHERE poll_run_id = ?",
      [pollRunId],
    )?.response_counts ?? "missing"
  );
}

function count(database: SqliteDatabase, table: string): number {
  return (
    database.get<{ readonly count: number }>(
      `SELECT count(*) AS count FROM ${table}`,
    )?.count ?? -1
  );
}
