import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseFedFomcCalendar } from "../src/parser-calendar.js";
import type {
  FedCalendarParseResult,
  FedDiscoveredArtifact,
} from "../src/types.js";

describe("Federal Reserve production-shaped FOMC calendar parser", () => {
  it("enumerates approved artifacts from semantic year, meeting, label, and link evidence", () => {
    const result = expectEnumerated(parse("fomc-calendar.html"));

    expect(result.artifacts).toHaveLength(20);
    expect(result.outOfBoundsCount).toBe(1);
    expect(
      new Set(result.artifacts.map(({ artifactType }) => artifactType)),
    ).toEqual(
      new Set([
        "statement",
        "implementation_note",
        "summary_of_economic_projections",
        "minutes",
        "press_conference",
        "monetary_policy_strategy",
      ]),
    );
    expect(result.malformedEntries).toEqual([
      expect.objectContaining({ reasonCodes: ["UNKNOWN_ARTIFACT_LABEL"] }),
    ]);
  });

  it("derives one-day, same-month, cross-month, starred, and notation-vote meeting keys", () => {
    const artifacts = expectEnumerated(parse("fomc-calendar.html")).artifacts;

    expect(expectMeeting(artifacts, "2026-01-27_2026-01-28")).toMatchObject({
      startDate: "2026-01-27",
      endDate: "2026-01-28",
      meetingType: "scheduled",
    });
    expect(expectMeeting(artifacts, "2026-03-17_2026-03-18")).toMatchObject({
      startDate: "2026-03-17",
      endDate: "2026-03-18",
      meetingType: "scheduled",
    });
    expect(expectMeeting(artifacts, "2025-01-31_2025-02-01")).toMatchObject({
      startDate: "2025-01-31",
      endDate: "2025-02-01",
    });
    expect(expectMeeting(artifacts, "2025-04-30_2025-05-01")).toMatchObject({
      startDate: "2025-04-30",
      endDate: "2025-05-01",
    });
    expect(expectMeeting(artifacts, "2025-06-18_2025-06-18")).toMatchObject({
      startDate: "2025-06-18",
      endDate: "2025-06-18",
      meetingType: "notation_vote",
    });
  });

  it("links explicit HTML/PDF representations and deduplicates repeated links", () => {
    const statement = requireArtifact(
      expectEnumerated(parse("fomc-calendar.html")).artifacts,
      "statement",
      "2026-07-28_2026-07-29",
    );

    expect(statement.representations).toEqual([
      expect.objectContaining({
        role: "primary",
        format: "html",
        relationshipOrigin: "fed_calendar_explicit_representation",
        retrievalPolicy: "metadata_html_only",
      }),
      expect.objectContaining({
        role: "alternate",
        format: "pdf",
        relationshipOrigin: "fed_calendar_explicit_representation",
        retrievalPolicy: "reference_only",
      }),
    ]);
    expect(new Set(statement.representations.map(({ url }) => url)).size).toBe(
      2,
    );
  });

  it("keeps Statement, Implementation Note, Press Conference, Projection Materials, Minutes, and strategy artifacts separate", () => {
    const artifacts = expectEnumerated(
      parse("fomc-calendar.html"),
    ).artifacts.filter(
      ({ meetingMetadata }) =>
        meetingMetadata?.meetingKey === "2026-01-27_2026-01-28",
    );

    expect(artifacts.map(({ artifactType }) => artifactType)).toEqual([
      "statement",
      "implementation_note",
      "press_conference",
      "minutes",
      "monetary_policy_strategy",
    ]);
  });

  it("classifies an explicitly labeled transcript as a distinct press-conference material", () => {
    const artifacts = expectEnumerated(
      parse("press-conference-semantics.html"),
    ).artifacts;
    const container = requireArtifact(
      artifacts,
      "press_conference",
      "2026-09-08_2026-09-09",
    );
    const transcript = artifacts.find(
      ({ meetingMetadata }) =>
        meetingMetadata?.meetingKey === "2026-09-08_2026-09-09" &&
        meetingMetadata.officialArtifactDiscriminator === "transcript",
    );

    expect(container.meetingMetadata?.officialArtifactDiscriminator).toBeNull();
    expect(transcript).toMatchObject({
      artifactType: "press_conference",
      meetingMetadata: {
        officialArtifactDiscriminator: "transcript",
      },
      publicationTimeEvidence: [
        {
          timestamp: {
            value: "2026-09-10",
            origin: "fed_fomc_calendar_released_date",
          },
        },
      ],
    });
  });

  it("uses only an explicit calendar Released date at day precision", () => {
    const artifacts = expectEnumerated(parse("fomc-calendar.html")).artifacts;
    const minutes = requireArtifact(
      artifacts,
      "minutes",
      "2026-07-28_2026-07-29",
    );
    const statement = requireArtifact(
      artifacts,
      "statement",
      "2026-07-28_2026-07-29",
    );

    expect(minutes).toMatchObject({
      publicationTimeEvidence: [
        {
          precedence: 3,
          timestamp: {
            value: "2026-08-20",
            precision: "day",
            timezone: "America/New_York",
            origin: "fed_fomc_calendar_released_date",
          },
        },
      ],
      meetingMetadata: {
        startDate: "2026-07-28",
        endDate: "2026-07-29",
      },
    });
    expect(statement.publicationTimeEvidence).toEqual([]);
    expect(statement.publicationTimeAbsenceReason).toBe(
      "calendar_released_date_not_supplied",
    );
  });

  it("keeps current/previous year as discovery bounds and accepts future meetings with no artifacts", () => {
    const result = expectEnumerated(parse("fomc-calendar.html"));

    expect(
      result.artifacts.some(
        ({ meetingMetadata }) =>
          meetingMetadata?.meetingKey === "2025-12-16_2025-12-17",
      ),
    ).toBe(true);
    expect(
      result.artifacts.some(({ meetingMetadata }) =>
        meetingMetadata?.meetingKey.startsWith("2024-"),
      ),
    ).toBe(false);
    expect(
      result.artifacts.some(({ meetingMetadata }) =>
        meetingMetadata?.meetingKey.startsWith("2026-09-16"),
      ),
    ).toBe(false);
  });

  it("records unknown official labels without guessing from URL, order, or neighbors", () => {
    const result = expectEnumerated(parse("fomc-calendar.html"));

    expect(result.malformedEntries).toHaveLength(1);
    expect(result.malformedEntries[0]?.reasonCodes).toEqual([
      "UNKNOWN_ARTIFACT_LABEL",
    ]);
    expect(result.malformedEntries[0]?.safeEntryFingerprint).toMatch(
      /^sha256:/u,
    );
    expect(
      result.artifacts.some(({ representations }) =>
        representations.some(({ url }) => url.includes("unclassified")),
      ),
    ).toBe(false);
  });

  it("quarantines a snapshot with a year heading but no valid meeting date", () => {
    expect(parse("malformed-calendar.html")).toMatchObject({
      kind: "snapshot_corrupt",
      reasonCodes: ["INVALID_MEETING_DATE"],
    });
  });

  it("quarantines a page with no explicit FOMC year structure", () => {
    expect(parse("missing-year.html")).toMatchObject({
      kind: "snapshot_corrupt",
      reasonCodes: ["INVALID_CALENDAR_STRUCTURE"],
    });
  });
});

