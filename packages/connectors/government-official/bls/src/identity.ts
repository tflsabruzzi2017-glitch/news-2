import { isApprovedBlsUrl } from "./shared.js";
import type {
  BlsIdentityResolution,
  BlsProgramKey,
  BlsReleaseEvidence,
} from "./types.js";

export function normalizeUsdl(value: string): string | null {
  const match = /^\s*USDL[\s-]+(\d{2})\s*-\s*(\d{4})\s*$/iu.exec(value);
  const year = match?.[1];
  const sequence = match?.[2];
  return year === undefined || sequence === undefined
    ? null
    : `${year}-${sequence}`;
}

export function resolveBlsIdentity(
  evidence: BlsReleaseEvidence,
): BlsIdentityResolution {
  if (evidence.conflictingProgramEvidence) {
    return quarantine("CONFLICTING_PROGRAM_EVIDENCE");
  }
  if (evidence.program === "excluded") {
    return quarantine("NON_ALLOWLISTED_FAMILY");
  }
  const program: BlsProgramKey = evidence.program;
  const normalized = evidence.usdlEvidence.map(({ raw }) => normalizeUsdl(raw));
  if (normalized.some((value) => value === null)) {
    return quarantine("INVALID_USDL_FORMAT");
  }
  const usdlValues = [...new Set(normalized.filter((value) => value !== null))];
  if (usdlValues.length > 1) return quarantine("CONFLICTING_USDL_IDENTITIES");
  const usdl = usdlValues[0];
  if (usdl !== undefined) {
    return {
      kind: "resolved",
      identity: {
        artifactExternalKey: `bls:usdl:${usdl}`,
        basis: "usdl",
        normalizedUsdl: usdl,
        ruleVersion: "bls-identity-v1",
        evidenceOrigins: unique(
          evidence.usdlEvidence.map(({ origin }) => origin),
        ),
      },
    };
  }
  if (evidence.archiveUrl !== null) {
    const archive = archiveIdentity(evidence.archiveUrl, program);
    if (archive !== null) {
      return {
        kind: "resolved",
        identity: {
          artifactExternalKey: `bls:archive:${program}:${archive}`,
          basis: "archive_url",
          normalizedUsdl: null,
          ruleVersion: "bls-identity-v1",
          evidenceOrigins: ["bls_archive_url"],
        },
      };
    }
  }
  if (evidence.referencePeriod === null) {
    return quarantine("MISSING_REFERENCE_PERIOD");
  }
  if (!/^\d{4}-(?:\d{2}|Q[1-4])$/u.test(evidence.referencePeriod)) {
    return quarantine("MALFORMED_REFERENCE_PERIOD");
  }
  if (program === "prod2" && evidence.edition === null) {
    return quarantine("MISSING_REQUIRED_EDITION");
  }
  if (evidence.edition === null) return quarantine("MISSING_RELEASE_EDITION");
  if (evidence.multipleCompositeCandidates) {
    return quarantine("COMPOSITE_IDENTITY_COLLISION");
  }
  return {
    kind: "resolved",
    identity: {
      artifactExternalKey: `bls:${program}:${evidence.referencePeriod.toLowerCase()}:${evidence.edition}`,
      basis: "composite",
      normalizedUsdl: null,
      ruleVersion: "bls-identity-v1",
      evidenceOrigins: ["bls_official_composite_evidence"],
    },
  };
}

function archiveIdentity(url: string, program: BlsProgramKey): string | null {
  if (!isApprovedBlsUrl(url)) return null;
  const match = new RegExp(
    `^/news\\.release/archives/${program}_(\\d{8})\\.htm$`,
    "u",
  ).exec(new URL(url).pathname);
  return match?.[1] ?? null;
}

function quarantine(reason: string): BlsIdentityResolution {
  return { kind: "quarantine", reasonCodes: [reason] };
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}
