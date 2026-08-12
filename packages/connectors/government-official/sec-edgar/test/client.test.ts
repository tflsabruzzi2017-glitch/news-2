import { describe, expect, it } from "vitest";

import type {
  HttpRequest,
  HttpResponse,
  HttpTransport,
  RateLimitRequest,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";
import {
  SecEdgarClient,
  type SecAccessControl,
  type SecSharedRequestBudget,
} from "../src/client.js";

class FakeTransport implements HttpTransport {
  public readonly requests: HttpRequest[] = [];
  private readonly outcomes: (HttpResponse | Error)[];

  public constructor(outcomes: (HttpResponse | Error)[]) {
    this.outcomes = [...outcomes];
  }

  public send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    const outcome = this.outcomes.shift();
    if (outcome === undefined) throw new Error("No fake transport outcome");
    if (outcome instanceof Error) return Promise.reject(outcome);
    return Promise.resolve(outcome);
  }
}

class FakeBudget implements SecSharedRequestBudget {
  public readonly acquisitions: RateLimitRequest[] = [];
  public readonly pauses: string[] = [];

  public acquire(request: RateLimitRequest): Promise<void> {
    this.acquisitions.push(request);
    return Promise.resolve();
  }

  public pauseUntil(timestamp: UtcTimestamp): void {
    this.pauses.push(timestamp);
  }
}

class FakeAccessControl implements SecAccessControl {
  public open = false;
  public readonly opened: { at: string; reason: string }[] = [];

  public isRequestAllowed(): boolean {
    return !this.open;
  }

  public openCircuit(reason: string, at: UtcTimestamp): void {
    this.open = true;
    this.opened.push({ at, reason });
  }
}

class FakeClock {
  private index = 0;
  public constructor(private readonly values: readonly string[]) {}
  public now(): UtcTimestamp {
    const value = this.values[Math.min(this.index++, this.values.length - 1)];
    if (value === undefined) throw new Error("Fake clock requires one value");
    return value;
  }
}

function response(
  status: number,
  headers: Record<string, string> = {},
  body = "{}",
  receivedAt = "2026-08-12T00:00:00.000Z",
): HttpResponse {
  return { status, headers, body: new TextEncoder().encode(body), receivedAt };
}

function subject(
  outcomes: (HttpResponse | Error)[],
  overrides: Partial<ConstructorParameters<typeof SecEdgarClient>[0]> = {},
) {
  const transport = new FakeTransport(outcomes);
  const budget = new FakeBudget();
  const accessControl = new FakeAccessControl();
  const waits: number[] = [];
  const client = new SecEdgarClient({
    sourceId: "sec_edgar",
    userAgent: "US Market News <ops@marketnews.co>",
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 100,
    backoffCapMs: 1_000,
    maximumRedirects: 2,
    transport,
    budget,
    accessControl,
    clock: new FakeClock(["2026-08-12T00:00:00.000Z"]),
    random: () => 0.5,
    wait: (milliseconds) => {
      waits.push(milliseconds);
      return Promise.resolve();
    },
    ...overrides,
  });
  return { client, transport, budget, accessControl, waits };
}

