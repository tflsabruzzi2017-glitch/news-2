import { afterEach, describe, expect, it } from "vitest";

import type { UtcTimestamp } from "../../packages/contracts/src/index.js";
import {
  type RateLimiterTime,
  SqliteSecRateLimiter,
  SqliteSourceRateLimiter,
  type SqliteSecRateLimiterOptions,
  type SqliteSourceRateLimiterOptions,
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

  public set(timestamp: UtcTimestamp): void {
    this.current = Date.parse(timestamp);
  }
}

function database(): SqliteDatabase {
  const result = openSqliteDatabase(":memory:");
  databases.push(result);
  migrateDatabase(result);
  return result;
}

afterEach(() => {
  for (const subject of databases.splice(0)) subject.close();
});

describe("source rate-limiter compatibility", () => {
  it("retains the SEC constructor as an alias of the neutral implementation", () => {
    expect(SqliteSecRateLimiter).toBe(SqliteSourceRateLimiter);

    const time = new FakeTime("2026-08-25T00:00:00.000Z");
    const neutralOptions: SqliteSourceRateLimiterOptions = {
      sourceId: "official_source_fixture",
      requestsPerSecond: 2,
      burstCapacity: 1,
      safetyCeilingPerSecond: 10,
      time,
    };
    const compatibilityOptions: SqliteSecRateLimiterOptions = neutralOptions;

    expect(compatibilityOptions).toBe(neutralOptions);
  });

  it("preserves pacing and the persisted source-key semantics", async () => {
    const subjectDatabase = database();
    const time = new FakeTime("2026-08-25T00:00:00.000Z");
    const subject = new SqliteSourceRateLimiter(subjectDatabase, {
      sourceId: "official_source_fixture",
      requestsPerSecond: 2,
      burstCapacity: 1,
      safetyCeilingPerSecond: 10,
      time,
    });

    await subject.acquire({
      sourceId: "official_source_fixture",
      requestedAt: time.now(),
    });
    time.set("2026-08-25T00:00:00.100Z");
    await subject.acquire({
      sourceId: "official_source_fixture",
      requestedAt: time.now(),
    });
    subject.pauseUntil("2026-08-25T00:00:05.000Z");

    expect(time.waits).toEqual([
      "2026-08-25T00:00:00.000Z",
      "2026-08-25T00:00:00.500Z",
    ]);
    expect(
      subjectDatabase.get<{
        readonly source_id: string;
        readonly pause_until: string | null;
      }>(
        "SELECT source_id, pause_until FROM connector_rate_state WHERE source_id = ?",
        ["official_source_fixture"],
      ),
    ).toEqual({
      source_id: "official_source_fixture",
      pause_until: "2026-08-25T00:00:05.000Z",
    });
  });
});
