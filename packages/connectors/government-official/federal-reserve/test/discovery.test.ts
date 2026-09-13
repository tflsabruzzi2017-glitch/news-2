import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  FedDiscoveryAdapter,
  type FedArtifactPageRetriever,
} from "../src/discovery.js";
import type { FedHttpResult } from "../src/client.js";
import type { FedScopeKey } from "../src/types.js";

const fixtureRoot = new URL(
  "../../../../../test/fixtures/federal-reserve/",
  import.meta.url,
);
const endpoints: Record<FedScopeKey, string> = {
  press_monetary: "https://www.federalreserve.gov/feeds/press_monetary.xml",
  press_bcreg: "https://www.federalreserve.gov/feeds/press_bcreg.xml",
  press_other: "https://www.federalreserve.gov/feeds/press_other.xml",
  speeches: "https://www.federalreserve.gov/feeds/speeches.xml",
  testimony: "https://www.federalreserve.gov/feeds/testimony.xml",
  fomc_calendar:
    "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
};

class FakePageRetriever implements FedArtifactPageRetriever {
  public readonly requests: string[] = [];

  public constructor(
    private readonly response: (url: string) => FedHttpResult,
  ) {}

  public retrieve(request: { readonly url: string }): Promise<FedHttpResult> {
    this.requests.push(request.url);
    return Promise.resolve(this.response(request.url));
  }
}

describe("Federal Reserve discovery adapter", () => {
  it.each([
    ["press_monetary", "rss/press_monetary.xml"],
    ["press_bcreg", "rss/press_bcreg.xml"],
    ["press_other", "rss/press_other.xml"],
    ["speeches", "rss/speeches.xml"],
    ["testimony", "rss/testimony.xml"],
    ["fomc_calendar", "calendar/fomc-calendar.html"],
  ] as const)("supports approved %s discovery", async (scopeKey, fixture) => {
    const retriever = new FakePageRetriever((url) => pageSuccess(url));
    const result = await adapter(retriever).discover(
      request(scopeKey, await text(fixture)),
    );
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(
      result.outcomes.length + result.malformedEntries.length,
    ).toBeGreaterThan(0);
    expect(
      result.outcomes.every(
        (outcome) =>
          outcome.kind === "quarantine" ||
          outcome.artifact.resolvedIdentity.artifactExternalKey.startsWith(
            "fed:",
          ),
      ),
    ).toBe(true);
  });

  it("converges RSS, calendar, and page evidence before emitting a stable artifact", async () => {
    const calendar = await adapter(new FakePageRetriever(pageSuccess)).discover(
      request("fomc_calendar", await text("calendar/fomc-calendar.html")),
    );
    expect(calendar.kind).toBe("enumerated");
    if (calendar.kind !== "enumerated") return;
    const statement = calendar.outcomes.find(
      (outcome) =>
        outcome.kind === "resolved" &&
        outcome.artifact.artifactType === "statement" &&
        outcome.artifact.meetingMetadata?.meetingKey ===
          "2026-07-28_2026-07-29",
    );
    expect(statement?.kind).toBe("resolved");
    if (statement?.kind !== "resolved") return;
    const rss = await text("rss/fomc-overlap.xml");
    const result = await adapter(new FakePageRetriever(pageSuccess)).discover({
      ...request("press_monetary", rss),
      peerDiscoveries: [statement.artifact],
      reconcileSufficientHtml: true,
    });
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    const resolved = result.outcomes.filter(
      (outcome) => outcome.kind === "resolved",
    );
    expect(resolved).toHaveLength(1);
    expect(resolved[0]?.artifact.resolvedIdentity).toMatchObject({
      identityBasis: "fomc_meeting_artifact",
      artifactExternalKey: "fed:fomc:2026-07-28_2026-07-29:statement",
    });
    expect(
      resolved[0]?.artifact.discoveryEvidence.map(({ kind }) => kind),
    ).toEqual(
      expect.arrayContaining(["rss", "fomc_calendar", "artifact_page"]),
    );
    expect(
      resolved[0]?.artifact.discoveryEvidence.find(
        ({ kind }) => kind === "artifact_page",
      ),
    ).toMatchObject({
      pageUrl:
        "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260729a.htm",
      relationshipOrigin: "fed_page_final_response_url",
    });
  });

  it("reconciles only official HTML when metadata is needed and never fetches media", async () => {
    const retriever = new FakePageRetriever(pageSuccess);
    const result = await adapter(retriever).discover(
      request("fomc_calendar", await text("calendar/fomc-calendar.html")),
    );
    expect(result.kind).toBe("enumerated");
    expect(retriever.requests.length).toBeGreaterThan(0);
    expect(retriever.requests.every((url) => url.endsWith(".htm"))).toBe(true);
    expect(
      retriever.requests.some((url) => /\.pdf|video|audio/iu.test(url)),
    ).toBe(false);
  });

  it("keeps sufficient RSS evidence eligible after a linked page 404", async () => {
    const retriever = new FakePageRetriever(() => ({
      kind: "reconciliation_incident",
      status: 404,
      scopeKey: "press_monetary",
      existingEvidenceRemainsEligible: true,
      quarantine: false,
    }));
    const result = await adapter(retriever).discover({
      ...request("press_monetary", await text("rss/press_monetary.xml")),
      reconcileSufficientHtml: true,
    });
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.reconciliationIncidents).toHaveLength(1);
    expect(
      result.outcomes.filter(({ kind }) => kind === "resolved"),
    ).toHaveLength(1);
  });

  it("keeps calendar bounds discovery-only and bootstrap based on artifact publication", async () => {
    const result = await adapter(new FakePageRetriever(pageSuccess)).discover(
      request("fomc_calendar", await text("calendar/fomc-calendar.html")),
    );
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.outOfBoundsCount).toBe(1);
    const minutes = result.outcomes.find(
      (outcome) =>
        outcome.kind === "resolved" &&
        outcome.artifact.artifactType === "minutes" &&
        outcome.artifact.meetingMetadata?.meetingKey ===
          "2026-07-28_2026-07-29",
    );
    expect(minutes?.kind).toBe("resolved");
    if (minutes?.kind !== "resolved") return;
    expect(minutes.eligibility.kind).toBe("eligible");
    expect(minutes.artifact.meetingMetadata?.endDate).toBe("2026-07-29");
    expect(minutes.publication.publishedAt.value).toContain("2026-08-20");
  });

  it("reports malformed snapshot structure without attempting reconciliation", async () => {
    const retriever = new FakePageRetriever(pageSuccess);
    const result = await adapter(retriever).discover(
      request("press_monetary", await text("rss/malformed-structure.xml")),
    );
    expect(result).toMatchObject({
      kind: "snapshot_corrupt",
      reasonCodes: ["INVALID_RSS_CHANNEL_STRUCTURE"],
    });
    expect(retriever.requests).toEqual([]);
  });
});

