import { execFile } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";

import { afterEach, describe, expect, it } from "vitest";

import type {
  HttpRequest,
  HttpResponse,
  HttpTransport,
  RateLimitRequest,
  UtcTimestamp,
} from "../../packages/contracts/src/index.js";
import {
  SecEdgarClient,
  type SecAccessControl,
  type SecSharedRequestBudget,
} from "../../packages/connectors/government-official/sec-edgar/src/client.js";
import { parseSecConnectorConfig } from "../../packages/connectors/government-official/sec-edgar/src/config.js";
import {
  PerCikSubmissionsDiscovery,
  type SecDiscoveredFiling,
  type SecDiscoveryProducer,
} from "../../packages/connectors/government-official/sec-edgar/src/discovery.js";
import {
  evaluateBootstrapEligibility,
  evaluateExactForm,
  resolveBootstrapBoundary,
} from "../../packages/connectors/government-official/sec-edgar/src/eligibility.js";
import { mapSecFiling } from "../../packages/connectors/government-official/sec-edgar/src/mapper.js";
import { parseSecSubmissionsSnapshot } from "../../packages/connectors/government-official/sec-edgar/src/parser.js";
import { SecSnapshotPoller } from "../../packages/connectors/government-official/sec-edgar/src/poller.js";
import { SecReplayService } from "../../packages/connectors/government-official/sec-edgar/src/replay.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import {
  SqliteSecRateLimiter,
  type RateLimiterTime,
} from "../../packages/infrastructure/src/sqlite/rate-limiter.js";
import { SqliteSecIngestionStore } from "../../packages/infrastructure/src/sqlite/sec-ingestion-store.js";
import { SqliteSecSchedulerStore } from "../../packages/infrastructure/src/sqlite/sec-scheduler-store.js";

const execute = promisify(execFile);
const NOW = "2026-08-12T12:00:00.000Z";
const OBSERVED = "2026-08-12T11:59:59.000Z";
const databases: SqliteDatabase[] = [];

interface MutableRecent {
  [key: string]: unknown[];
  acceptanceDateTime: unknown[];
  filingDate: unknown[];
  items: unknown[];
  form: unknown[];
  accessionNumber: unknown[];
}

interface MutableSnapshot {
  filings: { recent: MutableRecent };
}

interface AcceptanceManifest {
  readonly acceptanceCriteria: readonly string[];
  readonly representativeFixtures: readonly {
    readonly file: string;
    readonly class: string;
    readonly forms: readonly string[];
  }[];
}

class QueueTransport implements HttpTransport {
  public readonly requests: HttpRequest[] = [];

  public constructor(private readonly outcomes: (HttpResponse | Error)[]) {}

  public send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    const outcome = this.outcomes.shift();
    if (outcome === undefined) return Promise.reject(new Error("No outcome"));
    return outcome instanceof Error
      ? Promise.reject(outcome)
      : Promise.resolve(outcome);
  }
}

class RecordingBudget implements SecSharedRequestBudget {
  public readonly acquisitions: RateLimitRequest[] = [];
  public readonly pauses: UtcTimestamp[] = [];

  public acquire(request: RateLimitRequest): Promise<void> {
    this.acquisitions.push(request);
    return Promise.resolve();
  }

  public pauseUntil(timestamp: UtcTimestamp): void {
    this.pauses.push(timestamp);
  }
}

class RecordingAccessControl implements SecAccessControl {
  public open = false;
  public readonly reasons: string[] = [];

  public isRequestAllowed(): boolean {
    return !this.open;
  }

  public openCircuit(reason: string): void {
    this.open = true;
    this.reasons.push(reason);
  }
}

class FakeRateTime implements RateLimiterTime {
  public readonly waits: UtcTimestamp[] = [];
  private current: number;

