import { describe, expect, it } from "vitest";

import { parseBeaReleasePage } from "../src/page-parser.js";
import { parseBeaReleaseSchedule } from "../src/schedule-parser.js";
import { fixture, retrievedAt } from "./helpers.js";

describe("BEA authentic release page parser", () => {
  it.each([
    ["GDP Advance.html", "gdp_advance", "26-35", "advance"],
    ["GDP Second + Corporate Profits.html", "gdp_second", "26-38", "second"],
    ["GDP Third.html", "gdp_third", "26-30", "third"],
    [
      "Personal Income and Outlays, July 2026 _ U.S. Bureau of Economic Analysis (BEA).html",
      "personal_income_outlays",
      "26-39",
      "standard",
    ],
    ["Monthly Trade.html", "international_trade_monthly", "26-26", "standard"],
    [
      "Trade Annual Revision.html",
      "international_trade_annual_revision",
      "26-27",
      "annual_revision",
    ],
  ] as const)("parses %s", (name, family, releaseNumber, edition) => {
    const result = parseBeaReleasePage(fixture(name), {
      retrievedAt,
      rawMetadataReference: `fixture:${name}`,
    });
    expect(result.kind).toBe("parsed");
    if (result.kind !== "parsed") return;
    expect(result.page).toMatchObject({
      family,
      releaseNumber: { normalized: releaseNumber },
      edition,
      pagePublishedEvidence: null,
    });
    expect(result.page.publicationEvidence[0]?.precedence).toBe(1);
  });

  it("keeps combined GDP components inside one release artifact", () => {
    const result = parseBeaReleasePage(
      fixture("GDP Second + Corporate Profits.html"),
      {
        retrievedAt,
        rawMetadataReference: "fixture:gdp-second",
      },
    );
    expect(result.kind).toBe("parsed");
    if (result.kind !== "parsed") return;
    expect(result.page.combinedComponents).toEqual([
      "gross_domestic_product",
      "corporate_profits",
    ]);
    expect(result.page.referencePeriodSet).toEqual(["2026-Q2"]);
  });

  it("normalizes observed hyphen, en-dash, and em-dash release numbers", () => {
    const expected = [
      ["GDP Advance.html", "26-35"],
      ["GDP Second + Corporate Profits.html", "26-38"],
      ["Correction example.html", "06-18"],
    ] as const;
    for (const [name, normalized] of expected) {
      const result = parseBeaReleasePage(fixture(name), {
        retrievedAt,
        rawMetadataReference: `fixture:${name}`,
      });
      expect(result.kind).toBe("parsed");
      if (result.kind === "parsed") {
        expect(result.page.releaseNumber?.normalized).toBe(normalized);
        expect(result.page.releaseNumberConflict).toBe(false);
      }
    }
  });

  it("preserves joint trade publisher identifiers and separates monthly from annual", () => {
    const monthly = parseBeaReleasePage(fixture("Monthly Trade.html"), {
      retrievedAt,
      rawMetadataReference: "fixture:trade-monthly",
    });
    const annual = parseBeaReleasePage(fixture("Trade Annual Revision.html"), {
      retrievedAt,
      rawMetadataReference: "fixture:trade-annual",
    });
    expect(monthly.kind).toBe("parsed");
    expect(annual.kind).toBe("parsed");
    if (monthly.kind !== "parsed" || annual.kind !== "parsed") return;
    expect(monthly.page.censusReleaseNumber?.normalized).toBe("26-87");
    expect(annual.page.censusReleaseNumber?.normalized).toBe("26-88");
    expect(monthly.page.officialPublishers).toEqual(["bea", "census"]);
    expect(annual.page.officialPublishers).toEqual(["bea", "census"]);
    expect(monthly.page.family).not.toBe(annual.page.family);
  });

  it("extracts News versus Data schedule classification without publishing future entries", () => {
    const result = parseBeaReleaseSchedule(fixture("Release Schedule.html"), {
      rawMetadataReference: "fixture:schedule",
    });
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(
      result.entries.some(({ classification }) => classification === "news"),
    ).toBe(true);
    expect(
      result.entries.some(({ classification }) => classification === "data"),
    ).toBe(true);
    expect(result.entries[0]?.publishedAt).toBeNull();
    expect(
      result.entries.find(({ title }) =>
        title.includes("GDP (Advance Estimate), 2nd Quarter 2026"),
      ),
    ).toMatchObject({
      classification: "news",
      family: "gdp_advance",
    });
  });
});
