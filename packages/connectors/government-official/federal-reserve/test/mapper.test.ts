import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { resolveFedArtifactIdentity } from "../src/identity.js";
import { mapFedArtifact } from "../src/mapper.js";
import { parseFedFomcCalendar } from "../src/parser-calendar.js";
import { parseFedArtifactPageMetadata } from "../src/parser-page-metadata.js";
import { parseFedRssSnapshot } from "../src/parser-rss.js";
import {
  resolveFedPublicationEvidence,
  resolveFedUpdateEvidence,
} from "../src/time-evidence.js";
import type {
  FedDiscoveredArtifact,
  FedResolvedArtifact,
} from "../src/types.js";

describe("Federal Reserve canonical mapping", () => {
  it("matches the canonical statement snapshot with explicit provenance", () => {
    const result = mapStatement();
    if (result.kind !== "mapped") throw new Error(result.reasonCodes.join(","));
    const expected = JSON.parse(mappingFixture()) as Record<string, unknown>;

    expect({
      source_item_id: result.sourceItem.sourceItemId,
      source_id: result.sourceItem.sourceId,
      canonical_external_id: result.sourceItem.canonicalExternalId,
      source_url: result.sourceItem.sourceUrl,
      published_at: result.sourceItem.publishedAt?.value,
      publication_origin: result.sourceItem.publishedAt?.origin,
      updated_at: result.sourceItem.updatedAt?.value,
      first_seen_at: result.sourceItem.firstSeenAt,
      retrieved_at: result.sourceItem.retrievedAt,
      original_language: result.sourceItem.originalLanguage,
      headline: result.sourceItem.headline,
      author: result.sourceItem.author,
      rights_policy_snapshot_id: result.sourceItem.rightsPolicySnapshotId,
    }).toEqual(expected);
    expect(result.sourceItem.effectiveAt).toBeNull();
    expect(result.sourceItemVersion.effectiveAt).toBeNull();
  });

  it("keeps representations, meeting linkage, and full Fed evidence outside canonical core", () => {
    const result = mapStatement();
    if (result.kind !== "mapped") throw new Error(result.reasonCodes.join(","));

    expect(result.sourceItem).not.toHaveProperty("representations");
    expect(result.sourceItem).not.toHaveProperty("meetingMetadata");
    expect(result.sourceItem).not.toHaveProperty("publicationEvidence");
    expect(result.fedMetadata).toMatchObject({
      artifactExternalKey: "fed:fomc:2026-07-28_2026-07-29:statement",
      identityBasis: "fomc_meeting_artifact",
      artifactType: "statement",
      meetingMetadata: {
        meetingKey: "2026-07-28_2026-07-29",
        artifactType: "statement",
      },
      publicationEvidence: [
        expect.objectContaining({ precedence: 2 }),
        expect.objectContaining({ precedence: 1 }),
      ],
    });
    expect(result.representations).toEqual([
      expect.objectContaining({ format: "html", role: "primary" }),
      expect.objectContaining({ format: "pdf", role: "alternate" }),
    ]);
  });

  it("uses the converged discovery receipt for first_seen_at", () => {
    const result = mapStatement();
    if (result.kind !== "mapped") throw new Error(result.reasonCodes.join(","));

    expect(result.sourceItem.firstSeenAt).toBe("2026-07-29T17:59:59.000Z");
    expect(result.sourceItem.firstSeenAt < result.artifact.observedAt).toBe(
      true,
    );
  });

  it("maps only explicit Board, FOMC, and speaker entity evidence", () => {
    const statement = mapStatement();
    if (statement.kind !== "mapped") throw new Error("Statement not mapped");
    expect(statement.entityEvidence).toEqual([
      {
        kind: "organization",
        namespace: "federal_reserve_organization",
        value: "federal_reserve_board",
        label: "Board of Governors of the Federal Reserve System",
      },
      {
        kind: "organization",
        namespace: "federal_reserve_organization",
        value: "fomc",
        label: "Federal Open Market Committee",
      },
    ]);

    const speech = mapSingleRss("speeches.xml", "speeches");
    if (speech.kind !== "mapped") throw new Error("Speech not mapped");
    expect(speech.entityEvidence).toEqual([
      expect.objectContaining({ value: "federal_reserve_board" }),
      {
        kind: "person",
        namespace: "federal_reserve_speaker_name",
        value: "Governor Example",
        label: "Governor Example",
      },
    ]);
    expect(
      [...statement.entityEvidence, ...speech.entityEvidence].some(({ kind }) =>
        ["company", "security", "sector", "topic"].includes(kind),
      ),
    ).toBe(false);
  });

  it("leaves language null without explicit evidence", () => {
    const artifact = resolvedCalendarArtifact("implementation_note");
    const absentLanguage: FedResolvedArtifact = {
      ...artifact,
      originalLanguageEvidence: { kind: "absent", reason: "not_supplied" },
    };
    const result = mapResolved(absentLanguage);
    if (result.kind !== "mapped") throw new Error("Artifact not mapped");
    expect(result.sourceItem.originalLanguage).toBeNull();
  });

  it("maps every representative FOMC artifact class without semantic inference", () => {
    const artifactTypes = new Set<string>();
    const artifacts = calendarArtifacts().filter(({ artifactType }) => {
      if (artifactTypes.has(artifactType)) return false;
      artifactTypes.add(artifactType);
      return true;
    });
    for (const artifact of artifacts) {
      const resolved = expectResolved(
        resolveFedArtifactIdentity([withExplicitPagePublication(artifact)]),
      );
      const result = mapResolved(resolved);
      expect(result.kind, artifact.artifactType).toBe("mapped");
      if (result.kind !== "mapped") continue;
      expect(result.sourceItem.processingState).toBe("accepted");
      expect(result.sourceItem.effectiveAt).toBeNull();
      expect(result.fedMetadata.artifactType).toBe(artifact.artifactType);
    }
  });

  it("keeps deterministic item identity stable across retrieval observations", () => {
    const first = mapStatement();
    const artifact = statementArtifact();
    const later = mapResolved({
      ...artifact,
      retrievedAt: "2026-08-26T02:30:00.000Z",
    });
    if (first.kind !== "mapped" || later.kind !== "mapped") {
      throw new Error("Expected mapped statements");
    }
    expect(first.sourceItem.sourceItemId).toBe(later.sourceItem.sourceItemId);
    expect(first.sourceItemVersion.sourceItemVersionId).toBe(
      later.sourceItemVersion.sourceItemVersionId,
    );
    expect(first.observation.observationId).not.toBe(
      later.observation.observationId,
    );
  });

  it("contains no inference, scoring, analysis, or market-impact fields", () => {
    const source = readFileSync(
      new URL("../src/mapper.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(
      /sentiment|materiality|importance|marketImpact|tickerImpact|recommendation|prediction|investmentAdvice|inferredTopic/iu,
    );
  });
});

function mapStatement() {
  return mapResolved(statementArtifact());
}

function statementArtifact(): FedResolvedArtifact {
  const statement = requireMeetingArtifact(
    calendarArtifacts(),
    "statement",
    "2026-07-28_2026-07-29",
  );
  const rss = parseRss("fomc-overlap.xml", "press_monetary")[0];
  if (rss === undefined) throw new Error("Missing overlapping RSS fixture");
  const page = parseFedArtifactPageMetadata(pageFixture("statement.html"), {
    requestedUrl: statement.representations[0]?.url ?? "",
    finalUrl: statement.representations[0]?.url ?? "",
    retrievedAt: "2026-08-25T02:30:00.000Z",
  });
  if (page.kind !== "parsed") throw new Error("Page fixture malformed");
  const pageArtifact: FedDiscoveredArtifact = {
    ...statement,
    discoveryEvidence: [
      {
        kind: "artifact_page",
        pageUrl: page.canonicalUrl,
        relationshipOrigin: "fed_page_canonical_link",
      },
    ],
    representations: page.representations,
    publicationTimeEvidence:
      page.publicationTimeEvidence === null
        ? []
        : [page.publicationTimeEvidence],
    updateTimeEvidence:
      page.updateTimeEvidence === null ? [] : [page.updateTimeEvidence],
    originalLanguageEvidence: page.languageEvidence,
    headlineEvidence: page.headlineEvidence,
    authorEvidence: page.authorEvidence,
    observedAt: "2026-08-25T02:29:59.000Z",
    retrievedAt: "2026-08-25T02:30:00.000Z",
    rawMetadataReferences: [page.rawMetadataReference],
  };
  return expectResolved(
    resolveFedArtifactIdentity([rss, statement, pageArtifact]),
  );
}

function mapResolved(artifact: FedResolvedArtifact) {
  const publication = resolveFedPublicationEvidence({
    artifactExternalKey: artifact.resolvedIdentity.artifactExternalKey,
    evidence: artifact.publicationTimeEvidence,
    currentPublishedAt: null,
    firstSeenAt: "2026-07-29T17:59:59.000Z",
  });
  const update = resolveFedUpdateEvidence(artifact.updateTimeEvidence);
  if (publication.kind !== "resolved" || update.kind !== "resolved") {
    throw new Error("Fixture time evidence did not resolve");
  }
  return mapFedArtifact({
    artifact,
    publication,
    update,
    discoveryReceipt: {
      receiptId: "fed-receipt-1",
      sourceId: "federal_reserve_board",
      artifactExternalKey: artifact.resolvedIdentity.artifactExternalKey,
      firstObservedAt: "2026-07-29T17:59:59.000Z",
    },
    rightsPolicySnapshotId: "rights:federal-reserve:v1",
    connectorVersion: "0.1.0",
  });
}

function mapSingleRss(file: string, scopeKey: "speeches" | "testimony") {
  const artifact = parseRss(file, scopeKey)[0];
  if (artifact === undefined) throw new Error("Missing RSS fixture");
  return mapResolved(expectResolved(resolveFedArtifactIdentity([artifact])));
}

function resolvedCalendarArtifact(artifactType: string): FedResolvedArtifact {
  return expectResolved(
    resolveFedArtifactIdentity([
      withExplicitPagePublication(
        requireMeetingArtifact(
          calendarArtifacts(),
          artifactType,
          "2026-07-28_2026-07-29",
        ),
      ),
    ]),
  );
}

function calendarArtifacts(): readonly FedDiscoveredArtifact[] {
  const result = parseFedFomcCalendar(calendarFixture(), {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_fomc_calendar",
    discoveryStrategy: "fed_fomc_calendar_v1",
    calendarUrl:
      "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
    currentYear: 2026,
    observedAt: "2026-08-25T01:59:00.000Z",
    retrievedAt: "2026-08-25T02:00:00.000Z",
  });
  if (result.kind !== "enumerated") throw new Error("Calendar fixture corrupt");
  return result.artifacts;
}

function parseRss(
  file: string,
  scopeKey: "press_monetary" | "speeches" | "testimony",
): readonly FedDiscoveredArtifact[] {
  const result = parseFedRssSnapshot(rssFixture(file), {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: `fed_${scopeKey}`,
    discoveryStrategy: "fed_rss_v1",
    scopeKey,
    feedUrl: `https://www.federalreserve.gov/feeds/${scopeKey}.xml`,
    observedAt: "2026-08-25T02:00:00.000Z",
    retrievedAt: "2026-08-25T02:01:00.000Z",
  });
  if (result.kind !== "enumerated") throw new Error("RSS fixture corrupt");
  return result.artifacts;
}

function expectResolved(result: ReturnType<typeof resolveFedArtifactIdentity>) {
  if (result.kind !== "resolved") throw new Error(result.reasonCodes.join(","));
  return result.artifact;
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
    throw new Error(`Missing ${artifactType} for ${meetingKey}`);
  }
  return artifact;
}

function withExplicitPagePublication(
  artifact: FedDiscoveredArtifact,
): FedDiscoveredArtifact {
  if (artifact.publicationTimeEvidence.length > 0) return artifact;
  return {
    ...artifact,
    publicationTimeEvidence: [
      {
        kind: "publication",
        timestamp: {
          value: "2026-07-29T18:00:00.000Z",
          precision: "second",
          timezone: "UTC",
          origin: "fed_artifact_page_release_datetime",
        },
        precedence: 1,
        evidenceUrl: artifact.representations[0]?.url ?? "",
        discoveredVia: "artifact_page",
      },
    ],
    publicationTimeAbsenceReason: null,
  };
}

function mappingFixture(): string {
  return readFileSync(
    new URL(
      "../../../../../test/fixtures/federal-reserve/mapping/statement-snapshot.json",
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

function pageFixture(file: string): string {
  return readFileSync(
    new URL(
      `../../../../../test/fixtures/federal-reserve/pages/${file}`,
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
