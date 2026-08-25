import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  classifyFedHttpStatus,
  computeFedRetryDelayMs,
  fedRetryAfterPauseUntil,
} from "../src/access-policy.js";
import { FederalReserveClient } from "../src/client.js";
import {
  FakeFedAccessControl,
  FakeFedBudget,
  FakeFedClock,
  FakeFedTransport,
  fedResponse,
} from "./http-fakes.js";

const rssUrl = "https://www.federalreserve.gov/feeds/press_monetary.xml";
const otherUrl = "https://www.federalreserve.gov/feeds/press_other.xml";
const pageUrl =
  "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260825a.htm";

function subject(
  outcomes: ConstructorParameters<typeof FakeFedTransport>[0],
  overrides: Partial<
    ConstructorParameters<typeof FederalReserveClient>[0]
  > = {},
) {
  const transport = new FakeFedTransport(outcomes);
  const budget = new FakeFedBudget();
  const accessControl = new FakeFedAccessControl();
  const waits: number[] = [];
  const client = new FederalReserveClient({
    sourceId: "federal_reserve_board",
    userAgent: "US Market News <fed-ops@usmarketnews.com>",
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 1_000,
    backoffCapMs: 30_000,
    maximumRedirects: 2,
    transport,
    budget,
    accessControl,
    clock: new FakeFedClock(["2026-08-25T01:00:00.000Z"]),
    random: () => 0.5,
    wait: (milliseconds) => {
      waits.push(milliseconds);
      return Promise.resolve();
    },
    ...overrides,
  });
  return { client, transport, budget, accessControl, waits };
}

function rssRequest(url = rssUrl) {
  return {
    scopeKey: "press_monetary" as const,
    endpointKind: "rss" as const,
    url,
    validators: null,
  };
}

