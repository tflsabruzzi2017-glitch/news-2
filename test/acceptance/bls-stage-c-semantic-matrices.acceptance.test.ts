import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  parseBlsIcsSchedule,
  parseBlsProgramSchedule,
  parseBlsReleaseCalendarPage,
} from "../../packages/connectors/government-official/bls/src/calendar.js";
import {
  BLS_ALLOWLIST_VERSION,
  blsAllowlistFingerprint,
  classifyBlsRelease,
} from "../../packages/connectors/government-official/bls/src/classifier.js";
import { resolveBlsIdentity } from "../../packages/connectors/government-official/bls/src/identity.js";
import {
  BLS_POLL_EVIDENCE_MAX_BYTES,
  BLS_POLL_EVIDENCE_MAX_DECISIONS,
  serializeBlsPollEvidence,
  type BlsAuditDecision,
} from "../../packages/connectors/government-official/bls/src/poll-evidence.js";
import {
  isBlsBootstrapEligible,
  resolveBlsPublication,
} from "../../packages/connectors/government-official/bls/src/publication.js";
import { convergeBlsReleaseEvidence } from "../../packages/connectors/government-official/bls/src/reconciliation.js";
import {
  parseBlsErrataPage,
  resolveBlsRevision,
} from "../../packages/connectors/government-official/bls/src/revision.js";
import type {
  BlsCalendarExpectation,
  BlsPublicationEvidence,
  BlsReleaseEvidence,
} from "../../packages/connectors/government-official/bls/src/types.js";

const fixtureRoot = new URL("../fixtures/bls/", import.meta.url);
const observedAt = "2026-09-20T15:30:00.000Z";
const retrievedAt = "2026-09-20T15:31:00.000Z";

describe("BLS-C-01 production-shape fixture fidelity", () => {
  it("reproduces each View Source-derived parser fixture byte-for-byte", () => {
    const manifest = fixtureManifest();
    for (const candidate of manifest.derived_parser_candidates) {
      const wrapper = fixture(candidate.derived_from);
      const derived = deriveViewSourceFixture(wrapper);
      expect(Buffer.byteLength(derived), candidate.path).toBe(
        candidate.size_bytes,
      );
      expect(sha256(derived), candidate.path).toBe(candidate.sha256);
      expect(derived, candidate.path).toBe(fixture(candidate.path));
    }
  });

  it("records authentic content separately from unresolved HTTP transport facts", () => {
    const manifest = fixtureManifest();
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
    expect(
      manifest.fixtures.every(
        ({ connector_observed_transport }) => !connector_observed_transport,
      ),
    ).toBe(true);
    expect(manifest.known_transport_gaps).toHaveLength(6);
  });
});

