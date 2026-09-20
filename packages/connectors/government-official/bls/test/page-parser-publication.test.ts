import { describe, expect, it } from "vitest";

import { parseBlsReleasePage } from "../src/page-parser.js";
import {
  isBlsBootstrapEligible,
  resolveBlsPublication,
} from "../src/publication.js";
import { blsFixture, retrievedAt } from "./helpers.js";

const pages = [
  [
    "derived/empsit-09042026.html",
    "https://www.bls.gov/news.release/archives/empsit_09042026.htm",
    "empsit",
    "2026-08",
    "standard",
    "26-1435",
    "2026-09-04T12:30:00.000Z",
  ],
  [
    "derived/cpi-09112026.html",
    "https://www.bls.gov/news.release/archives/cpi_09112026.htm",
    "cpi",
    "2026-08",
    "standard",
    "26-1496",
    "2026-09-11T12:30:00.000Z",
  ],
  [
    "original/release/ppi-09102026.html",
    "https://www.bls.gov/news.release/archives/ppi_09102026.htm",
    "ppi",
    "2026-08",
    "standard",
    "26-1495",
    "2026-09-10T12:30:00.000Z",
  ],
  [
    "original/release/jolts-09012026.html",
    "https://www.bls.gov/news.release/archives/jolts_09012026.htm",
    "jolts",
    "2026-07",
    "standard",
    "26-1432",
    "2026-09-01T14:00:00.000Z",
  ],
  [
    "original/release/eci-07312026.html",
    "https://www.bls.gov/news.release/archives/eci_07312026.htm",
    "eci",
    "2026-Q2",
    "standard",
    "26-1270",
    "2026-07-31T12:30:00.000Z",
  ],
  [
    "derived/prod2-q1-2026-preliminary.html",
    "https://www.bls.gov/news.release/archives/prod2_05072026.htm",
    "prod2",
    "2026-Q1",
    "preliminary",
    "26-0686",
    "2026-05-07T12:30:00.000Z",
  ],
  [
    "derived/prod2-q1-2026-revised.html",
    "https://www.bls.gov/news.release/archives/prod2_06042026.htm",
    "prod2",
    "2026-Q1",
    "revised",
    "26-0785",
    "2026-06-04T12:30:00.000Z",
  ],
  [
    "original/release/ximpim-09162026.html",
    "https://www.bls.gov/news.release/archives/ximpim_09162026.htm",
    "ximpim",
    "2026-08",
    "standard",
    "26-1514",
    "2026-09-16T12:30:00.000Z",
  ],
] as const;

