import type {
  CanonicalPersistenceBundle,
  EntityEvidence,
  ProviderItemIdentifier,
  SourceItem,
  SourceItemObservation,
  SourceItemVersion,
} from "../../../../contracts/src/index.js";

import { hash, stableStringify } from "./shared.js";
import type { BeaRepresentation, BeaResolvedArtifact } from "./types.js";

export interface BeaArtifactMetadataRecord {
  readonly artifactExternalKey: string;
  readonly family: BeaResolvedArtifact["family"];
  readonly edition: BeaResolvedArtifact["edition"];
  readonly referencePeriodSet: readonly string[];
  readonly releaseNumber: string | null;
  readonly censusReleaseNumber: string | null;
  readonly combinedComponents: readonly string[];
  readonly ingestionOwner: "bea";
  readonly jointReleaseOwnerV1: "bea" | null;
  readonly officialPublishers: readonly BeaResolvedArtifact["officialPublishers"][number][];
  readonly identityBasis: BeaResolvedArtifact["resolvedIdentity"]["basis"];
  readonly identityRuleVersion: "bea-identity-v1";
  readonly publicationEvidence: BeaResolvedArtifact["publicationEvidence"];
  readonly representations: readonly BeaRepresentation[];
  readonly rawMetadataReferences: readonly string[];
  readonly connectorVersion: string;
  readonly rightsPolicySnapshotId: string;
}

export type BeaCanonicalMappingResult =
  | {
      readonly kind: "mapped";
      readonly sourceItem: SourceItem;
      readonly sourceItemVersion: SourceItemVersion;
      readonly observation: SourceItemObservation;
      readonly entityEvidence: readonly EntityEvidence[];
      readonly beaMetadata: BeaArtifactMetadataRecord;
      readonly canonicalBundle: CanonicalPersistenceBundle;
    }
  | { readonly kind: "quarantine"; readonly reasonCodes: readonly string[] };