describe("BLS-C-03 identity acceptance matrix", () => {
  it("uses USDL, then archive, then complete explicit composite evidence", () => {
    expect(resolveBlsIdentity(release())).toMatchObject({
      kind: "resolved",
      identity: {
        artifactExternalKey: "bls:usdl:26-1496",
        basis: "usdl",
      },
    });
    expect(resolveBlsIdentity(release({ usdlEvidence: [] }))).toMatchObject({
      kind: "resolved",
      identity: {
        artifactExternalKey: "bls:archive:cpi:09112026",
        basis: "archive_url",
      },
    });
    expect(
      resolveBlsIdentity(
        release({ usdlEvidence: [], archiveUrl: null, edition: "standard" }),
      ),
    ).toMatchObject({
      kind: "resolved",
      identity: {
        artifactExternalKey: "bls:cpi:2026-08:standard",
        basis: "composite",
      },
    });
  });

  it("keeps period and Productivity-edition identities collision-free", () => {
    const august = resolveBlsIdentity(
      release({ usdlEvidence: [], archiveUrl: null }),
    );
    const september = resolveBlsIdentity(
      release({
        usdlEvidence: [],
        archiveUrl: null,
        referencePeriod: "2026-09",
      }),
    );
    const preliminary = resolveBlsIdentity(
      release({
        program: "prod2",
        discoveredProgram: "prod2",
        usdlEvidence: [],
        archiveUrl: null,
        referencePeriod: "2026-Q1",
        edition: "preliminary",
      }),
    );
    const revised = resolveBlsIdentity(
      release({
        program: "prod2",
        discoveredProgram: "prod2",
        usdlEvidence: [],
        archiveUrl: null,
        referencePeriod: "2026-Q1",
        edition: "revised",
      }),
    );
    expect(keys(august, september)).toHaveLength(2);
    expect(keys(preliminary, revised)).toEqual([
      "bls:prod2:2026-q1:preliminary",
      "bls:prod2:2026-q1:revised",
    ]);
  });

  it("fails closed on identity disagreement, semantic disagreement, and ambiguous fallback", () => {
    expect(
      convergeBlsReleaseEvidence([
        release(),
        release({
          usdlEvidence: [{ raw: "USDL-26-9999", origin: "archive" }],
        }),
      ]),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["CURRENT_ARCHIVE_IDENTITY_CONFLICT"],
    });
    expect(
      convergeBlsReleaseEvidence([
        release(),
        release({ referencePeriod: "2026-09" }),
      ]),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["CURRENT_ARCHIVE_SEMANTIC_CONFLICT"],
    });
    expect(
      convergeBlsReleaseEvidence([
        release({ usdlEvidence: [] }),
        release({
          usdlEvidence: [{ raw: "USDL-26-1496", origin: "page" }],
        }),
      ]),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["CURRENT_ARCHIVE_IDENTITY_CONFLICT"],
    });
    expect(
      resolveBlsIdentity(
        release({
          usdlEvidence: [],
          archiveUrl: null,
          multipleCompositeCandidates: true,
        }),
      ),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["COMPOSITE_IDENTITY_COLLISION"],
    });
  });

  it("excludes mutable delivery, title, timing, and calendar evidence from identity", () => {
    const original = resolveBlsIdentity(release());
    const changed = resolveBlsIdentity(
      release({
        headline: "A changed headline",
        currentUrl: "https://www.bls.gov/news.release/cpi.nr0.htm?month=next",
        retrievedAt: "2099-12-31T23:59:59.000Z",
      }),
    );
    expect(changed).toEqual(original);
    const source = readFileSync(
      new URL(
        "../../packages/connectors/government-official/bls/src/identity.ts",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).not.toMatch(/atomId|calendar|uid|headline|retrievedAt/u);
  });
});

describe("BLS-C-05 and BLS-C-06 publication/bootstrap matrix", () => {
  it("enforces header > verified Atom > explicit day-precision page evidence", () => {
    const header = publication(1, "2026-09-11T12:30:00.000Z", "minute");
    const atom = publication(2, "2026-09-11T12:29:59.000Z", "millisecond");
    const day = publication(3, "2026-09-11", "day");
    expect(resolvePublication([atom, day, header])).toMatchObject({
      kind: "resolved",
      publishedAt: {
        value: header.timestamp.value,
        origin: "bls_release_header_datetime",
      },
    });
    expect(resolvePublication([atom, day])).toMatchObject({
      kind: "resolved",
      publishedAt: {
        value: atom.timestamp.value,
        origin: "bls_atom_published",
      },
    });
    expect(resolvePublication([day])).toMatchObject({
      kind: "resolved",
      publishedAt: { value: "2026-09-11", precision: "day" },
    });
  });

  it("fails closed on absent or same-authority conflicting evidence", () => {
    expect(resolvePublication([])).toEqual({
      kind: "quarantine",
      reasonCodes: ["MISSING_PUBLICATION_EVIDENCE"],
    });
    expect(
      resolvePublication([
        publication(2, "2026-09-11T12:30:00.000Z", "millisecond"),
        publication(2, "2026-09-11T13:30:00.000Z", "millisecond"),
      ]),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["PUBLICATION_EVIDENCE_CONFLICT"],
    });
    const source = readFileSync(
      new URL(
        "../../packages/connectors/government-official/bls/src/publication.ts",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).not.toMatch(
      /retrievedAt|lastModified|scheduledFor|referencePeriod/u,
    );
  });

  it("uses only artifact publication evidence at the exact seven-day boundary", () => {
    const value = {
      value: "2026-09-13T12:00:00.000Z",
      precision: "second" as const,
      timezone: "UTC",
      origin: "bls_atom_published",
    };
    expect(isBlsBootstrapEligible(value, "2026-09-20T12:00:00.000Z")).toBe(
      true,
    );
    expect(isBlsBootstrapEligible(value, "2026-09-20T12:00:00.001Z")).toBe(
      false,
    );
  });
});