describe("BLS release-page and publication semantics", () => {
  it.each(pages)(
    "parses production release evidence from %s",
    (file, url, program, period, edition, usdl, publishedAt) => {
      const result = parseBlsReleasePage(blsFixture(file), {
        sourceUrl: url,
        retrievedAt,
      });
      expect(result.kind).toBe("parsed");
      if (result.kind !== "parsed") return;
      expect(result.release).toMatchObject({
        program,
        referencePeriod: period,
        edition,
      });
      expect(result.release.usdlEvidence[0]?.normalized).toBe(usdl);
      expect(result.release.publicationEvidence[0]).toMatchObject({
        precedence: 1,
        timestamp: {
          value: publishedAt,
          precision: "minute",
          timezone: "America/New_York",
          origin: "bls_release_header_datetime",
        },
      });
    },
  );

  it("converges current and archive pages without using the rotating URL as identity", () => {
    for (const [program, currentFile, archiveFile, archiveUrl] of [
      [
        "empsit",
        "original/release/empsit-current.html",
        "derived/empsit-09042026.html",
        "https://www.bls.gov/news.release/archives/empsit_09042026.htm",
      ],
      [
        "cpi",
        "original/release/cpi-current.html",
        "derived/cpi-09112026.html",
        "https://www.bls.gov/news.release/archives/cpi_09112026.htm",
      ],
    ] as const) {
      const current = parseBlsReleasePage(blsFixture(currentFile), {
        sourceUrl: `https://www.bls.gov/news.release/${program}.nr0.htm`,
        retrievedAt,
      });
      const archive = parseBlsReleasePage(blsFixture(archiveFile), {
        sourceUrl: archiveUrl,
        retrievedAt,
      });
      expect(current.kind).toBe("parsed");
      expect(archive.kind).toBe("parsed");
      if (current.kind !== "parsed" || archive.kind !== "parsed") continue;
      expect(current.release.usdlEvidence[0]?.normalized).toBe(
        archive.release.usdlEvidence[0]?.normalized,
      );
      expect(current.release.representations[0]?.identityAuthority).toBe(false);
    }
  });

  it("resolves publication precedence and preserves first seen independently", () => {
    const result = resolveBlsPublication({
      artifactExternalKey: "bls:usdl:26-1496",
      firstSeenAt: "2026-09-11T12:31:00.000Z",
      evidence: [
        evidence(2, "2026-09-11T12:29:59.000Z", "bls_atom_published"),
        evidence(1, "2026-09-11T12:30:00.000Z", "bls_release_header_datetime"),
      ],
    });
    expect(result).toMatchObject({
      kind: "resolved",
      firstSeenAt: "2026-09-11T12:31:00.000Z",
      publishedAt: { origin: "bls_release_header_datetime" },
    });
  });

  it("retains day precision without inventing a time", () => {
    expect(
      resolveBlsPublication({
        artifactExternalKey: "bls:archive:cpi:x",
        firstSeenAt: "2026-09-11T23:00:00.000Z",
        evidence: [
          {
            precedence: 3,
            timestamp: {
              value: "2026-09-11",
              precision: "day",
              timezone: "America/New_York",
              origin: "bls_release_page_date",
            },
            evidenceUrl: "https://www.bls.gov/news.release/archives/cpi_x.htm",
          },
        ],
      }),
    ).toMatchObject({
      kind: "resolved",
      publishedAt: { value: "2026-09-11", precision: "day" },
    });
  });

  it("fails closed on missing or same-precedence conflicting publication evidence", () => {
    expect(
      resolveBlsPublication({
        artifactExternalKey: "bls:x",
        firstSeenAt: retrievedAt,
        evidence: [],
      }),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["MISSING_PUBLICATION_EVIDENCE"],
    });
    expect(
      resolveBlsPublication({
        artifactExternalKey: "bls:x",
        firstSeenAt: retrievedAt,
        evidence: [
          evidence(2, "2026-09-11T12:30:00.000Z", "bls_atom_published"),
          evidence(2, "2026-09-11T13:30:00.000Z", "bls_atom_published"),
        ],
      }),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["PUBLICATION_EVIDENCE_CONFLICT"],
    });
  });

  it("uses publication evidence alone for the seven-day bootstrap", () => {
    expect(
      isBlsBootstrapEligible(
        {
          value: "2026-09-13T12:00:00.000Z",
          precision: "second",
          timezone: "UTC",
          origin: "bls_atom_published",
        },
        "2026-09-20T11:59:59.999Z",
      ),
    ).toBe(true);
    expect(
      isBlsBootstrapEligible(
        {
          value: "2026-09-13T12:00:00.000Z",
          precision: "second",
          timezone: "UTC",
          origin: "bls_atom_published",
        },
        "2026-09-20T12:00:00.001Z",
      ),
    ).toBe(false);
  });

  it("handles EST and EDT deterministically", () => {
    const winter = parseBlsReleasePage(
      `<title>Consumer Price Index News Release - 2026 M01 Results</title><h1>Consumer Price Index News Release</h1><pre>8:30 a.m. (ET) Friday, February 13, 2026 USDL-26-0001</pre>`,
      {
        sourceUrl: "https://www.bls.gov/news.release/archives/cpi_02132026.htm",
        retrievedAt,
      },
    );
    const summer = parseBlsReleasePage(
      `<title>Consumer Price Index News Release - 2026 M06 Results</title><h1>Consumer Price Index News Release</h1><pre>8:30 a.m. (ET) Tuesday, July 14, 2026 USDL-26-0002</pre>`,
      {
        sourceUrl: "https://www.bls.gov/news.release/archives/cpi_07142026.htm",
        retrievedAt,
      },
    );
    expect(extractTime(winter)).toBe("2026-02-13T13:30:00.000Z");
    expect(extractTime(summer)).toBe("2026-07-14T12:30:00.000Z");
  });
});

function evidence(precedence: 1 | 2 | 3, value: string, origin: string) {
  return {
    precedence,
    timestamp: { value, precision: "second" as const, timezone: "UTC", origin },
    evidenceUrl: "https://www.bls.gov/news.release/archives/cpi_09112026.htm",
  };
}

function extractTime(result: ReturnType<typeof parseBlsReleasePage>) {
  expect(result.kind).toBe("parsed");
  if (result.kind !== "parsed") return null;
  return result.release.publicationEvidence[0]?.timestamp.value;
}
