import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { UtcTimestamp } from "../../packages/contracts/src/index.js";
import {
  SqliteSecRateLimiter,
  type RateLimiterTime,
} from "../../packages/infrastructure/src/sqlite/rate-limiter.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";

const databases: SqliteDatabase[] = [];

class FakeTime implements RateLimiterTime {
  public readonly waits: string[] = [];
  private current: number;

  public constructor(now: string) {
    this.current = Date.parse(now);
  }

  public now(): UtcTimestamp {
    return new Date(this.current).toISOString();
  }

  public waitUntil(timestamp: UtcTimestamp): Promise<void> {
    this.waits.push(timestamp);
    this.current = Math.max(this.current, Date.parse(timestamp));
    return Promise.resolve();
  }

  public set(timestamp: string): void {
    this.current = Date.parse(timestamp);
  }
}

async function setup(path?: string) {
  const directory = await mkdtemp(join(tmpdir(), "sec-rate-limiter-"));
  const databasePath = path ?? join(directory, "limiter.sqlite");
  const database = openSqliteDatabase(databasePath);
  databases.push(database);
  migrateDatabase(database);
  return { database, databasePath };
}

function limiter(database: SqliteDatabase, time: FakeTime, rate = 2) {
  return new SqliteSecRateLimiter(database, {
    sourceId: "sec_edgar",
    requestsPerSecond: rate,
    burstCapacity: 1,
    safetyCeilingPerSecond: 10,
    time,
  });
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("persisted shared SEC rate limiter", () => {
  it("paces two requests per second with burst capacity one", async () => {
    const { database } = await setup();
    const time = new FakeTime("2026-08-12T00:00:00.000Z");
    const subject = limiter(database, time);

    await subject.acquire({ sourceId: "sec_edgar", requestedAt: time.now() });
    time.set("2026-08-12T00:00:00.100Z");
    await subject.acquire({ sourceId: "sec_edgar", requestedAt: time.now() });
    time.set("2026-08-12T00:00:00.200Z");
    await subject.acquire({ sourceId: "sec_edgar", requestedAt: time.now() });

    expect(time.waits).toEqual([
      "2026-08-12T00:00:00.000Z",
      "2026-08-12T00:00:00.500Z",
      "2026-08-12T00:00:01.000Z",
    ]);
  });

  it("retains pacing and shared pauses across database restarts", async () => {
    const { database, databasePath } = await setup();
    const firstTime = new FakeTime("2026-08-12T00:00:00.000Z");
    const first = limiter(database, firstTime);
    await first.acquire({
      sourceId: "sec_edgar",
      requestedAt: firstTime.now(),
    });
    first.pauseUntil("2026-08-12T00:00:05.000Z");
    database.close();
    databases.splice(databases.indexOf(database), 1);

    const reopened = openSqliteDatabase(databasePath);
    databases.push(reopened);
    const restartedTime = new FakeTime("2026-08-12T00:00:01.000Z");
    const restarted = limiter(reopened, restartedTime);
    await restarted.acquire({
      sourceId: "sec_edgar",
      requestedAt: restartedTime.now(),
    });

    expect(restartedTime.waits).toEqual(["2026-08-12T00:00:05.000Z"]);
  });

  it("coordinates contenders from separate database connections", async () => {
    const { database, databasePath } = await setup();
    const secondDatabase = openSqliteDatabase(databasePath);
    databases.push(secondDatabase);
    const timeA = new FakeTime("2026-08-12T00:00:00.000Z");
    const timeB = new FakeTime("2026-08-12T00:00:00.000Z");

    await Promise.all([
      limiter(database, timeA).acquire({
        sourceId: "sec_edgar",
        requestedAt: timeA.now(),
      }),
      limiter(secondDatabase, timeB).acquire({
        sourceId: "sec_edgar",
        requestedAt: timeB.now(),
      }),
    ]);

    expect([timeA.waits[0], timeB.waits[0]].sort()).toEqual([
      "2026-08-12T00:00:00.000Z",
      "2026-08-12T00:00:00.500Z",
    ]);
  });

  it("uses one source budget across SEC hosts and every attempt", async () => {
    const { database } = await setup();
    const time = new FakeTime("2026-08-12T00:00:00.000Z");
    const subject = limiter(database, time);

    for (const host of ["data.sec.gov", "www.sec.gov", "data.sec.gov"]) {
      await subject.acquire({
        sourceId: "sec_edgar",
        requestedAt: time.now(),
        // Host intentionally is not part of the limiter key.
        ...({ host } as Record<string, string>),
      });
    }

    expect(time.waits).toEqual([
      "2026-08-12T00:00:00.000Z",
      "2026-08-12T00:00:00.500Z",
      "2026-08-12T00:00:01.000Z",
    ]);
  });

  it("rejects a runtime rate above the active safety ceiling", async () => {
    const { database } = await setup();
    const time = new FakeTime("2026-08-12T00:00:00.000Z");
    expect(
      () =>
        new SqliteSecRateLimiter(database, {
          sourceId: "sec_edgar",
          requestsPerSecond: 3,
          burstCapacity: 1,
          safetyCeilingPerSecond: 2,
          time,
        }),
    ).toThrow("safety ceiling");
  });
});
