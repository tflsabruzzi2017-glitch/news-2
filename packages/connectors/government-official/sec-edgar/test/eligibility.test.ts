import { describe, expect, it } from "vitest";

import {
  evaluateBootstrapEligibility,
  resolveBootstrapBoundary,
} from "../src/eligibility.js";

const boundary = "2026-08-05T00:00:00.000Z";

describe("SEC-time bootstrap eligibility", () => {
  it("calculates the default seven-calendar-day boundary in UTC", () => {
    expect(
      resolveBootstrapBoundary({
        asOf: "2026-08-12T23:15:00.000Z",
        lookbackDays: 7,
        bootstrapSince: null,
      }),
    ).toBe("2026-08-05T00:00:00.000Z");
  });

  it("uses an explicit date override as the inclusive UTC boundary", () => {
    expect(
      resolveBootstrapBoundary({
        asOf: "2026-08-12T23:15:00.000Z",
        lookbackDays: 7,
        bootstrapSince: "2026-07-01",
      }),
    ).toBe("2026-07-01T00:00:00.000Z");
  });

  it("prefers valid acceptanceDateTime over filingDate", () => {
    expect(
      evaluateBootstrapEligibility({
        acceptanceDateTime: "2026-08-11T17:45:00.000Z",
        filingDate: "2001-01-01",
        bootstrapBoundary: boundary,
        retrievedAt: "2026-08-12T00:00:00.000Z",
      }),
    ).toEqual({
      kind: "eligible",
      publicationTime: {
        value: "2026-08-11T17:45:00Z",
        precision: "second",
        timezone: "UTC",
        origin: "sec_acceptance_datetime",
      },
    });
  });

  it("falls back to filingDate with day precision and no time of day", () => {
    expect(
      evaluateBootstrapEligibility({
        acceptanceDateTime: null,
        filingDate: "2026-08-05",
        bootstrapBoundary: boundary,
        retrievedAt: "2026-08-12T23:59:59.000Z",
      }),
    ).toEqual({
      kind: "eligible",
      publicationTime: {
        value: "2026-08-05",
        precision: "day",
        timezone: "UTC",
        origin: "sec_filing_date",
      },
    });
  });

  it.each([
    ["2026-08-05T00:00:00.000Z", "2026-01-01", "eligible"],
    ["2026-08-04T23:59:59.000Z", "2026-08-12", "outside_bootstrap"],
    [null, "2026-08-05", "eligible"],
    [null, "2026-08-04", "outside_bootstrap"],
  ])(
    "applies inclusive boundary to acceptance=%j filing=%j",
    (acceptanceDateTime, filingDate, kind) => {
      expect(
        evaluateBootstrapEligibility({
          acceptanceDateTime,
          filingDate,
          bootstrapBoundary: boundary,
          retrievedAt: "2035-01-01T00:00:00.000Z",
        }).kind,
      ).toBe(kind);
    },
  );

  it("never uses retrieved_at to make an old filing eligible", () => {
    expect(
      evaluateBootstrapEligibility({
        acceptanceDateTime: "2001-01-01T12:00:00.000Z",
        filingDate: "2001-01-01",
        bootstrapBoundary: boundary,
        retrievedAt: "2026-08-12T12:00:00.000Z",
      }),
    ).toEqual({
      kind: "outside_bootstrap",
      publicationTime: {
        value: "2001-01-01T12:00:00Z",
        precision: "second",
        timezone: "UTC",
        origin: "sec_acceptance_datetime",
      },
    });
  });

  it.each([
    [null, null],
    ["invalid", "2026-02-30"],
    ["20260230120000", "not-a-date"],
  ])(
    "routes missing trustworthy publication evidence to quarantine",
    (acceptanceDateTime, filingDate) => {
      expect(
        evaluateBootstrapEligibility({
          acceptanceDateTime,
          filingDate,
          bootstrapBoundary: boundary,
          retrievedAt: "2026-08-12T12:00:00.000Z",
        }),
      ).toEqual({
        kind: "quarantine",
        reasonCodes: ["MISSING_PUBLICATION_TIME"],
      });
    },
  );
});
