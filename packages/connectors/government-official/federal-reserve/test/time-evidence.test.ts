import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  evaluateFedBootstrapEligibility,
  resolveFedPublicationEvidence,
  resolveFedUpdateEvidence,
} from "../src/time-evidence.js";
import type {
  FedPublicationTimeEvidence,
  ResolvedFedArtifactExternalKey,
} from "../src/types.js";

const artifactExternalKey =
  "fed:fomc:2026-07-28_2026-07-29:minutes" as ResolvedFedArtifactExternalKey;
const firstSeenAt = "2026-08-20T18:00:01.000Z";

describe("Federal Reserve publication evidence and bootstrap", () => {
  it("enforces page release datetime > RSS pubDate > calendar released date", () => {
    const result = resolveFedPublicationEvidence({
      artifactExternalKey,
      evidence: [calendarEvidence(), rssEvidence(), pageEvidence()],
      currentPublishedAt: null,
      firstSeenAt,
    });

    expect(result).toMatchObject({
      kind: "resolved",
      publishedAt: {
        value: "2026-08-20T18:00:00.000Z",
        origin: "fed_artifact_page_release_datetime",
      },
      selectedEvidence: { precedence: 1 },
      allEvidence: [{ precedence: 3 }, { precedence: 2 }, { precedence: 1 }],
      versionCandidate: false,
      firstSeenAt,
      effectiveAt: null,
    });
  });

  it("marks stronger later evidence as a version candidate under the same identity", () => {
    const current = resolveFedPublicationEvidence({
      artifactExternalKey,
      evidence: [rssEvidence()],
      currentPublishedAt: null,
      firstSeenAt,
    });
    if (current.kind !== "resolved")
      throw new Error("Expected current evidence");

    const improved = resolveFedPublicationEvidence({
      artifactExternalKey,
      evidence: [rssEvidence(), pageEvidence()],
      currentPublishedAt: current.publishedAt,
      firstSeenAt: current.firstSeenAt,
    });
    expect(improved).toMatchObject({
      kind: "resolved",
      artifactExternalKey,
      versionCandidate: true,
      firstSeenAt,
      publishedAt: { origin: "fed_artifact_page_release_datetime" },
    });
  });

  it("does not version when later evidence confirms the same selected publication metadata", () => {
    const selected = pageEvidence().timestamp;
    expect(
      resolveFedPublicationEvidence({
        artifactExternalKey,
        evidence: [pageEvidence(), rssEvidence()],
        currentPublishedAt: selected,
        firstSeenAt,
      }),
    ).toMatchObject({ kind: "resolved", versionCandidate: false, firstSeenAt });
  });

  it("quarantines irreconcilable evidence at the same precedence", () => {
    const conflicting: FedPublicationTimeEvidence = {
      ...pageEvidence(),
      timestamp: {
        ...pageEvidence().timestamp,
        value: "2026-08-20T18:01:00.000Z",
      },
      evidenceUrl:
        "https://www.federalreserve.gov/monetarypolicy/conflicting.htm",
    };
    expect(
      resolveFedPublicationEvidence({
        artifactExternalKey,
        evidence: [pageEvidence(), conflicting],
        currentPublishedAt: null,
        firstSeenAt,
      }),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["PUBLICATION_PROVENANCE_INCONSISTENCY"],
      artifactExternalKey,
      firstSeenAt,
    });
  });

  it("never substitutes retrieval time when publication evidence is absent", () => {
    expect(
      resolveFedPublicationEvidence({
        artifactExternalKey,
        evidence: [],
        currentPublishedAt: null,
        firstSeenAt,
      }),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["MISSING_PUBLICATION_EVIDENCE"],
      artifactExternalKey,
      firstSeenAt,
    });
  });

  it("preserves explicit update evidence and leaves effective_at null", () => {
    expect(resolveFedUpdateEvidence([updateEvidence()])).toEqual({
      kind: "resolved",
      updatedAt: updateEvidence().timestamp,
      allEvidence: [updateEvidence()],
      effectiveAt: null,
    });
    expect(resolveFedUpdateEvidence([])).toEqual({
      kind: "resolved",
      updatedAt: null,
      allEvidence: [],
      effectiveAt: null,
    });
  });

  it("applies the seven-day boundary only to artifact publication evidence", () => {
    const vectors = JSON.parse(
      bootstrapFixture(),
    ) as readonly BootstrapVector[];
    for (const vector of vectors) {
      const resolution = resolveFedPublicationEvidence({
        artifactExternalKey,
        evidence: [instantEvidence(vector.published_at)],
        currentPublishedAt: null,
        firstSeenAt,
      });
      if (resolution.kind !== "resolved") throw new Error(vector.case);
      expect(
        evaluateFedBootstrapEligibility({
          publication: resolution,
          asOf: vector.as_of,
          lookbackDays: 7,
          retrievedAt: vector.retrieved_at,
          meetingDate: vector.meeting_date,
          eventDate: vector.meeting_date,
          speechDeliveryDate: vector.meeting_date,
        }).kind,
        vector.case,
      ).toBe(vector.expected);
    }
  });

  it("uses calendar day precision without inventing a time of day", () => {
    const resolution = resolveFedPublicationEvidence({
      artifactExternalKey,
      evidence: [calendarEvidence()],
      currentPublishedAt: null,
      firstSeenAt,
    });
    expect(resolution).toMatchObject({
      kind: "resolved",
      publishedAt: {
        value: "2026-08-20",
        precision: "day",
        timezone: "America/New_York",
      },
    });
  });
});