describe("BLS-C-07 revision and correction matrix", () => {
  it("uses authentic official errata evidence for distinct correction semantics", () => {
    const result = parseBlsErrataPage(
      fixture("original/errata/bls-errata.html"),
      "https://www.bls.gov/errata/",
    );
    expect(result.kind).toBe("enumerated");
    if (result.kind !== "enumerated") return;
    expect(
      new Set(result.entries.map(({ classification }) => classification)),
    ).toEqual(
      new Set([
        "same_release_reissue",
        "representation_only_correction",
        "dataset_only_correction",
        "correction_notice",
      ]),
    );
    expect(
      result.entries
        .filter(
          ({ classification }) => classification === "same_release_reissue",
        )
        .every(
          ({ description, resourceType }) =>
            /reissued/iu.test(description) &&
            /news release/iu.test(resourceType),
        ),
    ).toBe(true);
  });

  it("requires an explicit relationship for same-lineage reissue versioning", () => {
    expect(
      resolveBlsRevision({
        kind: "same_release_reissue",
        explicitRelationship: true,
      }),
    ).toEqual({ kind: "same_artifact_new_version" });
    expect(
      resolveBlsRevision({
        kind: "same_release_reissue",
        explicitRelationship: false,
      }),
    ).toEqual({
      kind: "quarantine",
      reasonCodes: ["UNPROVEN_CORRECTION_LINEAGE"],
    });
    expect(resolveBlsRevision({ kind: "routine_revision" })).toEqual({
      kind: "new_artifact",
    });
    expect(
      resolveBlsRevision({ kind: "representation_only_correction" }),
    ).toEqual({ kind: "representation_reference_only" });
    expect(resolveBlsRevision({ kind: "dataset_only_correction" })).toEqual({
      kind: "no_news_artifact",
    });
  });
});

describe("BLS-C-08 governed scope matrix", () => {
  it("allowlists exactly seven families and keeps exclusion distinct from inconsistency", () => {
    const allowed = [
      "empsit",
      "cpi",
      "ppi",
      "jolts",
      "eci",
      "prod2",
      "ximpim",
    ] as const;
    expect(
      allowed.map((program) =>
        classifyBlsRelease({ program, discoveredProgram: program }),
      ),
    ).toEqual(
      allowed.map((program) => ({
        kind: "allowlisted",
        program,
        rulesetVersion: BLS_ALLOWLIST_VERSION,
        configurationFingerprint: blsAllowlistFingerprint(),
      })),
    );
    expect(
      classifyBlsRelease({
        program: "excluded",
        discoveredProgram: "metropolitan_area_employment",
      }),
    ).toMatchObject({ kind: "excluded", reason: "NON_ALLOWLISTED_FAMILY" });
    expect(
      classifyBlsRelease({ program: "cpi", discoveredProgram: "ppi" }),
    ).toEqual({
      kind: "provenance_inconsistency",
      reason: "PROGRAM_SCOPE_CONFLICT",
    });
  });
});

describe("BLS-C-14 production-shaped poll-evidence capacity", () => {
  it("fits authentic schedule snapshots comfortably without truncation", () => {
    const measurements = [
      measureCalendar(
        "calendar:ics",
        parseBlsIcsSchedule(
          fixture("original/schedule/bls.ics"),
          "https://www.bls.gov/schedule/news_release/bls.ics",
        ),
      ),
      measureCalendar(
        "calendar:release",
        parseBlsReleaseCalendarPage(
          fixture("original/schedule/bls-release-calendar.html"),
          "https://www.bls.gov/schedule/2026/09_sched.htm",
        ),
      ),
      measureCalendar(
        "calendar:prod2",
        parseBlsProgramSchedule(
          fixture("original/schedule/bls-prod2-schedule.html"),
          "prod2",
          "https://www.bls.gov/schedule/news_release/prod2.htm",
        ),
      ),
    ];
    expect(measurements).toEqual([
      {
        scope: "calendar:ics",
        events: 313,
        decisions: 166,
        malformed: 0,
        bytes: 67_601,
      },
      {
        scope: "calendar:release",
        events: 14,
        decisions: 5,
        malformed: 3,
        bytes: 2_197,
      },
      {
        scope: "calendar:prod2",
        events: 10,
        decisions: 0,
        malformed: 0,
        bytes: 148,
      },
    ]);
    expect(
      measurements.every(
        ({ decisions, bytes }) =>
          decisions <= BLS_POLL_EVIDENCE_MAX_DECISIONS &&
          bytes < BLS_POLL_EVIDENCE_MAX_BYTES,
      ),
    ).toBe(true);
  });
});

function fixture(path: string): string {
  return readFileSync(new URL(path, fixtureRoot), "utf8");
}

