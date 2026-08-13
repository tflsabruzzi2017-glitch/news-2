import { createHash } from "node:crypto";

import type {
  CanonicalPersistenceBundle,
  EntityEvidence,
  ProvenancedTimestamp,
  SourceItem,
  SourceItemObservation,
  SourceItemVersion,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

import { parseAcceptanceDateTime, parseFilingDate } from "./eligibility.js";
import {
  buildOfficialSecArchiveUrl,
  createSecSourceItemIdentity,
  SecIdentityError,
} from "./identity.js";
import type { SecFilingRow, SecIssuerEvidence } from "./types.js";

export interface DiscoveryReceiptEvidence {
  readonly receiptId: string;
  readonly sourceId: string;
  readonly cik: string;
  readonly accessionNumber: string;
  readonly firstObservedAt: UtcTimestamp;
}

export interface MapSecFilingInput {
  readonly row: SecFilingRow;
  readonly issuer: SecIssuerEvidence;
  readonly discoveryReceipt: DiscoveryReceiptEvidence;
  readonly retrievedAt: UtcTimestamp;
  readonly deliveryEndpointId: string;
  readonly discoveryStrategy: string;
  readonly rightsPolicySnapshotId: string;
  readonly connectorVersion: string;
}

export interface SecFilingMetadataRecord {
  readonly cik: string;
  readonly subjectCik: string;
  readonly submittingCik: string;
  readonly issuerName: string;
  readonly accessionNumber: string;
  readonly filingForm: string;
  readonly filingDate: string | null;
  readonly acceptanceDateTime: string | null;
  readonly reportDate: string | null;
  readonly primaryDocument: string;
  readonly primaryDocumentDescription: string | null;
  readonly act: string | null;
  readonly fileNumber: string | null;
  readonly filmNumber: string | null;
  readonly items: readonly string[];
  readonly size: number | null;
  readonly isXbrl: boolean | null;
  readonly isInlineXbrl: boolean | null;
  readonly issuerEvidence: SecIssuerEvidence & {
    readonly subjectCik: string;
    readonly submittingCik: string;
  };
  readonly archiveUrl: string;
  readonly deliveryEndpointId: string;
  readonly discoveryStrategy: string;
  readonly connectorVersion: string;
  readonly rawRowFingerprint: string;
  readonly diagnosticMetadataReference: string;
  readonly publicationTimeCharacterization:
    | "official_publication_proxy_not_exact_dissemination"
    | "official_filing_date_day_precision";
}

export type SecFilingMappingResult =
  | {
      readonly kind: "mapped";
      readonly sourceItem: SourceItem;
      readonly sourceItemVersion: SourceItemVersion;
      readonly observation: SourceItemObservation;
      readonly entityEvidence: readonly EntityEvidence[];
      readonly secMetadata: SecFilingMetadataRecord;
      readonly canonicalBundle: CanonicalPersistenceBundle;
    }
  | {
      readonly kind: "quarantine";
      readonly reasonCodes: readonly string[];
    };

export function mapSecFiling(input: MapSecFilingInput): SecFilingMappingResult {
  const publishedAt = selectPublicationTime(input.row);
  if (publishedAt === null) {
    return { kind: "quarantine", reasonCodes: ["MISSING_PUBLICATION_TIME"] };
  }

  if (
    input.discoveryReceipt.sourceId !== "sec_edgar" ||
    input.discoveryReceipt.cik !== input.row.cik ||
    input.discoveryReceipt.accessionNumber !== input.row.accessionNumber
  ) {
    return { kind: "quarantine", reasonCodes: ["DISCOVERY_RECEIPT_MISMATCH"] };
  }

  let sourceItemId: string;
  let sourceUrl: string;
  try {
    sourceItemId = createSecSourceItemIdentity(input.row);
    sourceUrl = buildOfficialSecArchiveUrl(input.row);
  } catch (error: unknown) {
    if (error instanceof SecIdentityError) {
      return { kind: "quarantine", reasonCodes: [error.reasonCode] };
    }
    throw error;
  }

  const stableContent = {
    cik: input.row.cik,
    issuerName: input.row.issuerName,
    accessionNumber: input.row.accessionNumber,
    filingDate: input.row.filingDate,
    acceptanceDateTime: input.row.acceptanceDateTime,
    reportDate: input.row.reportDate,
    form: input.row.form,
    primaryDocument: input.row.primaryDocument,
    act: input.row.act,
    fileNumber: input.row.fileNumber,
    filmNumber: input.row.filmNumber,
    items: input.row.items,
    size: input.row.size,
    isXbrl: input.row.isXbrl,
    isInlineXbrl: input.row.isInlineXbrl,
  };
  const contentFingerprint = fingerprint(stableContent);
  const canonicalUrlFingerprint = fingerprint(sourceUrl);
  const sourceItemVersionId = `secv_${hash(`${sourceItemId}|${contentFingerprint}`)}`;
  const observationId = `seco_${hash(`${sourceItemVersionId}|${input.retrievedAt}|${input.deliveryEndpointId}`)}`;
  const headline = `${input.issuer.name} — Form ${input.row.form}`;
  const deliverySourceReferences = [
    input.deliveryEndpointId,
    input.discoveryStrategy,
  ];

  const sourceItem: SourceItem = {
    sourceItemId,
    sourceId: "sec_edgar",
    deliverySourceReferences,
    providerItemIdentifiers: [
      {
        namespace: "sec_accession_number",
        value: input.row.accessionNumber,
      },
      { namespace: "sec_cik", value: input.row.cik },
    ],
    canonicalExternalId: input.row.accessionNumber,
    sourceUrl,
    publishedAt,
    updatedAt: null,
    effectiveAt: null,
    firstSeenAt: input.discoveryReceipt.firstObservedAt,
    retrievedAt: input.retrievedAt,
    originalLanguage: null,
    headline,
    headlineOrigin: "connector_generated_metadata_label",
    excerpt: null,
    author: null,
    correctionState: "none",
    rightsPolicySnapshotId: input.rightsPolicySnapshotId,
    contentFingerprint,
    canonicalUrlFingerprint,
    processingState: "accepted",
    currentVersionId: sourceItemVersionId,
  };
  const sourceItemVersion: SourceItemVersion = {
    sourceItemVersionId,
    sourceItemId,
    versionNumber: 1,
    createdAt: input.retrievedAt,
    publishedAt,
    updatedAt: null,
    effectiveAt: null,
    originalLanguage: null,
    headline,
    headlineOrigin: "connector_generated_metadata_label",
    excerpt: null,
    author: null,
    correctionState: "none",
    contentFingerprint,
  };
  const observation: SourceItemObservation = {
    observationId,
    sourceItemId,
    sourceItemVersionId,
    deliveryEndpointId: input.deliveryEndpointId,
    providerItemId: input.row.accessionNumber,
    retrievedAt: input.retrievedAt,
    httpStatus: 200,
    contentFingerprint,
    diagnosticMetadataReference: input.row.rawRowFingerprint,
  };
  const entityEvidence = createEntityEvidence(input.issuer);
  const secMetadata: SecFilingMetadataRecord = {
    cik: input.row.cik,
    subjectCik: input.row.subjectCik,
    submittingCik: input.row.submittingCik,
    issuerName: input.row.issuerName,
    accessionNumber: input.row.accessionNumber,
    filingForm: input.row.form,
    filingDate: input.row.filingDate,
    acceptanceDateTime: input.row.acceptanceDateTime,
    reportDate: input.row.reportDate,
    primaryDocument: input.row.primaryDocument,
    primaryDocumentDescription: input.row.primaryDocumentDescription,
    act: input.row.act,
    fileNumber: input.row.fileNumber,
    filmNumber: input.row.filmNumber,
    items: splitItems(input.row.items),
    size: input.row.size,
    isXbrl: input.row.isXbrl,
    isInlineXbrl: input.row.isInlineXbrl,
    issuerEvidence: {
      ...input.issuer,
      subjectCik: input.row.subjectCik,
      submittingCik: input.row.submittingCik,
    },
    archiveUrl: sourceUrl,
    deliveryEndpointId: input.deliveryEndpointId,
    discoveryStrategy: input.discoveryStrategy,
    connectorVersion: input.connectorVersion,
    rawRowFingerprint: input.row.rawRowFingerprint,
    diagnosticMetadataReference: input.row.rawRowFingerprint,
    publicationTimeCharacterization:
      publishedAt.origin === "sec_acceptance_datetime"
        ? "official_publication_proxy_not_exact_dissemination"
        : "official_filing_date_day_precision",
  };
  const canonicalBundle: CanonicalPersistenceBundle = {
    sourceItem,
    sourceItemVersion,
    observation,
    entityEvidence,
    providerMetadataReference: input.row.rawRowFingerprint,
  };
  return {
    kind: "mapped",
    sourceItem,
    sourceItemVersion,
    observation,
    entityEvidence,
    secMetadata,
    canonicalBundle,
  };
}

function selectPublicationTime(row: SecFilingRow): ProvenancedTimestamp | null {
  return (
    parseAcceptanceDateTime(row.acceptanceDateTime) ??
    parseFilingDate(row.filingDate)
  );
}

function createEntityEvidence(
  issuer: SecIssuerEvidence,
): readonly EntityEvidence[] {
  const evidence: EntityEvidence[] = [
    {
      kind: "company",
      namespace: "sec_cik",
      value: issuer.cik,
      label: issuer.name,
    },
  ];
  for (const ticker of issuer.tickers) {
    evidence.push({
      kind: "security",
      namespace: "ticker",
      value: ticker,
      label: issuer.name,
    });
  }
  if (issuer.sic !== null) {
    const sectorEvidence: EntityEvidence = {
      kind: "sector",
      namespace: "sec_sic",
      value: issuer.sic,
      ...(issuer.sicDescription === null
        ? {}
        : { label: issuer.sicDescription }),
    };
    evidence.push(sectorEvidence);
  }
  return evidence;
}

function splitItems(value: string | null): readonly string[] {
  return value === null
    ? []
    : value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
}

function fingerprint(value: unknown): string {
  return `sha256:${hash(JSON.stringify(value))}`;
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
