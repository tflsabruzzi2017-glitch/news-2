export interface SecIssuerEvidence {
  readonly cik: string;
  readonly name: string;
  readonly entityType: string | null;
  readonly sic: string | null;
  readonly sicDescription: string | null;
  readonly tickers: readonly string[];
  readonly exchanges: readonly string[];
}

export interface SecFilingRow {
  readonly cik: string;
  readonly subjectCik: string;
  readonly submittingCik: string;
  readonly issuerName: string;
  readonly accessionNumber: string;
  readonly filingDate: string | null;
  readonly reportDate: string | null;
  readonly acceptanceDateTime: string | null;
  readonly act: string | null;
  readonly form: string;
  readonly fileNumber: string | null;
  readonly filmNumber: string | null;
  readonly items: string | null;
  readonly size: number | null;
  readonly isXbrl: boolean | null;
  readonly isInlineXbrl: boolean | null;
  readonly primaryDocument: string;
  readonly primaryDocumentDescription: string | null;
  readonly rawRowFingerprint: string;
  readonly rawMetadata: Readonly<Record<string, unknown>>;
}

export interface SecMalformedRow {
  readonly index: number;
  readonly reasonCodes: readonly string[];
  readonly safeRowFingerprint: string;
}

export type SecSnapshotParseResult =
  | {
      readonly kind: "enumerated";
      readonly issuer: SecIssuerEvidence;
      readonly rows: readonly SecFilingRow[];
      readonly malformedRows: readonly SecMalformedRow[];
      readonly responseFingerprint: string;
    }
  | {
      readonly kind: "snapshot_corrupt";
      readonly reasonCodes: readonly string[];
      readonly responseFingerprint: string;
    };

export interface SecHistoricalSubmissionFileReference {
  readonly name: string;
  readonly filingCount: number | null;
  readonly filingFrom: string | null;
  readonly filingTo: string | null;
}