interface FixtureManifest {
  readonly fixtures: readonly {
    readonly canonical_path: string;
    readonly connector_observed_transport: boolean;
    readonly content_validation?: {
      readonly namespace?: string;
      readonly entry_count?: number;
    };
  }[];
  readonly derived_parser_candidates: readonly {
    readonly path: string;
    readonly derived_from: string;
    readonly sha256: string;
    readonly size_bytes: number;
  }[];
  readonly known_transport_gaps: readonly string[];
}

function fixtureManifest(): FixtureManifest {
  return JSON.parse(fixture("manifest.json")) as FixtureManifest;
}

function deriveViewSourceFixture(wrapper: string): string {
  return [...wrapper.matchAll(/<td class="line-content">([\s\S]*?)<\/td>/gu)]
    .map((match) =>
      (match[1] ?? "")
        .split(/(<[^>]+>)/gu)
        .filter((part) => !part.startsWith("<"))
        .map((part) => (/^\s+$/u.test(part) ? " " : decodeOnce(part)))
        .join(""),
    )
    .join("\n");
}

function decodeOnce(value: string): string {
  return value.replace(
    /&#x([0-9a-f]+);|&#(\d+);|&(amp|lt|gt|quot|apos|nbsp);/giu,
    (
      _match,
      hex: string | undefined,
      decimal: string | undefined,
      named: string | undefined,
    ) => {
      if (hex !== undefined)
        return String.fromCodePoint(Number.parseInt(hex, 16));
      if (decimal !== undefined)
        return String.fromCodePoint(Number.parseInt(decimal, 10));
      return (
        {
          amp: "&",
          lt: "<",
          gt: ">",
          quot: '"',
          apos: "'",
          nbsp: " ",
        } as const
      )[named?.toLowerCase() as "amp"];
    },
  );
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function release(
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
    retrievedAt,
    multipleCompositeCandidates: false,
    conflictingProgramEvidence: false,
    ...override,
  };
}

function keys(
  ...results: readonly ReturnType<typeof resolveBlsIdentity>[]
): readonly string[] {
  return results.map((result) => {
    if (result.kind !== "resolved") throw new Error("expected identity");
    return result.identity.artifactExternalKey;
  });
}

function publication(
  precedence: 1 | 2 | 3,
  value: string,
  precision: "day" | "minute" | "millisecond",
): BlsPublicationEvidence {
  const origins = {
    1: "bls_release_header_datetime",
    2: "bls_atom_published",
    3: "bls_release_page_date",
  } as const;
  return {
    precedence,
    timestamp: {
      value,
      precision,
      timezone: precision === "day" ? "America/New_York" : "UTC",
      origin: origins[precedence],
    },
    evidenceUrl: "https://www.bls.gov/news.release/archives/cpi_09112026.htm",
  };
}

function resolvePublication(evidence: readonly BlsPublicationEvidence[]) {
  return resolveBlsPublication({
    artifactExternalKey: "bls:usdl:26-1496",
    firstSeenAt: observedAt,
    evidence,
  });
}

function measureCalendar(
  scope: string,
  result:
    | {
        readonly kind: "enumerated";
        readonly events: readonly BlsCalendarExpectation[];
        readonly malformedCount: number;
      }
    | { readonly kind: "snapshot_corrupt" },
) {
  if (result.kind !== "enumerated")
    throw new Error("expected calendar fixture");
  const decisions: BlsAuditDecision[] = result.events
    .filter(({ program }) => program === "excluded")
    .map((event, index) => ({
      decisionId: `${scope}:${String(index)}`,
      scopeKey: scope,
      reason: "NON_ALLOWLISTED_FAMILY",
      rulesetVersion: BLS_ALLOWLIST_VERSION,
      configurationFingerprint: blsAllowlistFingerprint(),
      safeOfficialReference: event.sourceUrl,
      firstObservedAt: observedAt,
      lastObservedAt: observedAt,
    }));
  const serialized = serializeBlsPollEvidence({
    schemaVersion: "bls-poll-evidence-v1",
    outcomeCounts: {
      accepted: 0,
      unchanged: 0,
      versioned: 0,
      excluded: decisions.length,
      quarantined: result.malformedCount,
    },
    auditDecisions: decisions,
  });
  return {
    scope,
    events: result.events.length,
    decisions: decisions.length,
    malformed: result.malformedCount,
    bytes: Buffer.byteLength(serialized, "utf8"),
  };
}
