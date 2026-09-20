import { describe, expect, it } from "vitest";

import {
  BLS_ALLOWLIST_VERSION,
  blsAllowlistFingerprint,
  classifyBlsRelease,
} from "../src/classifier.js";
import { resolveBlsIdentity } from "../src/identity.js";
import type { BlsReleaseEvidence } from "../src/types.js";

describe("BLS allowlist and identity", () => {
  it.each(["empsit", "cpi", "ppi", "jolts", "eci", "prod2", "ximpim"] as const)(
    "allowlists %s through exact configuration",
    (program) => {
      expect(
        classifyBlsRelease({ program, discoveredProgram: program }),
      ).toEqual({
        kind: "allowlisted",
        program,
        rulesetVersion: BLS_ALLOWLIST_VERSION,
        configurationFingerprint: blsAllowlistFingerprint(),
      });
    },
  );

  it("governance-excludes explicit and unknown release families", () => {
    expect(
      classifyBlsRelease({
        program: "excluded",
        discoveredProgram: "benchmark_announcement",
      }),
    ).toMatchObject({ kind: "excluded", reason: "NON_ALLOWLISTED_FAMILY" });
    expect(
      classifyBlsRelease({
        program: "excluded",
        discoveredProgram: "full_m3",
      }),
    ).toMatchObject({ kind: "excluded", reason: "NON_ALLOWLISTED_FAMILY" });
  });

  it("treats wrong-program content inside a program feed as inconsistency", () => {
    expect(
      classifyBlsRelease({ program: "cpi", discoveredProgram: "ppi" }),
    ).toMatchObject({
      kind: "provenance_inconsistency",
      reason: "PROGRAM_SCOPE_CONFLICT",
    });
  });

  it("prefers a normalized USDL identity and preserves raw presentation", () => {
    for (const raw of ["USDL-26-1435", "USDL 26-1435", "usdl 26 - 1435"]) {
      expect(
        resolveBlsIdentity(
          evidence({ usdlEvidence: [{ raw, origin: "page" }] }),
        ),
      ).toMatchObject({
        kind: "resolved",
        identity: {
          artifactExternalKey: "bls:usdl:26-1435",
          basis: "usdl",
          normalizedUsdl: "26-1435",
        },
      });
    }
  });

  it("fails closed on conflicting trustworthy USDL evidence", () => {
    expect(
      resolveBlsIdentity(
        evidence({
          usdlEvidence: [
            { raw: "USDL-26-1435", origin: "page" },
            { raw: "USDL 26-9999", origin: "archive" },
          ],
        }),
      ),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["CONFLICTING_USDL_IDENTITIES"],
    });
  });

  it("uses stable archive identity when USDL is absent", () => {
    expect(resolveBlsIdentity(evidence({ usdlEvidence: [] }))).toMatchObject({
      kind: "resolved",
      identity: {
        artifactExternalKey: "bls:archive:cpi:09112026",
        basis: "archive_url",
      },
    });
  });

  it("uses the explicit composite fallback only when unambiguous", () => {
    expect(
      resolveBlsIdentity(
        evidence({ usdlEvidence: [], archiveUrl: null, edition: "standard" }),
      ),
    ).toMatchObject({
      kind: "resolved",
      identity: {
        artifactExternalKey: "bls:cpi:2026-08:standard",
        basis: "composite",
      },
    });
  });

  it.each([
    [{ referencePeriod: null }, "MISSING_REFERENCE_PERIOD"],
    [{ referencePeriod: "August-ish 2026" }, "MALFORMED_REFERENCE_PERIOD"],
    [
      { program: "prod2", referencePeriod: "2026-Q1", edition: null },
      "MISSING_REQUIRED_EDITION",
    ],
    [{ multipleCompositeCandidates: true }, "COMPOSITE_IDENTITY_COLLISION"],
    [{ conflictingProgramEvidence: true }, "CONFLICTING_PROGRAM_EVIDENCE"],
  ] as const)("fails closed for %s", (override, reason) => {
    expect(
      resolveBlsIdentity(
        evidence({ usdlEvidence: [], archiveUrl: null, ...override }),
      ),
    ).toEqual({ kind: "quarantine", reasonCodes: [reason] });
  });

  it("never uses mutable or rotating evidence in identity", () => {
    const first = resolveBlsIdentity(evidence({ headline: "old title" }));
    const changed = resolveBlsIdentity(
      evidence({
        headline: "new title",
        currentUrl: "https://www.bls.gov/news.release/cpi.nr0.htm?changed=1",
        retrievedAt: "2099-01-01T00:00:00.000Z",
      }),
    );
    expect(changed).toEqual(first);
  });
});

function evidence(
  override: Partial<BlsReleaseEvidence> = {},
): BlsReleaseEvidence {
  return {
    program: "cpi",
    discoveredProgram: "cpi",
    referencePeriod: "2026-08",
    edition: "standard",
    usdlEvidence: [{ raw: "USDL-26-1496", origin: "release_header" }],
    archiveUrl: "https://www.bls.gov/news.release/archives/cpi_09112026.htm",
    currentUrl: "https://www.bls.gov/news.release/cpi.nr0.htm",
    headline: "Consumer Price Index",
    retrievedAt: "2026-09-20T00:00:00.000Z",
    multipleCompositeCandidates: false,
    conflictingProgramEvidence: false,
    ...override,
  };
}
