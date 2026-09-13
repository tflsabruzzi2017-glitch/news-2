import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseFedArtifactPageMetadata } from "../src/parser-page-metadata.js";

describe("Federal Reserve artifact-page metadata parser", () => {
  it("extracts only explicit publication/update/language/representation metadata", () => {
    const html = fixture("statement.html");
    const result = parseFedArtifactPageMetadata(html, pageInput("statement"));

    expect(result).toMatchObject({
      kind: "parsed",
      canonicalUrl:
        "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260729a.htm",
      publicationTimeEvidence: {
        precedence: 1,
        timestamp: {
          value: "2026-07-29T18:00:00.000Z",
          precision: "second",
          timezone: "UTC",
          origin: "fed_artifact_page_release_datetime",
        },
      },
      updateTimeEvidence: {
        timestamp: {
          value: "2026-07-29T18:05:00.000Z",
          origin: "fed_artifact_page_last_update",
        },
      },
      languageEvidence: {
        kind: "present",
        value: "en",
        origin: "fed_artifact_page_html_lang",
      },
      headlineEvidence: {
        kind: "present",
        value: "Federal Reserve issues FOMC statement",
      },
      authorEvidence: {
        kind: "present",
        value: "Federal Open Market Committee",
      },
      ignoredExternalRepresentationCount: 1,
    });
    if (result.kind !== "parsed") throw new Error("Expected parsed metadata");
    expect(result.representations).toHaveLength(2);
    expect(result.representations[1]).toMatchObject({
      format: "pdf",
      role: "alternate",
      retrievalPolicy: "reference_only",
    });
    expect(result).not.toHaveProperty("body");
    expect(result).not.toHaveProperty("transcript");
    expect(JSON.stringify(result)).not.toContain(
      "Body content must never be extracted",
    );
    expect(JSON.stringify(result)).not.toContain(html);
  });

  it("preserves a minutes release datetime weeks after its meeting without reading content", () => {
    const result = parseFedArtifactPageMetadata(
      fixture("minutes.html"),
      pageInput("minutes"),
    );

    expect(result).toMatchObject({
      kind: "parsed",
      publicationTimeEvidence: {
        timestamp: { value: "2026-08-20T18:00:00.000Z" },
      },
    });
  });

  it.each([
    [
      "statement-production-no-canonical.html",
      "newsevents/pressreleases/monetary20260128a.htm",
      "2026-01-28T19:00:00.000Z",
      "second",
    ],
    [
      "implementation-production.html",
      "newsevents/pressreleases/monetary20260128a1.htm",
      "2026-01-28",
      "day",
    ],
    [
      "projection-production.html",
      "monetarypolicy/fomcprojtabl20260318.htm",
      "2026-03-18T18:00:00.000Z",
      "second",
    ],
    [
      "strategy-production.html",
      "newsevents/pressreleases/monetary20260128b.htm",
      "2026-01-28T19:00:00.000Z",
      "second",
    ],
  ] as const)(
    "parses production-shaped %s URL and release evidence without a canonical link",
    (file, path, publishedAt, precision) => {
      const url = `https://www.federalreserve.gov/${path}`;
      const result = parseFedArtifactPageMetadata(fixture(file), {
        requestedUrl: url,
        finalUrl: url,
        retrievedAt: "2026-09-07T12:37:00.000Z",
      });

      expect(result).toMatchObject({
        kind: "parsed",
        canonicalUrl: url,
        canonicalUrlOrigin: "fed_page_final_response_url",
        publicationTimeEvidence: {
          precedence: 1,
          timestamp: { value: publishedAt, precision },
        },
        updateTimeEvidence: {
          timestamp: {
            value:
              file === "projection-production.html"
                ? "2026-03-18"
                : "2026-01-28",
            precision: "day",
            origin: "fed_artifact_page_last_update",
          },
        },
      });
    },
  );

  it.each([
    [
      "minutes-production.html",
      "https://www.federalreserve.gov/monetarypolicy/fomcminutes20260128.htm",
      "2026-02-18",
    ],
    [
      "press-conference-production.html",
      "https://www.federalreserve.gov/monetarypolicy/fomcpressconf20260128.htm",
      "2026-01-28",
    ],
  ] as const)(
    "does not misclassify nested release prose in %s as artifact publication time",
    (file, url, updatedAt) => {
      const result = parseFedArtifactPageMetadata(fixture(file), {
        requestedUrl: url,
        finalUrl: url,
        retrievedAt: "2026-09-07T12:37:00.000Z",
      });

      expect(result).toMatchObject({
        kind: "parsed",
        canonicalUrl: url,
        publicationTimeEvidence: null,
        updateTimeEvidence: {
          timestamp: { value: updatedAt, precision: "day" },
        },
      });
    },
  );

  it("uses validated final response URL after an approved redirect", () => {
    const requestedUrl =
      "https://www.federalreserve.gov/monetarypolicy/old-statement.htm";
    const finalUrl =
      "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260128a.htm";
    const html =
      '<!doctype html><html lang="en"><head><title>Statement</title></head></html>';

    expect(
      parseFedArtifactPageMetadata(html, {
        requestedUrl,
        finalUrl,
        retrievedAt: "2026-09-07T12:37:00.000Z",
      }),
    ).toMatchObject({
      kind: "parsed",
      canonicalUrl: finalUrl,
      canonicalUrlOrigin: "fed_page_final_response_url",
    });
  });

  it("uses the requested official URL only when final-response evidence is absent", () => {
    const requestedUrl =
      "https://www.federalreserve.gov/monetarypolicy/fomcminutes20260128.htm";
    expect(
      parseFedArtifactPageMetadata(
        "<html><head><title>Minutes</title></head></html>",
        {
          requestedUrl,
          finalUrl: null,
          retrievedAt: "2026-09-07T12:37:00.000Z",
        },
      ),
    ).toMatchObject({
      kind: "parsed",
      canonicalUrl: requestedUrl,
      canonicalUrlOrigin: "fed_page_requested_url",
    });
  });

  it("preserves a valid canonical link as strongest matching URL evidence", () => {
    const finalUrl =
      "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260729a.htm";
    const html = `<!doctype html><html><head>
      <link rel="canonical" href="https://WWW.FEDERALRESERVE.GOV:443/newsevents/pressreleases/monetary20260729a.htm">
      <meta property="og:url" content="${finalUrl}">
    </head></html>`;
    expect(
      parseFedArtifactPageMetadata(html, {
        requestedUrl: finalUrl,
        finalUrl,
        retrievedAt: "2026-09-07T12:37:00.000Z",
      }),
    ).toMatchObject({
      kind: "parsed",
      canonicalUrl: finalUrl,
      canonicalUrlOrigin: "fed_page_canonical_link",
    });
  });

  it.each([
    [
      "unsafe final response",
      "<html><head><title>Statement</title></head></html>",
      "https://attacker.example/statement.htm",
      "UNSAFE_FINAL_PAGE_URL",
    ],
    [
      "unapproved Federal Reserve path",
      "<html><head><title>Statement</title></head></html>",
      "https://www.federalreserve.gov/payments/statement.htm",
      "UNSAFE_FINAL_PAGE_URL",
    ],
    [
      "encoded traversal in final response evidence",
      "<html><head><title>Statement</title></head></html>",
      "https://www.federalreserve.gov/monetarypolicy/%2e%2e/statement.htm",
      "UNSAFE_FINAL_PAGE_URL",
    ],
    [
      "invalid canonical",
      '<html><head><link rel="canonical" href="https://attacker.example/statement.htm"></head></html>',
      "https://www.federalreserve.gov/monetarypolicy/statement.htm",
      "UNSAFE_CANONICAL_URL",
    ],
    [
      "conflicting canonical and final",
      '<html><head><link rel="canonical" href="https://www.federalreserve.gov/monetarypolicy/other.htm"></head></html>',
      "https://www.federalreserve.gov/monetarypolicy/statement.htm",
      "CONFLICTING_PAGE_URL_EVIDENCE",
    ],
    [
      "conflicting Open Graph self URL",
      '<html><head><meta property="og:url" content="https://www.federalreserve.gov/monetarypolicy/other.htm"></head></html>',
      "https://www.federalreserve.gov/monetarypolicy/statement.htm",
      "CONFLICTING_PAGE_URL_EVIDENCE",
    ],
    [
      "unsafe Open Graph self URL",
      '<html><head><meta property="og:url" content="https://attacker.example/statement.htm"></head></html>',
      "https://www.federalreserve.gov/monetarypolicy/statement.htm",
      "UNSAFE_OPEN_GRAPH_URL",
    ],
  ] as const)("rejects %s", (_label, html, finalUrl, reasonCode) => {
    expect(
      parseFedArtifactPageMetadata(html, {
        requestedUrl:
          "https://www.federalreserve.gov/monetarypolicy/statement.htm",
        finalUrl,
        retrievedAt: "2026-09-07T12:37:00.000Z",
      }),
    ).toMatchObject({ kind: "malformed", reasonCodes: [reasonCode] });
  });

  it("quarantines when no trustworthy official page URL evidence exists", () => {
    expect(
      parseFedArtifactPageMetadata(
        "<html><head><title>Unknown</title></head></html>",
        {
          requestedUrl: null,
          finalUrl: null,
          retrievedAt: "2026-09-07T12:37:00.000Z",
        },
      ),
    ).toMatchObject({
      kind: "malformed",
      reasonCodes: ["MISSING_TRUSTWORTHY_PAGE_URL"],
    });
  });

  it("rejects unsafe canonical metadata", () => {
    expect(
      parseFedArtifactPageMetadata(
        fixture("malformed-page.html"),
        pageInput("malformed"),
      ),
    ).toMatchObject({
      kind: "malformed",
      reasonCodes: ["UNSAFE_CANONICAL_URL"],
    });
  });

  it("contains no transport or content-extraction capability", () => {
    const source = readFileSync(
      new URL("../src/parser-page-metadata.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/\bfetch\b|HttpTransport|download|transcript/iu);
  });
});

function pageInput(label: string) {
  const paths: Readonly<Record<string, string>> = {
    statement: "newsevents/pressreleases/monetary20260729a.htm",
    minutes: "monetarypolicy/fomcminutes20260729.htm",
    malformed: "monetarypolicy/malformed.htm",
  };
  const path = paths[label] ?? `monetarypolicy/${label}.htm`;
  const url = `https://www.federalreserve.gov/${path}`;
  return {
    requestedUrl: url,
    finalUrl: url,
    retrievedAt: "2026-08-25T02:30:00.000Z",
  } as const;
}

function fixture(file: string): string {
  return readFileSync(
    new URL(
      `../../../../../test/fixtures/federal-reserve/pages/${file}`,
      import.meta.url,
    ),
    "utf8",
  );
}