describe("Federal Reserve HTTP status and retry policy", () => {
  it("classifies only the approved transient statuses as retryable", () => {
    for (const status of [408, 425, 500, 502, 503, 504]) {
      expect(classifyFedHttpStatus(status, "rss")).toEqual({
        action: "retry",
        classification: "transient",
      });
    }
    expect(classifyFedHttpStatus(429, "rss")).toEqual({
      action: "retry",
      classification: "rate_limit",
    });
    for (const status of [400, 401, 409, 418, 501, 505]) {
      expect(classifyFedHttpStatus(status, "rss")).toEqual({
        action: "terminal",
      });
    }
  });

  it("keeps both Fed 404 meanings and 403 circuit behavior connector-specific", () => {
    expect(classifyFedHttpStatus(403, "rss")).toEqual({
      action: "open_circuit",
    });
    expect(classifyFedHttpStatus(404, "rss")).toEqual({
      action: "endpoint_incident",
    });
    expect(classifyFedHttpStatus(404, "calendar")).toEqual({
      action: "endpoint_incident",
    });
    expect(classifyFedHttpStatus(404, "artifact_page")).toEqual({
      action: "reconciliation_incident",
    });
  });

  it("uses neutral full-jitter and Retry-After calculations deterministically", () => {
    expect(
      computeFedRetryDelayMs({
        retryIndex: 0,
        baseMs: 1_000,
        capMs: 30_000,
        random: () => 0.5,
      }),
    ).toBe(500);
    expect(
      computeFedRetryDelayMs({
        retryIndex: 3,
        baseMs: 1_000,
        capMs: 3_000,
        random: () => 0.5,
      }),
    ).toBe(1_500);
    expect(fedRetryAfterPauseUntil("5", "2026-08-25T01:00:00.000Z")).toBe(
      "2026-08-25T01:00:05.000Z",
    );
    expect(
      fedRetryAfterPauseUntil("invalid", "2026-08-25T01:00:00.000Z"),
    ).toBeNull();
  });

  it("retries timeout and transport failures with deterministic waits and reacquisition", async () => {
    const timeout = new Error("timeout");
    timeout.name = "TimeoutError";
    const fixture = subject([
      timeout,
      new Error("ECONNRESET"),
      fedResponse(200, { "content-type": "application/rss+xml" }, "<rss/>"),
    ]);
    await expect(fixture.client.retrieve(rssRequest())).resolves.toMatchObject({
      kind: "success",
    });
    expect(fixture.budget.acquisitions).toHaveLength(3);
    expect(fixture.waits).toEqual([500, 1_000]);
    expect(
      fixture.transport.requests.map(({ timeoutMs }) => timeoutMs),
    ).toEqual([20_000, 20_000, 20_000]);
  });

  it("retries every approved transient status and exhausts at four total attempts", async () => {
    const fixture = subject([
      fedResponse(500),
      fedResponse(502),
      fedResponse(503),
      fedResponse(504),
    ]);
    await expect(fixture.client.retrieve(rssRequest())).resolves.toEqual({
      kind: "dead_letter",
      scopeKey: "press_monetary",
      attempts: 4,
      lastClassification: "transient",
      futurePollingEligible: true,
    });
    expect(fixture.budget.acquisitions).toHaveLength(4);
    expect(fixture.waits).toEqual([500, 1_000, 2_000]);
  });

  it.each([408, 425])("retries approved HTTP %s", async (status) => {
    const fixture = subject([
      fedResponse(status),
      fedResponse(200, { "content-type": "application/rss+xml" }, "<rss/>"),
    ]);
    await expect(fixture.client.retrieve(rssRequest())).resolves.toMatchObject({
      kind: "success",
    });
    expect(fixture.budget.acquisitions).toHaveLength(2);
  });

  it("pauses the shared Fed budget for valid 429 Retry-After and reacquires", async () => {
    const fixture = subject([
      fedResponse(429, { "retry-after": "5" }),
      fedResponse(200, { "content-type": "application/rss+xml" }, "<rss/>"),
    ]);
    await expect(fixture.client.retrieve(rssRequest())).resolves.toMatchObject({
      kind: "success",
    });
    expect(fixture.budget.pauses).toEqual(["2026-08-25T01:00:05.000Z"]);
    expect(fixture.budget.acquisitions).toHaveLength(2);

    const invalid = subject([
      fedResponse(429, { "retry-after": "invalid" }),
      fedResponse(200, { "content-type": "application/rss+xml" }, "<rss/>"),
    ]);
    await invalid.client.retrieve(rssRequest());
    expect(invalid.budget.pauses).toEqual([]);
    expect(invalid.budget.acquisitions).toHaveLength(2);
  });

  it("opens one Fed-wide circuit on 403 and blocks an unrelated scope", async () => {
    const transport = new FakeFedTransport([
      fedResponse(403),
      fedResponse(200, { "content-type": "application/rss+xml" }, "<rss/>"),
    ]);
    const budget = new FakeFedBudget();
    const accessControl = new FakeFedAccessControl();
    const fixture = subject([], { transport, budget, accessControl });

    await expect(fixture.client.retrieve(rssRequest())).resolves.toEqual({
      kind: "circuit_open",
      status: 403,
    });
    await expect(
      fixture.client.retrieve({
        ...rssRequest(otherUrl),
        scopeKey: "press_other",
      }),
    ).resolves.toEqual({ kind: "circuit_open", status: null });
    expect(transport.requests).toHaveLength(1);
    expect(accessControl.opened).toEqual([
      {
        reason: "fed_http_403_access_policy",
        at: "2026-08-25T01:00:00.000Z",
      },
    ]);
  });

  it("separates endpoint 404 from linked-page reconciliation 404", async () => {
    const endpoint = subject([fedResponse(404)]);
    await expect(endpoint.client.retrieve(rssRequest())).resolves.toEqual({
      kind: "endpoint_incident",
      status: 404,
      scopeKey: "press_monetary",
      quarantine: false,
    });

    const page = subject([fedResponse(404)]);
    await expect(
      page.client.retrieve({
        scopeKey: "press_monetary",
        endpointKind: "artifact_page",
        url: pageUrl,
        validators: null,
      }),
    ).resolves.toEqual({
      kind: "reconciliation_incident",
      status: 404,
      scopeKey: "press_monetary",
      existingEvidenceRemainsEligible: true,
      quarantine: false,
    });
  });

  it("does not import SEC status semantics or make dead letters permanent", async () => {
    const source = readFileSync(
      new URL("../src/access-policy.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/sec-edgar|SecEdgar|classifyRetryableStatus/iu);
    expect(source).toMatch(/infrastructure\/src\/http\/retry-policy/iu);

    const exhausted = subject([
      new Error("offline-1"),
      new Error("offline-2"),
      new Error("offline-3"),
      new Error("offline-4"),
    ]);
    await expect(
      exhausted.client.retrieve(rssRequest()),
    ).resolves.toMatchObject({
      kind: "dead_letter",
      attempts: 4,
      futurePollingEligible: true,
    });
  });
});
