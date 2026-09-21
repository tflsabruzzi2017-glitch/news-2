import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

interface StageCRequirement {
  readonly id: string;
  readonly title: string;
  readonly evidence: readonly string[];
}

interface StageCManifest {
  readonly schema_version: string;
  readonly decision: string;
  readonly frozen_commits: {
    readonly stage_a: string;
    readonly stage_b: string;
  };
  readonly migration_sha256: Readonly<Record<string, string>>;
  readonly requirements: readonly StageCRequirement[];
  readonly unresolved_transport_facts: readonly string[];
}

const repoRoot = new URL("../../", import.meta.url);
const manifestUrl = new URL(
  "../fixtures/bls/stage-c-acceptance-manifest.json",
  import.meta.url,
);

describe("BLS Stage C deterministic acceptance and review traceability", () => {
  it("has a complete, frozen, reviewable Stage C evidence manifest", () => {
    expect(existsSync(manifestUrl)).toBe(true);
    const manifest = JSON.parse(
      readFileSync(manifestUrl, "utf8"),
    ) as StageCManifest;

    expect(manifest.schema_version).toBe("bls-stage-c-acceptance-v1");
    expect(manifest.decision).toBe(
      "STAGE C PASS — ELIGIBLE FOR SEPARATELY AUTHORIZED CONTROLLED LIVE SMOKE",
    );
    expect(manifest.frozen_commits).toEqual({
      stage_a: "f90877f173130e5909d439482b2e0efe71c098eb",
      stage_b: "81f36a27f0bc59dd180e793d329ea2211c2749c8",
    });
    expect(manifest.requirements.map(({ id }) => id)).toEqual(
      Array.from(
        { length: 16 },
        (_, index) => `BLS-C-${String(index + 1).padStart(2, "0")}`,
      ),
    );
    for (const requirement of manifest.requirements) {
      expect(requirement.title.length, requirement.id).toBeGreaterThan(0);
      expect(requirement.evidence.length, requirement.id).toBeGreaterThan(0);
      for (const path of requirement.evidence) {
        expect(
          existsSync(new URL(path, repoRoot)),
          `${requirement.id}: ${path}`,
        ).toBe(true);
      }
    }
  });

  it("keeps frozen SEC and Fed migrations byte-identical", () => {
    const manifest = JSON.parse(
      readFileSync(manifestUrl, "utf8"),
    ) as StageCManifest;
    for (const [path, expected] of Object.entries(manifest.migration_sha256)) {
      const actual = createHash("sha256")
        .update(readFileSync(new URL(path, repoRoot)))
        .digest("hex");
      expect(actual, path).toBe(expected);
    }
  });

  it("records the unresolved production transport boundary without claiming live readiness", () => {
    const manifest = JSON.parse(
      readFileSync(manifestUrl, "utf8"),
    ) as StageCManifest;
    expect(manifest.unresolved_transport_facts).toEqual([
      "successful access from intended runtime/environment",
      "actual production Content-Type",
      "redirect behavior",
      "ETag",
      "Last-Modified",
      "real conditional 304 behavior",
      "actual Akamai/access-control behavior at the deployment environment",
    ]);
    const review = readFileSync(
      new URL(
        "../../docs/connectors/bls-stage-c-production-shape-review.md",
        import.meta.url,
      ),
      "utf8",
    );
    expect(review).toContain(manifest.decision);
    expect(review).toContain("It is not a\nFIRST-DEPLOYMENT READY decision");
  });
});
