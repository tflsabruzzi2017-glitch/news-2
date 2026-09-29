import type {
  ProvenancedTimestamp,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

export const BEA_FAMILIES = [
  "gdp_advance",
  "gdp_second",
  "gdp_third",
  "personal_income_outlays",
  "international_trade_monthly",
  "international_trade_annual_revision",
] as const;

export type BeaFamily = (typeof BEA_FAMILIES)[number];
export type BeaFamilyClassification = BeaFamily | "excluded";
export type BeaEdition =
  | "advance"
  | "second"
  | "third"
  | "standard"
  | "annual_revision";
export type BeaPublisher = "bea" | "census";

export interface BeaReleaseNumberEvidence {
  readonly raw: string;
  readonly normalized: string;
  readonly origin: string;
}

export interface BeaPublicationEvidence {
  readonly precedence: 1 | 2 | 3;
  readonly timestamp: ProvenancedTimestamp;
  readonly evidenceUrl: string;
}

export interface BeaRepresentation {
  readonly url: string;
  readonly format: "html" | "pdf";
  readonly role: "primary" | "alternate";
  readonly origin: string;
  readonly retrievalPolicy: "metadata_html_only" | "reference_only";
}

export interface BeaReleaseEvidence {
  readonly family: BeaFamilyClassification;
  readonly edition: BeaEdition | null;
  readonly referencePeriodSet: readonly string[];
  readonly releaseNumber: BeaReleaseNumberEvidence | null;
  readonly releaseNumberConflict: boolean;
  readonly canonicalUrl: string | null;
  readonly multipleCompositeCandidates: boolean;
  readonly headline: string | null;
  readonly retrievedAt: UtcTimestamp;
}

export interface BeaReleasePage extends BeaReleaseEvidence {
  readonly family: BeaFamily;
  readonly edition: BeaEdition;
  readonly canonicalUrl: string;
  readonly headline: string;
  readonly censusReleaseNumber: BeaReleaseNumberEvidence | null;
  readonly combinedComponents: readonly string[];
  readonly officialPublishers: readonly BeaPublisher[];
  readonly publicationEvidence: readonly BeaPublicationEvidence[];
  readonly pagePublishedEvidence: BeaPublicationEvidence | null;
  readonly representations: readonly BeaRepresentation[];
  readonly rawMetadataReferences: readonly string[];
  readonly originalLanguage: "en";
  readonly correction: {
    readonly correctionState: "none" | "corrected";
    readonly correctedAt: ProvenancedTimestamp | null;
    readonly evidence: string | null;
  };
}

export interface BeaRssItem {
  readonly index: number;
  readonly providerName: string;
  readonly dbId: string | null;
  readonly headline: string;
  readonly rawLink: string;
  readonly link: string;
  readonly guid: {
    readonly value: string;
    readonly isPermaLink: boolean;
    readonly identityAuthority: false;
  };
  readonly description: string | null;
  readonly referencePeriod: string | null;
  readonly vintage: string | null;
  readonly pdfUrl: string | null;
  readonly publicationEvidence: BeaPublicationEvidence;
  readonly observedAt: UtcTimestamp;
  readonly retrievedAt: UtcTimestamp;
  readonly rawMetadataReference: string;
}

export type BeaRssParseResult =
  | {
      readonly kind: "enumerated";
      readonly feed: {
        readonly rssVersion: "2.0";
        readonly title: string;
        readonly language: string | null;
      };
      readonly items: readonly BeaRssItem[];
      readonly malformedItems: readonly {
        readonly index: number;
        readonly reasonCodes: readonly string[];
        readonly safeItemFingerprint: string;
      }[];
      readonly responseFingerprint: string;
    }
  | {
      readonly kind: "snapshot_corrupt";
      readonly reasonCodes: readonly string[];
      readonly responseFingerprint: string;
    };

export type BeaIdentityBasis = "release_number" | "release_page" | "composite";
export interface BeaResolvedIdentity {
  readonly artifactExternalKey: string;
  readonly basis: BeaIdentityBasis;
  readonly normalizedReleaseNumber: string | null;
  readonly ruleVersion: "bea-identity-v1";
}
export type BeaIdentityResolution =
  | { readonly kind: "resolved"; readonly identity: BeaResolvedIdentity }
  | { readonly kind: "quarantine"; readonly reasonCodes: readonly string[] };

export interface BeaResolvedPublication {
  readonly artifactExternalKey: string;
  readonly publishedAt: ProvenancedTimestamp;
  readonly firstSeenAt: UtcTimestamp;
  readonly evidenceUrl: string;
}
export type BeaPublicationResolution =
  | ({ readonly kind: "resolved" } & BeaResolvedPublication)
  | { readonly kind: "quarantine"; readonly reasonCodes: readonly string[] };

export interface BeaResolvedArtifact extends BeaReleasePage {
  readonly resolvedIdentity: BeaResolvedIdentity;
  readonly publication: BeaResolvedPublication;
}