function parse(file: string): FedCalendarParseResult {
  return parseFedFomcCalendar(fixture(file), {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_fomc_calendar",
    discoveryStrategy: "fed_fomc_calendar_v1",
    calendarUrl:
      "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
    currentYear: 2026,
    observedAt: "2026-08-25T01:59:00.000Z",
    retrievedAt: "2026-08-25T02:00:00.000Z",
  });
}

function fixture(file: string): string {
  return readFileSync(
    new URL(
      `../../../../../test/fixtures/federal-reserve/calendar/${file}`,
      import.meta.url,
    ),
    "utf8",
  );
}

function expectMeeting(
  artifacts: readonly FedDiscoveredArtifact[],
  meetingKey: string,
) {
  const metadata = artifacts.find(
    ({ meetingMetadata }) => meetingMetadata?.meetingKey === meetingKey,
  )?.meetingMetadata;
  expect(metadata, meetingKey).toBeDefined();
  return metadata;
}

function requireArtifact(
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

function expectEnumerated(
  result: FedCalendarParseResult,
): Extract<FedCalendarParseResult, { readonly kind: "enumerated" }> {
  expect(result.kind).toBe("enumerated");
  if (result.kind !== "enumerated") {
    throw new Error(result.reasonCodes.join(","));
  }
  return result;
}
