import { readFileSync } from "node:fs";

import { describe, expect, expectTypeOf, it } from "vitest";

import type {
  DiscoveredSourceItem,
  EvidenceValue,
} from "../../../../contracts/src/index.js";
import {
  FED_IDENTITY_BASES,
  FED_PROCESSING_OUTCOMES,
  FED_SCOPE_KEYS,
} from "../src/types.js";
import type {
  FedArtifactRepresentation,
  FedCalendarDiscoveryEvidence,
  FedDiscoveredArtifact,
  FedMeetingMetadata,
  FedOfficialIdentifier,
  FedPublicationTimeEvidence,
  FedResolvedArtifact,
  FedRssDiscoveryEvidence,
  FedUpdateTimeEvidence,
  ResolvedFedArtifactExternalKey,
} from "../src/types.js";

describe("Federal Reserve internal discovery contracts", () => {
  it("defines only the approved source, identity, and processing vocabularies", () => {
    expect(FED_SCOPE_KEYS).toEqual([
      "press_monetary",
      "press_bcreg",
      "press_other",
      "speeches",
      "testimony",
      "fomc_calendar",
    ]);
    expect(FED_IDENTITY_BASES).toEqual([
      "official_identifier",
      "fomc_meeting_artifact",
      "canonical_url_fallback",
    ]);
    expect(FED_PROCESSING_OUTCOMES).toEqual([
      "accepted",
      "unchanged",
      "versioned",
      "filtered_other_announcement",
      "filtered_nonpublishable_container",
      "quarantined",
    ]);
  });

  it("models RSS/calendar evidence and resolved identity separately", () => {
    const rss: FedRssDiscoveryEvidence = {
      kind: "rss",
      scopeKey: "press_monetary",
      feedUrl: "https://www.federalreserve.gov/feeds/press_monetary.xml",
      entryGuid: "https://www.federalreserve.gov/example",
      entryLink: "https://www.federalreserve.gov/example",
      category: "Monetary Policy",
      channelLanguage: "en",
    };
    const calendar: FedCalendarDiscoveryEvidence = {
      kind: "fomc_calendar",
      scopeKey: "fomc_calendar",
      calendarUrl:
        "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
      calendarYear: 2026,
      officialGroupKey: "2026-07-28_2026-07-29",
      artifactLabel: "Statement",
      artifactUrl:
        "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260729a.htm",
    };
    const discovered = discoveredArtifact([rss, calendar]);

    expect(discovered.resolvedIdentity).toBeNull();
    expect(discovered.discoveryEvidence).toEqual([rss, calendar]);
    expectTypeOf(discovered).toExtend<
      Pick<
        DiscoveredSourceItem,
        | "sourceId"
        | "deliveryEndpointId"
        | "discoveryStrategy"
        | "observedAt"
        | "retrievedAt"
      >
    >();

    const resolved: FedResolvedArtifact = {
      ...discovered,
      resolvedIdentity: {
        artifactExternalKey:
          "fed:fomc:2026-07-28_2026-07-29:statement" as ResolvedFedArtifactExternalKey,
        identityBasis: "fomc_meeting_artifact",
        officialIdentifier: null,
        resolutionRuleVersion: "fed-identity-v1",
        evidenceOrigins: ["fed_fomc_calendar_group"],
      },
    };

    expect(resolved.resolvedIdentity.identityBasis).toBe(
      "fomc_meeting_artifact",
    );
    expectTypeOf(
      resolved.resolvedIdentity.artifactExternalKey,
    ).toEqualTypeOf<ResolvedFedArtifactExternalKey>();
  });

  it("models representations, official identifiers, meetings, and time evidence", () => {
    const officialIdentifier: FedOfficialIdentifier = {
      namespace: "federal_reserve_rss_guid",
      value: "https://www.federalreserve.gov/example",
      origin: "fed_rss_guid",
      stabilityPolicyVersion: "fed-rss-guid-v1",
    };
    const representation: FedArtifactRepresentation = {
      url: "https://www.federalreserve.gov/example.pdf",
      format: "pdf",
      mediaType: "application/pdf",
      role: "alternate",
      relationshipOrigin: "fed_calendar_alternate_format",
      discoveredVia: "fomc_calendar",
      retrievalPolicy: "reference_only",
    };
    const meeting: FedMeetingMetadata = {
      meetingKey: "2026-07-28_2026-07-29",
      startDate: "2026-07-28",
      endDate: "2026-07-29",
      meetingType: "scheduled",
      artifactType: "statement",
      officialArtifactDiscriminator: null,
      origin: "fed_fomc_calendar_group",
    };
    const publication: FedPublicationTimeEvidence = {
      kind: "publication",
      timestamp: {
        value: "2026-07-29T18:00:00.000Z",
        precision: "second",
        timezone: "UTC",
        origin: "fed_artifact_page_release_datetime",
      },
      precedence: 1,
      evidenceUrl: "https://www.federalreserve.gov/example.htm",
      discoveredVia: "artifact_page",
    };
    const update: FedUpdateTimeEvidence = {
      kind: "update",
      timestamp: {
        value: "2026-07-29T19:00:00.000Z",
        precision: "minute",
        timezone: "UTC",
        origin: "fed_artifact_page_last_update",
      },
      evidenceUrl: "https://www.federalreserve.gov/example.htm",
      discoveredVia: "artifact_page",
    };

    expect({
      officialIdentifier,
      representation,
      meeting,
      publication,
      update,
    }).toMatchObject({
      representation: { retrievalPolicy: "reference_only" },
      meeting: { artifactType: "statement" },
      publication: { precedence: 1 },
    });
  });

  it("keeps infrastructure and prohibited product fields out of the contract", () => {
    const source = readFileSync(
      new URL("../src/types.ts", import.meta.url),
      "utf8",
    );

    expect(source).not.toMatch(/infrastructure|node:sqlite/u);
    expect(source).not.toMatch(
      /sentiment|materiality|importanceScore|recommendation|tickerImpact|inferredTopic|prediction|investmentAdvice/u,
    );
  });
});

function discoveredArtifact(
  discoveryEvidence: readonly [
    FedRssDiscoveryEvidence,
    FedCalendarDiscoveryEvidence,
  ],
): FedDiscoveredArtifact {
  const absent = (reason: string): EvidenceValue<string> => ({
    kind: "absent",
    reason,
  });
  return {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_official_sources_v1",
    discoveryStrategy: "fed_official_discovery_v1",
    scopeKey: "press_monetary",
    artifactType: "monetary_policy_release",
    rssCategory: "Monetary Policy",
    discoveryEvidence,
    officialIdentifiers: [],
    identityCandidates: [],
    resolvedIdentity: null,
    representations: [],
    meetingMetadata: null,
    publicationTimeEvidence: [],
    publicationTimeAbsenceReason: "not_evaluated",
    updateTimeEvidence: [],
    originalLanguageEvidence: absent("not_evaluated"),
    headlineEvidence: absent("not_evaluated"),
    excerptEvidence: absent("not_evaluated"),
    authorEvidence: absent("not_evaluated"),
    observedAt: "2026-08-25T00:00:00.000Z",
    retrievedAt: "2026-08-25T00:00:00.000Z",
    rawMetadataReferences: [
      {
        kind: "rss_entry",
        reference: "raw:fed:rss:entry-1",
        responseFingerprint: "sha256:fixture",
      },
    ],
  };
}
