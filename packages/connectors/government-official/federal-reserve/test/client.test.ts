import { describe, expect, it } from "vitest";

import { FederalReserveClient } from "../src/client.js";
import {
  FakeFedAccessControl,
  FakeFedBudget,
  FakeFedClock,
  FakeFedTransport,
  fedResponse,
} from "./http-fakes.js";

const rssUrl = "https://www.federalreserve.gov/feeds/press_monetary.xml";
const calendarUrl =
  "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm";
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

describe("Federal Reserve official HTTP client", () => {
  it("sends the configured identity, RSS Accept header, timeout, and validators", async () => {
    const fixture = subject([
      fedResponse(
        200,
        {
          "content-type": "application/rss+xml; charset=utf-8",
          etag: '"new"',
          "last-modified": "Tue, 25 Aug 2026 00:59:00 GMT",
        },
        "<rss/>",
      ),
    ]);

    const result = await fixture.client.retrieve({
      scopeKey: "press_monetary",
      endpointKind: "rss",
      url: rssUrl,
      validators: {
        etag: '"old"',
        lastModified: "Mon, 24 Aug 2026 00:00:00 GMT",
      },
    });

    expect(result).toMatchObject({
      kind: "success",
      status: 200,
      etag: '"new"',
      lastModified: "Tue, 25 Aug 2026 00:59:00 GMT",
    });
    const request = fixture.transport.requests[0];
    if (request === undefined) throw new Error("Expected one Fed request");
    expect(request).toMatchObject({
      method: "GET",
      url: rssUrl,
      timeoutMs: 20_000,
    });
    expect(request.headers).toMatchObject({
      "User-Agent": "US Market News <fed-ops@usmarketnews.com>",
      Accept: "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8",
      "Accept-Encoding": "gzip, deflate",
      "If-None-Match": '"old"',
      "If-Modified-Since": "Mon, 24 Aug 2026 00:00:00 GMT",
    });
    expect(fixture.budget.acquisitions).toHaveLength(1);
    expect(fixture.budget.acquisitions[0]?.sourceId).toBe(
      "federal_reserve_board",
    );
  });

  it("sends HTML Accept headers for calendar and artifact metadata pages", async () => {
    for (const [endpointKind, url, scopeKey] of [
      ["calendar", calendarUrl, "fomc_calendar"],
      ["artifact_page", pageUrl, "press_monetary"],
    ] as const) {
      const fixture = subject([
        fedResponse(
          200,
          { "content-type": "text/html; charset=utf-8" },
          "<html/>",
        ),
      ]);
      await fixture.client.retrieve({
        scopeKey,
        endpointKind,
        url,
        validators: null,
      });
      expect(fixture.transport.requests[0]?.headers.Accept).toBe(
        "text/html, application/xhtml+xml;q=0.9",
      );
    }
  });

  it("emits only the validators that are available", async () => {
    const etag = subject([fedResponse(304)]);
    await etag.client.retrieve({
      scopeKey: "press_monetary",
      endpointKind: "rss",
      url: rssUrl,
      validators: { etag: '"same"', lastModified: null },
    });
    expect(etag.transport.requests[0]?.headers["If-None-Match"]).toBe('"same"');
    expect(
      etag.transport.requests[0]?.headers["If-Modified-Since"],
    ).toBeUndefined();

    const modified = subject([fedResponse(304)]);
    await modified.client.retrieve({
      scopeKey: "press_monetary",
      endpointKind: "rss",
      url: rssUrl,
      validators: { etag: null, lastModified: "official-date" },
    });
    expect(
      modified.transport.requests[0]?.headers["If-None-Match"],
    ).toBeUndefined();
    expect(modified.transport.requests[0]?.headers["If-Modified-Since"]).toBe(
      "official-date",
    );
  });

  it("treats valid 304 as success without exposing a parseable body", async () => {
    const fixture = subject([fedResponse(304, {}, "must-not-be-parsed")]);
    const result = await fixture.client.retrieve({
      scopeKey: "press_monetary",
      endpointKind: "rss",
      url: rssUrl,
      validators: { etag: '"same"', lastModified: null },
    });
    expect(result).toEqual({
      kind: "not_modified",
      status: 304,
      etag: '"same"',
      lastModified: null,
      receivedAt: "2026-08-25T01:00:00.000Z",
    });
    expect("body" in result).toBe(false);
  });

  it.each([
    [
      "artifact_page",
      "http://www.federalreserve.gov/feeds/press_monetary.xml",
      "unsafe_url",
    ],
    [
      "artifact_page",
      "https://example.com/feeds/press_monetary.xml",
      "unsafe_url",
    ],
    [
      "artifact_page",
      "https://www.federalreserve.gov/files/release.pdf",
      "forbidden_representation_fetch",
    ],
    [
      "artifact_page",
      "https://www.federalreserve.gov/videos/pressconference.mp4",
      "forbidden_representation_fetch",
    ],
    [
      "rss",
      "https://www.federalreserve.gov/files/release.pdf",
      "forbidden_representation_fetch",
    ],
  ] as const)(
    "rejects prohibited %s target %s before rate acquisition",
    async (endpointKind, url, reason) => {
      const fixture = subject([]);
      await expect(
        fixture.client.retrieve({
          scopeKey: "press_monetary",
          endpointKind,
          url,
          validators: null,
        }),
      ).resolves.toMatchObject({ kind: "terminal_incident", reason });
      expect(fixture.transport.requests).toHaveLength(0);
      expect(fixture.budget.acquisitions).toHaveLength(0);
    },
  );

  it("validates response content type for RSS and HTML independently", async () => {
    const rss = subject([
      fedResponse(200, { "content-type": "text/html" }, "<html/>"),
    ]);
    await expect(
      rss.client.retrieve({
        scopeKey: "press_monetary",
        endpointKind: "rss",
        url: rssUrl,
        validators: null,
      }),
    ).resolves.toMatchObject({
      kind: "snapshot_invalid",
      reason: "invalid_content_type",
    });

    const html = subject([
      fedResponse(200, { "content-type": "application/pdf" }, "%PDF"),
    ]);
    await expect(
      html.client.retrieve({
        scopeKey: "fomc_calendar",
        endpointKind: "calendar",
        url: calendarUrl,
        validators: null,
      }),
    ).resolves.toMatchObject({
      kind: "snapshot_invalid",
      reason: "invalid_content_type",
    });
  });

  it("follows only bounded redirects contained on the approved Fed host", async () => {
    const safe = subject([
      fedResponse(302, { location: calendarUrl }),
      fedResponse(200, { "content-type": "text/html" }, "<html/>"),
    ]);
    await expect(
      safe.client.retrieve({
        scopeKey: "fomc_calendar",
        endpointKind: "calendar",
        url: "https://www.federalreserve.gov/monetarypolicy/calendar.htm",
        validators: null,
      }),
    ).resolves.toMatchObject({ kind: "success" });
    expect(safe.transport.requests).toHaveLength(2);
    expect(safe.budget.acquisitions).toHaveLength(2);

    const unsafe = subject([
      fedResponse(302, { location: "https://media.example.com/calendar" }),
    ]);
    await expect(
      unsafe.client.retrieve({
        scopeKey: "fomc_calendar",
        endpointKind: "calendar",
        url: calendarUrl,
        validators: null,
      }),
    ).resolves.toMatchObject({
      kind: "terminal_incident",
      reason: "unsafe_redirect",
    });

    const excessive = subject([
      fedResponse(302, { location: calendarUrl }),
      fedResponse(302, { location: calendarUrl }),
      fedResponse(302, { location: calendarUrl }),
    ]);
    await expect(
      excessive.client.retrieve({
        scopeKey: "fomc_calendar",
        endpointKind: "calendar",
        url: calendarUrl,
        validators: null,
      }),
    ).resolves.toMatchObject({
      kind: "terminal_incident",
      reason: "redirect_limit",
    });
    expect(excessive.transport.requests).toHaveLength(3);
  });

  it("does not treat an empty successful body as a valid source snapshot", async () => {
    const fixture = subject([
      fedResponse(200, { "content-type": "application/rss+xml" }),
    ]);
    await expect(
      fixture.client.retrieve({
        scopeKey: "press_monetary",
        endpointKind: "rss",
        url: rssUrl,
        validators: null,
      }),
    ).resolves.toMatchObject({
      kind: "snapshot_invalid",
      reason: "empty_body",
    });
  });
});
