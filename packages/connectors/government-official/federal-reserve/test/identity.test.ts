import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { resolveFedArtifactIdentity } from "../src/identity.js";
import { parseFedFomcCalendar } from "../src/parser-calendar.js";
import { parseFedRssSnapshot } from "../src/parser-rss.js";
import type {
  FedDiscoveredArtifact,
  FedIdentityBasis,
  FedResolvedArtifact,
} from "../src/types.js";

interface IdentityVector {
  readonly case: string;
  readonly basis: FedIdentityBasis;
  readonly meeting_key?: string;
  readonly artifact_type?: string;
  readonly discriminator?: string | null;
  readonly namespace?: string;
  readonly value?: string;
  readonly url?: string;
  readonly expected: string;
}

describe("Federal Reserve stable identity resolution", () => {
  it("matches the committed FOMC, discriminator, official-ID, and URL vectors", () => {
    const vectors = JSON.parse(identityFixture()) as readonly IdentityVector[];
    const calendar = calendarArtifacts();
    const rss = rssArtifacts();
    const pressConference = withOfficialDiscriminator(
      requireMeetingArtifact(
        calendar,
        "press_conference",
        "2026-07-28_2026-07-29",
      ),
      "opening-materials",
    );
    const cases: Record<string, FedDiscoveredArtifact> = {
      fomc_statement: requireMeetingArtifact(
        calendar,
        "statement",
        "2026-07-28_2026-07-29",
      ),
      fomc_press_conference_discriminator: pressConference,
      stable_official_identifier: requireArtifact(
        rss,
        "monetary_policy_release",
      ),
      canonical_url_fallback: requireArtifact(rss, "banking_regulatory_policy"),
    };

    for (const vector of vectors) {
      const candidate = cases[vector.case];
      if (candidate === undefined) {
        throw new Error(`Missing identity vector case ${vector.case}`);
      }
      const resolved = expectResolved(resolveFedArtifactIdentity([candidate]));
      expect(resolved.resolvedIdentity).toMatchObject({
        identityBasis: vector.basis,
        artifactExternalKey: vector.expected,
      });
    }
  });

  it("converges RSS, calendar, and page discoveries through explicit shared evidence", () => {
    const statement = requireMeetingArtifact(
      calendarArtifacts(),
      "statement",
      "2026-07-28_2026-07-29",
    );
    const rssStatement = requireArtifact(
      parseRss("fomc-overlap.xml", "press_monetary"),
      "monetary_policy_release",
    );
    const pageStatement: FedDiscoveredArtifact = {
      ...statement,
      discoveryEvidence: [
        {
          kind: "artifact_page",
          pageUrl: statement.representations[0]?.url ?? "",
          relationshipOrigin: "fed_page_canonical_link",
        },
      ],
      observedAt: "2026-08-25T00:58:00.000Z",
    };

    const resolved = expectResolved(
      resolveFedArtifactIdentity([rssStatement, pageStatement, statement]),
    );
    expect(resolved.resolvedIdentity.artifactExternalKey).toBe(
      "fed:fomc:2026-07-28_2026-07-29:statement",
    );
    expect(resolved.discoveryEvidence.map(({ kind }) => kind)).toEqual([
      "rss",
      "artifact_page",
      "fomc_calendar",
    ]);
    expect(
      new Set(resolved.representations.map(({ format }) => format)),
    ).toEqual(new Set(["html", "pdf"]));
  });

  it("produces the same identity regardless of observation order or mutable metadata", () => {
    const base = requireArtifact(calendarArtifacts(), "minutes");
    const changed: FedDiscoveredArtifact = {
      ...base,
      headlineEvidence: {
        kind: "present",
        value: "Changed mutable headline",
        origin: "fixture",
      },
      observedAt: "2027-01-01T00:00:00.000Z",
      retrievedAt: "2027-01-01T00:01:00.000Z",
      publicationTimeEvidence: [],
    };

    const forward = expectResolved(resolveFedArtifactIdentity([base, changed]));
    const reverse = expectResolved(resolveFedArtifactIdentity([changed, base]));
    expect(forward.resolvedIdentity.artifactExternalKey).toBe(
      reverse.resolvedIdentity.artifactExternalKey,
    );
  });

  it("keeps independently published same-type artifacts distinct by official discriminator", () => {
    const base = requireMeetingArtifact(
      calendarArtifacts(),
      "press_conference",
      "2026-07-28_2026-07-29",
    );
    const artifacts = [
      withOfficialDiscriminator(base, "opening-materials"),
      withOfficialDiscriminator(base, "qa-materials"),
    ];

    expect(
      artifacts.map(
        (artifact) =>
          expectResolved(resolveFedArtifactIdentity([artifact]))
            .resolvedIdentity.artifactExternalKey,
      ),
    ).toEqual([
      "fed:fomc:2026-07-28_2026-07-29:press_conference:opening-materials",
      "fed:fomc:2026-07-28_2026-07-29:press_conference:qa-materials",
    ]);
  });

  it("prefers a proven stable official identifier over a canonical URL", () => {
    const artifact = requireArtifact(rssArtifacts(), "monetary_policy_release");
    const resolved = expectResolved(resolveFedArtifactIdentity([artifact]));

    expect(resolved.resolvedIdentity.identityBasis).toBe("official_identifier");
    expect(resolved.resolvedIdentity.officialIdentifier?.value).toBe(
      "FRB:press:monetary20260819a",
    );
  });

  it("preserves path case, segments, query order, and parameters in URL fallback evidence", () => {
    const artifact = requireArtifact(
      rssArtifacts(),
      "banking_regulatory_policy",
    );
    const exactUrl =
      "https://www.federalreserve.gov/NewEvents/Release.htm?b=2&a=1&A=UPPER";
    const changed: FedDiscoveredArtifact = {
      ...artifact,
      identityCandidates: [
        {
          identityBasis: "canonical_url_fallback",
          value: exactUrl,
          origin: "fixture_canonical_url",
        },
      ],
      representations: [{ ...firstRepresentation(artifact), url: exactUrl }],
    };
    const resolved = expectResolved(resolveFedArtifactIdentity([changed]));

    expect(resolved.resolvedIdentity.evidenceOrigins).toContain(
      `canonical_url:${exactUrl}`,
    );
  });

  it.each([
    "http://www.federalreserve.gov/release.htm",
    "https://attacker.example/release.htm",
    "https://www.federalreserve.gov/a/../release.htm",
  ])("rejects unsafe or normalization-dependent URL fallback %s", (url) => {
    const artifact = requireArtifact(
      rssArtifacts(),
      "banking_regulatory_policy",
    );
    const changed: FedDiscoveredArtifact = {
      ...artifact,
      officialIdentifiers: [],
      identityCandidates: [
        {
          identityBasis: "canonical_url_fallback",
          value: url,
          origin: "fixture",
        },
      ],
    };
    expect(resolveFedArtifactIdentity([changed])).toMatchObject({
      kind: "quarantine",
      reasonCodes: ["INVALID_CANONICAL_FED_URL"],
    });
  });

  it("does not converge HTML/PDF items through filename-extension heuristics", () => {
    const base = requireArtifact(rssArtifacts(), "banking_regulatory_policy");
    const html: FedDiscoveredArtifact = {
      ...base,
      identityCandidates: [
        {
          identityBasis: "canonical_url_fallback",
          value: "https://www.federalreserve.gov/files/release.htm",
          origin: "fixture",
        },
      ],
      representations: [
        {
          ...firstRepresentation(base),
          url: "https://www.federalreserve.gov/files/release.htm",
        },
      ],
    };
    const pdf: FedDiscoveredArtifact = {
      ...html,
      identityCandidates: [
        {
          identityBasis: "canonical_url_fallback",
          value: "https://www.federalreserve.gov/files/release.pdf",
          origin: "fixture",
        },
      ],
      representations: [
        {
          ...firstRepresentation(html),
          url: "https://www.federalreserve.gov/files/release.pdf",
          format: "pdf",
          retrievalPolicy: "reference_only",
        },
      ],
    };

    expect(resolveFedArtifactIdentity([html, pdf])).toMatchObject({
      kind: "quarantine",
      reasonCodes: ["CONFLICTING_ARTIFACT_IDENTITIES"],
    });
  });

  it("keeps raw RSS GUIDs as evidence only when they are not proven stable", () => {
    const artifact = requireArtifact(
      rssArtifacts(),
      "banking_regulatory_policy",
    );
    const resolved = expectResolved(resolveFedArtifactIdentity([artifact]));

    expect(
      resolved.discoveryEvidence.find(({ kind }) => kind === "rss"),
    ).toMatchObject({ entryGuid: "temporary-feed-row-17" });
    expect(resolved.resolvedIdentity.artifactExternalKey).not.toContain(
      "temporary-feed-row-17",
    );
  });

  it("has no persistence, SQLite, or inferred-importance dependency", () => {
    const source = readFileSync(
      new URL("../src/identity.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(
      /sqlite|database|repository|materiality|importance/iu,
    );
  });
});

function calendarArtifacts(): readonly FedDiscoveredArtifact[] {
  const result = parseFedFomcCalendar(calendarFixture(), {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_fomc_calendar",
    discoveryStrategy: "fed_fomc_calendar_v1",
    calendarUrl:
      "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
    currentYear: 2026,
    observedAt: "2026-08-25T00:59:00.000Z",
    retrievedAt: "2026-08-25T01:00:00.000Z",
  });
  if (result.kind !== "enumerated") throw new Error("Calendar fixture corrupt");
  return result.artifacts;
}

function rssArtifacts(): readonly FedDiscoveredArtifact[] {
  const monetary = parseRss("press_monetary.xml", "press_monetary");
  const regulatory = parseRss("press_bcreg.xml", "press_bcreg");
  return [...monetary, ...regulatory];
}

function parseRss(
  file: string,
  scopeKey: "press_monetary" | "press_bcreg",
): readonly FedDiscoveredArtifact[] {
  const result = parseFedRssSnapshot(rssFixture(file), {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: `fed_${scopeKey}`,
    discoveryStrategy: "fed_rss_v1",
    scopeKey,
    feedUrl: `https://www.federalreserve.gov/feeds/${scopeKey}.xml`,
    observedAt: "2026-08-25T00:59:00.000Z",
    retrievedAt: "2026-08-25T01:00:00.000Z",
  });
  if (result.kind !== "enumerated") throw new Error("RSS fixture corrupt");
  return result.artifacts;
}

function requireArtifact(
  artifacts: readonly FedDiscoveredArtifact[],
  artifactType: string,
  discriminator?: string,
): FedDiscoveredArtifact {
  const artifact = artifacts.find(
    (candidate) =>
      candidate.artifactType === artifactType &&
      (discriminator === undefined ||
        candidate.meetingMetadata?.officialArtifactDiscriminator ===
          discriminator),
  );
  if (artifact === undefined)
    throw new Error(`Missing fixture ${artifactType}`);
  return artifact;
}

function requireMeetingArtifact(
  artifacts: readonly FedDiscoveredArtifact[],
  artifactType: string,
  meetingKey: string,
): FedDiscoveredArtifact {
  const artifact = artifacts.find(
    (candidate) =>
      candidate.artifactType === artifactType &&
      candidate.meetingMetadata?.meetingKey === meetingKey,
  );
  if (artifact === undefined) {
    throw new Error(`Missing fixture ${artifactType} for ${meetingKey}`);
  }
  return artifact;
}

function withOfficialDiscriminator(
  artifact: FedDiscoveredArtifact,
  discriminator: string,
): FedDiscoveredArtifact {
  const meeting = artifact.meetingMetadata;
  if (meeting === null)
    throw new Error("FOMC fixture meeting metadata missing");
  return {
    ...artifact,
    identityCandidates: [
      {
        identityBasis: "fomc_meeting_artifact",
        value: `${meeting.meetingKey}:${artifact.artifactType}:${discriminator}`,
        origin: "fed_fomc_calendar_artifact_structure",
      },
    ],
    meetingMetadata: {
      ...meeting,
      officialArtifactDiscriminator: discriminator,
    },
  };
}

function firstRepresentation(
  artifact: FedDiscoveredArtifact,
): FedDiscoveredArtifact["representations"][number] {
  const representation = artifact.representations[0];
  if (representation === undefined) {
    throw new Error(`Missing representation for ${artifact.artifactType}`);
  }
  return representation;
}

function expectResolved(
  result: ReturnType<typeof resolveFedArtifactIdentity>,
): FedResolvedArtifact {
  expect(result.kind).toBe("resolved");
  if (result.kind !== "resolved") throw new Error(result.reasonCodes.join(","));
  return result.artifact;
}

function identityFixture(): string {
  return readFileSync(
    new URL(
      "../../../../../test/fixtures/federal-reserve/identity/identity-vectors.json",
      import.meta.url,
    ),
    "utf8",
  );
}

function calendarFixture(): string {
  return readFileSync(
    new URL(
      "../../../../../test/fixtures/federal-reserve/calendar/fomc-calendar.html",
      import.meta.url,
    ),
    "utf8",
  );
}

function rssFixture(file: string): string {
  return readFileSync(
    new URL(
      `../../../../../test/fixtures/federal-reserve/rss/${file}`,
      import.meta.url,
    ),
    "utf8",
  );
}
