import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseFedRssSnapshot } from "../src/parser-rss.js";
import type { FedRssParseResult, FedRssScopeKey } from "../src/types.js";

describe("Federal Reserve RSS parser", () => {
  it("parses monetary-policy releases, exact pubDate, language, and stable identifiers", () => {
    const result = parse("press_monetary.xml", "press_monetary");
    const enumerated = expectEnumerated(result);

    expect(enumerated.artifacts).toHaveLength(2);
    expect(enumerated.malformedEntries).toEqual([]);
    expect(enumerated.artifacts[0]).toMatchObject({
      scopeKey: "press_monetary",
      artifactType: "monetary_policy_release",
      officialIdentifiers: [
        {
          namespace: "federal_reserve_rss_guid",
          value: "FRB:press:monetary20260819a",
          stabilityPolicyVersion: "fed-rss-guid-v1",
        },
      ],
      originalLanguageEvidence: {
        kind: "present",
        value: "en",
        origin: "fed_rss_channel_language",
      },
      publicationTimeEvidence: [
        {
          precedence: 2,
          timestamp: {
            value: "2026-08-19T18:00:00.000Z",
            precision: "second",
            timezone: "UTC",
            origin: "fed_rss_pub_date",
          },
        },
      ],
    });
  });

  it("preserves duplicate discovery records for later stable-identity convergence", () => {
    const artifacts = expectEnumerated(
      parse("press_monetary.xml", "press_monetary"),
    ).artifacts;

    expect(artifacts).toHaveLength(2);
    expect(artifacts[0]?.identityCandidates).toEqual(
      artifacts[1]?.identityCandidates,
    );
    expect(artifacts[0]?.rawMetadataReferences).not.toEqual(
      artifacts[1]?.rawMetadataReferences,
    );
  });

  it("uses an exact conservative Fed URL candidate when a GUID is not proven stable", () => {
    const artifact = expectEnumerated(parse("press_bcreg.xml", "press_bcreg"))
      .artifacts[0];

    expect(artifact).toMatchObject({
      artifactType: "banking_regulatory_policy",
      officialIdentifiers: [],
      identityCandidates: [
        {
          identityBasis: "canonical_url_fallback",
          value:
            "https://www.federalreserve.gov/newsevents/pressreleases/bcreg20260818a.htm?source=board",
          origin: "fed_rss_entry_link",
        },
      ],
      publicationTimeEvidence: [
        {
          timestamp: { value: "2026-08-18T18:30:00.000Z" },
        },
      ],
    });
  });

  it("preserves matched and unmatched Other Announcement evidence without classifying importance", () => {
    const artifacts = expectEnumerated(
      parse("press_other.xml", "press_other"),
    ).artifacts;

    expect(artifacts.map((artifact) => artifact.rssCategory)).toEqual([
      "Credit and Liquidity Programs and the Balance Sheet",
      "Other Announcements",
    ]);
    expect(
      artifacts.every(
        ({ artifactType }) => artifactType === "other_announcement",
      ),
    ).toBe(true);
    expect(artifacts[0]).not.toHaveProperty("governanceDecision");
  });

  it.each([
    ["speeches.xml", "speeches", "speech", "Governor Example"],
    ["testimony.xml", "testimony", "testimony", "Vice Chair Example"],
  ] as const)(
    "parses the approved %s scope and explicit author evidence",
    (file, scopeKey, artifactType, author) => {
      const artifact = expectEnumerated(parse(file, scopeKey)).artifacts[0];
      expect(artifact).toMatchObject({
        artifactType,
        authorEvidence: {
          kind: "present",
          value: author,
          origin: "fed_rss_author",
        },
      });
    },
  );

  it("retains missing publication evidence without using retrieval time", () => {
    const artifact = expectEnumerated(parse("testimony.xml", "testimony"))
      .artifacts[0];

    expect(artifact?.publicationTimeEvidence).toEqual([]);
    expect(artifact?.publicationTimeAbsenceReason).toBe(
      "rss_pub_date_not_supplied",
    );
    expect(artifact?.retrievedAt).toBe("2026-08-25T01:00:00.000Z");
  });

  it("quarantines a malformed item while preserving its valid sibling", () => {
    const result = expectEnumerated(parse("malformed-item.xml", "speeches"));

    expect(result.artifacts).toHaveLength(1);
    expect(result.malformedEntries).toEqual([
      expect.objectContaining({
        index: 1,
        reasonCodes: ["MISSING_ENTRY_LINK"],
      }),
    ]);
  });

  it("classifies malformed RSS structure as snapshot corruption", () => {
    expect(parse("malformed-structure.xml", "press_monetary")).toMatchObject({
      kind: "snapshot_corrupt",
      reasonCodes: ["INVALID_RSS_CHANNEL_STRUCTURE"],
    });
  });

  it("rejects unsafe non-Fed item URLs at entry level", () => {
    const result = expectEnumerated(parse("unsafe-url.xml", "press_monetary"));

    expect(result.artifacts).toEqual([]);
    expect(result.malformedEntries[0]).toMatchObject({
      reasonCodes: ["UNSAFE_ENTRY_URL"],
    });
  });

  it("keeps raw metadata references bounded and never duplicates the response body", () => {
    const xml = fixture("press_monetary.xml");
    const artifact = expectEnumerated(
      parseFedRssSnapshot(xml, input("press_monetary")),
    ).artifacts[0];

    expect(artifact?.rawMetadataReferences[0]?.reference).toMatch(
      /^raw:fed:rss:sha256:[a-f0-9]{64}:item:0$/u,
    );
    expect(JSON.stringify(artifact)).not.toContain(xml);
  });
});

function parse(file: string, scopeKey: FedRssScopeKey): FedRssParseResult {
  return parseFedRssSnapshot(fixture(file), input(scopeKey));
}

function input(scopeKey: FedRssScopeKey) {
  const endpoints: Record<FedRssScopeKey, string> = {
    press_monetary: "https://www.federalreserve.gov/feeds/press_monetary.xml",
    press_bcreg: "https://www.federalreserve.gov/feeds/press_bcreg.xml",
    press_other: "https://www.federalreserve.gov/feeds/press_other.xml",
    speeches: "https://www.federalreserve.gov/feeds/speeches.xml",
    testimony: "https://www.federalreserve.gov/feeds/testimony.xml",
  };
  return {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: `fed_${scopeKey}`,
    discoveryStrategy: "fed_rss_v1",
    scopeKey,
    feedUrl: endpoints[scopeKey],
    observedAt: "2026-08-25T00:59:00.000Z",
    retrievedAt: "2026-08-25T01:00:00.000Z",
  } as const;
}

function fixture(file: string): string {
  return readFileSync(
    new URL(
      `../../../../../test/fixtures/federal-reserve/rss/${file}`,
      import.meta.url,
    ),
    "utf8",
  );
}

function expectEnumerated(
  result: FedRssParseResult,
): Extract<FedRssParseResult, { readonly kind: "enumerated" }> {
  expect(result.kind).toBe("enumerated");
  if (result.kind !== "enumerated") {
    throw new Error(
      `Expected enumerated RSS result: ${result.reasonCodes.join(",")}`,
    );
  }
  return result;
}