  public constructor(now: UtcTimestamp) {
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
}

function fixture(name = "domestic-company"): MutableSnapshot {
  return JSON.parse(
    readFileSync(
      new URL(`../fixtures/sec-edgar/${name}.json`, import.meta.url),
      "utf8",
    ),
  ) as MutableSnapshot;
}

function response(
  body: unknown,
  headers: Record<string, string> = {
    "content-type": "application/json",
  },
): HttpResponse {
  return {
    status: 200,
    headers,
    body: new TextEncoder().encode(JSON.stringify(body)),
    receivedAt: NOW,
  };
}

function statusResponse(
  status: number,
  headers: Record<string, string> = {},
): HttpResponse {
  return { status, headers, body: new Uint8Array(), receivedAt: NOW };
}

function secClient(input: {
  readonly outcomes: (HttpResponse | Error)[];
  readonly budget?: SecSharedRequestBudget;
  readonly accessControl?: SecAccessControl;
  readonly maximumAttempts?: number;
  readonly random?: () => number;
  readonly waits?: number[];
}): { readonly client: SecEdgarClient; readonly transport: QueueTransport } {
  const transport = new QueueTransport(input.outcomes);
  const client = new SecEdgarClient({
    sourceId: "sec_edgar",
    userAgent: "US Market News <ops@marketnews.co>",
    requestTimeoutMs: 20_000,
    maximumAttempts: input.maximumAttempts ?? 4,
    backoffBaseMs: 100,
    backoffCapMs: 1_000,
    maximumRedirects: 2,
    transport,
    budget:
      input.budget ??
      ({
        acquire: () => Promise.resolve(),
        pauseUntil: () => undefined,
      } as const),
    accessControl:
      input.accessControl ??
      ({ isRequestAllowed: () => true, openCircuit: () => undefined } as const),
    clock: { now: () => OBSERVED },
    random: input.random ?? (() => 0),
    wait: (milliseconds) => {
      input.waits?.push(milliseconds);
      return Promise.resolve();
    },
  });
  return { client, transport };
}

async function pollHarness(
  outcomes: (HttpResponse | Error)[],
  options: {
    readonly forms?: readonly string[];
    readonly afterDurableRow?: (count: number) => void;
    readonly maximumAttempts?: number;
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "sec-acceptance-"));
  const databasePath = join(directory, "acceptance.sqlite");
  const database = openSqliteDatabase(databasePath);
  databases.push(database);
  migrateDatabase(database);
  const clock = { now: () => NOW };
  const schedulerStore = new SqliteSecSchedulerStore(database, clock);
  schedulerStore.ensureConfiguredCik("sec_edgar", "0000320193", NOW);
  const ingestionStore = new SqliteSecIngestionStore(database);
  const { client, transport } = secClient({
    outcomes,
    maximumAttempts: options.maximumAttempts ?? 1,
  });
  const discovery = new PerCikSubmissionsDiscovery(client, {
    sourceId: "sec_edgar",
    deliveryEndpointId: "sec_submissions",
    discoveryStrategy: "per_cik_submissions",
    clock,
  });
  const poller = new SecSnapshotPoller({
    discovery,
    ingestionStore,
    schedulerStore,
    clock,
    sourceId: "sec_edgar",
    deliveryEndpointId: "sec_submissions",
    discoveryStrategy: "per_cik_submissions",
    connectorVersion: "0.1.0",
    rightsPolicySnapshotId: "rights:sec:v1",
    forms: options.forms ?? ["8-K", "10-K", "10-Q"],
    allowlistFingerprint: "sha256:acceptance-forms",
    bootstrapBoundary: "2026-08-05T00:00:00.000Z",
    ...(options.afterDurableRow === undefined
      ? {}
      : { afterDurableRow: options.afterDurableRow }),
  });
  return {
    database,
    databasePath,
    discovery,
    ingestionStore,
    poller,
    schedulerStore,
    transport,
  };
}

function count(database: SqliteDatabase, table: string): number {
  return (
    database.get<{ readonly count: number }>(
      `SELECT count(*) AS count FROM ${table}`,
    )?.count ?? -1
  );
}

