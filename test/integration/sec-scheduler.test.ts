import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { UtcTimestamp } from "../../packages/contracts/src/index.js";
import {
  DefaultDueCikSelector,
  SecCikScheduler,
  type DueCikCandidate,
  type DueCikSelector,
} from "../../packages/connectors/government-official/sec-edgar/src/scheduler.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { SqliteSecSchedulerStore } from "../../packages/infrastructure/src/sqlite/sec-scheduler-store.js";

const databases: SqliteDatabase[] = [];

class FakeClock {
  public constructor(public timestamp: string) {}
  public now(): UtcTimestamp {
    return this.timestamp;
  }
}

async function setup(
  clock = new FakeClock("2026-08-12T00:00:00.000Z"),
  path?: string,
) {
  const directory = await mkdtemp(join(tmpdir(), "sec-scheduler-"));
  const databasePath = path ?? join(directory, "scheduler.sqlite");
  const database = openSqliteDatabase(databasePath);
  databases.push(database);
  migrateDatabase(database);
  const store = new SqliteSecSchedulerStore(database, clock);
  const scheduler = new SecCikScheduler({
    sourceId: "sec_edgar",
    store,
    selector: new DefaultDueCikSelector(),
    targetIntervalSeconds: 60,
    leaseDurationSeconds: 30,
    jitterSeconds: (cik) => (cik.endsWith("3") ? 3 : 0),
  });
  return { database, databasePath, store, scheduler, clock };
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("per-CIK SEC scheduler", () => {
  it("treats 60 seconds as a target and defers due CIKs under a shared capacity limit", async () => {
    const { scheduler, store } = await setup();
    store.configureCik("sec_edgar", "0000320193", "2026-08-11T23:59:00.000Z");
    store.configureCik("sec_edgar", "0000789019", "2026-08-11T23:59:00.000Z");

    const first = scheduler.claimDue({
      now: "2026-08-12T00:00:00.000Z",
      workerId: "worker-a",
      limit: 1,
    });
    expect(first).toHaveLength(1);
    const firstClaim = first[0];
    if (firstClaim === undefined) throw new Error("Expected a claimed CIK");
    expect(store.listDue("sec_edgar", "2026-08-12T00:00:00.000Z")).toHaveLength(
      1,
    );
    scheduler.completeSuccess(firstClaim, {
      completedAt: "2026-08-12T00:00:01.000Z",
      pollRunId: "run-1",
      etag: "etag-1",
      lastModified: "Tue, 11 Aug 2026 23:59:59 GMT",
      bootstrapStatus: "complete",
      bootstrapBoundary: "2026-08-05",
    });
    expect(store.findHealth("sec_edgar", firstClaim.cik)?.nextDueAt).toBe(
      firstClaim.cik.endsWith("3")
        ? "2026-08-12T00:01:04.000Z"
        : "2026-08-12T00:01:01.000Z",
    );
  });

  it("prevents overlapping leases and recovers a stale lease", async () => {
    const { scheduler, store, databasePath } = await setup();
    store.configureCik("sec_edgar", "0000320193", "2026-08-11T23:59:00.000Z");
    const secondDatabase = openSqliteDatabase(databasePath);
    databases.push(secondDatabase);
    const other = new SecCikScheduler({
      sourceId: "sec_edgar",
      store: new SqliteSecSchedulerStore(
        secondDatabase,
        new FakeClock("2026-08-12T00:00:00.000Z"),
      ),
      selector: new DefaultDueCikSelector(),
      targetIntervalSeconds: 60,
      leaseDurationSeconds: 30,
      jitterSeconds: () => 0,
    });
    expect(
      scheduler.claimDue({
        now: "2026-08-12T00:00:00.000Z",
        workerId: "one",
        limit: 1,
      }),
    ).toHaveLength(1);
    expect(
      other.claimDue({
        now: "2026-08-12T00:00:00.000Z",
        workerId: "two",
        limit: 1,
      }),
    ).toHaveLength(0);
    expect(
      other.claimDue({
        now: "2026-08-12T00:00:31.000Z",
        workerId: "two",
        limit: 1,
      }),
    ).toHaveLength(1);
  });

  it("persists success validators and distinguishes 404 CIK health from shared 403 access state", async () => {
    const { scheduler, store, clock, databasePath } = await setup();
    store.configureCik("sec_edgar", "0000320193", "2026-08-11T23:59:00.000Z");
    const [claim] = scheduler.claimDue({
      now: clock.now(),
      workerId: "one",
      limit: 1,
    });
    if (claim === undefined) throw new Error("Expected a claimed CIK");
    scheduler.recordCikIncident(claim, "2026-08-12T00:00:02.000Z", 404);
    expect(store.findHealth("sec_edgar", "0000320193")).toMatchObject({
      healthStatus: "paused",
      consecutiveFailureCount: 1,
    });
    expect(store.isRequestAllowed()).toBe(true);

    store.openCircuit("sec_http_403_access_policy", "2026-08-12T00:00:03.000Z");
    expect(store.isRequestAllowed()).toBe(false);
    const restartedDatabase = openSqliteDatabase(databasePath);
    databases.push(restartedDatabase);
    const secondStore = new SqliteSecSchedulerStore(restartedDatabase, clock);
    expect(secondStore.isRequestAllowed()).toBe(false);
  });

  it("keeps future polling eligible after dead-letter exhaustion", async () => {
    const { scheduler, store } = await setup();
    store.configureCik("sec_edgar", "0000320193", "2026-08-11T23:59:00.000Z");
    const [claim] = scheduler.claimDue({
      now: "2026-08-12T00:00:00.000Z",
      workerId: "one",
      limit: 1,
    });
    if (claim === undefined) throw new Error("Expected a claimed CIK");
    scheduler.recordDeadLetter(
      claim,
      "2026-08-12T00:00:02.000Z",
      "2026-08-12T00:00:10.000Z",
    );
    expect(store.findHealth("sec_edgar", "0000320193")).toMatchObject({
      healthStatus: "degraded",
      nextDueAt: "2026-08-12T00:00:10.000Z",
    });
    expect(
      scheduler.claimDue({
        now: "2026-08-12T00:00:10.000Z",
        workerId: "two",
        limit: 1,
      }),
    ).toHaveLength(1);
  });

  it("allows priority/adaptive selection without changing scheduler or store contracts", async () => {
    class ReverseSelector implements DueCikSelector {
      public select(
        candidates: readonly DueCikCandidate[],
      ): readonly DueCikCandidate[] {
        return [...candidates].sort((a, b) => b.cik.localeCompare(a.cik));
      }
    }
    const { store } = await setup();
    store.configureCik("sec_edgar", "0000320193", "2026-08-11T23:59:00.000Z");
    store.configureCik("sec_edgar", "0000789019", "2026-08-11T23:59:00.000Z");
    const adaptive = new SecCikScheduler({
      sourceId: "sec_edgar",
      store,
      selector: new ReverseSelector(),
      targetIntervalSeconds: 60,
      leaseDurationSeconds: 30,
      jitterSeconds: () => 0,
    });
    expect(
      adaptive.claimDue({
        now: "2026-08-12T00:00:00.000Z",
        workerId: "adaptive",
        limit: 1,
      })[0]?.cik,
    ).toBe("0000789019");
  });
});
