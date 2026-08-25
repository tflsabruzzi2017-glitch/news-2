import { createHash } from "node:crypto";

import type {
  CanonicalPersistenceBundle,
  EntityEvidence,
  ProviderItemIdentifier,
  SourceItem,
  SourceItemObservation,
  SourceItemVersion,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

import type {
  FedArtifactRepresentation,
  FedMeetingMetadata,
  FedOfficialIdentifier,
  FedResolvedArtifact,
  ResolvedFedArtifactExternalKey,
} from "./types.js";
import type {
  FedUpdateResolutionResult,
  ResolvedFedPublication,
} from "./time-evidence.js";

export interface FedDiscoveryReceiptEvidence {
  readonly receiptId: string;
  readonly sourceId: string;
  readonly artifactExternalKey: ResolvedFedArtifactExternalKey;
  readonly firstObservedAt: UtcTimestamp;
}

export interface MapFedArtifactInput {
  readonly artifact: FedResolvedArtifact;
  readonly publication: ResolvedFedPublication;
  readonly update: Extract<
    FedUpdateResolutionResult,
    { readonly kind: "resolved" }
  >;
  readonly discoveryReceipt: FedDiscoveryReceiptEvidence;
  readonly rightsPolicySnapshotId: string;
  readonly connectorVersion: string;
}

export interface FedArtifactMetadataRecord {
  readonly artifactExternalKey: ResolvedFedArtifactExternalKey;
  readonly identityBasis: FedResolvedArtifact["resolvedIdentity"]["identityBasis"];
  readonly identityResolutionVersion: string;
  readonly identityEvidenceOrigins: readonly string[];
  readonly officialIdentifiers: readonly FedOfficialIdentifier[];
  readonly artifactType: FedResolvedArtifact["artifactType"];
  readonly meetingMetadata: FedMeetingMetadata | null;
  readonly officialCategory: string | null;
  readonly publicationEvidence: FedResolvedArtifact["publicationTimeEvidence"];
  readonly updateEvidence: FedResolvedArtifact["updateTimeEvidence"];
  readonly rawMetadataReferences: FedResolvedArtifact["rawMetadataReferences"];
  readonly deliveryEndpointId: string;
  readonly discoveryStrategy: string;
  readonly connectorVersion: string;
  readonly rightsPolicySnapshotId: string;
  readonly diagnosticMetadataReference: string;
}

export type FedArtifactMappingResult =
  | {
      readonly kind: "mapped";
      readonly artifact: FedResolvedArtifact;
      readonly sourceItem: SourceItem;
      readonly sourceItemVersion: SourceItemVersion;
      readonly observation: SourceItemObservation;
      readonly entityEvidence: readonly EntityEvidence[];
      readonly fedMetadata: FedArtifactMetadataRecord;
      readonly representations: readonly FedArtifactRepresentation[];
      readonly canonicalBundle: CanonicalPersistenceBundle;
    }
  | {
      readonly kind: "quarantine";
      readonly reasonCodes: readonly string[];
    };

export function mapFedArtifact(
  input: MapFedArtifactInput,
): FedArtifactMappingResult {
  const externalKey = input.artifact.resolvedIdentity.artifactExternalKey;
  if (
    input.discoveryReceipt.sourceId !== input.artifact.sourceId ||
    input.discoveryReceipt.artifactExternalKey !== externalKey ||
    input.publication.artifactExternalKey !== externalKey ||
    input.publication.firstSeenAt !== input.discoveryReceipt.firstObservedAt
  ) {
    return {
      kind: "quarantine",
      reasonCodes: ["FED_MAPPING_EVIDENCE_MISMATCH"],
    };
  }
  if (input.rightsPolicySnapshotId.trim().length === 0) {
    return { kind: "quarantine", reasonCodes: ["MISSING_RIGHTS_POLICY"] };
  }
  const primary = input.artifact.representations.find(
    ({ role }) => role === "primary",
  );
  if (primary === undefined || !isApprovedFedUrl(primary.url)) {
    return {
      kind: "quarantine",
      reasonCodes: ["MISSING_OFFICIAL_PRIMARY_URL"],
    };
  }

  const sourceItemId = `fed_${hash(externalKey)}`;
  const originalLanguage = presentValue(
    input.artifact.originalLanguageEvidence,
  );
  const headline = presentValue(input.artifact.headlineEvidence);
  const excerpt = presentValue(input.artifact.excerptEvidence);
  const author = presentValue(input.artifact.authorEvidence);
  const stableContent = {
    artifactExternalKey: externalKey,
    sourceUrl: primary.url,
    publishedAt: input.publication.publishedAt,
    updatedAt: input.update.updatedAt,
    originalLanguage,
    headline,
    excerpt,
    author,
    officialIdentifiers: input.artifact.officialIdentifiers,
    artifactType: input.artifact.artifactType,
    meetingMetadata: input.artifact.meetingMetadata,
    officialCategory: input.artifact.rssCategory,
    representations: input.artifact.representations,
  };
  const contentFingerprint = fingerprint(stableContent);
  const sourceItemVersionId = `fedv_${hash(`${sourceItemId}|${contentFingerprint}`)}`;
  const observationId = `fedo_${hash(
    `${sourceItemVersionId}|${input.artifact.retrievedAt}|${input.artifact.deliveryEndpointId}`,
  )}`;
  const diagnosticMetadataReference = `raw:fed:resolved:${hash(
    stableStringify(input.artifact.rawMetadataReferences),
  )}`;
  const providerItemIdentifiers = createProviderIdentifiers(input.artifact);
  const entityEvidence = createEntityEvidence(input.artifact, author);
  const sourceItem: SourceItem = {
    sourceItemId,
    sourceId: input.artifact.sourceId,
    deliverySourceReferences: unique([
      input.artifact.deliveryEndpointId,
      input.artifact.discoveryStrategy,
      ...input.artifact.discoveryEvidence.map(({ kind }) => `fed:${kind}`),
    ]),
    providerItemIdentifiers,
    canonicalExternalId: externalKey,
    sourceUrl: primary.url,
    publishedAt: input.publication.publishedAt,
    updatedAt: input.update.updatedAt,
    effectiveAt: null,
    firstSeenAt: input.discoveryReceipt.firstObservedAt,
    retrievedAt: input.artifact.retrievedAt,
    originalLanguage,
    headline,
    headlineOrigin:
      input.artifact.headlineEvidence.kind === "present"
        ? input.artifact.headlineEvidence.origin
        : null,
    excerpt,
    author,
    correctionState: "none",
    rightsPolicySnapshotId: input.rightsPolicySnapshotId,
    contentFingerprint,
    canonicalUrlFingerprint: fingerprint(primary.url),
    processingState: "accepted",
    currentVersionId: sourceItemVersionId,
  };
  const sourceItemVersion: SourceItemVersion = {
    sourceItemVersionId,
    sourceItemId,
    versionNumber: 1,
    createdAt: input.artifact.retrievedAt,
    publishedAt: input.publication.publishedAt,
    updatedAt: input.update.updatedAt,
    effectiveAt: null,
    originalLanguage,
    headline,
    headlineOrigin: sourceItem.headlineOrigin,
    excerpt,
    author,
    correctionState: "none",
    contentFingerprint,
  };
  const observation: SourceItemObservation = {
    observationId,
    sourceItemId,
    sourceItemVersionId,
    deliveryEndpointId: input.artifact.deliveryEndpointId,
    providerItemId:
      input.artifact.resolvedIdentity.officialIdentifier?.value ?? externalKey,
    retrievedAt: input.artifact.retrievedAt,
    httpStatus: 200,
    contentFingerprint,
    diagnosticMetadataReference,
  };
  const fedMetadata: FedArtifactMetadataRecord = {
    artifactExternalKey: externalKey,
    identityBasis: input.artifact.resolvedIdentity.identityBasis,
    identityResolutionVersion:
      input.artifact.resolvedIdentity.resolutionRuleVersion,
    identityEvidenceOrigins: input.artifact.resolvedIdentity.evidenceOrigins,
    officialIdentifiers: input.artifact.officialIdentifiers,
    artifactType: input.artifact.artifactType,
    meetingMetadata: input.artifact.meetingMetadata,
    officialCategory: input.artifact.rssCategory,
    publicationEvidence: input.artifact.publicationTimeEvidence,
    updateEvidence: input.artifact.updateTimeEvidence,
    rawMetadataReferences: input.artifact.rawMetadataReferences,
    deliveryEndpointId: input.artifact.deliveryEndpointId,
    discoveryStrategy: input.artifact.discoveryStrategy,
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
    artifact: input.artifact,
    sourceItem,
    sourceItemVersion,
    observation,
    entityEvidence,
    fedMetadata,
    representations: input.artifact.representations,
    canonicalBundle,
  };
}

function createProviderIdentifiers(
  artifact: FedResolvedArtifact,
): readonly ProviderItemIdentifier[] {
  return [
    {
      namespace: "federal_reserve_artifact_external_key",
      value: artifact.resolvedIdentity.artifactExternalKey,
    },
    ...artifact.officialIdentifiers.map(({ namespace, value }) => ({
      namespace,
      value,
    })),
  ];
}

function createEntityEvidence(
  artifact: FedResolvedArtifact,
  author: string | null,
): readonly EntityEvidence[] {
  const evidence: EntityEvidence[] = [
    {
      kind: "organization",
      namespace: "federal_reserve_organization",
      value: "federal_reserve_board",
      label: "Board of Governors of the Federal Reserve System",
    },
  ];
  if (artifact.meetingMetadata !== null) {
    evidence.push({
      kind: "organization",
      namespace: "federal_reserve_organization",
      value: "fomc",
      label: "Federal Open Market Committee",
    });
  }
  if (
    author !== null &&
    (artifact.artifactType === "speech" ||
      artifact.artifactType === "testimony")
  ) {
    evidence.push({
      kind: "person",
      namespace: "federal_reserve_speaker_name",
      value: author,
      label: author,
    });
  }
  return evidence;
}

function presentValue<T>(
  evidence:
    | { readonly kind: "present"; readonly value: T; readonly origin: string }
    | { readonly kind: "absent"; readonly reason: string },
): T | null {
  return evidence.kind === "present" ? evidence.value : null;
}

function isApprovedFedUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" && url.hostname === "www.federalreserve.gov"
    );
  } catch {
    return false;
  }
}

function fingerprint(value: unknown): string {
  return `sha256:${hash(stableStringify(value))}`;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Readonly<Record<string, unknown>>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(",")}}`;
  }
  return value === undefined ? "undefined" : JSON.stringify(value);
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
