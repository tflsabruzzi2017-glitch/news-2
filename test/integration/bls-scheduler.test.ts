import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  SqliteBlsSchedulerStore,
  migrateDatabase,
  openSqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/index.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("BLS scope scheduling and historical poll evidence", () => {
  it("provides exclusive/stale-recoverable leases and scoped validators", () => {
    const db = openSqliteDatabase(":memory:");
    migrateDatabase(db);
    try {
      const store = new SqliteBlsSchedulerStore(db, {
        now: () => "2026-09-21T12:00:00.000Z",
      });
      store.configureScope({
        sourceId: "bls",
        scopeKey: "rss:cpi",
        targetIntervalSeconds: 300,
        nextDueAt: "2026-09-21T12:00:00.000Z",
      });
      expect(
        store.acquireLease({
          sourceId: "bls",
          scopeKey: "rss:cpi",
          leaseOwner: "a",
          now: "2026-09-21T12:00:00.000Z",
          expiresAt: "2026-09-21T12:01:00.000Z",
        }),
      ).toBe(true);
      expect(
        store.acquireLease({
          sourceId: "bls",
          scopeKey: "rss:cpi",
          leaseOwner: "b",
          now: "2026-09-21T12:00:30.000Z",
          expiresAt: "2026-09-21T12:01:30.000Z",
        }),
      ).toBe(false);
      expect(
        store.acquireLease({
          sourceId: "bls",
          scopeKey: "rss:cpi",
          leaseOwner: "b",
          now: "2026-09-21T12:01:01.000Z",
          expiresAt: "2026-09-21T12:02:01.000Z",
        }),
      ).toBe(true);
      expect(
        store.validators({ sourceId: "bls", scopeKey: "rss:cpi" }),
      ).toEqual({ etag: null, lastModified: null });
    } finally {
      db.close();
    }
  });

  it("atomically retains immutable historical evidence while later checkpoints advance and survives restart", () => {
    const root = mkdtempSync(join(tmpdir(), "bls-scheduler-"));
    roots.push(root);
    const path = join(root, "db.sqlite");
    let db = openSqliteDatabase(path);
    migrateDatabase(db);
    const store = new SqliteBlsSchedulerStore(db, {
      now: () => "2026-09-21T12:00:00.000Z",
    });
    configureAndClaim(store, "run-1", "a");
    store.recordSuccess(success("run-1", "a", 1));
    configureAndClaim(store, "run-2", "b", "2026-09-21T12:05:00.000Z");
    store.recordSuccess(success("run-2", "b", 2, "2026-09-21T12:05:00.000Z"));
    db.close();

    db = openSqliteDatabase(path);
    try {
      const rows = db.all<{ poll_run_id: string; response_counts: string }>(
        "SELECT poll_run_id, response_counts FROM connector_poll_runs WHERE source_id='bls' ORDER BY poll_run_id",
      );
      expect(rows).toHaveLength(2);
      expect(JSON.parse(rows[0]?.response_counts ?? "{}")).toMatchObject({
        schemaVersion: "bls-poll-evidence-v1",
        outcomeCounts: { accepted: 1 },
      });
      expect(JSON.parse(rows[1]?.response_counts ?? "{}")).toMatchObject({
        outcomeCounts: { accepted: 2 },
      });
      expect(
        db.get<{ last_complete_run_id: string }>(
          "SELECT last_complete_run_id FROM connector_checkpoints WHERE source_id='bls'",
        )?.last_complete_run_id,
      ).toBe("run-2");
      expect(
        db.get<{ lease_owner: string | null }>(
          "SELECT lease_owner FROM bls_scope_health WHERE source_id='bls'",
        )?.lease_owner,
      ).toBeNull();
    } finally {
      db.close();
    }
  });

  it.each(["poll_run", "checkpoint", "health_lease"])(
    "rolls back evidence, checkpoint, health, and lease completion when %s fails",
    (failureStep) => {
      const db = openSqliteDatabase(":memory:");
      migrateDatabase(db);
      try {
        const store = new SqliteBlsSchedulerStore(
          db,
          { now: () => "2026-09-21T12:00:00.000Z" },
          (step) => {
            if (step === failureStep) throw new Error("inject");
          },
        );
        configureAndClaim(store, "run-x", "a");
        expect(() => store.recordSuccess(success("run-x", "a", 1))).toThrow(
          "inject",
        );
        expect(
          db.get("SELECT 1 FROM connector_poll_runs WHERE poll_run_id='run-x'"),
        ).toBeUndefined();
        expect(
          db.get(
            "SELECT 1 FROM connector_checkpoints WHERE last_complete_run_id='run-x'",
          ),
        ).toBeUndefined();
        expect(
          db.get<{ lease_owner: string }>(
            "SELECT lease_owner FROM bls_scope_health WHERE source_id='bls'",
          )?.lease_owner,
        ).toBe("a");
      } finally {
        db.close();
      }
    },
  );

  it("fails closed on audit overflow before advancing checkpoint", () => {
    const db = openSqliteDatabase(":memory:");
    migrateDatabase(db);
    try {
      const store = new SqliteBlsSchedulerStore(db, {
        now: () => "2026-09-21T12:00:00.000Z",
      });
      configureAndClaim(store, "run-over", "a");
      const input = success("run-over", "a", 0);
      expect(() =>
        store.recordSuccess({
          ...input,
          pollRunEvidence: {
            ...input.pollRunEvidence,
            auditDecisions: Array.from({ length: 257 }, (_, index) => ({
              decisionId: `d${String(index)}`,
              scopeKey: "rss:cpi",
              reason: "NON_ALLOWLISTED_FAMILY",
              rulesetVersion: "v1",
              configurationFingerprint: "sha256:x",
              safeOfficialReference: null,
              firstObservedAt: "2026-09-21T12:00:00.000Z",
              lastObservedAt: "2026-09-21T12:00:00.000Z",
            })),
          },
        }),
      ).toThrow(/decision limit/u);
      expect(
        db.get("SELECT 1 FROM connector_checkpoints WHERE source_id='bls'"),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("reopens BLS access after the source pause without self-blocking a multi-request poll", () => {
    const db = openSqliteDatabase(":memory:");
    migrateDatabase(db);
    let now = "2026-09-21T12:00:00.000Z";
    try {
      const store = new SqliteBlsSchedulerStore(db, { now: () => now });
      store.openCircuit("bls", "required_403", now, "2026-09-21T12:30:00.000Z");
      expect(store.isRequestAllowed("bls")).toBe(false);
      now = "2026-09-21T12:30:01.000Z";
      expect(store.isRequestAllowed("bls")).toBe(true);
      expect(store.isRequestAllowed("bls")).toBe(true);
      expect(
        db.get<{ state: string }>(
          "SELECT state FROM connector_circuit_breakers WHERE source_id='bls'",
        )?.state,
      ).toBe("closed");
    } finally {
      db.close();
    }
  });

  it("preserves an existing future due time when startup configuration is reapplied", () => {
    const db = openSqliteDatabase(":memory:");
    migrateDatabase(db);
    try {
      const store = new SqliteBlsSchedulerStore(db, {
        now: () => "2026-09-21T12:00:00.000Z",
      });
      store.configureScope({
        sourceId: "bls",
        scopeKey: "rss:cpi",
        targetIntervalSeconds: 300,
        nextDueAt: "2026-09-21T12:05:00.000Z",
      });
      store.configureScope({
        sourceId: "bls",
        scopeKey: "rss:cpi",
        targetIntervalSeconds: 300,
        nextDueAt: "2026-09-21T12:00:00.000Z",
      });

      expect(
        store.findScopeHealth({ sourceId: "bls", scopeKey: "rss:cpi" })
          ?.nextDueAt,
      ).toBe("2026-09-21T12:05:00.000Z");
      expect(store.listDue("bls", "2026-09-21T12:00:00.000Z")).toEqual([]);
    } finally {
      db.close();
    }
  });
});

function configureAndClaim(
  store: SqliteBlsSchedulerStore,
  _run: string,
  owner: string,
  at = "2026-09-21T12:00:00.000Z",
) {
  store.configureScope({
    sourceId: "bls",
    scopeKey: "rss:cpi",
    targetIntervalSeconds: 300,
    nextDueAt: at,
  });
  expect(
    store.acquireLease({
      sourceId: "bls",
      scopeKey: "rss:cpi",
      leaseOwner: owner,
      now: at,
      expiresAt: new Date(Date.parse(at) + 60_000).toISOString(),
    }),
  ).toBe(true);
}

function success(
  pollRunId: string,
  owner: string,
  accepted: number,
  at = "2026-09-21T12:00:00.000Z",
) {
  return {
    claim: { sourceId: "bls", scopeKey: "rss:cpi" as const, leaseOwner: owner },
    pollRunId,
    deliveryEndpointId: "bls_atom_cpi",
    discoveryStrategy: "bls_program_atom_v1",
    startedAt: at,
    completedAt: at,
    nextDueAt: new Date(Date.parse(at) + 300_000).toISOString(),
    httpStatus: 200 as const,
    etag: '"v1"',
    lastModified: null,
    cursorVersion: 1,
    cursorPayload: { responseFingerprint: `sha256:${pollRunId}` },
    pollRunEvidence: {
      schemaVersion: "bls-poll-evidence-v1" as const,
      outcomeCounts: {
        accepted,
        unchanged: 0,
        versioned: 0,
        excluded: 0,
        quarantined: 0,
      },
      auditDecisions: [],
    },
    connectorVersion: "bls-stage-b-v1",
  };
}
