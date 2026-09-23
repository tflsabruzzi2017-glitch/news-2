import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  BLS_CONTROLLED_SMOKE_FIRST_URL,
  BLS_CONTROLLED_SMOKE_MAX_ATTEMPTS,
  runBlsControlledSmoke,
} from "../../apps/worker/src/bls-controlled-smoke.js";
import type {
  HttpRequest,
  HttpResponse,
  HttpTransport,
  UtcTimestamp,
} from "../../packages/contracts/src/index.js";
import { BLS_APPROVED_SCOPES } from "../../packages/connectors/government-official/bls/src/config.js";

const observedAt = "2026-09-12T12:00:00.000Z";
const archiveUrl = "https://www.bls.gov/news.release/archives/cpi_09112026.htm";

describe("BLS controlled live-smoke runner", () => {
  it("fixes the first URL to CPI and requires exact live opt-in plus explicit invocation", async () => {
    expect(BLS_CONTROLLED_SMOKE_FIRST_URL).toBe(
      "https://www.bls.gov/feed/cpi.rss",
    );
    expect(BLS_CONTROLLED_SMOKE_MAX_ATTEMPTS).toBe(4);
    const factory = () => new QueueTransport([]);
    for (const value of [undefined, "", "false", "0", "1", "yes", "TRUE"]) {
      const environment =
        value === undefined ? {} : { BLS_LIVE_ENABLED: value };
      await expect(
        runBlsControlledSmoke(config("/tmp/normal-bls.sqlite"), environment, {
          createLiveTransport: factory,
        }),
      ).rejects.toThrow(/exact explicit opt-in/u);
    }
  });

  it("stops after one actual attempt on first-request 403", async () => {
    const transport = new QueueTransport([response(403, {}, "denied")]);
    const result = await run(transport);

    expect(result.decision).toBe("blocked_access_control");
    expect(result.classification).toBe(
      "BLS CONTROLLED LIVE SMOKE — BLOCKED BY SOURCE ACCESS CONTROL",
    );
    expect(transport.requests.map(({ url }) => url)).toEqual([
      BLS_CONTROLLED_SMOKE_FIRST_URL,
    ]);
    expect(result.attemptCount).toBe(1);
    expect(result.accessState).toMatchObject({
      circuitState: "open",
      rateStateVersion: 1,
    });
  });

  it("stops after one actual attempt on first-request 429 while normal client behavior remains separately tested", async () => {
    const transport = new QueueTransport([
      response(429, { "retry-after": "20" }, "limited"),
    ]);
    const result = await run(transport);

    expect(result.decision).toBe("blocked_rate_limit");
    expect(result.attemptCount).toBe(1);
    expect(transport.requests).toHaveLength(1);
    expect(result.transportEvidence[0]).toMatchObject({
      stage: "cpi_atom",
      retryAfter: "20",
      status: 429,
    });
    expect(result.accessState).toMatchObject({
      ratePauseUntil: "2026-09-12T12:00:20.000Z",
      rateStateVersion: 2,
      circuitState: "absent",
    });
  });

  it("advances sequentially using a live-discovered archive, persisted validators, one conditional observation, and ICS", async () => {
    const transport = new QueueTransport([
      response(
        200,
        {
          "content-type": "application/atom+xml",
          etag: '"cpi-live"',
          "last-modified": "Fri, 11 Sep 2026 12:00:00 GMT",
        },
        fixture("original/rss/cpi.rss"),
      ),
      response(
        200,
        { "content-type": "text/html; charset=utf-8" },
        fixture("derived/cpi-09112026.html"),
      ),
      response(304, { etag: '"cpi-live"' }),
      response(
        200,
        { "content-type": "text/calendar" },
        fixture("original/schedule/bls.ics"),
      ),
    ]);

    const result = await run(transport);

    expect(result.decision).toBe("pass");
    expect(transport.requests.map(({ url }) => url)).toEqual([
      BLS_CONTROLLED_SMOKE_FIRST_URL,
      archiveUrl,
      BLS_CONTROLLED_SMOKE_FIRST_URL,
      "https://www.bls.gov/schedule/news_release/bls.ics",
    ]);
    expect(transport.requests[2]?.headers).toMatchObject({
      "if-none-match": '"cpi-live"',
      "if-modified-since": "Fri, 11 Sep 2026 12:00:00 GMT",
    });
    expect(result.attemptCount).toBe(4);
    expect(result.transportEvidence).toHaveLength(4);
    expect(
      result.transportEvidence.every(
        (item) => item.limiterAcquiredAt === observedAt,
      ),
    ).toBe(true);
    expect(result.stageOutcomes).toMatchObject({
      cpiAtom: "success",
      cpiArchive: "accepted",
      cpiConditional: "not_modified",
      calendarIcs: "success",
    });
    expect(result.finalCounts).toMatchObject({
      sourceItems: 1,
      sourceItemVersions: 1,
      sourceItemObservations: 1,
      blsDiscoveryReceipts: 1,
      blsReleaseLedger: 1,
      blsReleaseMetadata: 1,
      blsReleaseRepresentations: 1,
    });
    expect(result.databaseChecks).toEqual({
      foreignKeyViolations: 0,
      integrity: "ok",
      heldLeases: 0,
      migrations: [
        "0001_sec_edgar_ingestion",
        "0002_federal_reserve_ingestion",
        "0003_bls_ingestion",
      ],
    });
    expect(result.temporaryDatabaseRemoved).toBe(true);
  });

  it("does not fabricate conditional validators and leaves room only for justified stages", async () => {
    const transport = new QueueTransport([
      response(
        200,
        { "content-type": "application/atom+xml" },
        fixture("original/rss/cpi.rss"),
      ),
      response(
        200,
        { "content-type": "text/html" },
        fixture("derived/cpi-09112026.html"),
      ),
      response(
        200,
        { "content-type": "text/calendar" },
        fixture("original/schedule/bls.ics"),
      ),
    ]);
    const result = await run(transport);

    expect(result.decision).toBe("pass");
    expect(result.stageOutcomes.cpiConditional).toBe(
      "unresolved_no_validators",
    );
    expect(transport.requests).toHaveLength(3);
    expect(transport.requests[2]?.url).toBe(
      "https://www.bls.gov/schedule/news_release/bls.ics",
    );
    expect(
      transport.requests.flatMap(({ headers }) => Object.keys(headers)),
    ).not.toContain("if-none-match");
  });

  it("counts redirects and retries globally and makes a fifth transmission impossible", async () => {
    const transport = new QueueTransport([
      response(302, { location: "/feed/cpi.rss" }),
      response(503),
      response(503),
      response(503),
      response(
        200,
        { "content-type": "application/atom+xml" },
        fixture("original/rss/cpi.rss"),
      ),
    ]);
    const result = await run(transport);

    expect(result.decision).toBe("failed");
    expect(result.classification).toBe("attempt_budget_exhausted");
    expect(result.attemptCount).toBe(4);
    expect(transport.requests).toHaveLength(4);
    expect(result.transportEvidence[0]?.redirectLocation).toBe(
      BLS_CONTROLLED_SMOKE_FIRST_URL,
    );
  });

  it("counts timeout retries against the same four-attempt ceiling", async () => {
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    const transport = new QueueTransport([
      timeout,
      timeout,
      timeout,
      timeout,
      response(200),
    ]);

    const result = await run(transport);

    expect(result.decision).toBe("failed");
    expect(result.classification).toBe("attempt_budget_exhausted");
    expect(result.attemptCount).toBe(4);
    expect(transport.requests).toHaveLength(4);
    expect(
      result.transportEvidence.every(
        ({ transportErrorClass }) => transportErrorClass === "TimeoutError",
      ),
    ).toBe(true);
  });

  it("stops the whole run when the required archive is denied after a successful feed", async () => {
    const transport = new QueueTransport([
      response(
        200,
        { "content-type": "application/atom+xml" },
        fixture("original/rss/cpi.rss"),
      ),
      response(403, {}, "denied"),
    ]);
    const result = await run(transport);

    expect(result.decision).toBe("blocked_access_control");
    expect(result.attemptCount).toBe(2);
    expect(transport.requests.map(({ url }) => url)).toEqual([
      BLS_CONTROLLED_SMOKE_FIRST_URL,
      archiveUrl,
    ]);
  });

  it("uses a smoke-owned temporary database and never touches the configured normal database", async () => {
    const normalDatabase = join(process.cwd(), "normal-bls-never-open.sqlite");
    writeFileSync(normalDatabase, "do-not-touch");
    try {
      const transport = new QueueTransport([response(403)]);
      const result = await runBlsControlledSmoke(
        config(normalDatabase),
        { BLS_LIVE_ENABLED: "true" },
        {
          createLiveTransport: () => transport,
          clock: fixedClock(),
          rateLimiterTime: fixedRateTime(),
          random: () => 0,
          wait: () => Promise.resolve(),
        },
      );
      expect(readFileSync(normalDatabase, "utf8")).toBe("do-not-touch");
      expect(result.usedConfiguredDatabase).toBe(false);
      expect(result.temporaryDatabaseRemoved).toBe(true);
    } finally {
      await import("node:fs/promises").then(({ rm }) => rm(normalDatabase));
    }
  });

  it("retains only bounded sanitized evidence", async () => {
    const unsafe = "https://evil.example/path?credential=secret#payload";
    const transport = new QueueTransport([
      response(302, {
        location: unsafe,
        "set-cookie": "session=secret",
        "x-private-token": "secret",
        server: "AkamaiGHost",
      }),
    ]);
    const result = await run(transport);
    const serialized = JSON.stringify(result.transportEvidence);

    expect(serialized).not.toContain(unsafe);
    expect(serialized).not.toContain("credential");
    expect(serialized).not.toContain("session=secret");
    expect(serialized).not.toContain("x-private-token");
    expect(serialized).toContain("AkamaiGHost");
    expect(serialized).toContain("sha256:");
  });
});

