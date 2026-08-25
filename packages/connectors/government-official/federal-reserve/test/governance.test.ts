import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { FedOtherRuleset } from "../src/config.js";
import {
  evaluateFedOtherAnnouncement,
  shouldReconsiderFedOtherAnnouncement,
  type FedOtherGovernanceEvidence,
} from "../src/governance.js";
import type {
  FedResolvedArtifact,
  ResolvedFedArtifactExternalKey,
} from "../src/types.js";

const officialUrl =
  "https://www.federalreserve.gov/newsevents/pressreleases/other20260825a.htm";

describe("Federal Reserve Other Announcements governance", () => {
  it.each([
    ["release_series", "Emergency Liquidity Facilities"],
    ["official_category", "Credit and Liquidity Programs"],
    ["exact_title", "Federal Reserve announces liquidity facility"],
    ["anchored_title_pattern", "^Federal Reserve announces .+ facility$"],
    ["official_source_path", "/newsevents/pressreleases/"],
  ] as const)("includes an exact approved %s rule", (evidenceType, value) => {
    const result = evaluateFedOtherAnnouncement({
      artifact: artifact(),
      evidence: governanceEvidence(),
      ruleset: ruleset([
        { ruleId: `approved-${evidenceType}`, evidenceType, value },
      ]),
      configurationFingerprint: "sha256:config-v1",
    });

    expect(result).toEqual({
      kind: "included",
      matchedRuleId: `approved-${evidenceType}`,
      matchedEvidenceType: evidenceType,
      rulesetVersion: "fed-other:v1",
      rulesetFingerprint: "sha256:rules-v1",
      configurationFingerprint: "sha256:config-v1",
    });
  });

  it("uses exact and anchored matching without fuzzy title expansion", () => {
    const changedTitle = governanceEvidence({
      officialTitle: "Federal Reserve announces liquidity facility update",
    });
    expect(
      evaluateFedOtherAnnouncement({
        artifact: artifact(),
        evidence: changedTitle,
        ruleset: ruleset([
          {
            ruleId: "exact-only",
            evidenceType: "exact_title",
            value: "Federal Reserve announces liquidity facility",
          },
        ]),
        configurationFingerprint: "sha256:config-v1",
      }).kind,
    ).toBe("filtered_other_announcement");
    expect(
      evaluateFedOtherAnnouncement({
        artifact: artifact(),
        evidence: changedTitle,
        ruleset: ruleset([
          {
            ruleId: "anchored-only",
            evidenceType: "anchored_title_pattern",
            value: "^Federal Reserve announces liquidity facility$",
          },
        ]),
        configurationFingerprint: "sha256:config-v1",
      }).kind,
    ).toBe("filtered_other_announcement");
  });

  it("retains complete deterministic evidence for an unmatched filtered item", () => {
    const item = artifact();
    const result = evaluateFedOtherAnnouncement({
      artifact: item,
      evidence: governanceEvidence(),
      ruleset: ruleset([
        {
          ruleId: "different-category",
          evidenceType: "official_category",
          value: "Personnel",
        },
      ]),
      configurationFingerprint: "sha256:config-v1",
    });

    expect(result).toEqual({
      kind: "filtered_other_announcement",
      filterReason: "no_approved_other_announcement_rule_match",
      sourceId: "federal_reserve_board",
      scopeKey: "press_other",
      artifactExternalKey:
        "fed:url:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      officialUrl,
      publicationEvidence: item.publicationTimeEvidence,
      identityEvidence: item.resolvedIdentity,
      governanceEvidence: governanceEvidence(),
      safeRawMetadataReference: "raw:fed:rss:fixture:item:0",
      rulesetVersion: "fed-other:v1",
      rulesetFingerprint: "sha256:rules-v1",
      configurationFingerprint: "sha256:config-v1",
    });
    expect(result.kind).not.toBe("quarantine");
    expect(result).not.toHaveProperty("sourceItem");
  });

  it("deterministically reconsiders retained evidence after a ruleset change", () => {
    const first = evaluateFedOtherAnnouncement({
      artifact: artifact(),
      evidence: governanceEvidence(),
      ruleset: ruleset([
        {
          ruleId: "personnel-only",
          evidenceType: "official_category",
          value: "Personnel",
        },
      ]),
      configurationFingerprint: "sha256:config-v1",
    });
    if (first.kind !== "filtered_other_announcement") {
      throw new Error("Expected retained filter decision");
    }
    expect(
      shouldReconsiderFedOtherAnnouncement(first, {
        rulesetFingerprint: "sha256:rules-v2",
        configurationFingerprint: "sha256:config-v2",
      }),
    ).toBe(true);

    const reconsidered = evaluateFedOtherAnnouncement({
      artifact: artifact(),
      evidence: first.governanceEvidence,
      ruleset: {
        ...ruleset([
          {
            ruleId: "approved-series",
            evidenceType: "release_series",
            value: "Emergency Liquidity Facilities",
          },
        ]),
        version: "fed-other:v2",
        rulesetFingerprint: "sha256:rules-v2",
      },
      configurationFingerprint: "sha256:config-v2",
    });
    expect(reconsidered).toMatchObject({
      kind: "included",
      matchedRuleId: "approved-series",
      rulesetVersion: "fed-other:v2",
    });
  });

  it("contains no AI, fuzzy, importance, sentiment, or investment classification", () => {
    const source = readFileSync(
      new URL("../src/governance.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(
      /embedding|fuzzy|importance|materiality|sentiment|prediction|recommendation|investment|openai|machine.?learning/iu,
    );
  });
});

function ruleset(rules: FedOtherRuleset["rules"]): FedOtherRuleset {
  return {
    version: "fed-other:v1",
    governanceReference: "source-registry:federal-reserve:other:v1",
    defaultDecision: "filter",
    rules,
    rulesetFingerprint: "sha256:rules-v1",
  };
}

function governanceEvidence(
  override: Partial<FedOtherGovernanceEvidence> = {},
): FedOtherGovernanceEvidence {
  return {
    releaseSeries: "Emergency Liquidity Facilities",
    officialCategory: "Credit and Liquidity Programs",
    officialTitle: "Federal Reserve announces liquidity facility",
    officialSourcePath: "/newsevents/pressreleases/other20260825a.htm",
    ...override,
  };
}

function artifact(): FedResolvedArtifact {
  const artifactExternalKey =
    "fed:url:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as ResolvedFedArtifactExternalKey;
  return {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_press_other",
    discoveryStrategy: "fed_rss_v1",
    scopeKey: "press_other",
    artifactType: "other_announcement",
    rssCategory: "Credit and Liquidity Programs",
    discoveryEvidence: [
      {
        kind: "rss",
        scopeKey: "press_other",
        feedUrl: "https://www.federalreserve.gov/feeds/press_other.xml",
        entryGuid: "temporary-row",
        entryLink: officialUrl,
        category: "Credit and Liquidity Programs",
        channelLanguage: "en-us",
      },
    ],
    officialIdentifiers: [],
    identityCandidates: [
      {
        identityBasis: "canonical_url_fallback",
        value: officialUrl,
        origin: "fed_rss_entry_link",
      },
    ],
    resolvedIdentity: {
      artifactExternalKey,
      identityBasis: "canonical_url_fallback",
      officialIdentifier: null,
      resolutionRuleVersion: "fed-identity-v1",
      evidenceOrigins: [`canonical_url:${officialUrl}`],
    },
    representations: [
      {
        url: officialUrl,
        format: "html",
        mediaType: "text/html",
        role: "primary",
        relationshipOrigin: "fed_rss_entry_link",
        discoveredVia: "rss",
        retrievalPolicy: "metadata_html_only",
      },
    ],
    meetingMetadata: null,
    publicationTimeEvidence: [
      {
        kind: "publication",
        timestamp: {
          value: "2026-08-25T14:00:00.000Z",
          precision: "second",
          timezone: "UTC",
          origin: "fed_rss_pub_date",
        },
        precedence: 2,
        evidenceUrl: "https://www.federalreserve.gov/feeds/press_other.xml",
        discoveredVia: "rss",
      },
    ],
    publicationTimeAbsenceReason: null,
    updateTimeEvidence: [],
    originalLanguageEvidence: {
      kind: "present",
      value: "en",
      origin: "fed_rss_channel_language",
    },
    headlineEvidence: {
      kind: "present",
      value: "Federal Reserve announces liquidity facility",
      origin: "fed_rss_title",
    },
    excerptEvidence: { kind: "absent", reason: "not_supplied" },
    authorEvidence: { kind: "absent", reason: "not_supplied" },
    observedAt: "2026-08-25T14:00:01.000Z",
    retrievedAt: "2026-08-25T14:00:02.000Z",
    rawMetadataReferences: [
      {
        kind: "rss_entry",
        reference: "raw:fed:rss:fixture:item:0",
        responseFingerprint: "sha256:fixture",
      },
    ],
  };
}