function adapter(retriever: FedArtifactPageRetriever): FedDiscoveryAdapter {
  return new FedDiscoveryAdapter(retriever);
}

function request(scopeKey: FedScopeKey, body: string) {
  return {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: `fed_${scopeKey}`,
    discoveryStrategy:
      scopeKey === "fomc_calendar" ? "fomc_calendar" : "fed_rss",
    scopeKey,
    endpoint: endpoints[scopeKey],
    body,
    observedAt: "2026-08-25T00:00:00.000Z",
    retrievedAt: "2026-08-25T00:00:01.000Z",
    asOf: "2026-08-25T00:00:00.000Z",
    currentYear: 2026,
    bootstrapLookbackDays: 7,
    currentPublication: () => null,
  } as const;
}

async function text(path: string): Promise<string> {
  return readFile(new URL(path, fixtureRoot), "utf8");
}

function pageSuccess(url: string): FedHttpResult {
  const release = url.includes("fomcminutes")
    ? "2026-08-20T14:00:00-04:00"
    : url.includes("example20260815")
      ? "2026-08-15T10:00:00-04:00"
      : "2026-07-29T14:00:00-04:00";
  const body = `<!doctype html><html lang="en"><head>
    <title>Official Federal Reserve artifact</title>
    <meta name="fed:release-datetime" content="${release}" />
    <meta property="og:url" content="${url}" />
  </head><body><article>Ignored body</article></body></html>`;
  return {
    kind: "success",
    status: 200,
    body: new TextEncoder().encode(body),
    etag: null,
    lastModified: null,
    receivedAt: "2026-08-25T00:00:01.000Z",
    finalUrl: url,
  };
}
