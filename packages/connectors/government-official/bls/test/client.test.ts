import { describe, expect, it } from "vitest";

import type {
  Clock,
  HttpRequest,
  HttpResponse,
  HttpTransport,
  RateLimitRequest,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";
import {
  BlsClient,
  type BlsAccessControl,
  type BlsSharedRequestBudget,
} from "../src/client.js";

const now = "2026-09-21T12:00:00.000Z";

describe("BLS access client", () => {
  it("emits identifying and conditional headers and treats 304 as no-change", async () => {
    const transport = new FakeTransport([
      response(304, {
        etag: '"feed-v2"',
        "last-modified": "Sun, 20 Sep 2026 12:00:00 GMT",
      }),
    ]);
    const { client, budget } = harness(transport);
    const result = await client.retrieve({
      scopeKey: "rss:cpi",
      endpointRole: "required_discovery",
      url: "https://www.bls.gov/feed/cpi.rss",
      validators: {
        etag: '"feed-v1"',
        lastModified: "Sat, 19 Sep 2026 12:00:00 GMT",
      },
    });
    expect(result).toMatchObject({
      kind: "not_modified",
      status: 304,
      etag: '"feed-v2"',
    });
    expect(transport.requests[0]?.headers).toMatchObject({
      "user-agent": "US Market News test@example.com",
      "if-none-match": '"feed-v1"',
      "if-modified-since": "Sat, 19 Sep 2026 12:00:00 GMT",
    });
    expect(budget.acquisitions).toHaveLength(1);
  });

  it("reacquires the limiter on every retry and uses deterministic jitter", async () => {
    const transport = new FakeTransport([
      response(503),
      response(200, { "content-type": "application/atom+xml" }, "<feed/>"),
    ]);
    const { client, budget, waits } = harness(transport, () => 0.5);
    const result = await client.retrieve(request());
    expect(result.kind).toBe("success");
    expect(budget.acquisitions).toHaveLength(2);
    expect(waits).toEqual([500]);
  });

  it("classifies timeout and transport failures with a bounded four-attempt budget", async () => {
    const timeout = new Error("timeout");
    timeout.name = "TimeoutError";
    const exhausted = harness(
      new FakeTransport([timeout, timeout, timeout, timeout]),
    );
    expect(await exhausted.client.retrieve(request())).toMatchObject({
      kind: "dead_letter",
      attempts: 4,
      lastClassification: "timeout",
      futurePollingEligible: true,
    });
    expect(exhausted.budget.acquisitions).toHaveLength(4);

    const recovered = harness(
      new FakeTransport([
        new Error("connection reset"),
        response(200, { "content-type": "application/atom+xml" }, "<feed/>"),
      ]),
    );
    expect((await recovered.client.retrieve(request())).kind).toBe("success");
    expect(recovered.budget.acquisitions).toHaveLength(2);
  });

  it("honors Retry-After as a shared pause and reacquires before retry", async () => {
    const transport = new FakeTransport([
      response(429, { "retry-after": "20" }),
      response(200, { "content-type": "application/atom+xml" }, "<feed/>"),
    ]);
    const { client, budget } = harness(transport);
    expect((await client.retrieve(request())).kind).toBe("success");
    expect(budget.pauses).toEqual(["2026-09-21T12:00:20.000Z"]);
    expect(budget.acquisitions).toHaveLength(2);
  });

  it("allows controlled smoke to stop after persisting the first 429 pause without changing the normal default", async () => {
    const smokeTransport = new FakeTransport([
      response(429, { "retry-after": "20" }),
      response(200, { "content-type": "application/atom+xml" }, "<feed/>"),
    ]);
    const smoke = harness(smokeTransport, () => 0, "return_after_pause");

    await expect(smoke.client.retrieve(request())).resolves.toMatchObject({
      kind: "rate_limited",
      status: 429,
      retryAt: "2026-09-21T12:00:20.000Z",
    });
    expect(smoke.budget.pauses).toEqual(["2026-09-21T12:00:20.000Z"]);
    expect(smoke.budget.acquisitions).toHaveLength(1);
    expect(smokeTransport.requests).toHaveLength(1);

    const normalTransport = new FakeTransport([
      response(429, { "retry-after": "20" }),
      response(200, { "content-type": "application/atom+xml" }, "<feed/>"),
    ]);
    const normal = harness(normalTransport);
    expect((await normal.client.retrieve(request())).kind).toBe("success");
    expect(normalTransport.requests).toHaveLength(2);
  });

  it("opens BLS access control for required 403 but isolates optional representation 403", async () => {
    const required = harness(new FakeTransport([response(403)]));
    expect((await required.client.retrieve(request())).kind).toBe(
      "access_blocked",
    );
    expect(required.access.opened).toHaveLength(1);

    const optional = harness(new FakeTransport([response(403)]));
    const result = await optional.client.retrieve({
      ...request(),
      endpointRole: "optional_representation",
      url: "https://www.bls.gov/news.release/cpi.nr0.htm",
    });
    expect(result).toMatchObject({ kind: "optional_incident", status: 403 });
    expect(optional.access.opened).toHaveLength(0);

    const pdf = harness(new FakeTransport([]));
    expect(
      await pdf.client.retrieve({
        ...request(),
        endpointRole: "optional_representation",
        url: "https://www.bls.gov/news.release/cpi.pdf",
      }),
    ).toMatchObject({ kind: "terminal_incident", reason: "unsafe_url" });
    expect(pdf.access.opened).toHaveLength(0);
  });

  it("classifies discovery 404, allows a sufficient page 404, rejects unsafe redirects, and exhausts retries", async () => {
    const feed404 = harness(new FakeTransport([response(404)]));
    expect(await feed404.client.retrieve(request())).toMatchObject({
      kind: "source_incident",
      status: 404,
    });

    const page404 = harness(new FakeTransport([response(404)]));
    expect(
      await page404.client.retrieve({
        ...request(),
        endpointRole: "required_release_page",
        independentEvidenceSufficient: true,
      }),
    ).toMatchObject({
      kind: "reconciliation_incident",
      existingEvidenceRemainsEligible: true,
    });

    const redirect = harness(
      new FakeTransport([response(302, { location: "https://example.com/a" })]),
    );
    expect(await redirect.client.retrieve(request())).toMatchObject({
      kind: "terminal_incident",
      reason: "unsafe_redirect",
    });

    const retry = harness(
      new FakeTransport([
        response(503),
        response(503),
        response(503),
        response(503),
      ]),
    );
    expect(await retry.client.retrieve(request())).toMatchObject({
      kind: "dead_letter",
      attempts: 4,
      futurePollingEligible: true,
    });
    expect(retry.budget.acquisitions).toHaveLength(4);
  });

  it("fails closed when a successful response omits its content type", async () => {
    const missing = harness(new FakeTransport([response(200, {}, "<feed/>")]));

    expect(await missing.client.retrieve(request())).toMatchObject({
      kind: "terminal_incident",
      status: 200,
      reason: "invalid_content_type",
    });
  });

  it("rejects HTML on an RSS scope while allowing it on an official calendar scope", async () => {
    const rss = harness(
      new FakeTransport([
        response(200, { "content-type": "text/html" }, "<html></html>"),
      ]),
    );
    expect(await rss.client.retrieve(request())).toMatchObject({
      kind: "terminal_incident",
      reason: "invalid_content_type",
    });

    const calendar = harness(
      new FakeTransport([
        response(200, { "content-type": "text/html" }, "<html></html>"),
      ]),
    );
    expect(
      await calendar.client.retrieve({
        scopeKey: "calendar:release",
        endpointRole: "required_discovery",
        url: "https://www.bls.gov/schedule/news_release/",
        validators: null,
      }),
    ).toMatchObject({ kind: "success" });
  });
});

function request() {
  return {
    scopeKey: "rss:cpi" as const,
    endpointRole: "required_discovery" as const,
    url: "https://www.bls.gov/feed/cpi.rss",
    validators: null,
  };
}

function harness(
  transport: FakeTransport,
  random = () => 0,
  rateLimitBehavior: "retry" | "return_after_pause" = "retry",
) {
  const budget = new FakeBudget();
  const access = new FakeAccess();
  const waits: number[] = [];
  return {
    budget,
    access,
    waits,
    client: new BlsClient({
      sourceId: "bls",
      userAgent: "US Market News test@example.com",
      requestTimeoutMs: 20_000,
      maximumAttempts: 4,
      backoffBaseMs: 1_000,
      backoffCapMs: 30_000,
      maximumRedirects: 2,
      transport,
      budget,
      accessControl: access,
      clock: { now: () => now } satisfies Clock,
      random,
      wait: (milliseconds) => {
        waits.push(milliseconds);
        return Promise.resolve();
      },
      rateLimitBehavior,
    }),
  };
}

class FakeTransport implements HttpTransport {
  public readonly requests: HttpRequest[] = [];
  public constructor(
    private readonly outcomes: readonly (HttpResponse | Error)[],
  ) {}
  private index = 0;
  public send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    const outcome = this.outcomes[this.index++];
    if (outcome === undefined)
      return Promise.reject(new Error("missing fake response"));
    return outcome instanceof Error
      ? Promise.reject(outcome)
      : Promise.resolve(outcome);
  }
}

class FakeBudget implements BlsSharedRequestBudget {
  public readonly acquisitions: RateLimitRequest[] = [];
  public readonly pauses: UtcTimestamp[] = [];
  public acquire(request: RateLimitRequest): Promise<void> {
    this.acquisitions.push(request);
    return Promise.resolve();
  }
  public pauseUntil(value: UtcTimestamp): void {
    this.pauses.push(value);
  }
}

class FakeAccess implements BlsAccessControl {
  public readonly opened: { reason: string; at: UtcTimestamp }[] = [];
  public isRequestAllowed(): boolean {
    return this.opened.length === 0;
  }
  public openCircuit(reason: string, at: UtcTimestamp): void {
    this.opened.push({ reason, at });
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
    receivedAt: now,
  };
}