describe("SEC EDGAR HTTP client", () => {
  it("sends configured identifying headers, timeout, and independent validators", async () => {
    const first = subject([
      response(200, { "content-type": "application/json", etag: "new" }),
    ]);
    const result = await first.client.getSubmissions({
      cik: "0000320193",
      validators: {
        etag: "old",
        lastModified: "Tue, 11 Aug 2026 00:00:00 GMT",
      },
    });
    expect(result.kind).toBe("success");
    expect(first.transport.requests[0]).toMatchObject({
      method: "GET",
      url: "https://data.sec.gov/submissions/CIK0000320193.json",
      timeoutMs: 20_000,
      headers: {
        "User-Agent": "US Market News <ops@marketnews.co>",
        Accept: "application/json",
        "Accept-Encoding": "gzip, deflate",
        "If-None-Match": "old",
        "If-Modified-Since": "Tue, 11 Aug 2026 00:00:00 GMT",
      },
    });

    const etagOnly = subject([response(304)]);
    await etagOnly.client.getSubmissions({
      cik: "0000320193",
      validators: { etag: "only", lastModified: null },
    });
    expect(etagOnly.transport.requests[0]?.headers["If-None-Match"]).toBe(
      "only",
    );
    expect(
      etagOnly.transport.requests[0]?.headers["If-Modified-Since"],
    ).toBeUndefined();

    const modifiedOnly = subject([response(304)]);
    await modifiedOnly.client.getSubmissions({
      cik: "0000320193",
      validators: { etag: null, lastModified: "date" },
    });
    expect(
      modifiedOnly.transport.requests[0]?.headers["If-None-Match"],
    ).toBeUndefined();
    expect(
      modifiedOnly.transport.requests[0]?.headers["If-Modified-Since"],
    ).toBe("date");
  });

  it("returns valid 304 as no change and emits no filing payload", async () => {
    const { client } = subject([
      response(304, { etag: "same" }, "must-not-be-processed"),
    ]);
    const result = await client.getSubmissions({
      cik: "0000320193",
      validators: { etag: "same", lastModified: null },
    });
    expect(result).toEqual({
      kind: "not_modified",
      status: 304,
      etag: "same",
      lastModified: null,
    });
    expect("body" in result).toBe(false);
  });

  it("retries timeout and transient transport failures with injected jitter", async () => {
    const timeout = new Error("request timed out");
    timeout.name = "TimeoutError";
    const { client, budget, waits } = subject([
      timeout,
      new Error("ECONNRESET"),
      response(200, { "content-type": "application/json" }),
    ]);
    expect(
      (await client.getSubmissions({ cik: "0000320193", validators: null }))
        .kind,
    ).toBe("success");
    expect(budget.acquisitions).toHaveLength(3);
    expect(waits).toEqual([50, 100]);
  });

  it("retries approved 5xx statuses and dead-letters after four total attempts", async () => {
    const { client, budget, waits } = subject([
      response(500),
      response(502),
      response(503),
      response(504),
    ]);
    const result = await client.getSubmissions({
      cik: "0000320193",
      validators: null,
    });
    expect(result).toMatchObject({
      kind: "dead_letter",
      attempts: 4,
      lastClassification: "transient",
      futurePollingEligible: true,
    });
    expect(budget.acquisitions).toHaveLength(4);
    expect(waits).toEqual([50, 100, 200]);
  });

  it.each([408, 425])("retries approved transient HTTP %s", async (status) => {
    const { client, budget } = subject([
      response(status),
      response(200, { "content-type": "application/json" }),
    ]);
    expect(
      (await client.getSubmissions({ cik: "0000320193", validators: null }))
        .kind,
    ).toBe("success");
    expect(budget.acquisitions).toHaveLength(2);
  });

  it("persists a shared 429 pause and reacquires the limiter before retry", async () => {
    const { client, budget } = subject([
      response(429, { "retry-after": "5" }),
      response(200, { "content-type": "application/json" }),
    ]);
    expect(
      (await client.getSubmissions({ cik: "0000320193", validators: null }))
        .kind,
    ).toBe("success");
    expect(budget.pauses).toEqual(["2026-08-12T00:00:05.000Z"]);
    expect(budget.acquisitions).toHaveLength(2);
  });

  it("persists an applicable 503 Retry-After as a shared minimum pause", async () => {
    const { client, budget } = subject([
      response(503, { "retry-after": "Wed, 12 Aug 2026 00:00:07 GMT" }),
      response(200, { "content-type": "application/json" }),
    ]);
    expect(
      (await client.getSubmissions({ cik: "0000320193", validators: null }))
        .kind,
    ).toBe("success");
    expect(budget.pauses).toEqual(["2026-08-12T00:00:07.000Z"]);
    expect(budget.acquisitions).toHaveLength(2);
  });

  it("opens the connector-wide circuit on 403 and blocks an unrelated CIK", async () => {
    const transport = new FakeTransport([
      response(403),
      response(200, { "content-type": "application/json" }),
    ]);
    const budget = new FakeBudget();
    const accessControl = new FakeAccessControl();
    const { client } = subject([], { transport, budget, accessControl });
    expect(
      (await client.getSubmissions({ cik: "0000320193", validators: null }))
        .kind,
    ).toBe("circuit_open");
    expect(
      (await client.getSubmissions({ cik: "0000789019", validators: null }))
        .kind,
    ).toBe("circuit_open");
    expect(transport.requests).toHaveLength(1);
    expect(accessControl.opened).toHaveLength(1);
  });

  it("classifies submissions 404 as a CIK incident without quarantine", async () => {
    const { client } = subject([response(404)]);
    const result = await client.getSubmissions({
      cik: "0000320193",
      validators: null,
    });
    expect(result).toEqual({
      kind: "cik_incident",
      status: 404,
      cik: "0000320193",
      quarantine: false,
    });
  });

  it("enforces approved HTTPS SEC redirects and the redirect limit", async () => {
    const approved = subject([
      response(302, { location: "https://www.sec.gov/Archives/example.json" }),
      response(200, { "content-type": "application/json" }),
    ]);
    expect(
      (
        await approved.client.getSubmissions({
          cik: "0000320193",
          validators: null,
        })
      ).kind,
    ).toBe("success");
    expect(approved.budget.acquisitions).toHaveLength(2);

    const unsafe = subject([
      response(302, { location: "https://example.com/filing" }),
    ]);
    expect(
      await unsafe.client.getSubmissions({
        cik: "0000320193",
        validators: null,
      }),
    ).toMatchObject({ kind: "terminal_incident", reason: "unsafe_redirect" });

    const excessive = subject([
      response(302, { location: "https://www.sec.gov/a" }),
      response(302, { location: "https://data.sec.gov/b" }),
      response(302, { location: "https://www.sec.gov/c" }),
    ]);
    expect(
      await excessive.client.getSubmissions({
        cik: "0000320193",
        validators: null,
      }),
    ).toMatchObject({ kind: "terminal_incident", reason: "redirect_limit" });
  });

  it("quarantines invalid success content types at snapshot level", async () => {
    const { client } = subject([
      response(200, { "content-type": "text/html" }, "<html/>"),
    ]);
    expect(
      await client.getSubmissions({ cik: "0000320193", validators: null }),
    ).toMatchObject({
      kind: "snapshot_quarantine",
      reason: "invalid_content_type",
    });
  });

  it("quarantines malformed JSON at snapshot level without filing output", async () => {
    const { client } = subject([
      response(200, { "content-type": "application/json" }, "not-json"),
    ]);
    expect(
      await client.getSubmissions({ cik: "0000320193", validators: null }),
    ).toMatchObject({ kind: "snapshot_quarantine", reason: "invalid_json" });
  });
});
