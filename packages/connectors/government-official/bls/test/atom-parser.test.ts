import { describe, expect, it } from "vitest";

import { parseBlsAtomSnapshot } from "../src/atom-parser.js";
import type { BlsProgramKey } from "../src/types.js";
import { blsFixture, observedAt, retrievedAt } from "./helpers.js";

const programs = [
  ["empsit", "Employment Situation"],
  ["cpi", "Consumer Price Index"],
  ["ppi", "Producer Price Index"],
  ["jolts", "Job Openings and Labor Turnover Survey"],
  ["eci", "Employment Cost Index"],
  ["prod2", "Productivity and Costs"],
  ["ximpim", "U.S. Import and Export Price Indexes"],
] as const;

describe("BLS Atom parser", () => {
  it.each(programs)("parses the production %s feed", (program, title) => {
    const result = parse(program);
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.feed).toMatchObject({
      id: `bls.gov:feed:${program}`,
      title,
      namespace: "http://www.w3.org/2005/Atom",
    });
    expect(result.items).toHaveLength(12);
    expect(result.malformedItems).toEqual([]);
    const first = result.items[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(first).toMatchObject({
      program,
      publicationEvidence: {
        origin: "bls_atom_published",
        precision: "millisecond",
      },
    });
    expect(first.atomId.length).toBeGreaterThan(0);
    expect(first.headline.length).toBeGreaterThan(0);
    expect(first.publicationEvidence.timezone).toMatch(/^[-+]\d\d:\d\d$/u);
    expect(first.archiveUrl).toMatch(
      new RegExp(
        `^https://www\\.bls\\.gov/news\\.release/archives/${program}_\\d{8}\\.htm$`,
        "u",
      ),
    );
  });

  it("keeps Atom IDs as discovery evidence rather than artifact identity", () => {
    const item = expectEnumerated(parse("cpi")).items[0];
    expect(item?.atomId).toMatch(/^cpi-/u);
    expect(item).not.toHaveProperty("artifactExternalKey");
    expect(item?.identityEvidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "atom_id", identityAuthority: false }),
      ]),
    );
  });

  it("is deterministic across repeated snapshots", () => {
    expect(parse("empsit")).toEqual(parse("empsit"));
  });

  it("quarantines one malformed item without corrupting its valid sibling", () => {
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><id>bls.gov:feed:cpi</id><title>Consumer Price Index</title><entry><title>valid</title><link href="https://www.bls.gov/news.release/archives/cpi_01012026.htm"/><id>valid-id</id><published>2026-01-01T08:30:00-05:00</published></entry><entry><title>missing link</title><id>bad-id</id><published>2026-01-01T08:30:00-05:00</published></entry></feed>`;
    const result = parseBlsAtomSnapshot(xml, input("cpi"));
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.items).toHaveLength(1);
    expect(result.malformedItems).toEqual([
      expect.objectContaining({ reasonCodes: ["MISSING_ATOM_LINK"] }),
    ]);
  });

  it("treats missing Atom publication evidence as an item failure, never retrieval time", () => {
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><id>bls.gov:feed:cpi</id><title>Consumer Price Index</title><entry><title>valid</title><link href="https://www.bls.gov/news.release/archives/cpi_01012026.htm"/><id>valid-id</id><published>2026-01-01T08:30:00-05:00</published></entry><entry><title>missing publication</title><link href="https://www.bls.gov/news.release/archives/cpi_02012026.htm"/><id>missing-time</id></entry></feed>`;
    const result = parseBlsAtomSnapshot(xml, input("cpi"));
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.items).toHaveLength(1);
    expect(result.malformedItems[0]?.reasonCodes).toContain(
      "MISSING_ATOM_PUBLISHED",
    );
    expect(result.malformedItems[0]).not.toHaveProperty(
      "publicationEvidence",
      retrievedAt,
    );
  });

  it("rejects malformed feed structure as snapshot corruption", () => {
    const result = parseBlsAtomSnapshot("<feed><entry>", input("cpi"));
    expect(result.kind).toBe("snapshot_corrupt");
    if (result.kind !== "snapshot_corrupt") return;
    expect(result.reasonCodes).toContain("INVALID_ATOM_FEED_STRUCTURE");
  });

  it("treats a wrong-program archive link as provenance inconsistency", () => {
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><id>bls.gov:feed:cpi</id><title>Consumer Price Index</title><entry><title>wrong</title><link href="https://www.bls.gov/news.release/archives/ppi_01012026.htm"/><id>x</id><published>2026-01-01T08:30:00-05:00</published></entry></feed>`;
    const result = parseBlsAtomSnapshot(xml, input("cpi"));
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(result.items).toEqual([]);
    expect(result.malformedItems[0]?.reasonCodes).toContain(
      "ATOM_PROGRAM_LINK_CONFLICT",
    );
  });
});

function parse(program: BlsProgramKey) {
  return parseBlsAtomSnapshot(
    blsFixture(`original/rss/${program}.rss`),
    input(program),
  );
}

function input(program: BlsProgramKey) {
  return {
    sourceId: "bls",
    deliveryEndpointId: `bls_atom_${program}`,
    discoveryStrategy: "bls_program_atom_v1",
    program,
    feedUrl: `https://www.bls.gov/feed/${program}.rss`,
    observedAt,
    retrievedAt,
  } as const;
}

function expectEnumerated(result: ReturnType<typeof parse>) {
  expect(result.kind).toBe("enumerated");
  if (result.kind !== "enumerated") throw new Error("expected enumeration");
  return result;
}
