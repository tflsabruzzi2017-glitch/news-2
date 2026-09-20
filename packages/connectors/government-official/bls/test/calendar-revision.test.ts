import { describe, expect, it } from "vitest";

import {
  parseBlsIcsSchedule,
  parseBlsProgramSchedule,
  parseBlsReleaseCalendarPage,
  reconcileBlsCalendarExpectation,
} from "../src/calendar.js";
import { parseBlsErrataPage, resolveBlsRevision } from "../src/revision.js";
import { blsFixture } from "./helpers.js";

describe("BLS calendar and revision semantics", () => {
  it("parses the production monthly calendar only as scheduled expectations", () => {
    const result = parseBlsReleaseCalendarPage(
      blsFixture("original/schedule/bls-release-calendar.html"),
      "https://www.bls.gov/schedule/2026/09_sched.htm",
    );
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    const cpi = result.events.find(({ program }) => program === "cpi");
    expect(cpi).toMatchObject({
      program: "cpi",
      referencePeriod: "2026-08",
      scheduledFor: {
        value: "2026-09-11T12:30:00.000Z",
        precision: "minute",
        timezone: "America/New_York",
        origin: "bls_monthly_calendar_datetime",
      },
      publishedAt: null,
      artifactExternalKey: null,
    });
    const productivity = result.events.find(
      ({ program }) => program === "prod2",
    );
    expect(productivity).toMatchObject({
      program: "prod2",
      referencePeriod: "2026-Q2",
      edition: "revised",
    });
    expect(result.events.some(({ program }) => program === "excluded")).toBe(
      true,
    );
  });

  it("parses official ICS events only as scheduled expectations", () => {
    const result = parseBlsIcsSchedule(
      blsFixture("original/schedule/bls.ics"),
      "https://www.bls.gov/schedule/news_release/bls.ics",
    );
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.events).toHaveLength(313);
    const first = result.events[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(first.uid?.length).toBeGreaterThan(0);
    expect(first).toMatchObject({
      scheduledFor: {
        timezone: "America/New_York",
        origin: "bls_ics_dtstart",
      },
      publishedAt: null,
      artifactExternalKey: null,
    });
  });

  it("parses Productivity preliminary and revised schedule expectations", () => {
    const result = parseBlsProgramSchedule(
      blsFixture("original/schedule/bls-prod2-schedule.html"),
      "prod2",
      "https://www.bls.gov/schedule/news_release/prod2.htm",
    );
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(
      result.events.some(
        ({ referencePeriod, edition, scheduledFor }) =>
          referencePeriod === "2026-Q1" &&
          edition === "preliminary" &&
          scheduledFor.value === "2026-05-07T12:30:00.000Z",
      ),
    ).toBe(true);
    expect(
      result.events.some(
        ({ referencePeriod, edition, scheduledFor }) =>
          referencePeriod === "2026-Q1" &&
          edition === "revised" &&
          scheduledFor.value === "2026-06-04T12:30:00.000Z",
      ),
    ).toBe(true);
  });

  it("never uses calendar UID or time as artifact identity or publication", () => {
    const result = parseBlsIcsSchedule(
      blsFixture("original/schedule/bls.ics"),
      "https://www.bls.gov/schedule/news_release/bls.ics",
    );
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(
      new Set(
        result.events.map(({ artifactExternalKey }) => artifactExternalKey),
      ),
    ).toEqual(new Set([null]));
    expect(
      new Set(result.events.map(({ publishedAt }) => publishedAt)),
    ).toEqual(new Set([null]));
  });

  it.each([
    ["future", "future_expectation"],
    ["changed", "schedule_changed"],
    ["delayed", "schedule_delayed"],
    ["due_without_artifact", "due_without_artifact"],
    ["stale_with_valid_artifact", "artifact_evidence_controls"],
  ] as const)(
    "reconciles %s without publishing calendar evidence",
    (state, kind) => {
      expect(reconcileBlsCalendarExpectation({ state })).toEqual({ kind });
    },
  );

  it("quarantines irreconcilable calendar edition or period evidence", () => {
    expect(reconcileBlsCalendarExpectation({ state: "conflict" })).toEqual({
      kind: "quarantine",
      reasonCodes: ["CALENDAR_ARTIFACT_CONFLICT"],
    });
  });

  it("parses production errata into distinct semantic classes", () => {
    const result = parseBlsErrataPage(
      blsFixture("original/errata/bls-errata.html"),
      "https://www.bls.gov/errata/",
    );
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ classification: "same_release_reissue" }),
        expect.objectContaining({
          classification: "representation_only_correction",
        }),
        expect.objectContaining({ classification: "dataset_only_correction" }),
      ]),
    );
  });

  it("keeps routine revisions, reissues, representation corrections, and dataset corrections distinct", () => {
    expect(resolveBlsRevision({ kind: "routine_revision" })).toEqual({
      kind: "new_artifact",
    });
    expect(
      resolveBlsRevision({
        kind: "same_release_reissue",
        explicitRelationship: true,
      }),
    ).toEqual({ kind: "same_artifact_new_version" });
    expect(
      resolveBlsRevision({
        kind: "same_release_reissue",
        explicitRelationship: false,
      }),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["UNPROVEN_CORRECTION_LINEAGE"],
    });
    expect(
      resolveBlsRevision({ kind: "representation_only_correction" }),
    ).toEqual({
      kind: "representation_reference_only",
    });
    expect(resolveBlsRevision({ kind: "dataset_only_correction" })).toEqual({
      kind: "no_news_artifact",
    });
  });

  it("separates Productivity preliminary and revised identities for the same quarter", () => {
    expect(
      resolveBlsRevision({
        kind: "productivity_editions",
        referencePeriod: "2026-Q1",
        earlierEdition: "preliminary",
        laterEdition: "revised",
      }),
    ).toEqual({
      kind: "separate_artifacts_with_lineage",
      lineageKey: "bls:prod2:2026-Q1",
    });
  });
});