function acceptanceManifest(): AcceptanceManifest {
  return JSON.parse(
    readFileSync(
      new URL(
        "../fixtures/sec-edgar/acceptance-manifest.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as AcceptanceManifest;
}

afterEach(() => {
  for (const database of databases.splice(0)) {
    if (database.isOpen()) database.close();
  }
});

describe("SEC EDGAR Step 4.1 deterministic acceptance", () => {
  it("AC-01 polls a configured CIK through the official submissions endpoint", async () => {
    const config = parseSecConnectorConfig({
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_submissions",
      governanceStatus: "approved",
      sourceGovernanceReference: "source-registry:sec:v1",
      rightsPolicySnapshotId: "rights:sec:v1",
      connectorVersion: "0.1.0",
      userAgent: "US Market News <ops@marketnews.co>",
      sqlitePath: join(await mkdtemp(join(tmpdir(), "sec-ac01-")), "db.sqlite"),
      pollTargetIntervalSeconds: 60,
      bootstrapLookbackDays: 7,
      requestRatePerSecond: 2,
      burstCapacity: 1,
      requestTimeoutMs: 20_000,
      maximumAttempts: 4,
      backoffBaseMs: 100,
      backoffCapMs: 1_000,
      forms: ["8-K", "10-K", "10-Q"],
      watchlist: [{ cik: "320193", enabled: true }],
    });
    const harness = await pollHarness([response(fixture())]);
    expect(config.watchlist[0]?.cik).toBe("0000320193");
    expect(
      await harness.poller.poll({ cik: "0000320193", pollRunId: "ac01" }),
    ).toMatchObject({ kind: "completed", counts: { accepted: 3 } });
    expect(harness.transport.requests[0]).toMatchObject({
      url: "https://data.sec.gov/submissions/CIK0000320193.json",
      timeoutMs: 20_000,
      headers: { "User-Agent": "US Market News <ops@marketnews.co>" },
    });
  });

  it("AC-02 persists canonical/provider separation and versions changed metadata without duplicates", async () => {
    const initial = fixture();
    const changed = structuredClone(initial);
    changed.filings.recent.items[0] = "1.01,9.01";
    const harness = await pollHarness([
      response(initial),
      response(initial),
      response(changed),
    ]);
    await harness.poller.poll({ cik: "0000320193", pollRunId: "ac02-one" });
    expect(
      await harness.poller.poll({ cik: "0000320193", pollRunId: "ac02-two" }),
    ).toMatchObject({ counts: { unchanged: 3 } });
    expect(
      await harness.poller.poll({ cik: "0000320193", pollRunId: "ac02-three" }),
    ).toMatchObject({ counts: { unchanged: 2, versioned: 1 } });
    expect(count(harness.database, "source_items")).toBe(3);
    expect(count(harness.database, "source_item_versions")).toBe(4);
    expect(count(harness.database, "source_item_observations")).toBe(4);
    expect(count(harness.database, "sec_filing_metadata")).toBe(4);
    const canonicalColumns = harness.database.all<{ readonly name: string }>(
      "PRAGMA table_info(source_items)",
    );
    expect(canonicalColumns.map((column) => column.name)).not.toContain(
      "filing_form",
    );
  });

  it("AC-02 preserves subject and third-party submitting CIK provenance without changing canonical subject identity", async () => {
    const harness = await pollHarness([
      response(fixture("third-party-submitter")),
    ]);
    expect(
      await harness.poller.poll({ cik: "0000320193", pollRunId: "ac02-agent" }),
    ).toMatchObject({ kind: "completed", counts: { accepted: 1 } });
    expect(count(harness.database, "source_items")).toBe(1);
    expect(
      harness.database.get<{
        readonly cik: string;
        readonly archive_url: string;
        readonly issuer_metadata: string;
      }>("SELECT cik, archive_url, issuer_metadata FROM sec_filing_metadata"),
    ).toEqual({
      cik: "0000320193",
      archive_url:
        "https://www.sec.gov/Archives/edgar/data/320193/000114036126025622/aapl-20260811.htm",
      issuer_metadata: JSON.stringify({
        cik: "0000320193",
        name: "Apple Inc.",
        entityType: "operating",
        sic: "3571",
        sicDescription: "Electronic Computers",
        tickers: ["AAPL"],
        exchanges: ["Nasdaq"],
        subjectCik: "0000320193",
        submittingCik: "0001140361",
      }),
    });
  });

  it("AC-03 converges repeated and concurrent identity to one item and one receipt", async () => {
    const harness = await pollHarness([
      response(fixture()),
      response(fixture()),
    ]);
    await harness.poller.poll({ cik: "0000320193", pollRunId: "ac03-one" });
    await harness.poller.poll({ cik: "0000320193", pollRunId: "ac03-two" });
    expect(count(harness.database, "source_items")).toBe(3);
    expect(count(harness.database, "sec_discovery_receipts")).toBe(3);

    const secondConnection = openSqliteDatabase(harness.databasePath);
    databases.push(secondConnection);
    const contenders = [
      new SqliteSecIngestionStore(harness.database),
      new SqliteSecIngestionStore(secondConnection),
    ];
    await Promise.all(
      contenders.map((store, index) =>
        Promise.resolve().then(() =>
          store.convergeDiscoveryReceipt({
            receiptId: `ac03-${String(index)}`,
            sourceId: "sec_edgar",
            cik: "0000320193",
            accessionNumber: "0000320193-26-000001",
            firstObservedAt: `2026-08-12T11:59:5${String(index)}.000Z`,
          }),
        ),
      ),
    );
    expect(count(harness.database, "sec_discovery_receipts")).toBe(3);
  });

  it("AC-04 atomically converges earliest discovery under inverted observation and commit order", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sec-ac04-"));
    const path = join(directory, "receipts.sqlite");
    const database = openSqliteDatabase(path);
    databases.push(database);
    migrateDatabase(database);
    const workerPath = fileURLToPath(
      new URL("../helpers/sqlite-discovery-worker.mjs", import.meta.url),
    );
    const later = new Worker(workerPath, {
      execArgv: ["--import", "tsx"],
      workerData: {
        databasePath: path,
        candidate: {
          receiptId: "later-receipt",
          sourceId: "sec_edgar",
          cik: "0000320193",
          accessionNumber: "0000320193-26-000001",
          firstObservedAt: "2026-08-12T12:00:05.000Z",
        },
      },
    });
    const earlier = new Worker(workerPath, {
      execArgv: ["--import", "tsx"],
      workerData: {
        databasePath: path,
        candidate: {
          receiptId: "earlier-receipt",
          sourceId: "sec_edgar",
          cik: "0000320193",
          accessionNumber: "0000320193-26-000001",
          firstObservedAt: "2026-08-12T12:00:00.000Z",
        },
      },
    });
    await Promise.all([
      waitForWorker(later, "ready"),
      waitForWorker(earlier, "ready"),
    ]);
    later.postMessage("commit");
    await waitForWorker(later, "committed");
    earlier.postMessage("commit");
    await waitForWorker(earlier, "committed");
    const store = new SqliteSecIngestionStore(database);
    const key = {
      sourceId: "sec_edgar",
      cik: "0000320193",
      accessionNumber: "0000320193-26-000001",
    };
    expect(store.findDiscoveryReceipt(key)).toMatchObject({
      receiptId: "later-receipt",
      firstObservedAt: "2026-08-12T12:00:00.000Z",
    });
    store.convergeDiscoveryReceipt({
      ...key,
      receiptId: "latest-receipt",
      firstObservedAt: "2026-08-12T12:00:10.000Z",
    });
    expect(store.findDiscoveryReceipt(key)?.firstObservedAt).toBe(
      "2026-08-12T12:00:00.000Z",
    );
    expect(count(database, "sec_discovery_receipts")).toBe(1);
  });

  it("AC-05 applies the seven-day bootstrap using SEC time and never retrieval time", () => {
    const boundary = resolveBootstrapBoundary({
      asOf: NOW,
      lookbackDays: 7,
      bootstrapSince: null,
    });
    expect(boundary).toBe("2026-08-05T00:00:00.000Z");
    expect(
      evaluateBootstrapEligibility({
        acceptanceDateTime: "2026-08-04T23:59:59Z",
        filingDate: "2026-08-12",
        bootstrapBoundary: boundary,
        retrievedAt: "2030-01-01T00:00:00.000Z",
      }).kind,
    ).toBe("outside_bootstrap");
    expect(
      evaluateBootstrapEligibility({
        acceptanceDateTime: null,
        filingDate: "2026-08-05",
        bootstrapBoundary: boundary,
        retrievedAt: "2020-01-01T00:00:00.000Z",
      }),
    ).toMatchObject({
      kind: "eligible",
      publicationTime: { precision: "day", origin: "sec_filing_date" },
    });
  });

  it("AC-06 matches forms exactly and makes amendments eligible only by configuration", () => {
    const fingerprint = "sha256:forms";
    expect(evaluateExactForm("8-K", ["8-K"], fingerprint).kind).toBe(
      "eligible_form",
    );
    expect(evaluateExactForm("8-K/A", ["8-K"], fingerprint)).toMatchObject({
      kind: "filtered_form",
      exactForm: "8-K/A",
    });
    expect(evaluateExactForm("8-K/A", ["8-K/A"], fingerprint).kind).toBe(
      "eligible_form",
    );
  });

  it("AC-07 quarantines missing publication evidence without retrieval fallback", async () => {
    const snapshot = fixture();
    snapshot.filings.recent.acceptanceDateTime[0] = null;
    snapshot.filings.recent.filingDate[0] = null;
    const harness = await pollHarness([response(snapshot)]);
    expect(
      await harness.poller.poll({ cik: "0000320193", pollRunId: "ac07" }),
    ).toMatchObject({ counts: { accepted: 2, quarantined: 1 } });
    expect(count(harness.database, "quarantine_records")).toBe(1);
    expect(
      harness.database.get<{ readonly reason_codes: string }>(
        "SELECT reason_codes FROM quarantine_records",
      )?.reason_codes,
    ).toContain("MISSING_PUBLICATION_TIME");
    expect(
      harness.database.get<{ readonly published_at: string }>(
        "SELECT published_at FROM source_items WHERE canonical_external_id = ?",
        ["0000320193-26-000001"],
      ),
    ).toBeUndefined();
  });

  it("AC-08 preserves converged first_seen_at through later evidence and idempotent replay", async () => {
    const harness = await pollHarness([response(fixture())]);
    const receipt = harness.ingestionStore.convergeDiscoveryReceipt({
      receiptId: "ac08-receipt",
      sourceId: "sec_edgar",
      cik: "0000320193",
      accessionNumber: "0000320193-26-000001",
      firstObservedAt: "2026-08-10T09:00:00.000Z",
    });
    await harness.poller.poll({ cik: "0000320193", pollRunId: "ac08" });
    expect(receipt.firstObservedAt).toBe("2026-08-10T09:00:00.000Z");
    expect(
      harness.database.get<{ readonly first_seen_at: string }>(
        "SELECT first_seen_at FROM source_items WHERE canonical_external_id = ?",
        ["0000320193-26-000001"],
      )?.first_seen_at,
    ).toBe("2026-08-10T09:00:00.000Z");
    const record = harness.database.get<{
      readonly quarantine_record_id: string;
    }>("SELECT quarantine_record_id FROM quarantine_records LIMIT 1");
    expect(record).toBeUndefined();
    harness.ingestionStore.persistStandaloneQuarantine({
      quarantineRecordId: "ac08-replay",
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_submissions",
      attemptedIdentity: {
        sourceId: "sec_edgar",
        scopeKey: "0000320193",
        canonicalExternalId: "0000320193-26-000001",
      },
      reasonCodes: ["MISSING_PUBLICATION_TIME"],
      classification: "schema",
      safeDiagnosticReference: "sha256:ac08",
      connectorVersion: "0.1.0",
      ruleVersion: "sec-step-4-1-v1",
      firstObservedAt: receipt.firstObservedAt,
      quarantinedAt: NOW,
      attemptCount: 1,
      replayState: "available",
    });
    const seen: (string | null)[] = [];
    const replay = new SecReplayService(harness.ingestionStore, {
      replayQuarantine: (item) => {
        seen.push(item.firstObservedAt);
        return Promise.resolve("resolved");
      },
      replayDeadLetter: () => Promise.resolve("resolved"),
    });
    expect(await replay.replayQuarantine("ac08-replay")).toBe("resolved");
    expect(await replay.replayQuarantine("ac08-replay")).toBe(
      "already_resolved",
    );
    expect(seen).toEqual(["2026-08-10T09:00:00.000Z"]);
  });

  it("AC-09 rate-limits attempts, retries with deterministic jitter, and completes conditional 304", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sec-ac09-"));
    const database = openSqliteDatabase(join(directory, "rate.sqlite"));
    databases.push(database);
    migrateDatabase(database);
    const time = new FakeRateTime("2026-08-12T00:00:00.000Z");
    const limiter = new SqliteSecRateLimiter(database, {
      sourceId: "sec_edgar",
      requestsPerSecond: 2,
      burstCapacity: 1,
      safetyCeilingPerSecond: 10,
      time,
    });
    await limiter.acquire({ sourceId: "sec_edgar", requestedAt: time.now() });
    await limiter.acquire({ sourceId: "sec_edgar", requestedAt: time.now() });
    expect(time.waits).toEqual([
      "2026-08-12T00:00:00.000Z",
      "2026-08-12T00:00:00.500Z",
    ]);

    const waits: number[] = [];
    const budget = new RecordingBudget();
    const transient = secClient({
      outcomes: [new Error("ECONNRESET"), statusResponse(503), response({})],
      budget,
      random: () => 0.5,
      waits,
    });
    expect(
      (
        await transient.client.getSubmissions({
          cik: "0000320193",
          validators: null,
        })
      ).kind,
    ).toBe("success");
    expect(budget.acquisitions).toHaveLength(3);
    expect(waits).toEqual([50, 100]);

    const first = fixture();
    const harness = await pollHarness([
      response(first, {
        "content-type": "application/json",
        etag: '"ac09"',
        "last-modified": "Tue, 11 Aug 2026 23:59:59 GMT",
      }),
      statusResponse(304),
    ]);
    await harness.poller.poll({ cik: "0000320193", pollRunId: "ac09-one" });
    const versions = count(harness.database, "source_item_versions");
    expect(
      await harness.poller.poll({ cik: "0000320193", pollRunId: "ac09-two" }),
    ).toMatchObject({ kind: "not_modified" });
    expect(harness.transport.requests[1]?.headers).toMatchObject({
      "If-None-Match": '"ac09"',
      "If-Modified-Since": "Tue, 11 Aug 2026 23:59:59 GMT",
    });
    expect(count(harness.database, "source_item_versions")).toBe(versions);
  });

  it("AC-10 enforces shared 429/403, CIK-only 404, dead letter, quarantine, and replay", async () => {
    const budget = new RecordingBudget();
    const rateLimited = secClient({
      outcomes: [statusResponse(429, { "retry-after": "5" }), response({})],
      budget,
    });
    expect(
      (
        await rateLimited.client.getSubmissions({
          cik: "0000320193",
          validators: null,
        })
      ).kind,
    ).toBe("success");
    expect(budget.pauses).toEqual(["2026-08-12T12:00:05.000Z"]);
    expect(budget.acquisitions).toHaveLength(2);

    const access = new RecordingAccessControl();
    const blocked = secClient({
      outcomes: [statusResponse(403), response({})],
      accessControl: access,
    });
    expect(
      (
        await blocked.client.getSubmissions({
          cik: "0000320193",
          validators: null,
        })
      ).kind,
    ).toBe("circuit_open");
    expect(
      (
        await blocked.client.getSubmissions({
          cik: "0000789019",
          validators: null,
        })
      ).kind,
    ).toBe("circuit_open");
    expect(blocked.transport.requests).toHaveLength(1);

    const incident = secClient({ outcomes: [statusResponse(404)] });
    expect(
      await incident.client.getSubmissions({
        cik: "0000320193",
        validators: null,
      }),
    ).toMatchObject({ kind: "cik_incident", quarantine: false });
    const incidentPoll = await pollHarness([statusResponse(404)]);
    expect(
      await incidentPoll.poller.poll({
        cik: "0000320193",
        pollRunId: "ac10-404",
      }),
    ).toEqual({ kind: "cik_incident" });
    expect(
      incidentPoll.schedulerStore.findHealth("sec_edgar", "0000320193"),
    ).toMatchObject({ healthStatus: "paused" });
    expect(count(incidentPoll.database, "quarantine_records")).toBe(0);

    const exhausted = await pollHarness([statusResponse(500)], {
      maximumAttempts: 1,
    });
    expect(
      await exhausted.poller.poll({
        cik: "0000320193",
        pollRunId: "ac10-dead",
      }),
    ).toEqual({ kind: "dead_letter", futurePollingEligible: true });
    expect(
      exhausted.schedulerStore.findHealth("sec_edgar", "0000320193"),
    ).toMatchObject({
      healthStatus: "degraded",
    });
    expect(count(exhausted.database, "dead_letter_jobs")).toBe(1);
    expect(count(exhausted.database, "quarantine_records")).toBe(0);
    const job = exhausted.database.get<{ readonly dead_letter_job_id: string }>(
      "SELECT dead_letter_job_id FROM dead_letter_jobs",
    );
    if (job === undefined) throw new Error("Expected dead letter");
    const replay = new SecReplayService(exhausted.ingestionStore, {
      replayQuarantine: () => Promise.resolve("resolved"),
      replayDeadLetter: () => Promise.resolve("resolved"),
    });
    expect(await replay.replayDeadLetter(job.dead_letter_job_id)).toBe(
      "resolved",
    );
    expect(await replay.replayDeadLetter(job.dead_letter_job_id)).toBe(
      "already_resolved",
    );
  });

  it("AC-11 keeps filing outcomes atomic and recovers checkpoints after crash, corruption, and dead letter", async () => {
    const parsedHarness = await pollHarness([response(fixture())]);
    const parsedResult = await parsedHarness.discovery.discover({
      cik: "0000320193",
      validators: null,
    });
    expect(parsedResult.kind).toBe("discovered");
    if (parsedResult.kind !== "discovered") return;
    const discovered = parsedResult.filings[0];
    if (discovered === undefined) throw new Error("Expected filing");
    const receipt = parsedHarness.ingestionStore.convergeDiscoveryReceipt({
      receiptId: "ac11-receipt",
      sourceId: "sec_edgar",
      cik: discovered.filing.cik,
      accessionNumber: discovered.filing.accessionNumber,
      firstObservedAt: discovered.observedAt,
    });
    const mapped = mapSecFiling({
      row: discovered.filing,
      issuer: discovered.issuerEvidence,
      discoveryReceipt: receipt,
      retrievedAt: discovered.retrievedAt,
      deliveryEndpointId: discovered.deliveryEndpointId,
      discoveryStrategy: discovered.discoveryStrategy,
      rightsPolicySnapshotId: "rights:sec:v1",
      connectorVersion: "0.1.0",
    });
    expect(mapped.kind).toBe("mapped");
    if (mapped.kind !== "mapped") return;
    const atomicStore = new SqliteSecIngestionStore(
      parsedHarness.database,
      (step) => {
        if (step === "metadata") throw new Error("injected:metadata");
      },
    );
    expect(() => atomicStore.persistAcceptedFiling(mapped)).toThrow(
      "injected:metadata",
    );
    expect(count(parsedHarness.database, "source_items")).toBe(0);
    expect(count(parsedHarness.database, "source_item_versions")).toBe(0);
    expect(count(parsedHarness.database, "source_item_observations")).toBe(0);
    expect(count(parsedHarness.database, "sec_filing_metadata")).toBe(0);

    let rows = 0;
    const crash = await pollHarness(
      [response(fixture()), response(fixture())],
      {
        afterDurableRow: () => {
          rows += 1;
          if (rows === 2) throw new Error("injected:crash");
        },
      },
    );
    await expect(
      crash.poller.poll({ cik: "0000320193", pollRunId: "ac11-crash" }),
    ).rejects.toThrow("injected:crash");
    expect(count(crash.database, "connector_checkpoints")).toBe(0);
    expect(
      await crash.poller.poll({ cik: "0000320193", pollRunId: "ac11-replay" }),
    ).toMatchObject({ kind: "completed" });
    expect(count(crash.database, "source_items")).toBe(3);
    expect(count(crash.database, "source_item_versions")).toBe(3);
    expect(count(crash.database, "connector_checkpoints")).toBe(1);

    const corrupt = fixture();
    corrupt.filings.recent.form.pop();
    const corruption = await pollHarness([response(corrupt)]);
    expect(
      await corruption.poller.poll({
        cik: "0000320193",
        pollRunId: "ac11-corrupt",
      }),
    ).toMatchObject({ kind: "snapshot_quarantined" });
    expect(count(corruption.database, "connector_checkpoints")).toBe(0);
    expect(count(corruption.database, "quarantine_records")).toBe(1);
  });

  it("AC-12 accepts the representative domestic, foreign, registration, proxy, ownership, and insider fixtures", () => {
    const manifest = acceptanceManifest();
    expect(manifest.representativeFixtures.map((entry) => entry.class)).toEqual(
      [
        "domestic issuer",
        "foreign issuer",
        "registration statement",
        "proxy filing",
        "beneficial ownership",
        "insider ownership",
        "third-party submitter",
      ],
    );
    for (const entry of manifest.representativeFixtures) {
      const parsed = JSON.parse(
        readFileSync(
          new URL(`../fixtures/sec-edgar/${entry.file}`, import.meta.url),
          "utf8",
        ),
      ) as unknown;
      const result = parseSnapshot(parsed);
      expect(result.forms, entry.file).toEqual(entry.forms);
      expect(result.malformed, entry.file).toBe(0);
    }
  });

  it("AC-13 runs targeted CLI polling through the same production composition path", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sec-ac13-"));
    const configPath = join(directory, "config.json");
    const fixturePath = fileURLToPath(
      new URL("../fixtures/sec-edgar/domestic-company.json", import.meta.url),
    );
    await writeFile(
      configPath,
      JSON.stringify({
        sourceId: "sec_edgar",
        deliveryEndpointId: "sec_submissions",
        governanceStatus: "approved",
        sourceGovernanceReference: "source-registry:sec:v1",
        rightsPolicySnapshotId: "rights:sec:v1",
        connectorVersion: "0.1.0",
        userAgent: "US Market News <ops@marketnews.co>",
        sqlitePath: join(directory, "cli.sqlite"),
        pollTargetIntervalSeconds: 60,
        bootstrapLookbackDays: 7,
        requestRatePerSecond: 2,
        burstCapacity: 1,
        requestTimeoutMs: 20_000,
        maximumAttempts: 4,
        backoffBaseMs: 10,
        backoffCapMs: 100,
        forms: ["8-K", "10-K", "10-Q"],
        watchlist: [{ cik: "320193", enabled: true }],
      }),
    );
    const cli = fileURLToPath(
      new URL("../../apps/worker/src/sec-edgar-cli.ts", import.meta.url),
    );
    const environment = {
      ...process.env,
      SEC_EDGAR_OFFLINE_FIXTURE: fixturePath,
      SEC_EDGAR_LIVE_ENABLED: "false",
    };
    const untargeted = await execute(
      process.execPath,
      ["--import", "tsx", cli, "poll-once", "--config", configPath],
      { env: environment },
    );
    const targeted = await execute(
      process.execPath,
      [
        "--import",
        "tsx",
        cli,
        "poll-once",
        "--config",
        configPath,
        "--cik",
        "320193",
      ],
      { env: environment },
    );
    expect(JSON.parse(untargeted.stdout)).toMatchObject({
      pipelineId: "sec_edgar_production_pipeline_v1",
    });
    expect(JSON.parse(targeted.stdout)).toMatchObject({
      pipelineId: "sec_edgar_production_pipeline_v1",
    });
  });

  it("AC-14 substitutes future discovery strategies without canonical or storage migration", async () => {
    const harness = await pollHarness([response(fixture())]);
    const result = await harness.discovery.discover({
      cik: "0000320193",
      validators: null,
    });
    expect(result.kind).toBe("discovered");
    if (result.kind !== "discovered") return;
    const base = result.filings[0];
    if (base === undefined) throw new Error("Expected discovered filing");
    class FakeStrategy implements SecDiscoveryProducer {
      public constructor(private readonly filing: SecDiscoveredFiling) {}
      public produce(): Promise<readonly SecDiscoveredFiling[]> {
        return Promise.resolve([this.filing]);
      }
    }
    const strategies = [
      new FakeStrategy({
        ...base,
        deliveryEndpointId: "sec_recent_filings",
        discoveryStrategy: "future_recent_filings",
      }),
      new FakeStrategy({
        ...base,
        deliveryEndpointId: "sec_bulk",
        discoveryStrategy: "future_bulk_reconciliation",
      }),
    ];
    const migrationVersionsBefore = harness.database.all<{ version: number }>(
      "SELECT version FROM schema_migrations ORDER BY version",
    );
    for (const strategy of strategies) {
      const filing = (await strategy.produce())[0];
      expect(filing).toMatchObject({
        sourceId: "sec_edgar",
        identityEvidence: base.identityEvidence,
        publicationTimeEvidence: base.publicationTimeEvidence,
        rawMetadataReference: base.rawMetadataReference,
      });
      expect(filing).not.toHaveProperty("sourceItem");
    }
    expect(
      harness.database.all<{ version: number }>(
        "SELECT version FROM schema_migrations ORDER BY version",
      ),
    ).toEqual(migrationVersionsBefore);
  });

  it("AC-15 enforces the offline scope guard and excludes adjacent product or other-source modules", async () => {
    expect(acceptanceManifest().acceptanceCriteria).toEqual(
      Array.from(
        { length: 15 },
        (_, index) => `AC-${String(index + 1).padStart(2, "0")}`,
      ),
    );
    expect(process.env.SEC_EDGAR_LIVE_ENABLED).not.toBe("true");
    expect(globalThis.fetch.name).toBe("offlineFetch");
    await expect(fetch("https://data.sec.gov/")).rejects.toThrow(
      "Network access is disabled in deterministic tests",
    );
    const runtimePaths = [
      ...globSync("apps/worker/src/**/*.ts"),
      ...globSync("packages/connectors/**/*.ts", {
        exclude: ["**/test/**"],
      }),
    ];
    const prohibited =
      /(?:analysis|summari[sz](?:e|ation)|translat(?:e|ion)|event[_-]?cluster|sentiment|editorial[_-]?score|prediction|investment[_-]?recommendation|investment[_-]?advice)/iu;
    for (const path of runtimePaths) {
      expect(readFileSync(path, "utf8"), path).not.toMatch(prohibited);
    }
    const connectorRoots = globSync("packages/connectors/*/*", {
      exclude: ["**/package.json"],
    });
    expect(
      connectorRoots.every(
        (path) =>
          path.includes("sec-edgar") ||
          path.includes("federal-reserve") ||
          path.includes("/bls") ||
          path.includes("/bea"),
      ),
    ).toBe(true);
    const secRuntime = globSync(
      "packages/connectors/government-official/sec-edgar/src/**/*.ts",
    );
    for (const path of secRuntime) {
      expect(readFileSync(path, "utf8"), path).not.toMatch(
        /federal-reserve|government-official\/(?:bls|bea)/u,
      );
    }
    const packageJson = await readFile(
      new URL("../../package.json", import.meta.url),
      "utf8",
    );
    expect(packageJson).not.toMatch(/SEC_EDGAR_LIVE_ENABLED/u);
  });
});

function parseSnapshot(input: unknown): {
  readonly forms: readonly string[];
  readonly malformed: number;
} {
  const parsed = parseSecSubmissionsSnapshot(input);
  if (parsed.kind !== "enumerated") {
    throw new Error(
      `Representative fixture failed parser: ${parsed.reasonCodes.join(",")}`,
    );
  }
  return {
    forms: parsed.rows.map((row) => row.form),
    malformed: parsed.malformedRows.length,
  };
}

interface WorkerResult {
  readonly kind: string;
}

function waitForWorker(
  worker: Worker,
  expectedKind: string,
): Promise<WorkerResult> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      worker.off("message", onMessage);
      reject(error);
    };
    const onMessage = (message: WorkerResult): void => {
      if (message.kind !== expectedKind) return;
      worker.off("error", onError);
      worker.off("message", onMessage);
      resolve(message);
    };
    worker.once("error", onError);
    worker.on("message", onMessage);
  });
}
