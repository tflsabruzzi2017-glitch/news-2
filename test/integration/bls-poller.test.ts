import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import type {
  Clock,
  HttpRequest,
  HttpResponse,
  HttpTransport,
  RateLimitRequest,
  UtcTimestamp,
} from "../../packages/contracts/src/index.js";
import {
  BlsClient,
  type BlsAccessControl,
  type BlsSharedRequestBudget,
} from "../../packages/connectors/government-official/bls/src/client.js";
import {
  BLS_APPROVED_SCOPES,
  parseBlsConnectorConfig,
} from "../../packages/connectors/government-official/bls/src/config.js";
import { BlsPoller } from "../../packages/connectors/government-official/bls/src/poller.js";
import {
  SqliteBlsIngestionStore,
  SqliteBlsSchedulerStore,
  migrateDatabase,
  openSqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/index.js";

describe("BLS production poll orchestration", () => {
  it("runs feed to release persistence, then uses validators and 304 without semantic writes", async () => {
    const db = openSqliteDatabase(":memory:");
    migrateDatabase(db);
    const clock = new MutableClock("2026-09-15T12:00:00.000Z");
    const scheduler = new SqliteBlsSchedulerStore(db, clock);
    scheduler.configureScope({
      sourceId: "bls",
      scopeKey: "rss:cpi",
      targetIntervalSeconds: 300,
      nextDueAt: clock.now(),
    });
    const transport = new FakeTransport([
      response(
        200,
        {
          "content-type": "application/atom+xml",
          etag: '"feed-v1"',
          "last-modified": "Mon, 14 Sep 2026 12:00:00 GMT",
        },
        oneCpiEntry(),
      ),
      response(
        200,
        {
          "content-type": "text/html",
          "last-modified": "Sun, 20 Sep 2026 12:00:00 GMT",
        },
        fixture("derived/cpi-09112026.html"),
      ),
      response(304, { etag: '"feed-v1"' }),
    ]);
    const poller = build(db, scheduler, transport, clock);
    expect(await poller.pollScope("rss:cpi", "w1")).toMatchObject({
      kind: "completed",
      counts: { accepted: 1 },
    });
    const before = tableCounts(db);
    const publicationBefore = db.get<{
      published_at: string;
      publication_time_origin: string;
    }>(
      "SELECT published_at, publication_time_origin FROM source_items WHERE source_id='bls'",
    );
    clock.value = "2026-09-15T12:05:00.000Z";
    expect(await poller.pollScope("rss:cpi", "w1")).toEqual({
      kind: "completed_not_modified",
    });
    expect(tableCounts(db)).toEqual(before);
    expect(
      db.get<{
        published_at: string;
        publication_time_origin: string;
      }>(
        "SELECT published_at, publication_time_origin FROM source_items WHERE source_id='bls'",
      ),
    ).toEqual(publicationBefore);
    expect(transport.requests[2]?.headers).toMatchObject({
      "if-none-match": '"feed-v1"',
      "if-modified-since": "Mon, 14 Sep 2026 12:00:00 GMT",
    });
    expect(
      db.get<{ http_status: number }>(
        "SELECT http_status FROM connector_poll_runs ORDER BY started_at DESC, poll_run_id DESC LIMIT 1",
      )?.http_status,
    ).toBe(304);
    db.close();
  });

  it("quarantines a malformed item while a valid sibling persists and checkpoint advances", async () => {
    const db = openSqliteDatabase(":memory:");
    migrateDatabase(db);
    const clock = new MutableClock("2026-09-15T12:00:00.000Z");
    const scheduler = new SqliteBlsSchedulerStore(db, clock);
    scheduler.configureScope({
      sourceId: "bls",
      scopeKey: "rss:cpi",
      targetIntervalSeconds: 300,
      nextDueAt: clock.now(),
    });
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><id>bls.gov:feed:cpi</id><title>CPI</title><entry><title>valid</title><link href="https://www.bls.gov/news.release/archives/cpi_09112026.htm"/><id>good</id><published>2026-09-11T08:30:00-04:00</published></entry><entry><title>bad</title><id>bad</id><published>2026-09-11T08:30:00-04:00</published></entry></feed>`;
    const transport = new FakeTransport([
      response(200, { "content-type": "application/atom+xml" }, xml),
      response(
        200,
        { "content-type": "text/html" },
        fixture("derived/cpi-09112026.html"),
      ),
    ]);
    expect(
      await build(db, scheduler, transport, clock).pollScope("rss:cpi", "w1"),
    ).toMatchObject({
      kind: "completed",
      counts: { accepted: 1, quarantined: 1 },
    });
    expect(
      db.get<{ count: number }>("SELECT count(*) count FROM quarantine_records")
        ?.count,
    ).toBe(1);
    expect(
      db.get("SELECT 1 FROM connector_checkpoints WHERE source_id='bls'"),
    ).toBeDefined();
    db.close();
  });

  it("aborts queued required release requests after the first required 403 and does not checkpoint", async () => {
    const db = openSqliteDatabase(":memory:");
    migrateDatabase(db);
    const clock = new MutableClock("2026-09-15T12:00:00.000Z");
    const scheduler = new SqliteBlsSchedulerStore(db, clock);
    scheduler.configureScope({
      sourceId: "bls",
      scopeKey: "rss:cpi",
      targetIntervalSeconds: 300,
      nextDueAt: clock.now(),
    });
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><id>bls.gov:feed:cpi</id><title>CPI</title><entry><title>a</title><link href="https://www.bls.gov/news.release/archives/cpi_09112026.htm"/><id>a</id><published>2026-09-11T08:30:00-04:00</published></entry><entry><title>b</title><link href="https://www.bls.gov/news.release/archives/cpi_10152026.htm"/><id>b</id><published>2026-10-15T08:30:00-04:00</published></entry></feed>`;
    const transport = new FakeTransport([
      response(200, { "content-type": "application/atom+xml" }, xml),
      response(403),
      response(
        200,
        { "content-type": "text/html" },
        fixture("derived/cpi-09112026.html"),
      ),
    ]);
    expect(
      await build(db, scheduler, transport, clock).pollScope("rss:cpi", "w1"),
    ).toEqual({ kind: "access_blocked" });
    expect(transport.requests).toHaveLength(2);
    expect(
      db.get("SELECT 1 FROM connector_checkpoints WHERE source_id='bls'"),
    ).toBeUndefined();
    expect(scheduler.isRequestAllowed("bls")).toBe(false);
    db.close();
  });

  it("quarantines a corrupt snapshot with no checkpoint and dead-letters retry exhaustion without disabling future polling", async () => {
    const db = openSqliteDatabase(":memory:");
    migrateDatabase(db);
    const clock = new MutableClock("2026-09-15T12:00:00.000Z");
    const scheduler = new SqliteBlsSchedulerStore(db, clock);
    scheduler.configureScope({
      sourceId: "bls",
      scopeKey: "rss:cpi",
      targetIntervalSeconds: 300,
      nextDueAt: clock.now(),
    });
    expect(
      await build(
        db,
        scheduler,
        new FakeTransport([
          response(200, { "content-type": "application/atom+xml" }, "bad"),
        ]),
        clock,
      ).pollScope("rss:cpi", "w1"),
    ).toEqual({ kind: "snapshot_quarantined" });
    expect(
      db.get("SELECT 1 FROM connector_checkpoints WHERE source_id='bls'"),
    ).toBeUndefined();
    scheduler.configureScope({
      sourceId: "bls",
      scopeKey: "rss:cpi",
      targetIntervalSeconds: 300,
      nextDueAt: clock.now(),
    });
    const exhausted = build(
      db,
      scheduler,
      new FakeTransport([
        response(503),
        response(503),
        response(503),
        response(503),
      ]),
      clock,
    );
    expect(await exhausted.pollScope("rss:cpi", "w2")).toEqual({
      kind: "dead_letter",
    });
    expect(
      db.get<{ count: number }>("SELECT count(*) count FROM dead_letter_jobs")
        ?.count,
    ).toBe(1);
    expect(
      scheduler.findScopeHealth({ sourceId: "bls", scopeKey: "rss:cpi" })
        ?.healthStatus,
    ).toBe("degraded");
    db.close();
  });

  it("replays safely after a crash between artifact persistence and poll completion", async () => {
    const db = openSqliteDatabase(":memory:");
    migrateDatabase(db);
    const clock = new MutableClock("2026-09-15T12:00:00.000Z");
    const scheduler = new SqliteBlsSchedulerStore(db, clock);
    scheduler.configureScope({
      sourceId: "bls",
      scopeKey: "rss:cpi",
      targetIntervalSeconds: 300,
      nextDueAt: clock.now(),
    });
    const first = new FakeTransport([
      response(200, { "content-type": "application/atom+xml" }, oneCpiEntry()),
      response(
        200,
        { "content-type": "text/html" },
        fixture("derived/cpi-09112026.html"),
      ),
    ]);
    await expect(
      build(db, scheduler, first, clock, () => {
        throw new Error("crash");
      }).pollScope("rss:cpi", "w1"),
    ).rejects.toThrow("crash");
    expect(
      db.get<{ count: number }>("SELECT count(*) count FROM source_items")
        ?.count,
    ).toBe(1);
    expect(
      db.get("SELECT 1 FROM connector_checkpoints WHERE source_id='bls'"),
    ).toBeUndefined();

    clock.value = "2026-09-15T12:03:00.000Z";
    const second = new FakeTransport([
      response(200, { "content-type": "application/atom+xml" }, oneCpiEntry()),
      response(
        200,
        { "content-type": "text/html" },
        fixture("derived/cpi-09112026.html"),
      ),
    ]);
    expect(
      await build(db, scheduler, second, clock).pollScope("rss:cpi", "w2"),
    ).toMatchObject({ kind: "completed", counts: { unchanged: 1 } });
    expect(tableCounts(db)).toMatchObject({
      items: 1,
      versions: 1,
      observations: 1,
    });
    db.close();
  });

  it("processes a calendar scope as scheduling evidence without canonical artifacts", async () => {
    const db = openSqliteDatabase(":memory:");
    migrateDatabase(db);
    const clock = new MutableClock("2026-09-15T12:00:00.000Z");
    const scheduler = new SqliteBlsSchedulerStore(db, clock);
    scheduler.configureScope({
      sourceId: "bls",
      scopeKey: "calendar:ics",
      targetIntervalSeconds: 21_600,
      nextDueAt: clock.now(),
    });
    const transport = new FakeTransport([
      response(
        200,
        { "content-type": "text/calendar" },
        fixture("original/schedule/bls.ics"),
      ),
    ]);
    expect(
      await build(db, scheduler, transport, clock).pollScope(
        "calendar:ics",
        "w1",
      ),
    ).toMatchObject({ kind: "completed" });
    expect(
      db.get<{ count: number }>("SELECT count(*) count FROM source_items")
        ?.count,
    ).toBe(0);
    expect(
      db.get<{ cursor_payload: string }>(
        "SELECT cursor_payload FROM connector_checkpoints WHERE scope_key='calendar:ics'",
      )?.cursor_payload,
    ).toContain("scheduledEventCount");
    db.close();
  });

  it("records a non-allowlisted release page as a governed exclusion, not quarantine", async () => {
    const db = openSqliteDatabase(":memory:");
    migrateDatabase(db);
    const clock = new MutableClock("2026-09-15T12:00:00.000Z");
    const scheduler = new SqliteBlsSchedulerStore(db, clock);
    scheduler.configureScope({
      sourceId: "bls",
      scopeKey: "rss:cpi",
      targetIntervalSeconds: 300,
      nextDueAt: clock.now(),
    });
    const transport = new FakeTransport([
      response(200, { "content-type": "application/atom+xml" }, oneCpiEntry()),
      response(
        200,
        { "content-type": "text/html" },
        '<html lang="en"><head><title>Routine BLS Administrative Notice</title></head><body><h1>Routine BLS Administrative Notice</h1></body></html>',
      ),
    ]);

    expect(
      await build(db, scheduler, transport, clock).pollScope("rss:cpi", "w1"),
    ).toMatchObject({
      kind: "completed",
      counts: { excluded: 1, quarantined: 0 },
    });
    expect(
      db.get<{ count: number }>("SELECT count(*) count FROM quarantine_records")
        ?.count,
    ).toBe(0);
    expect(
      db.get<{ response_counts: string }>(
        "SELECT response_counts FROM connector_poll_runs WHERE source_id='bls'",
      )?.response_counts,
    ).toContain("NON_ALLOWLISTED_FAMILY");
    db.close();
  });
});

function build(
  db: ReturnType<typeof openSqliteDatabase>,
  scheduler: SqliteBlsSchedulerStore,
  transport: FakeTransport,
  clock: MutableClock,
  afterDurableOutcome?: (count: number) => void,
) {
  const budget = new FakeBudget();
  const access: BlsAccessControl = {
    isRequestAllowed: () => scheduler.isRequestAllowed("bls"),
    openCircuit: (reason, at) =>
      scheduler.openCircuit(
        "bls",
        reason,
        at,
        new Date(Date.parse(at) + 30 * 60_000).toISOString(),
      ),
  };
  const client = new BlsClient({
    sourceId: "bls",
    userAgent: "US Market News ops@example.com",
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 1_000,
    backoffCapMs: 30_000,
    maximumRedirects: 2,
    transport,
    budget,
    accessControl: access,
    clock,
    random: () => 0,
    wait: () => Promise.resolve(),
  });
  return new BlsPoller({
    config: parseBlsConnectorConfig(config()),
    client,
    scheduler,
    ingestion: new SqliteBlsIngestionStore(db),
    clock,
    idFactory: (prefix, value) =>
      `${prefix}-${createHash("sha256").update(value).digest("hex")}`,
    ...(afterDurableOutcome === undefined ? {} : { afterDurableOutcome }),
  });
}

function config() {
  return {
    sourceId: "bls",
    deliveryEndpointId: "bls_official",
    governanceStatus: "approved",
    sourceGovernanceReference: "NEWS_SOURCES.md#bls",
    rightsPolicySnapshotId: "bls-public-domain-v1",
    connectorVersion: "bls-stage-b-v1",
    userAgent: "US Market News ops@example.com",
    sqlitePath: "/tmp/bls.sqlite",
    requestRatePerSecond: 1,
    burstCapacity: 1,
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 1_000,
    backoffCapMs: 30_000,
    ordinaryRssIntervalSeconds: 300,
    releaseWindowRssIntervalSeconds: 60,
    calendarIntervalSeconds: 21_600,
    releaseWindowBeforeMinutes: 10,
    releaseWindowAfterMinutes: 20,
    bootstrapLookbackDays: 7,
    scopes: BLS_APPROVED_SCOPES,
  };
}
class MutableClock implements Clock {
  public constructor(public value: UtcTimestamp) {}
  public now() {
    return this.value;
  }
}
class FakeBudget implements BlsSharedRequestBudget {
  public acquisitions: RateLimitRequest[] = [];
  public pauses: UtcTimestamp[] = [];
  public acquire(value: RateLimitRequest) {
    this.acquisitions.push(value);
    return Promise.resolve();
  }
  public pauseUntil(value: UtcTimestamp) {
    this.pauses.push(value);
  }
}
class FakeTransport implements HttpTransport {
  public requests: HttpRequest[] = [];
  private index = 0;
  public constructor(private readonly responses: readonly HttpResponse[]) {}
  public send(request: HttpRequest) {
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
    receivedAt: "2026-09-15T12:00:00.000Z",
  };
}
function fixture(path: string) {
  return readFileSync(
    new URL(`../fixtures/bls/${path}`, import.meta.url),
    "utf8",
  );
}
function oneCpiEntry() {
  return `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><id>bls.gov:feed:cpi</id><title>CPI</title><entry><title>CPI</title><link href="https://www.bls.gov/news.release/archives/cpi_09112026.htm"/><id>bls-cpi-2026-09</id><published>2026-09-11T08:30:00-04:00</published></entry></feed>`;
}
function tableCounts(db: ReturnType<typeof openSqliteDatabase>) {
  return {
    items: db.get<{ n: number }>("SELECT count(*) n FROM source_items")?.n,
    versions: db.get<{ n: number }>(
      "SELECT count(*) n FROM source_item_versions",
    )?.n,
    observations: db.get<{ n: number }>(
      "SELECT count(*) n FROM source_item_observations",
    )?.n,
    metadata: db.get<{ n: number }>(
      "SELECT count(*) n FROM bls_release_metadata",
    )?.n,
  };
}
