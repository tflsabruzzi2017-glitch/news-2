import type {
  ProvenancedTimestamp,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

export const BLS_PROGRAM_KEYS = [
  "empsit",
  "cpi",
  "ppi",
  "jolts",
  "eci",
  "prod2",
  "ximpim",
] as const;

export type BlsProgramKey = (typeof BLS_PROGRAM_KEYS)[number];
export type BlsProgramClassification = BlsProgramKey | "excluded";
export type BlsReleaseEdition = "standard" | "preliminary" | "revised";

export interface BlsUsdlEvidence {
  readonly raw: string;
  readonly normalized?: string;
  readonly origin: string;
}

export interface BlsPublicationEvidence {
  readonly precedence: 1 | 2 | 3;
  readonly timestamp: ProvenancedTimestamp;
  readonly evidenceUrl: string;
}

export interface BlsRepresentation {
  readonly url: string;
  readonly format: "html" | "pdf" | "other";
  readonly role: "primary" | "alternate";
  readonly origin: string;
  readonly identityAuthority: boolean;
  readonly retrievalPolicy: "metadata_html_only" | "reference_only";
}

export interface BlsIdentityEvidence {
  readonly kind: "atom_id" | "archive_url" | "current_url" | "usdl";
  readonly value: string;
  readonly origin: string;
  readonly identityAuthority: boolean;
}

export interface BlsReleaseEvidence {
  readonly program: BlsProgramClassification;
  readonly discoveredProgram: string;
  readonly referencePeriod: string | null;
  readonly edition: BlsReleaseEdition | null;
  readonly usdlEvidence: readonly BlsUsdlEvidence[];
  readonly archiveUrl: string | null;
  readonly currentUrl: string | null;
  readonly headline: string | null;
  readonly retrievedAt: UtcTimestamp;
  readonly multipleCompositeCandidates: boolean;
  readonly conflictingProgramEvidence: boolean;
  readonly publicationEvidence?: readonly BlsPublicationEvidence[];
  readonly representations?: readonly BlsRepresentation[];
  readonly originalLanguage?: string | null;
  readonly rawMetadataReferences?: readonly string[];
}

export type BlsIdentityBasis = "usdl" | "archive_url" | "composite";

export interface BlsResolvedIdentity {
  readonly artifactExternalKey: string;
  readonly basis: BlsIdentityBasis;
  readonly normalizedUsdl: string | null;
  readonly ruleVersion: "bls-identity-v1";
  readonly evidenceOrigins: readonly string[];
}

export type BlsIdentityResolution =
  | { readonly kind: "resolved"; readonly identity: BlsResolvedIdentity }
  | { readonly kind: "quarantine"; readonly reasonCodes: readonly string[] };

export interface BlsResolvedPublication {
  readonly artifactExternalKey: string;
  readonly publishedAt: ProvenancedTimestamp;
  readonly firstSeenAt: UtcTimestamp;
  readonly evidenceUrl: string;
}

export type BlsPublicationResolution =
  | ({ readonly kind: "resolved" } & BlsResolvedPublication)
  | { readonly kind: "quarantine"; readonly reasonCodes: readonly string[] };

export interface BlsResolvedArtifact extends BlsReleaseEvidence {
  readonly program: BlsProgramKey;
  readonly edition: BlsReleaseEdition;
  readonly publicationEvidence: readonly BlsPublicationEvidence[];
  readonly representations: readonly BlsRepresentation[];
  readonly originalLanguage: string | null;
  readonly rawMetadataReferences: readonly string[];
  readonly resolvedIdentity: BlsResolvedIdentity;
  readonly publication: BlsResolvedPublication;
}

export interface BlsAtomItem {
  readonly program: BlsProgramKey;
  readonly atomId: string;
  readonly headline: string;
  readonly summary: string | null;
  readonly archiveUrl: string;
  readonly publicationEvidence: ProvenancedTimestamp;
  readonly observedAt: UtcTimestamp;
  readonly retrievedAt: UtcTimestamp;
  readonly identityEvidence: readonly BlsIdentityEvidence[];
  readonly rawMetadataReference: string;
}

export interface BlsMalformedItem {
  readonly index: number;
  readonly reasonCodes: readonly string[];
  readonly safeItemFingerprint: string;
}

export type BlsAtomParseResult =
  | {
      readonly kind: "enumerated";
      readonly feed: {
        readonly id: string;
        readonly title: string;
        readonly namespace: "http://www.w3.org/2005/Atom";
      };
      readonly items: readonly BlsAtomItem[];
      readonly malformedItems: readonly BlsMalformedItem[];
      readonly responseFingerprint: string;
    }
  | {
      readonly kind: "snapshot_corrupt";
      readonly reasonCodes: readonly string[];
      readonly responseFingerprint: string;
    };

export interface BlsCalendarExpectation {
  readonly uid: string | null;
  readonly program: BlsProgramClassification;
  readonly label: string;
  readonly referencePeriod: string | null;
  readonly edition: BlsReleaseEdition | null;
  readonly scheduledFor: ProvenancedTimestamp;
  readonly publishedAt: null;
  readonly artifactExternalKey: null;
  readonly sourceUrl: string;
}
