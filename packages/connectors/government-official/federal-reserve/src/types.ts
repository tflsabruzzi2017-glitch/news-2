import type {
  DiscoveredSourceItem,
  EvidenceValue,
  ProvenancedTimestamp,
} from "../../../../contracts/src/index.js";

export const FED_SCOPE_KEYS = [
  "press_monetary",
  "press_bcreg",
  "press_other",
  "speeches",
  "testimony",
  "fomc_calendar",
] as const;

export type FedScopeKey = (typeof FED_SCOPE_KEYS)[number];
export type FedRssScopeKey = Exclude<FedScopeKey, "fomc_calendar">;

export const FED_IDENTITY_BASES = [
  "official_identifier",
  "fomc_meeting_artifact",
  "canonical_url_fallback",
] as const;

export type FedIdentityBasis = (typeof FED_IDENTITY_BASES)[number];

export const FED_PROCESSING_OUTCOMES = [
  "accepted",
  "unchanged",
  "versioned",
  "filtered_other_announcement",
  "filtered_nonpublishable_container",
  "quarantined",
] as const;

export type FedProcessingOutcome = (typeof FED_PROCESSING_OUTCOMES)[number];

export type FedDiscoveryChannel = "rss" | "fomc_calendar" | "artifact_page";

export interface FedRssDiscoveryEvidence {
  readonly kind: "rss";
  readonly scopeKey: FedRssScopeKey;
  readonly feedUrl: string;
  readonly entryGuid: string | null;
  readonly entryLink: string;
  readonly category: string | null;
  readonly channelLanguage: string | null;
}

export interface FedCalendarDiscoveryEvidence {
  readonly kind: "fomc_calendar";
  readonly scopeKey: "fomc_calendar";
  readonly calendarUrl: string;
  readonly calendarYear: number;
  readonly officialGroupKey: string;
  readonly artifactLabel: string;
  readonly artifactUrl: string;
}

export interface FedArtifactPageEvidence {
  readonly kind: "artifact_page";
  readonly pageUrl: string;
  readonly relationshipOrigin: string;
}

export type FedDiscoveryEvidence =
  | FedRssDiscoveryEvidence
  | FedCalendarDiscoveryEvidence
  | FedArtifactPageEvidence;

export interface FedOfficialIdentifier {
  readonly namespace: string;
  readonly value: string;
  readonly origin: string;
  readonly stabilityPolicyVersion: string;
}

export interface FedIdentityCandidate {
  readonly identityBasis: FedIdentityBasis;
  readonly value: string;
  readonly origin: string;
}

declare const resolvedFedArtifactExternalKey: unique symbol;

export type ResolvedFedArtifactExternalKey = string & {
  readonly [resolvedFedArtifactExternalKey]: "resolved_fed_artifact_external_key";
};

export interface FedResolvedArtifactIdentity {
  readonly artifactExternalKey: ResolvedFedArtifactExternalKey;
  readonly identityBasis: FedIdentityBasis;
  readonly officialIdentifier: FedOfficialIdentifier | null;
  readonly resolutionRuleVersion: string;
  readonly evidenceOrigins: readonly string[];
}

export type FedArtifactRepresentationFormat =
  | "html"
  | "pdf"
  | "video"
  | "audio"
  | "other";

export interface FedArtifactRepresentation {
  readonly url: string;
  readonly format: FedArtifactRepresentationFormat;
  readonly mediaType: string | null;
  readonly role: "primary" | "alternate";
  readonly relationshipOrigin: string;
  readonly discoveredVia: FedDiscoveryChannel;
  readonly retrievalPolicy: "metadata_html_only" | "reference_only";
}

export type FedArtifactType =
  | "statement"
  | "implementation_note"
  | "summary_of_economic_projections"
  | "minutes"
  | "press_conference"
  | "monetary_policy_strategy"
  | "monetary_policy_release"
  | "banking_regulatory_policy"
  | "other_announcement"
  | "speech"
  | "testimony";

export interface FedMeetingMetadata {
  readonly meetingKey: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly meetingType: string | null;
  readonly artifactType: FedArtifactType;
  readonly officialArtifactDiscriminator: string | null;
  readonly origin: string;
}

export interface FedPublicationTimeEvidence {
  readonly kind: "publication";
  readonly timestamp: ProvenancedTimestamp;
  readonly precedence: 1 | 2 | 3;
  readonly evidenceUrl: string;
  readonly discoveredVia: FedDiscoveryChannel;
}

export interface FedUpdateTimeEvidence {
  readonly kind: "update";
  readonly timestamp: ProvenancedTimestamp;
  readonly evidenceUrl: string;
  readonly discoveredVia: FedDiscoveryChannel;
}

export interface FedRawMetadataReference {
  readonly kind: "rss_entry" | "calendar_group" | "artifact_page_metadata";
  readonly reference: string;
  readonly responseFingerprint: string | null;
}

export type FedUrlEvidenceType =
  | "canonical"
  | "og_url"
  | "final_response_url"
  | "requested_url";

