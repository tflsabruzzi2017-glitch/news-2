import { describe, expect, it } from "vitest";

import { parseBeaRssSnapshot } from "../src/rss-parser.js";
import { fixture, observedAt, retrievedAt } from "./helpers.js";

describe("BEA authentic RSS 2.0 parser", () => {
  it("enumerates the observed feed and preserves BEA fields as evidence", () => {
    const result = parseBeaRssSnapshot(fixture("bea-rss-1.xml"), {
      observedAt,
      retrievedAt,
      rawMetadataReference: "fixture:bea:rss:1",
    });
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.feed).toMatchObject({
      rssVersion: "2.0",
      title: "U.S. Bureau of Economic Analysis",
      language: "en-us",
    });
    expect(result.items).toHaveLength(48);
    expect(result.malformedItems).toHaveLength(0);
    expect(result.items.find((item) => item.dbId === "102")).toMatchObject({
      providerName: "U.S. International Trade in Goods and Services",
      referencePeriod: "July 2026",
      publicationEvidence: {
        precedence: 2,
        timestamp: {
          value: "2026-09-03T12:30:00.000Z",
          origin: "bea_rss_pubdate",
        },
      },
    });
  });

  it("normalizes an observed scheme-less official URL but leaves GUID as discovery evidence", () => {
    const result = parseBeaRssSnapshot(fixture("bea-rss-1.xml"), {
      observedAt,
      retrievedAt,
      rawMetadataReference: "fixture:bea:rss:1",
    });
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    const schemeLess = result.items.find((item) =>
      item.rawLink.startsWith("www.bea.gov/"),
    );
    expect(schemeLess?.link).toMatch(/^https:\/\/www\.bea\.gov\//u);
    expect(schemeLess?.guid.identityAuthority).toBe(false);
  });

  it("tolerates optional empty fields and is deterministic across repeated snapshots", () => {
    const xml = fixture("bea-rss-1.xml");
    const first = parseBeaRssSnapshot(xml, {
      observedAt,
      retrievedAt,
      rawMetadataReference: "fixture:bea:rss:1",
    });
    const second = parseBeaRssSnapshot(xml, {
      observedAt,
      retrievedAt,
      rawMetadataReference: "fixture:bea:rss:1",
    });
    expect(second).toEqual(first);
    expect(JSON.stringify(first)).toContain('"dbId":null');
  });

  it("separates malformed item rows from malformed feed structure", () => {
    const xml = fixture("bea-rss-1.xml");
    const malformedItem = parseBeaRssSnapshot(
      xml.replace(
        /<link>https:\/\/bea\.gov\/news\/2026\/us-international-transactions[^<]+<\/link>/u,
        "<link>javascript:bad</link>",
      ),
      { observedAt, retrievedAt, rawMetadataReference: "fixture:mutated" },
    );
    expect(malformedItem.kind).toBe("enumerated");
    if (malformedItem.kind === "enumerated") {
      expect(malformedItem.malformedItems).toHaveLength(1);
      expect(malformedItem.items).toHaveLength(47);
    }
    expect(
      parseBeaRssSnapshot('<rss version="2.0"><broken>', {
        observedAt,
        retrievedAt,
        rawMetadataReference: "fixture:broken",
      }).kind,
    ).toBe("snapshot_corrupt");
  });
});
