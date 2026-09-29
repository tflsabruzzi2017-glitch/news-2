import type { BeaIdentityResolution, BeaReleaseEvidence } from "./types.js";

export function resolveBeaIdentity(
  evidence: BeaReleaseEvidence,
): BeaIdentityResolution {
  if (evidence.family === "excluded")
    return quarantine("NON_ALLOWLISTED_BEA_RELEASE");
  if (evidence.releaseNumberConflict)
    return quarantine("CONFLICTING_BEA_RELEASE_NUMBERS");
  if (evidence.releaseNumber !== null) {
    return {
      kind: "resolved",
      identity: {
        artifactExternalKey: `bea:release:${evidence.releaseNumber.normalized}`,
        basis: "release_number",
        normalizedReleaseNumber: evidence.releaseNumber.normalized,
        ruleVersion: "bea-identity-v1",
      },
    };
  }
  if (evidence.canonicalUrl !== null) {
    try {
      const url = new URL(evidence.canonicalUrl);
      if (
        url.protocol === "https:" &&
        url.hostname === "www.bea.gov" &&
        /^\/news\/\d{4}\/[a-z0-9-]+$/u.test(url.pathname) &&
        url.search === "" &&
        url.hash === ""
      ) {
        return {
          kind: "resolved",
          identity: {
            artifactExternalKey: `bea:page:${url.pathname}`,
            basis: "release_page",
            normalizedReleaseNumber: null,
            ruleVersion: "bea-identity-v1",
          },
        };
      }
      return quarantine("INVALID_BEA_RELEASE_PAGE_IDENTITY");
    } catch {
      return quarantine("INVALID_BEA_RELEASE_PAGE_IDENTITY");
    }
  }
  if (evidence.edition === null)
    return quarantine("MISSING_BEA_RELEASE_EDITION");
  if (evidence.referencePeriodSet.length === 0)
    return quarantine("MISSING_BEA_REFERENCE_PERIOD");
  if (evidence.multipleCompositeCandidates)
    return quarantine("BEA_COMPOSITE_IDENTITY_COLLISION");
  if (evidence.referencePeriodSet.some((period) => period.trim() === ""))
    return quarantine("AMBIGUOUS_BEA_REFERENCE_PERIOD");
  const periods = [...new Set(evidence.referencePeriodSet)].sort();
  return {
    kind: "resolved",
    identity: {
      artifactExternalKey: `bea:${evidence.family}:${periods.join("+")}:${evidence.edition}`,
      basis: "composite",
      normalizedReleaseNumber: null,
      ruleVersion: "bea-identity-v1",
    },
  };
}

function quarantine(reason: string): BeaIdentityResolution {
  return { kind: "quarantine", reasonCodes: [reason] };
}
