import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  FedDiscoveryAdapter,
  type FedArtifactPageRetriever,
} from "../src/discovery.js";
import { decodeFedSafePublicationDiagnosticReference } from "../src/safe-diagnostics.js";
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
          outcome.kind === "filtered_nonpublishable_container" ||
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

  it("filters a bare Press Conference event container before artifact bootstrap while keeping an explicit transcript distinct", async () => {
    const retriever = new FakePageRetriever((url) => {
      if (url.includes("fomcpressconf")) {
        return pageFixtureSuccess(
          url,
          "pages/press-conference-production.html",
        );
      }
      if (url.includes("monetary20260910a")) {
        return pageFixtureSuccess(
          url,
          "pages/press-conference-transcript-production.html",
        );
      }
      return pageSuccess(url);
    });
    const result = await adapter(retriever).discover({
      ...request(
        "fomc_calendar",
        await text("calendar/press-conference-semantics.html"),
      ),
      asOf: "2026-09-13T15:00:00.000Z",
      observedAt: "2026-09-13T15:00:00.000Z",
      retrievedAt: "2026-09-13T15:00:00.000Z",
    });

    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    const container = result.outcomes.find(
      ({ kind }) => kind === "filtered_nonpublishable_container",
    );
    expect(container).toEqual({
      kind: "filtered_nonpublishable_container",
      decision: {
        kind: "filtered_nonpublishable_container",
        ruleVersion: "fed-press-conference-container-v1",
        scopeKey: "fomc_calendar",
        meetingKey: "2026-09-08_2026-09-09",
        artifactLabel: "Press Conference",
        artifactType: "press_conference",
        safeOfficialPageReference:
          "https://www.federalreserve.gov/monetarypolicy/fomcpressconf20260909.htm",
        safeDiscoveryReference:
          container?.kind === "filtered_nonpublishable_container"
            ? container.decision.safeDiscoveryReference
            : null,
        reason: "filtered_nonpublishable_container",
      },
    });
    if (container?.kind === "filtered_nonpublishable_container") {
      expect(container.decision.safeDiscoveryReference).toMatch(
        /^sha256:[0-9a-f]{64}$/u,
      );
    }
    expect(container).not.toHaveProperty("artifact");
    expect(container).not.toHaveProperty("eligibility");

    const transcript = result.outcomes.find(
      (outcome) =>
        outcome.kind === "resolved" &&
        outcome.artifact.meetingMetadata?.officialArtifactDiscriminator ===
          "transcript",
    );
    expect(transcript?.kind).toBe("resolved");
    if (transcript?.kind !== "resolved") return;
    expect(transcript.artifact.resolvedIdentity.artifactExternalKey).toBe(
      "fed:fomc:2026-09-08_2026-09-09:press_conference:transcript",
    );
    expect(transcript.publication.publishedAt).toMatchObject({
      value: "2026-09-10T18:00:00.000Z",
      origin: "fed_artifact_page_release_datetime",
    });
    expect(transcript.eligibility.kind).toBe("eligible");
    expect(JSON.stringify(transcript)).not.toContain("fomcpressconf20260909");
  });

  it("recognizes both production Press Conference meeting-page path families", async () => {
    const calendar = await text("calendar/press-conference-path-families.html");
    const containerPage = await text(
      "pages/press-conference-container-family-b.html",
    );
    const retriever = new FakePageRetriever((url) => ({
      ...pageSuccess(url),
      body: new TextEncoder().encode(containerPage),
    }));

    const result = await adapter(retriever).discover({
      ...request("fomc_calendar", calendar),
      asOf: "2030-01-01T00:00:00.000Z",
      observedAt: "2030-01-01T00:00:00.000Z",
      retrievedAt: "2030-01-01T00:00:00.000Z",
    });

    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.outcomes).toHaveLength(13);
    expect(
      result.outcomes.filter(
        ({ kind }) => kind === "filtered_nonpublishable_container",
      ),
    ).toHaveLength(13);
    expect(result.outcomes.filter(({ kind }) => kind === "quarantine")).toEqual(
      [],
    );
  });

  it("does not classify an approved container path from a non-Press-Conference label", async () => {
    const result = await discoverSingleCalendarArtifact({
      label: "Statement",
      url: "/monetarypolicy/fomcpresconf20260318.htm",
      page: await text("pages/press-conference-container-family-b.html"),
    });

    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]?.kind).toBe("quarantine");
    expect(result.outcomes[0]).toMatchObject({
      reasonCodes: ["MISSING_PUBLICATION_EVIDENCE"],
    });
    const outcome = result.outcomes[0];
    if (outcome?.kind !== "quarantine") return;
    expect(
      decodeFedSafePublicationDiagnosticReference(
        outcome.safeDiagnosticReference ?? "",
      ),
    ).toMatchObject({
      meetingKey: "2026-03-17_2026-03-18",
      artifactType: "statement",
      pagePathFamily: "fomcpresconf",
      reason: "MISSING_PUBLICATION_EVIDENCE",
    });
  });

  it("does not classify a Press Conference Transcript as its container even on a container-shaped path", async () => {
    const result = await discoverSingleCalendarArtifact({
      label: "Press Conference Transcript",
      url: "/monetarypolicy/fomcpresconf20260318.htm",
      page: await text("pages/press-conference-container-family-b.html"),
    });

    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    const [outcome] = result.outcomes;
    expect(outcome?.kind).toBe("quarantine");
    if (outcome?.kind !== "quarantine") return;
    expect(outcome.artifact?.resolvedIdentity.artifactExternalKey).toBe(
      "fed:fomc:2026-03-17_2026-03-18:press_conference:transcript",
    );
  });

  it("keeps artifact semantics when a Press Conference page has independent publication evidence", async () => {
    const result = await discoverSingleCalendarArtifact({
      label: "Press Conference",
      url: "/monetarypolicy/fomcpresconf20260318.htm",
      page: `<!doctype html><html lang="en"><head>
        <meta name="fed:release-datetime" content="2026-03-18T14:30:00-04:00">
        <title>FOMC Press Conference</title>
      </head></html>`,
      asOf: "2026-03-20T00:00:00.000Z",
    });

    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    const [outcome] = result.outcomes;
    expect(outcome?.kind).toBe("resolved");
    if (outcome?.kind !== "resolved") return;
    expect(outcome.publication.publishedAt).toMatchObject({
      value: "2026-03-18T18:30:00.000Z",
      origin: "fed_artifact_page_release_datetime",
    });
  });

  it("retains bounded path-family diagnostics for missing publication evidence", async () => {
    const unsafeQuery = "credential=must-not-persist";
    const result = await discoverSingleCalendarArtifact({
      label: "Press Conference",
      url: `/monetarypolicy/fomcconference20260318.htm?${unsafeQuery}`,
      page: await text("pages/press-conference-container-family-b.html"),
    });

    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    const [outcome] = result.outcomes;
    expect(outcome?.kind).toBe("quarantine");
    if (outcome?.kind !== "quarantine") return;
    expect(outcome.safeDiagnosticReference).toMatch(
      /^feddiag:publication:v1:/u,
    );
    const diagnostic = decodeFedSafePublicationDiagnosticReference(
      outcome.safeDiagnosticReference ?? "",
    );
    expect(diagnostic).toMatchObject({
      sourceId: "federal_reserve_board",
      scopeKey: "fomc_calendar",
      meetingKey: "2026-03-17_2026-03-18",
      artifactType: "press_conference",
      pagePathFamily: "unknown",
      reason: "MISSING_PUBLICATION_EVIDENCE",
    });
    expect(JSON.stringify(diagnostic)).not.toContain(unsafeQuery);
    expect(JSON.stringify(diagnostic)).not.toContain("?");
  });

  it("does not use meeting, event, child release, Last Update, HTTP, or retrieval time for a container", async () => {
    const containerUrl =
      "https://www.federalreserve.gov/monetarypolicy/fomcpressconf20260909.htm";
    const retriever = new FakePageRetriever((url) =>
      url === containerUrl
        ? pageFixtureSuccess(url, "pages/press-conference-production.html")
        : pageSuccess(url),
    );
    const result = await adapter(retriever).discover({
      ...request(
        "fomc_calendar",
        await text("calendar/press-conference-semantics.html"),
      ),
      asOf: "2030-01-01T00:00:00.000Z",
      observedAt: "2030-01-01T00:00:00.000Z",
      retrievedAt: "2030-01-01T00:00:00.000Z",
    });
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    const container = result.outcomes.find(
      ({ kind }) => kind === "filtered_nonpublishable_container",
    );
    expect(container?.kind).toBe("filtered_nonpublishable_container");
    expect(JSON.stringify(container)).not.toMatch(
      /publishedAt|publicationTime|eligibility|lastUpdate|retrievedAt/iu,
    );
  });

  it("requires publication evidence for a genuine transcript before bootstrap evaluation", async () => {
    const calendar = `<!doctype html><html lang="en"><body>
      <h2>2026 FOMC Meetings</h2><div><strong>September</strong><span>8-9</span>
      <a href="/newsevents/pressreleases/monetary20260910a.htm">Press Conference Transcript</a>
      </div></body></html>`;
    const retriever = new FakePageRetriever((url) => {
      const base = pageSuccess(url);
      if (base.kind !== "success") throw new Error("Expected success fixture");
      return {
        ...base,
        body: new TextEncoder().encode(
          `<html lang="en"><head><title>Press Conference Transcript</title><meta property="og:url" content="${url}"></head><body><div id="lastUpdate">Last Update: September 10, 2026</div></body></html>`,
        ),
      };
    });
    const result = await adapter(retriever).discover({
      ...request("fomc_calendar", calendar),
      asOf: "2026-09-13T15:00:00.000Z",
    });

    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.outcomes).toHaveLength(1);
    const [outcome] = result.outcomes;
    expect(outcome?.kind).toBe("quarantine");
    if (outcome?.kind !== "quarantine") return;
    expect(outcome.reasonCodes).toEqual(["MISSING_PUBLICATION_EVIDENCE"]);
    expect(outcome.artifact?.resolvedIdentity.artifactExternalKey).toBe(
      "fed:fomc:2026-09-08_2026-09-09:press_conference:transcript",
    );
  });

  it("retains unsafe og:url as a safe warning without quarantining otherwise valid page provenance", async () => {
    const unsafe =
      "https://attacker.example/statement.htm?credential=secret#payload";
    const retriever = new FakePageRetriever((url) => ({
      ...pageSuccess(url),
      body: new TextEncoder().encode(
        `<html lang="en"><head><title>Statement</title><meta name="fed:release-datetime" content="2026-07-29T14:00:00-04:00"><meta property="og:url" content="${unsafe}"></head></html>`,
      ),
    }));
    const result = await adapter(retriever).discover(
      request("fomc_calendar", await text("calendar/fomc-calendar.html")),
    );
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    const statement = result.outcomes.find(
      (outcome) =>
        outcome.kind === "resolved" &&
        outcome.artifact.artifactType === "statement",
    );
    expect(statement?.kind).toBe("resolved");
    if (statement?.kind !== "resolved") return;
    const warning = statement.artifact.rawMetadataReferences.find(
      ({ reference }) => reference.startsWith("feddiag:url:v1:"),
    );
    expect(warning?.reference).toBeDefined();
    expect(JSON.stringify(statement)).not.toContain(unsafe);
    expect(JSON.stringify(statement)).not.toContain("credential=secret");
    expect(JSON.stringify(statement)).not.toContain("#payload");
  });

  it("preserves resolved context and safe diagnostics for authoritative URL conflicts", async () => {
    const retriever = new FakePageRetriever((url) => ({
      ...pageSuccess(url),
      body: new TextEncoder().encode(
        '<html><head><link rel="canonical" href="https://www.federalreserve.gov/monetarypolicy/conflicting.htm"></head></html>',
      ),
    }));
    const result = await adapter(retriever).discover(
      request(
        "fomc_calendar",
        await text("calendar/press-conference-semantics.html"),
      ),
    );
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    const quarantined = result.outcomes.find(
      ({ kind }) => kind === "quarantine",
    );
    expect(quarantined).toMatchObject({
      kind: "quarantine",
      artifact: {
        meetingMetadata: {
          meetingKey: "2026-09-08_2026-09-09",
          artifactType: "press_conference",
        },
      },
      safeDiagnosticReference:
        quarantined?.kind === "quarantine"
          ? quarantined.safeDiagnosticReference
          : null,
    });
    if (quarantined?.kind === "quarantine") {
      expect(quarantined.safeDiagnosticReference).toMatch(/^feddiag:url:v1:/u);
    }
    expect(JSON.stringify(quarantined)).not.toContain("conflicting.htm");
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

async function discoverSingleCalendarArtifact(input: {
  readonly label: string;
  readonly url: string;
  readonly page: string;
  readonly asOf?: string;
}) {
  const calendar = `<!doctype html><html lang="en"><body>
    <h2>2026 FOMC Meetings</h2><section>
      <strong>March</strong><span>17-18</span>
      <a href="${input.url}">${input.label}</a>
    </section></body></html>`;
  return adapter(
    new FakePageRetriever((url) => ({
      ...pageSuccess(url),
      body: new TextEncoder().encode(input.page),
    })),
  ).discover({
    ...request("fomc_calendar", calendar),
    asOf: input.asOf ?? "2030-01-01T00:00:00.000Z",
    observedAt: input.asOf ?? "2030-01-01T00:00:00.000Z",
    retrievedAt: input.asOf ?? "2030-01-01T00:00:00.000Z",
  });
}

async function text(path: string): Promise<string> {
  return readFile(new URL(path, fixtureRoot), "utf8");
}

function pageFixtureSuccess(url: string, path: string): FedHttpResult {
  const base = pageSuccess(url);
  if (base.kind !== "success") throw new Error("Expected page success fixture");
  return {
    ...base,
    body: new TextEncoder().encode(requireFixture(path)),
  };
}

function requireFixture(path: string): string {
  return requireFile(new URL(path, fixtureRoot));
}

function requireFile(url: URL): string {
  return readFileSync(url, "utf8");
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
