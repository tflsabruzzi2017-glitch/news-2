import type { FedOtherRuleEvidenceType, FedOtherRuleset } from "./config.js";
import type {
  FedResolvedArtifact,
  FedResolvedArtifactIdentity,
  ResolvedFedArtifactExternalKey,
} from "./types.js";

export interface FedOtherGovernanceEvidence {
  readonly releaseSeries: string | null;
  readonly officialCategory: string | null;
  readonly officialTitle: string | null;
  readonly officialSourcePath: string;
}

export interface FedIncludedOtherDecision {
  readonly kind: "included";
  readonly matchedRuleId: string;
  readonly matchedEvidenceType: FedOtherRuleEvidenceType;
  readonly rulesetVersion: string;
  readonly rulesetFingerprint: string;
  readonly configurationFingerprint: string;
}

export interface FedFilteredOtherDecision {
  readonly kind: "filtered_other_announcement";
  readonly filterReason: "no_approved_other_announcement_rule_match";
  readonly sourceId: string;
  readonly scopeKey: "press_other";
  readonly artifactExternalKey: ResolvedFedArtifactExternalKey;
  readonly officialUrl: string;
  readonly publicationEvidence: FedResolvedArtifact["publicationTimeEvidence"];
  readonly identityEvidence: FedResolvedArtifactIdentity;
  readonly governanceEvidence: FedOtherGovernanceEvidence;
  readonly safeRawMetadataReference: string;
  readonly rulesetVersion: string;
  readonly rulesetFingerprint: string;
  readonly configurationFingerprint: string;
}

export type FedOtherGovernanceDecision =
  | FedIncludedOtherDecision
  | FedFilteredOtherDecision;

export function evaluateFedOtherAnnouncement(input: {
  readonly artifact: FedResolvedArtifact;
  readonly evidence: FedOtherGovernanceEvidence;
  readonly ruleset: FedOtherRuleset;
  readonly configurationFingerprint: string;
}): FedOtherGovernanceDecision {
  if (input.artifact.scopeKey !== "press_other") {
    throw new Error("Fed Other governance requires the press_other scope");
  }
  const matched = input.ruleset.rules.find((rule) =>
    ruleMatches(rule.evidenceType, rule.value, input.evidence),
  );
  if (matched !== undefined) {
    return {
      kind: "included",
      matchedRuleId: matched.ruleId,
      matchedEvidenceType: matched.evidenceType,
      rulesetVersion: input.ruleset.version,
      rulesetFingerprint: input.ruleset.rulesetFingerprint,
      configurationFingerprint: input.configurationFingerprint,
    };
  }

  const primary = input.artifact.representations.find(
    ({ role }) => role === "primary",
  );
  const rawReference = input.artifact.rawMetadataReferences[0];
  if (primary === undefined || rawReference === undefined) {
    throw new Error("Fed Other decision requires official provenance evidence");
  }
  return {
    kind: "filtered_other_announcement",
    filterReason: "no_approved_other_announcement_rule_match",
    sourceId: input.artifact.sourceId,
    scopeKey: "press_other",
    artifactExternalKey: input.artifact.resolvedIdentity.artifactExternalKey,
    officialUrl: primary.url,
    publicationEvidence: input.artifact.publicationTimeEvidence,
    identityEvidence: input.artifact.resolvedIdentity,
    governanceEvidence: input.evidence,
    safeRawMetadataReference: rawReference.reference,
    rulesetVersion: input.ruleset.version,
    rulesetFingerprint: input.ruleset.rulesetFingerprint,
    configurationFingerprint: input.configurationFingerprint,
  };
}

export function shouldReconsiderFedOtherAnnouncement(
  decision: FedFilteredOtherDecision,
  current: {
    readonly rulesetFingerprint: string;
    readonly configurationFingerprint: string;
  },
): boolean {
  return (
    decision.rulesetFingerprint !== current.rulesetFingerprint ||
    decision.configurationFingerprint !== current.configurationFingerprint
  );
}

function ruleMatches(
  evidenceType: FedOtherRuleEvidenceType,
  expected: string,
  evidence: FedOtherGovernanceEvidence,
): boolean {
  switch (evidenceType) {
    case "release_series":
      return evidence.releaseSeries === expected;
    case "official_category":
      return evidence.officialCategory === expected;
    case "exact_title":
      return evidence.officialTitle === expected;
    case "anchored_title_pattern":
      return matchesAnchoredPattern(evidence.officialTitle, expected);
    case "official_source_path":
      return expected.endsWith("/")
        ? evidence.officialSourcePath.startsWith(expected)
        : evidence.officialSourcePath === expected;
  }
}

function matchesAnchoredPattern(
  title: string | null,
  expression: string,
): boolean {
  if (
    title === null ||
    !expression.startsWith("^") ||
    !expression.endsWith("$")
  ) {
    return false;
  }
  try {
    return new RegExp(expression, "u").test(title);
  } catch {
    return false;
  }
}
