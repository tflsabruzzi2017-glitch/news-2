import type {
  CanonicalPersistenceBundle,
  EntityEvidence,
  ProviderItemIdentifier,
  SourceItem,
  SourceItemObservation,
  SourceItemVersion,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

import { hash, isApprovedBlsUrl, stableStringify } from "./shared.js";
import type { BlsRepresentation, BlsResolvedArtifact } from "./types.js";

export interface MapBlsCanonicalCandidateInput {
  readonly artifact: BlsResolvedArtifact;
  readonly firstSeenAt: UtcTimestamp;
  readonly rightsPolicySnapshotId: string;
  readonly connectorVersion: string;
}

export interface BlsArtifactMetadataRecord {
  readonly artifactExternalKey: string;
  readonly program: BlsResolvedArtifact["program"];
  readonly referencePeriod: string;
  readonly edition: BlsResolvedArtifact["edition"];
  readonly rawUsdlValues: readonly string[];
  readonly normalizedUsdl: string | null;
  readonly identityBasis: BlsResolvedArtifact["resolvedIdentity"]["basis"];
  readonly identityRuleVersion: string;
  readonly identityEvidenceOrigins: readonly string[];
  readonly publicationEvidence: BlsResolvedArtifact["publicationEvidence"];
  readonly publicationEvidenceUrl: string;
  readonly representations: readonly BlsRepresentation[];
  readonly rawMetadataReferences: readonly string[];
  readonly connectorVersion: string;
  readonly rightsPolicySnapshotId: string;
  readonly diagnosticMetadataReference: string;
}

export type BlsCanonicalMappingResult =
  | {
      readonly kind: "mapped";
      readonly sourceItem: SourceItem;
      readonly sourceItemVersion: SourceItemVersion;
      readonly observation: SourceItemObservation;
      readonly entityEvidence: readonly EntityEvidence[];
      readonly blsMetadata: BlsArtifactMetadataRecord;
      readonly representations: readonly BlsRepresentation[];
      readonly canonicalBundle: CanonicalPersistenceBundle;
    }
  | { readonly kind: "quarantine"; readonly reasonCodes: readonly string[] };

export function mapBlsCanonicalCandidate(
  input: MapBlsCanonicalCandidateInput,
): BlsCanonicalMappingResult {
  const externalKey = input.artifact.resolvedIdentity.artifactExternalKey;
  if (
    input.artifact.publication.artifactExternalKey !== externalKey ||
    input.artifact.publication.firstSeenAt !== input.firstSeenAt
  ) {
    return {
      kind: "quarantine",
      reasonCodes: ["BLS_MAPPING_EVIDENCE_MISMATCH"],
    };
  }
  if (input.rightsPolicySnapshotId.trim().length === 0) {
    return { kind: "quarantine", reasonCodes: ["MISSING_RIGHTS_POLICY"] };
  }
  if (
    input.artifact.referencePeriod === null ||
    input.artifact.headline === null
  ) {
    return {
      kind: "quarantine",
      reasonCodes: ["INCOMPLETE_BLS_ARTIFACT_EVIDENCE"],
    };
  }
  const primary = selectPrimaryRepresentation(input.artifact.representations);
  if (primary === null) {
    return {
      kind: "quarantine",
      reasonCodes: ["MISSING_OFFICIAL_PRIMARY_URL"],
    };
  }

  const stableContent = {
    artifactExternalKey: externalKey,
    sourceUrl: primary.url,
    publishedAt: input.artifact.publication.publishedAt,
    originalLanguage: input.artifact.originalLanguage,
    headline: input.artifact.headline,
    program: input.artifact.program,
    referencePeriod: input.artifact.referencePeriod,
    edition: input.artifact.edition,
    representations: input.artifact.representations,
  };
  const contentFingerprint = hash(stableStringify(stableContent));
  const sourceItemId = `bls_${hexHash(externalKey)}`;
  const sourceItemVersionId = `blsv_${hexHash(
    `${sourceItemId}|${contentFingerprint}`,
  )}`;
  const diagnosticMetadataReference = `raw:bls:resolved:${hash(
    stableStringify(input.artifact.rawMetadataReferences),
  )}`;
  const observationId = `blso_${hexHash(
    `${sourceItemVersionId}|${input.artifact.retrievedAt}|${primary.url}`,
  )}`;
  const providerItemIdentifiers = providerIdentifiers(input.artifact);
  const entityEvidence: readonly EntityEvidence[] = [
    {
      kind: "organization",
      namespace: "us_government_agency",
      value: "bureau_of_labor_statistics",
      label: "U.S. Bureau of Labor Statistics",
    },
  ];
  const sourceItem: SourceItem = {
    sourceItemId,
    sourceId: "bls",
    deliverySourceReferences: unique([
      `bls_program:${input.artifact.program}`,
      ...input.artifact.rawMetadataReferences,
    ]),
    providerItemIdentifiers,
    canonicalExternalId: externalKey,
    sourceUrl: primary.url,
    publishedAt: input.artifact.publication.publishedAt,
    updatedAt: null,
    effectiveAt: null,
    firstSeenAt: input.firstSeenAt,
    retrievedAt: input.artifact.retrievedAt,
    originalLanguage: input.artifact.originalLanguage,
    headline: input.artifact.headline,
    headlineOrigin: "bls_release_page_heading",
    excerpt: null,
    author: null,
    correctionState: "none",
    rightsPolicySnapshotId: input.rightsPolicySnapshotId,
    contentFingerprint,
    canonicalUrlFingerprint: hash(primary.url),
    processingState: "accepted",
    currentVersionId: sourceItemVersionId,
  };
  const sourceItemVersion: SourceItemVersion = {
    sourceItemVersionId,
    sourceItemId,
    versionNumber: 1,
    createdAt: input.artifact.retrievedAt,
    publishedAt: input.artifact.publication.publishedAt,
    updatedAt: null,
    effectiveAt: null,
    originalLanguage: input.artifact.originalLanguage,
    headline: input.artifact.headline,
    headlineOrigin: sourceItem.headlineOrigin,
    excerpt: null,
    author: null,
    correctionState: "none",
    contentFingerprint,
  };
  const observation: SourceItemObservation = {
    observationId,
    sourceItemId,
    sourceItemVersionId,
    deliveryEndpointId: `bls_release_page_${input.artifact.program}`,
    providerItemId:
      input.artifact.resolvedIdentity.normalizedUsdl ?? externalKey,
    retrievedAt: input.artifact.retrievedAt,
    httpStatus: null,
    contentFingerprint,
    diagnosticMetadataReference,
  };
  const blsMetadata: BlsArtifactMetadataRecord = {
    artifactExternalKey: externalKey,
    program: input.artifact.program,
    referencePeriod: input.artifact.referencePeriod,
    edition: input.artifact.edition,
    rawUsdlValues: input.artifact.usdlEvidence.map(({ raw }) => raw),
    normalizedUsdl: input.artifact.resolvedIdentity.normalizedUsdl,
    identityBasis: input.artifact.resolvedIdentity.basis,
    identityRuleVersion: input.artifact.resolvedIdentity.ruleVersion,
    identityEvidenceOrigins: input.artifact.resolvedIdentity.evidenceOrigins,
    publicationEvidence: input.artifact.publicationEvidence,
    publicationEvidenceUrl: input.artifact.publication.evidenceUrl,
    representations: input.artifact.representations,
    rawMetadataReferences: input.artifact.rawMetadataReferences,
    connectorVersion: input.connectorVersion,
    rightsPolicySnapshotId: input.rightsPolicySnapshotId,
    diagnosticMetadataReference,
  };
  const canonicalBundle: CanonicalPersistenceBundle = {
    sourceItem,
    sourceItemVersion,
    observation,
    entityEvidence,
    providerMetadataReference: diagnosticMetadataReference,
  };
  return {
    kind: "mapped",
    sourceItem,
    sourceItemVersion,
    observation,
    entityEvidence,
    blsMetadata,
    representations: input.artifact.representations,
    canonicalBundle,
  };
}

function selectPrimaryRepresentation(
  representations: readonly BlsRepresentation[],
): BlsRepresentation | null {
  const selected =
    representations.find(
      ({ format, identityAuthority }) => format === "html" && identityAuthority,
    ) ??
    representations.find(
      ({ role, format }) => role === "primary" && format === "html",
    );
  return selected !== undefined && isApprovedBlsUrl(selected.url)
    ? selected
    : null;
}

function providerIdentifiers(
  artifact: BlsResolvedArtifact,
): readonly ProviderItemIdentifier[] {
  const values: ProviderItemIdentifier[] = [
    {
      namespace: "bls_artifact_external_key",
      value: artifact.resolvedIdentity.artifactExternalKey,
    },
  ];
  if (artifact.resolvedIdentity.normalizedUsdl !== null) {
    values.push({
      namespace: "bls_usdl",
      value: artifact.resolvedIdentity.normalizedUsdl,
    });
  }
  return values;
}

function hexHash(value: string): string {
  return hash(value).replace(/^sha256:/u, "");
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}