interface BootstrapVector {
  readonly case: string;
  readonly as_of: string;
  readonly published_at: string;
  readonly meeting_date: string;
  readonly retrieved_at: string;
  readonly expected: "eligible" | "outside_bootstrap";
}

function pageEvidence(): FedPublicationTimeEvidence {
  return {
    kind: "publication",
    timestamp: {
      value: "2026-08-20T18:00:00.000Z",
      precision: "second",
      timezone: "UTC",
      origin: "fed_artifact_page_release_datetime",
    },
    precedence: 1,
    evidenceUrl:
      "https://www.federalreserve.gov/monetarypolicy/fomcminutes20260729.htm",
    discoveredVia: "artifact_page",
  };
}

function rssEvidence(): FedPublicationTimeEvidence {
  return {
    kind: "publication",
    timestamp: {
      value: "2026-08-20T18:00:05.000Z",
      precision: "second",
      timezone: "UTC",
      origin: "fed_rss_pub_date",
    },
    precedence: 2,
    evidenceUrl: "https://www.federalreserve.gov/feeds/press_monetary.xml",
    discoveredVia: "rss",
  };
}

function calendarEvidence(): FedPublicationTimeEvidence {
  return {
    kind: "publication",
    timestamp: {
      value: "2026-08-20",
      precision: "day",
      timezone: "America/New_York",
      origin: "fed_fomc_calendar_released_date",
    },
    precedence: 3,
    evidenceUrl:
      "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
    discoveredVia: "fomc_calendar",
  };
}

function instantEvidence(value: string): FedPublicationTimeEvidence {
  return {
    ...pageEvidence(),
    timestamp: { ...pageEvidence().timestamp, value },
  };
}

function updateEvidence() {
  return {
    kind: "update" as const,
    timestamp: {
      value: "2026-08-20T18:05:00.000Z",
      precision: "second" as const,
      timezone: "UTC",
      origin: "fed_artifact_page_last_update",
    },
    evidenceUrl:
      "https://www.federalreserve.gov/monetarypolicy/fomcminutes20260729.htm",
    discoveredVia: "artifact_page" as const,
  };
}

function bootstrapFixture(): string {
  return readFileSync(
    new URL(
      "../../../../../test/fixtures/federal-reserve/time/bootstrap-vectors.json",
      import.meta.url,
    ),
    "utf8",
  );
}