export type FedUrlValidatorReason =
  | "invalid_scheme"
  | "external_host"
  | "unapproved_path"
  | "traversal"
  | "credentials"
  | "fragment"
  | "parse_failure"
  | "conflicting_evidence"
  | "missing_evidence";

export interface FedSafeUrlDiagnostic {
  readonly evidenceType: FedUrlEvidenceType;
  readonly validatorReason: FedUrlValidatorReason;
  readonly rejectedValueSha256: string | null;
  readonly hostClassification:
    | "approved_host"
    | "approved_host_unsafe_path"
    | "external_https_host"
    | "non_https"
    | "unparseable"
    | "missing";
  readonly hostSha256: string | null;
  readonly validatedRequestedUrl: string | null;
  readonly validatedFinalUrl: string | null;
}

export interface FedFilteredNonpublishableContainerDecision {
  readonly kind: "filtered_nonpublishable_container";
  readonly ruleVersion: "fed-press-conference-container-v1";
  readonly scopeKey: "fomc_calendar";
  readonly meetingKey: string;
  readonly artifactLabel: "Press Conference";
  readonly artifactType: "press_conference";
  readonly safeOfficialPageReference: string;
  readonly safeDiscoveryReference: string;
  readonly reason: "filtered_nonpublishable_container";
}

export interface FedDiscoveredArtifact
  extends Pick<
    DiscoveredSourceItem,
    | "sourceId"
    | "deliveryEndpointId"
    | "discoveryStrategy"
    | "originalLanguageEvidence"
    | "headlineEvidence"
    | "excerptEvidence"
    | "authorEvidence"
    | "observedAt"
    | "retrievedAt"
  > {
  readonly scopeKey: FedScopeKey;
  readonly artifactType: FedArtifactType;
  readonly rssCategory: string | null;
  readonly discoveryEvidence: readonly FedDiscoveryEvidence[];
  readonly officialIdentifiers: readonly FedOfficialIdentifier[];
  readonly identityCandidates: readonly FedIdentityCandidate[];
  readonly resolvedIdentity: FedResolvedArtifactIdentity | null;
  readonly representations: readonly FedArtifactRepresentation[];
  readonly meetingMetadata: FedMeetingMetadata | null;
  readonly publicationTimeEvidence: readonly FedPublicationTimeEvidence[];
  readonly publicationTimeAbsenceReason: string | null;
  readonly updateTimeEvidence: readonly FedUpdateTimeEvidence[];
  readonly rawMetadataReferences: readonly FedRawMetadataReference[];
}

export interface FedMalformedDiscoveryEntry {
  readonly index: number;
  readonly reasonCodes: readonly string[];
  readonly safeEntryFingerprint: string;
}

export type FedRssParseResult =
  | {
      readonly kind: "enumerated";
      readonly artifacts: readonly FedDiscoveredArtifact[];
      readonly malformedEntries: readonly FedMalformedDiscoveryEntry[];
      readonly responseFingerprint: string;
    }
  | {
      readonly kind: "snapshot_corrupt";
      readonly reasonCodes: readonly string[];
      readonly responseFingerprint: string;
    };

export type FedCalendarParseResult =
  | {
      readonly kind: "enumerated";
      readonly artifacts: readonly FedDiscoveredArtifact[];
      readonly malformedEntries: readonly FedMalformedDiscoveryEntry[];
      readonly outOfBoundsCount: number;
      readonly responseFingerprint: string;
    }
  | {
      readonly kind: "snapshot_corrupt";
      readonly reasonCodes: readonly string[];
      readonly responseFingerprint: string;
    };

export interface FedArtifactPageMetadata {
  readonly canonicalUrl: string;
  readonly canonicalUrlOrigin:
    | "fed_page_canonical_link"
    | "fed_page_final_response_url"
    | "fed_page_requested_url";
  readonly representations: readonly FedArtifactRepresentation[];
  readonly publicationTimeEvidence: FedPublicationTimeEvidence | null;
  readonly updateTimeEvidence: FedUpdateTimeEvidence | null;
  readonly languageEvidence: EvidenceValue<string>;
  readonly headlineEvidence: EvidenceValue<string>;
  readonly authorEvidence: EvidenceValue<string>;
  readonly ignoredExternalRepresentationCount: number;
  readonly urlWarnings: readonly FedSafeUrlDiagnostic[];
  readonly rawMetadataReference: FedRawMetadataReference;
}

export type FedArtifactPageMetadataResult =
  | ({ readonly kind: "parsed" } & FedArtifactPageMetadata)
  | {
      readonly kind: "malformed";
      readonly reasonCodes: readonly string[];
      readonly safePageFingerprint: string;
      readonly urlDiagnostics: readonly FedSafeUrlDiagnostic[];
    };

export interface FedResolvedArtifact
  extends Omit<FedDiscoveredArtifact, "resolvedIdentity"> {
  readonly resolvedIdentity: FedResolvedArtifactIdentity;
}

export type FedIdentityResolutionResult =
  | {
      readonly kind: "resolved";
      readonly artifact: FedResolvedArtifact;
    }
  | {
      readonly kind: "quarantine";
      readonly reasonCodes: readonly string[];
    };