export function mapBeaCanonicalCandidate(input: {
  readonly artifact: BeaResolvedArtifact;
  readonly firstSeenAt: string;
  readonly rightsPolicySnapshotId: string;
  readonly connectorVersion: string;
}): BeaCanonicalMappingResult {
  const artifact = input.artifact;
  if (
    artifact.publication.artifactExternalKey !==
      artifact.resolvedIdentity.artifactExternalKey ||
    artifact.publication.firstSeenAt !== input.firstSeenAt
  ) {
    return {
      kind: "quarantine",
      reasonCodes: ["BEA_MAPPING_EVIDENCE_MISMATCH"],
    };
  }
  if (input.rightsPolicySnapshotId.trim() === "")
    return { kind: "quarantine", reasonCodes: ["MISSING_RIGHTS_POLICY"] };
  const primary = artifact.representations.find(
    ({ format, role }) => format === "html" && role === "primary",
  );
  if (primary === undefined)
    return {
      kind: "quarantine",
      reasonCodes: ["MISSING_BEA_PRIMARY_REPRESENTATION"],
    };
  const stableContent = {
    artifactExternalKey: artifact.resolvedIdentity.artifactExternalKey,
    sourceUrl: primary.url,
    publishedAt: artifact.publication.publishedAt,
    headline: artifact.headline,
    family: artifact.family,
    edition: artifact.edition,
    referencePeriodSet: artifact.referencePeriodSet,
    combinedComponents: artifact.combinedComponents,
    officialPublishers: artifact.officialPublishers,
    representations: artifact.representations,
  };
  const contentFingerprint = hash(stableStringify(stableContent));
  const sourceItemId = `bea_${hex(artifact.resolvedIdentity.artifactExternalKey)}`;
  const versionId = `beav_${hex(`${sourceItemId}|${contentFingerprint}`)}`;
  const observationId = `beao_${hex(`${versionId}|${artifact.retrievedAt}|${primary.url}`)}`;
  const identifiers: ProviderItemIdentifier[] = [
    {
      namespace: "bea_artifact_external_key",
      value: artifact.resolvedIdentity.artifactExternalKey,
    },
  ];
  if (artifact.releaseNumber !== null)
    identifiers.push({
      namespace: "bea_release_number",
      value: artifact.releaseNumber.normalized,
    });
  if (artifact.censusReleaseNumber !== null)
    identifiers.push({
      namespace: "census_release_number",
      value: artifact.censusReleaseNumber.normalized,
    });
  const entityEvidence: EntityEvidence[] = [
    {
      kind: "organization",
      namespace: "us_government_agency",
      value: "bea",
      label: "BEA",
    },
  ];
  if (artifact.officialPublishers.includes("census"))
    entityEvidence.push({
      kind: "organization",
      namespace: "us_government_agency",
      value: "census_bureau",
      label: "U.S. Census Bureau",
    });
  const sourceItem: SourceItem = {
    sourceItemId,
    sourceId: "bea",
    deliverySourceReferences: artifact.rawMetadataReferences,
    providerItemIdentifiers: identifiers,
    canonicalExternalId: artifact.resolvedIdentity.artifactExternalKey,
    sourceUrl: primary.url,
    publishedAt: artifact.publication.publishedAt,
    updatedAt: artifact.correction.correctedAt,
    effectiveAt: null,
    firstSeenAt: input.firstSeenAt,
    retrievedAt: artifact.retrievedAt,
    originalLanguage: artifact.originalLanguage,
    headline: artifact.headline,
    headlineOrigin: "bea_release_page_heading",
    excerpt: null,
    author: null,
    correctionState: artifact.correction.correctionState,
    rightsPolicySnapshotId: input.rightsPolicySnapshotId,
    contentFingerprint,
    canonicalUrlFingerprint: hash(primary.url),
    processingState: "accepted",
    currentVersionId: versionId,
  };
  const sourceItemVersion: SourceItemVersion = {
    sourceItemVersionId: versionId,
    sourceItemId,
    versionNumber: 1,
    createdAt: artifact.retrievedAt,
    publishedAt: artifact.publication.publishedAt,
    updatedAt: artifact.correction.correctedAt,
    effectiveAt: null,
    originalLanguage: artifact.originalLanguage,
    headline: artifact.headline,
    headlineOrigin: sourceItem.headlineOrigin,
    excerpt: null,
    author: null,
    correctionState: artifact.correction.correctionState,
    contentFingerprint,
  };
  const observation: SourceItemObservation = {
    observationId,
    sourceItemId,
    sourceItemVersionId: versionId,
    deliveryEndpointId: "bea_release_page",
    providerItemId:
      artifact.releaseNumber?.normalized ??
      artifact.resolvedIdentity.artifactExternalKey,
    retrievedAt: artifact.retrievedAt,
    httpStatus: null,
    contentFingerprint,
    diagnosticMetadataReference: `raw:bea:${hash(stableStringify(artifact.rawMetadataReferences))}`,
  };
  const trade = artifact.family.startsWith("international_trade_");
  const beaMetadata: BeaArtifactMetadataRecord = {
    artifactExternalKey: artifact.resolvedIdentity.artifactExternalKey,
    family: artifact.family,
    edition: artifact.edition,
    referencePeriodSet: artifact.referencePeriodSet,
    releaseNumber: artifact.releaseNumber?.normalized ?? null,
    censusReleaseNumber: artifact.censusReleaseNumber?.normalized ?? null,
    combinedComponents: artifact.combinedComponents,
    ingestionOwner: "bea",
    jointReleaseOwnerV1: trade ? "bea" : null,
    officialPublishers: artifact.officialPublishers,
    identityBasis: artifact.resolvedIdentity.basis,
    identityRuleVersion: artifact.resolvedIdentity.ruleVersion,
    publicationEvidence: artifact.publicationEvidence,
    representations: artifact.representations,
    rawMetadataReferences: artifact.rawMetadataReferences,
    connectorVersion: input.connectorVersion,
    rightsPolicySnapshotId: input.rightsPolicySnapshotId,
  };
  const canonicalBundle: CanonicalPersistenceBundle = {
    sourceItem,
    sourceItemVersion,
    observation,
    entityEvidence,
    providerMetadataReference: observation.diagnosticMetadataReference,
  };
  return {
    kind: "mapped",
    sourceItem,
    sourceItemVersion,
    observation,
    entityEvidence,
    beaMetadata,
    canonicalBundle,
  };
}

function hex(value: string): string {
  return hash(value).replace(/^sha256:/u, "");
}
