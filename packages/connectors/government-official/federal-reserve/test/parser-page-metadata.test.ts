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
  return {
    pageUrl: `https://www.federalreserve.gov/metadata/${label}.htm`,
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
