import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

interface Requirement {
  readonly id: string;
  readonly title: string;
  readonly evidence: readonly string[];
}

interface Manifest {
  readonly schema_version: string;
  readonly decision: string;
  readonly requirements: readonly Requirement[];
  readonly fixture_boundary: {
    readonly established: readonly string[];
    readonly deferred: readonly string[];
  };
  readonly unsupported_semantic_slice: readonly string[];
}

const repoRoot = new URL("../../", import.meta.url);
const manifestUrl = new URL(
  "../fixtures/bea/stage-a-acceptance-manifest.json",
  import.meta.url,
);

describe("BEA Stage A deterministic acceptance traceability", () => {
  it("traces BEA-A-01 through BEA-A-16 to committed evidence", () => {
    expect(existsSync(manifestUrl)).toBe(true);
    const manifest = load();
    expect(manifest.schema_version).toBe("bea-stage-a-acceptance-v1");
    expect(manifest.decision).toBe(
      "BEA STAGE A OFFLINE SEMANTIC ACCEPTANCE — READY FOR REVIEW",
    );
    expect(manifest.requirements.map(({ id }) => id)).toEqual(
      Array.from(
        { length: 16 },
        (_, index) => `BEA-A-${String(index + 1).padStart(2, "0")}`,
      ),
    );
    for (const requirement of manifest.requirements) {
      expect(requirement.evidence.length, requirement.id).toBeGreaterThan(0);
      for (const path of requirement.evidence) {
        expect(
          existsSync(new URL(path, repoRoot)),
          `${requirement.id}: ${path}`,
        ).toBe(true);
      }
    }
  });

  it("records the authentic-content and deferred-transport boundary", () => {
    const manifest = load();
    expect(manifest.fixture_boundary.established).toContain(
      "parser-visible official BEA content shape",
    );
    expect(manifest.fixture_boundary.deferred).toEqual(
      expect.arrayContaining([
        "connector-observed HTTP status",
        "redirect behavior",
        "ETag",
        "Last-Modified",
        "conditional 304 behavior",
        "production-runtime access characteristics",
      ]),
    );
    expect(manifest.unsupported_semantic_slice).toEqual([
      "page-level Published-date markup was not present in the supplied fixtures; precedence-three extraction remains unclaimed and fail-closed",
    ]);
  });

  it("documents production shape without claiming live or deployment readiness", () => {
    const review = readFileSync(
      new URL(
        "../../docs/connectors/bea-stage-a-production-shape-review.md",
        import.meta.url,
      ),
      "utf8",
    );
    expect(review).toContain("OFFLINE SEMANTIC ACCEPTANCE");
    expect(review).toMatch(/not\s+connector-observed transport evidence/u);
    expect(review).toContain("not FIRST-DEPLOYMENT READY");
  });

  it("keeps live flags fail-closed in normal test setup", () => {
    const guard = readFileSync(
      new URL("../helpers/no-network.ts", import.meta.url),
      "utf8",
    );
    expect(guard).toContain("BEA_LIVE_ENABLED");
    expect(process.env.BEA_LIVE_ENABLED).not.toBe("true");
    expect(process.env.SEC_EDGAR_LIVE_ENABLED).not.toBe("true");
    expect(process.env.FEDERAL_RESERVE_LIVE_ENABLED).not.toBe("true");
  });
});

function load(): Manifest {
  return JSON.parse(readFileSync(manifestUrl, "utf8")) as Manifest;
}
