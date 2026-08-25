import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseFedFomcCalendar } from "../src/parser-calendar.js";
import type { FedCalendarParseResult } from "../src/types.js";

describe("Federal Reserve FOMC calendar parser", () => {
  it("enumerates every approved artifact class inside current/previous discovery bounds", () => {
    const result = expectEnumerated(parse("fomc-calendar.html"));

    expect(result.artifacts).toHaveLength(8);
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
  });

  it("links HTML/PDF representations explicitly and never by extension replacement", () => {
    const statement = expectEnumerated(
      parse("fomc-calendar.html"),
    ).artifacts.find(({ artifactType }) => artifactType === "statement");

    expect(statement?.representations).toEqual([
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
  });

  it("keeps multiple same-type artifacts distinct with official discriminators", () => {
    const pressConference = expectEnumerated(
      parse("fomc-calendar.html"),
    ).artifacts.filter(
      ({ artifactType }) => artifactType === "press_conference",
    );

    expect(
      pressConference.map(
        ({ meetingMetadata }) => meetingMetadata?.officialArtifactDiscriminator,
      ),
    ).toEqual(["opening-materials", "qa-materials"]);
  });

  it("uses calendar released date at day precision independent of meeting date", () => {
    const minutes = expectEnumerated(
      parse("fomc-calendar.html"),
    ).artifacts.find(
      ({ artifactType, meetingMetadata }) =>
        artifactType === "minutes" &&
        meetingMetadata?.meetingKey.startsWith("2026-07"),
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
  });

  it("includes a January release from the previous-year meeting and excludes older discovery groups", () => {
    const result = expectEnumerated(parse("fomc-calendar.html"));
    const yearBoundary = result.artifacts.find(
      ({ meetingMetadata }) =>
        meetingMetadata?.meetingKey === "2025-12-16_2025-12-17",
    );

    expect(yearBoundary?.publicationTimeEvidence[0]?.timestamp.value).toBe(
      "2026-01-07",
    );
    expect(
      result.artifacts.some(({ meetingMetadata }) =>
        meetingMetadata?.meetingKey.startsWith("2024-"),
      ),
    ).toBe(false);
  });

  it("records malformed official artifact structure without inventing metadata", () => {
    const result = expectEnumerated(parse("malformed-calendar.html"));

    expect(result.artifacts).toEqual([]);
    expect(result.malformedEntries).toEqual([
      expect.objectContaining({
        reasonCodes: ["INCOMPLETE_MEETING_METADATA"],
      }),
    ]);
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

function expectEnumerated(
  result: FedCalendarParseResult,
): Extract<FedCalendarParseResult, { readonly kind: "enumerated" }> {
  expect(result.kind).toBe("enumerated");
  if (result.kind !== "enumerated")
    throw new Error(result.reasonCodes.join(","));
  return result;
}