async function run(transport: QueueTransport) {
  return runBlsControlledSmoke(
    config("/tmp/normal-bls.sqlite"),
    { BLS_LIVE_ENABLED: "true" },
    {
      createLiveTransport: () => transport,
      clock: fixedClock(),
      rateLimiterTime: fixedRateTime(),
      random: () => 0,
      wait: () => Promise.resolve(),
    },
  );
}

class QueueTransport implements HttpTransport {
  public readonly requests: HttpRequest[] = [];
  private index = 0;
  public constructor(
    private readonly responses: readonly (HttpResponse | Error)[],
  ) {}
  public send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    const response = this.responses[this.index++];
    if (response === undefined)
      return Promise.reject(new Error("unexpected fake network attempt"));
    return response instanceof Error
      ? Promise.reject(response)
      : Promise.resolve(response);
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
    receivedAt: observedAt,
  };
}

function fixture(path: string): string {
  return readFileSync(
    new URL(`../fixtures/bls/${path}`, import.meta.url),
    "utf8",
  );
}

function fixedClock() {
  return { now: () => observedAt as UtcTimestamp };
}

function fixedRateTime() {
  return {
    now: () => observedAt as UtcTimestamp,
    waitUntil: () => Promise.resolve(),
  };
}

function config(sqlitePath: string) {
  return {
    sourceId: "bls",
    deliveryEndpointId: "bls_official",
    governanceStatus: "approved",
    sourceGovernanceReference: "NEWS_SOURCES.md#bls",
    rightsPolicySnapshotId: "bls-public-domain-v1",
    connectorVersion: "bls-stage-d0.5-v1",
    userAgent: "US Market News ops@example.com",
    sqlitePath,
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
