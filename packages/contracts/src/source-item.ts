export const SOURCE_ITEM_CONTRACT_VERSION = 1 as const;

export type UtcTimestamp = string;

export type TimestampPrecision =
  | "millisecond"
  | "second"
  | "minute"
  | "hour"
  | "day";

export interface ProvenancedTimestamp {
  readonly value: string;
  readonly precision: TimestampPrecision;
  readonly timezone: string;
  readonly origin: string;
}

export interface ProviderItemIdentifier {
  readonly namespace: string;
  readonly value: string;
}

export type CorrectionState = "none" | "corrected" | "retracted";

export type SourceItemProcessingState = "accepted" | "quarantined" | "filtered";

export interface SourceItem {
  readonly sourceItemId: string;
  readonly sourceId: string;
  readonly deliverySourceReferences: readonly string[];
  readonly providerItemIdentifiers: readonly ProviderItemIdentifier[];
  readonly canonicalExternalId: string | null;
  readonly sourceUrl: string;
  readonly publishedAt: ProvenancedTimestamp | null;
  readonly updatedAt: ProvenancedTimestamp | null;
  readonly effectiveAt: ProvenancedTimestamp | null;
  readonly firstSeenAt: UtcTimestamp;
  readonly retrievedAt: UtcTimestamp;
  readonly originalLanguage: string | null;
  readonly headline: string | null;
  readonly headlineOrigin: string | null;
  readonly excerpt: string | null;
  readonly author: string | null;
  readonly correctionState: CorrectionState;
  readonly rightsPolicySnapshotId: string;
  readonly contentFingerprint: string;
  readonly canonicalUrlFingerprint: string;
  readonly processingState: SourceItemProcessingState;
  readonly currentVersionId: string;
}

export interface SourceItemVersion {
  readonly sourceItemVersionId: string;
  readonly sourceItemId: string;
  readonly versionNumber: number;
  readonly createdAt: UtcTimestamp;
  readonly publishedAt: ProvenancedTimestamp | null;
  readonly updatedAt: ProvenancedTimestamp | null;
  readonly effectiveAt: ProvenancedTimestamp | null;
  readonly originalLanguage: string | null;
  readonly headline: string | null;
  readonly headlineOrigin: string | null;
  readonly excerpt: string | null;
  readonly author: string | null;
  readonly correctionState: CorrectionState;
  readonly contentFingerprint: string;
}

export interface SourceItemObservation {
  readonly observationId: string;
  readonly sourceItemId: string;
  readonly sourceItemVersionId: string | null;
  readonly deliveryEndpointId: string;
  readonly providerItemId: string | null;
  readonly retrievedAt: UtcTimestamp;
  readonly httpStatus: number | null;
  readonly contentFingerprint: string | null;
  readonly diagnosticMetadataReference: string | null;
}

export interface EntityEvidence {
  readonly kind: string;
  readonly namespace: string;
  readonly value: string;
  readonly label?: string;
}

export interface CanonicalPersistenceBundle {
  readonly sourceItem: SourceItem;
  readonly sourceItemVersion: SourceItemVersion;
  readonly observation: SourceItemObservation;
  readonly entityEvidence: readonly EntityEvidence[];
  readonly providerMetadataReference: string | null;
}
