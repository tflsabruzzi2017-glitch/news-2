import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

import { describe, expect, it } from "vitest";

interface ManifestFixture {
  readonly canonical_path: string;
  readonly source_url: string;
  readonly sha256: string;
  readonly size_bytes: number;
  readonly content_validation?: {
    readonly namespace?: string;
    readonly entry_count?: number;
  };
}

interface DerivedFixture {
  readonly path: string;
  readonly derived_from: string;
  readonly sha256: string;
  readonly size_bytes: number;
}

interface FixtureManifest {
  readonly schema_version: string;
  readonly fixtures: readonly ManifestFixture[];
  readonly derived_parser_candidates: readonly DerivedFixture[];
  readonly known_transport_gaps: readonly string[];
}

const root = new URL("../../../../../test/fixtures/bls/", import.meta.url);
const manifest = JSON.parse(
  readFileSync(new URL("manifest.json", root), "utf8"),
) as FixtureManifest;

describe("BLS external fixture intake", () => {
  it("preserves every supplied file byte-for-byte against the provenance manifest", () => {
    const records = [
      ...manifest.fixtures.map((fixture) => ({
        path: fixture.canonical_path,
        sha256: fixture.sha256,
        size: fixture.size_bytes,
      })),
      ...manifest.derived_parser_candidates.map((fixture) => ({
        path: fixture.path,
        sha256: fixture.sha256,
        size: fixture.size_bytes,
      })),
    ];

    expect(records).toHaveLength(25);
    for (const record of records) {
      const url = new URL(record.path, root);
      expect(statSync(url).size, record.path).toBe(record.size);
      expect(
        createHash("sha256").update(readFileSync(url)).digest("hex"),
        record.path,
      ).toBe(record.sha256);
    }
  });

  it("accepts only approved official BLS source URLs", () => {
    for (const fixture of manifest.fixtures) {
      const url = new URL(fixture.source_url);
      expect(url.protocol, fixture.canonical_path).toBe("https:");
      expect(url.hostname, fixture.canonical_path).toBe("www.bls.gov");
      expect(url.username).toBe("");
      expect(url.password).toBe("");
    }
  });

  it("retains seven official Atom feeds and unresolved transport gaps", () => {
    const feeds = manifest.fixtures.filter(({ canonical_path }) =>
      canonical_path.startsWith("original/rss/"),
    );

    expect(feeds).toHaveLength(7);
    expect(
      feeds.every(
        ({ content_validation }) =>
          content_validation?.namespace === "http://www.w3.org/2005/Atom" &&
          content_validation.entry_count === 12,
      ),
    ).toBe(true);
    expect(manifest.known_transport_gaps).toEqual(
      expect.arrayContaining([
        "HTTP success status from connector environment",
        "ETag behavior",
        "Last-Modified behavior",
        "conditional 304 behavior",
      ]),
    );
  });
});
