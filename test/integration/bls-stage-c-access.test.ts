import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  Clock,
  HttpRequest,
  HttpResponse,
  HttpTransport,
  UtcTimestamp,
} from "../../packages/contracts/src/index.js";
import {
  BlsClient,
  type BlsAccessControl,
} from "../../packages/connectors/government-official/bls/src/client.js";
import {
  SqliteBlsSchedulerStore,
  SqliteSourceRateLimiter,
  migrateDatabase,
  openSqliteDatabase,
  type RateLimiterTime,
} from "../../packages/infrastructure/src/sqlite/index.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("BLS-C-09 shared access and restart behavior", () => {
  it("makes a 429 pause and one-request-per-second budget visible to sibling scopes", async () => {
    const database = openSqliteDatabase(":memory:");
    migrateDatabase(database);
    const time = new FakeTime("2026-09-21T12:00:00.000Z");
    try {
      const cpi = client(
        database,
        time,
        new FakeTransport([
          response(429, { "retry-after": "20" }),
          response(200, { "content-type": "application/atom+xml" }, "<feed/>"),
        ]),
      );
      const ppi = client(
        database,
        time,
        new FakeTransport([
          response(200, { "content-type": "application/atom+xml" }, "<feed/>"),
        ]),
      );

      expect((await cpi.retrieve(request("rss:cpi"))).kind).toBe("success");
      expect((await ppi.retrieve(request("rss:ppi"))).kind).toBe("success");
      expect(time.waits).toEqual([
        "2026-09-21T12:00:00.000Z",
        "2026-09-21T12:00:20.000Z",
        "2026-09-21T12:00:21.000Z",
      ]);
      expect(
        database.get<{ pause_until: string | null; version: number }>(
          "SELECT pause_until, version FROM connector_rate_state WHERE source_id='bls'",
        ),
      ).toEqual({
        pause_until: "2026-09-21T12:00:20.000Z",
        version: 4,
      });
    } finally {
      database.close();
    }
  });

  it("persists connector access pause across restart and recovers without parallel capacity shards", async () => {
    const root = mkdtempSync(join(tmpdir(), "bls-stage-c-access-"));
    roots.push(root);
    const path = join(root, "database.sqlite");
    let now = "2026-09-21T12:00:00.000Z";
    let database = openSqliteDatabase(path);
    migrateDatabase(database);
    new SqliteBlsSchedulerStore(database, { now: () => now }).openCircuit(
      "bls",
      "required_403",
      now,
      "2026-09-21T12:30:00.000Z",
    );
    database.close();

    database = openSqliteDatabase(path);
    try {
      const scheduler = new SqliteBlsSchedulerStore(database, {
        now: () => now,
      });
      expect(scheduler.isRequestAllowed("bls")).toBe(false);
      now = "2026-09-21T12:30:00.001Z";
      expect(scheduler.isRequestAllowed("bls")).toBe(true);
      expect(scheduler.isRequestAllowed("bls")).toBe(true);

      const time = new FakeTime(now);
      const first = limiter(database, time);
      const second = limiter(database, time);
      await first.acquire({ sourceId: "bls", requestedAt: time.now() });
      await second.acquire({ sourceId: "bls", requestedAt: time.now() });
      expect(time.waits).toEqual([
        "2026-09-21T12:30:00.001Z",
        "2026-09-21T12:30:01.001Z",
      ]);
    } finally {
      database.close();
    }
  });
});

function client(
  database: ReturnType<typeof openSqliteDatabase>,
  time: FakeTime,
  transport: HttpTransport,
): BlsClient {
  const access: BlsAccessControl = {
    isRequestAllowed: () => true,
    openCircuit: () => undefined,
  };
  return new BlsClient({
    sourceId: "bls",
    userAgent: "US Market News test@example.com",
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 1_000,
    backoffCapMs: 30_000,
    maximumRedirects: 2,
    transport,
    budget: limiter(database, time),
    accessControl: access,
    clock: time satisfies Clock,
    random: () => 0,
    wait: () => Promise.resolve(),
  });
}

function limiter(
  database: ReturnType<typeof openSqliteDatabase>,
  time: FakeTime,
): SqliteSourceRateLimiter {
  return new SqliteSourceRateLimiter(database, {
    sourceId: "bls",
    requestsPerSecond: 1,
    burstCapacity: 1,
    safetyCeilingPerSecond: 10,
    time,
  });
}

function request(scopeKey: "rss:cpi" | "rss:ppi") {
  return {
    scopeKey,
    endpointRole: "required_discovery" as const,
    url: `https://www.bls.gov/feed/${scopeKey.slice(4)}.rss`,
    validators: null,
  };
}

class FakeTime implements RateLimiterTime, Clock {
  public readonly waits: UtcTimestamp[] = [];
  private current: number;

  public constructor(value: UtcTimestamp) {
    this.current = Date.parse(value);
  }

  public now(): UtcTimestamp {
    return new Date(this.current).toISOString();
  }

  public waitUntil(timestamp: UtcTimestamp): Promise<void> {
    this.waits.push(timestamp);
    this.current = Math.max(this.current, Date.parse(timestamp));
    return Promise.resolve();
  }
}

class FakeTransport implements HttpTransport {
  public readonly requests: HttpRequest[] = [];
  private index = 0;

  public constructor(private readonly responses: readonly HttpResponse[]) {}

  public send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    const value = this.responses[this.index++];
    return value === undefined
      ? Promise.reject(new Error("missing fake response"))
      : Promise.resolve(value);
  }
}

function response(
  status: number,
  headers: Readonly<Record<string, string>> = {},
  body = "",
): HttpResponse {
  return {
    status,
    headers,
    body: new TextEncoder().encode(body),
    receivedAt: "2026-09-21T12:00:00.000Z",
  };
}
